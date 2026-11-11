import { AUDIT_LOG, DAY_MS } from '@plan/config';
import type { AuditEntry, EditResponse, IpRow, PlanResponse, TabsResponse, TrimPreview, TrimResult } from '@plan/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nowIso } from '../src/db/util.ts';
import { ADMIN, ANA, codeOf, startApp, uid, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let admin: Client;
let ana: Client;
let anaId = 0;
const LINE = uid('lineareal');
const STEP = uid('pasoreal');

beforeAll(async () => {
  t = await startApp();
  admin = await t.login(ADMIN, '172.16.0.1');
  ana = await t.login(ANA, '172.16.0.2');
  anaId = (await t.deps.accounts.byUsername(ANA.username))?.id ?? 0;
  const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
  await ana.ok<EditResponse>(
    ana.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'line.create', uid: LINE, line: { name: 'Real' } }, { op: 'step.create', uid: STEP, line: LINE, step: { title: 'Paso real' } }] }),
  );
  await ana.ok(ana.post('/api/state/intent', { version: 0, intent: { type: 'toggle', nodeId: STEP } }));
  const tabs = await ana.ok<TabsResponse>(ana.post('/api/tabs', { name: 'Casa' }));
  await ana.ok(ana.put(`/api/lines/${LINE}/tabs`, { tabs: [tabs.tabs[0]?.uid] }));
}, 60_000);
afterAll(async () => t.close());

describe('activity log', () => {
  it('records what every account does and when (text only)', async () => {
    const log = await admin.ok<{ entries: AuditEntry[] }>(admin.get('/api/admin/audit'));
    const actions = log.entries.filter((e) => e.username === ANA.username).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['login', 'plan-edit', 'step-done', 'tab-created']));
    const login = log.entries.find((e) => e.username === ANA.username && e.action === 'login');
    expect(login?.ip).toBe('172.16.0.2');
    expect(Number.isNaN(Date.parse(login?.at ?? ''))).toBe(false);
    // Newest first
    expect(log.entries[0]?.id).toBeGreaterThan(log.entries[log.entries.length - 1]?.id ?? 0);
  });

  it(`keeps at most ${AUDIT_LOG.keep} entries`, async () => {
    const rows = Array.from({ length: AUDIT_LOG.keep + 50 }, (_, i) => ({ at: nowIso(), user_id: anaId, username: ANA.username, action: 'test', detail: `#${i}`, ip: null }));
    for (let i = 0; i < rows.length; i += 200) await t.db.kysely.insertInto('audit_log').values(rows.slice(i, i + 200)).execute();
    await t.deps.audit.prune();
    const n = await t.db.kysely.selectFrom('audit_log').select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst();
    expect(Number(n?.n)).toBeLessThanOrEqual(AUDIT_LOG.keep);
    const log = await admin.ok<{ entries: AuditEntry[] }>(admin.get('/api/admin/audit'));
    expect(log.entries.length).toBeLessThanOrEqual(AUDIT_LOG.keep);
  });

  it('shows each person their own activity only', async () => {
    const mine = await ana.ok<{ entries: AuditEntry[] }>(ana.get('/api/me/activity'));
    expect(mine.entries.length).toBeGreaterThan(0);
    expect(mine.entries.every((e) => e.username === ANA.username)).toBe(true);
  });
});

describe('IP addresses', () => {
  it('counts the requests of every address and the accounts signed in from it', async () => {
    const stranger = t.client('203.0.113.7');
    for (let i = 0; i < 3; i++) await stranger.get('/api/config');
    await stranger.post('/api/auth/login', { username: 'nadie', password: 'x' });
    const r = await admin.ok<{ rows: IpRow[] }>(admin.get('/api/admin/ips'));
    const s = r.rows.find((x) => x.ip === '203.0.113.7');
    expect(s?.requests).toBe(4);
    expect(s?.users).toEqual([]);
    const a = r.rows.find((x) => x.ip === '172.16.0.2');
    expect(a?.users).toEqual([ANA.username]);
    expect(a?.requests).toBeGreaterThan(3);
  });
});

describe('database trimming', () => {
  it('lists only what is certainly unused, removes it, and keeps everything that is used', async () => {
    const q = t.db.kysely;
    const old = new Date(Date.now() - 400 * DAY_MS).toISOString();
    const now = nowIso();
    const ghost = uid('fantasma');
    // v8 (AP2_UID_DB): progress, line state and tab links of elements that do not exist are refused by
    // the database itself (foreign keys by uid), so these orphans of v7 can no longer appear
    await expect(q.insertInto('node_state').values({ user_id: anaId, node_uid: ghost, checked: true, iteration: 0, late: false, version: 1, updated_at: now }).execute()).rejects.toThrow(/foreign key/);
    await expect(q.insertInto('line_state').values({ user_id: anaId, line_uid: ghost, collapsed: true, version: 1, updated_at: now }).execute()).rejects.toThrow(/foreign key/);
    await expect(q.insertInto('tab_lines').values({ user_id: anaId, tab_uid: ghost, line_uid: LINE }).execute()).rejects.toThrow(/foreign key/);
    // The file storage (v8: through the catalog, AP2_S3_RECORTAR): two old objects of the catalog nothing
    // refers to (a crash left them: removed), an object only in the store (left to the purge of the
    // Storage panel: kept here) and a file of the real step whose object is gone (its row is removed)
    const anaUid = (await t.deps.accounts.byUsername(ANA.username))?.uid ?? '';
    for (const [key, data] of [[`users/${anaUid}/${ghost}`, Buffer.from('0123456789')], [`users/${anaUid}/${ghost}.thumb.webp`, Buffer.from('x')]] as const) {
      t.store.objects.set(key, { data, type: 'application/octet-stream', at: old, etag: '"e"' });
      await q.insertInto('storage_objects').values({ store: t.store.identity, object_key: key, user_id: anaId, user_uid: anaUid, kind: 'document', sha256: 'b'.repeat(64), size: data.length, content_type: 'application/zip', etag: null, state: 'review', original_id: null, created_at: old, updated_at: old }).execute();
    }
    t.store.objects.set(`users/${anaUid}/${uid('reciente')}`, { data: Buffer.from('x'), type: 'application/zip', at: now, etag: '"r"' });
    const lost = uid('perdido');
    await q
      .insertInto('attachments')
      .values({
        uid: lost, user_id: anaId, owner_kind: 'step', owner_uid: STEP, kind: 'text', mime: 'text/plain', ext: 'txt', display_name: 'perdido.txt', stored_name: 'perdido.txt',
        size: 5, stored_size: 5, compression: 'none', sha256: 'a'.repeat(64), width: null, height: null, pages: null, position: 0,
        object_key: `users/${anaUid}/${lost}`, thumb_key: null, thumb_size: null, created_at: old,
      })
      .execute();
    await q.insertInto('api_tokens').values({ user_id: anaId, name: 'viejo', prefix: 'apt_xxxx', token_hash: 'h'.repeat(64), created_at: old, last_used_at: null, expires_at: null, revoked_at: old }).execute();
    await q.insertInto('push_subscriptions').values({ user_id: anaId, endpoint_hash: 'e'.repeat(64), endpoint: 'https://fcm.googleapis.com/x', p256dh: 'p'.repeat(20), auth: 'a'.repeat(20), failures: 9, created_at: now, updated_at: now }).execute();
    await q.insertInto('notifications_sent').values({ user_id: anaId, nkey: 'viejo', sent_at: old }).execute();
    await q.insertInto('ip_stats').values({ ip: '198.51.100.9', requests: 3, first_seen: old, last_seen: old }).execute();

    const p = await admin.ok<TrimPreview>(admin.post('/api/admin/trim/preview'));
    const count = (k: string) => p.categories.find((c) => c.key === k)?.count ?? -1;
    expect(count('orphan-states')).toBe(0);
    expect(count('orphan-lines')).toBe(0);
    expect(count('orphan-tabs')).toBe(0);
    expect(count('orphan-objects')).toBe(2);
    expect(count('missing-objects')).toBe(1);
    expect(count('expired-tokens')).toBe(1);
    expect(count('dead-push')).toBe(1);
    expect(count('old-notifications')).toBe(1);
    expect(count('old-ips')).toBe(1);
    expect(count('orphan-files')).toBe(0);

    const r = await admin.ok<TrimResult>(admin.post('/api/admin/trim/apply', { token: p.token }));
    expect(r.removed['missing-objects']).toBe(1);
    expect(r.bytes).toBeGreaterThanOrEqual(10);
    const again = await admin.ok<TrimPreview>(admin.post('/api/admin/trim/preview'));
    expect(again.categories.every((c) => c.count === 0)).toBe(true);

    // What is used is untouched: the real progress, the tab of the real line, the recent object
    const plan = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    expect(plan.nodes[STEP]?.checked).toBe(true);
    expect(plan.lineTabs[LINE]?.length).toBe(1);
    expect([...t.store.objects.keys()]).toEqual([`users/${anaUid}/${uid('reciente')}`]);
    expect(await q.selectFrom('attachments').select('uid').where('uid', '=', lost).executeTakeFirst()).toBeUndefined();
  });

  it('applies only a recent preview of its own', async () => {
    expect(codeOf(await admin.post('/api/admin/trim/apply', { token: 'nope' }))).toBe('trim-token');
    expect(codeOf(await admin.post('/api/admin/trim/apply', { token: `${Date.now() - 3_600_000}.abc` }))).toBe('trim-token');
    expect(codeOf(await ana.post('/api/admin/trim/preview'))).toBe('forbidden');
  });
});
