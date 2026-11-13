import { IP_STATS, SYNC, TRIM } from '@plan/config';
import type { TrimCategory, TrimPreview, TrimResult } from '@plan/core';
import { loadPlanDocument, stepUidsOf, type PlanDocument } from '@plan/core/file';
import { createHmac } from 'node:crypto';
import type { Db } from '../db/connection.ts';
import { parseJson } from '../db/util.ts';
import type { Actor, Audit } from './audit.ts';
import { avatarObject, unprotectedObjects, withStorageCleanup } from './backup/references.ts';
import { pruneChanges } from './changes.ts';
import { badRequest } from './errors.ts';
import type { ObjectStore } from './storage/objectStore.ts';

/**
 * Database trimming (administration). Only what is certainly unused is removed:
 *  · files, progress and line state of steps and lines that exist neither in the account's plan
 *    nor in its backup (the plan an upload replaced, which can still be restored);
 *  · objects of the file storage (S3) that no file refers to (only when older than an hour, so an
 *    upload in progress is never touched), and files whose object is missing from the storage;
 *  · tab links of tabs or lines that no longer exist;
 *  · old changes, revoked or expired tokens, used password resets, push subscriptions that keep
 *    failing, old reminder marks and IP addresses not seen for a long time.
 * The preview lists what would go; applying it (with the preview's token) removes it.
 */

/** Objects younger than this are never considered orphans (an upload may be in progress) */
const OBJECT_GRACE_MS = 3_600_000;

interface Plan {
  steps: Set<string>;
  lines: Set<string>;
}

type Found = Record<TrimCategory['key'], { ids: string[]; bytes: number; sample: string[] }>;

export class Trim {
  constructor(
    private readonly db: Db,
    private readonly store: ObjectStore,
    private readonly audit: Audit,
    private readonly secret: string,
  ) {}

  private async plans(): Promise<Map<number, Plan>> {
    const out = new Map<number, Plan>();
    const add = (userId: number, raw: string) => {
      const doc = parseJson<PlanDocument | null>(raw, null);
      if (!doc) return;
      const load = loadPlanDocument(doc);
      const p = out.get(userId) ?? { steps: new Set<string>(), lines: new Set<string>() };
      if (load.definition) for (const u of stepUidsOf(load.definition)) p.steps.add(u);
      for (const l of doc.lines ?? []) {
        p.lines.add(l.uid);
        for (const s of l.steps ?? []) p.steps.add(s.uid);
      }
      out.set(userId, p);
    };
    for (const r of await this.db.kysely.selectFrom('plans').select(['user_id', 'document']).execute()) add(Number(r.user_id), r.document);
    for (const r of await this.db.kysely.selectFrom('plan_backups').select(['user_id', 'document']).execute()) add(Number(r.user_id), r.document);
    return out;
  }

  private async find(): Promise<{ found: Found; objectSizes: Map<string, number> }> {
    const q = this.db.kysely;
    const empty = () => ({ ids: [] as string[], bytes: 0, sample: [] as string[] });
    const f: Found = {
      'orphan-files': empty(),
      'orphan-objects': empty(),
      'missing-objects': empty(),
      'orphan-states': empty(),
      'orphan-lines': empty(),
      'orphan-tabs': empty(),
      'old-changes': empty(),
      'expired-tokens': empty(),
      'old-resets': empty(),
      'dead-push': empty(),
      'old-notifications': empty(),
      'old-ips': empty(),
    };
    const objectSizes = new Map<string, number>();
    const push = (k: TrimCategory['key'], id: string, label: string, bytes = 0) => {
      const c = f[k];
      c.ids.push(id);
      c.bytes += bytes;
      if (c.sample.length < TRIM.sampleMax) c.sample.push(label);
    };
    const plans = await this.plans();
    const users = new Set((await q.selectFrom('users').select('id').execute()).map((u) => Number(u.id)));
    const known = (userId: number) => plans.get(userId) ?? { steps: new Set<string>(), lines: new Set<string>() };

    const files = await q.selectFrom('attachments').select(['uid', 'user_id', 'owner_kind', 'owner_uid', 'display_name', 'size', 'object_key', 'thumb_key', 'created_at']).execute();
    for (const a of files) {
      const plan = known(Number(a.user_id));
      const exists = a.owner_kind === 'line' ? plan.lines.has(a.owner_uid) : plan.steps.has(a.owner_uid);
      if (!users.has(Number(a.user_id)) || !exists) push('orphan-files', a.uid, a.display_name, Number(a.size));
    }
    // The file storage: objects nobody refers to, and files whose object is gone (a storage that
    // cannot be listed right now is left alone: nothing is removed on a guess)
    const referenced = new Set(files.flatMap((a) => (a.thumb_key ? [a.object_key, a.thumb_key] : [a.object_key])));
    let stored: Awaited<ReturnType<ObjectStore['list']>> | null = null;
    try {
      stored = await this.store.list('users/');
    } catch {
      stored = null;
    }
    if (stored) {
      const graceEdge = Date.now() - OBJECT_GRACE_MS;
      const present = new Set(stored.map((o) => o.key));
      const candidates = stored.filter((o) => !avatarObject(o.key) && !referenced.has(o.key) && o.modified && Date.parse(o.modified) < graceEdge);
      const deletable = new Set(await unprotectedObjects(q, candidates.map((o) => o.key)));
      for (const o of candidates) if (deletable.has(o.key)) {
        objectSizes.set(o.key, o.size);
        push('orphan-objects', o.key, o.key.split('/').pop()?.slice(0, 12) ?? o.key, o.size);
      }
      for (const a of files) if (!present.has(a.object_key) && Date.parse(a.created_at ?? '') < graceEdge) push('missing-objects', a.uid, a.display_name, 0);
    }
    for (const s of await q.selectFrom('node_state').select(['user_id', 'node_uid']).execute())
      if (!known(Number(s.user_id)).steps.has(s.node_uid)) push('orphan-states', `${s.user_id}|${s.node_uid}`, s.node_uid.slice(0, 12));
    for (const l of await q.selectFrom('line_state').select(['user_id', 'line_uid']).execute())
      if (!known(Number(l.user_id)).lines.has(l.line_uid)) push('orphan-lines', `${l.user_id}|${l.line_uid}`, l.line_uid.slice(0, 12));
    const tabs = new Set((await q.selectFrom('tabs').select(['user_id', 'uid']).execute()).map((t) => `${t.user_id}|${t.uid}`));
    for (const t of await q.selectFrom('tab_lines').select(['user_id', 'tab_uid', 'line_uid']).execute())
      if (!tabs.has(`${t.user_id}|${t.tab_uid}`) || !known(Number(t.user_id)).lines.has(t.line_uid)) push('orphan-tabs', `${t.user_id}|${t.tab_uid}|${t.line_uid}`, t.line_uid.slice(0, 12));

    const changeEdge = new Date(Date.now() - SYNC.keepMs).toISOString();
    const oldChanges = await q.selectFrom('changes').select(['id']).where('created_at', '<', changeEdge).execute();
    for (const c of oldChanges) push('old-changes', String(c.id), `#${c.id}`);
    const credEdge = new Date(Date.now() - TRIM.credentialsKeepMs).toISOString();
    const now = new Date().toISOString();
    for (const t of await q.selectFrom('api_tokens').select(['id', 'name', 'revoked_at', 'expires_at']).execute())
      if ((t.revoked_at && t.revoked_at < credEdge) || (t.expires_at && t.expires_at < credEdge) || (t.expires_at && t.expires_at < now && t.revoked_at)) push('expired-tokens', String(t.id), t.name);
    for (const r of await q.selectFrom('password_resets').select(['id', 'used_at', 'expires_at']).execute())
      if ((r.used_at && r.used_at < credEdge) || r.expires_at < credEdge) push('old-resets', String(r.id), `#${r.id}`);
    for (const p of await q.selectFrom('push_subscriptions').select(['id', 'failures']).where('failures', '>=', TRIM.pushFailures).execute()) push('dead-push', String(p.id), `#${p.id}`);
    const notifyEdge = new Date(Date.now() - TRIM.notificationsKeepMs).toISOString();
    for (const n of await q.selectFrom('notifications_sent').select(['user_id', 'nkey']).where('sent_at', '<', notifyEdge).execute()) push('old-notifications', `${n.user_id}|${n.nkey}`, n.nkey.slice(0, 12));
    const ipEdge = new Date(Date.now() - IP_STATS.keepMs).toISOString();
    for (const r of await q.selectFrom('ip_stats').select(['ip']).where('last_seen', '<', ipEdge).execute()) push('old-ips', r.ip, r.ip);
    return { found: f, objectSizes };
  }

  private sign(at: number, found: Found): string {
    const candidates = Object.entries(found).map(([category, { ids, bytes }]) => [category, [...ids].sort(), bytes]);
    return createHmac('sha256', this.secret).update(JSON.stringify(['trim', at, candidates])).digest('base64url');
  }

  async preview(): Promise<TrimPreview> {
    const { found: f } = await this.find();
    const at = Date.now();
    return {
      token: `${at}.${this.sign(at, f)}`,
      categories: (Object.entries(f) as Array<[TrimCategory['key'], Found[TrimCategory['key']]]>).map(([key, v]) => ({ key, count: v.ids.length, bytes: v.bytes, sample: v.sample })),
    };
  }

  async apply(admin: Actor, token: unknown, ip: string): Promise<TrimResult> {
    const [atRaw, sig] = typeof token === 'string' ? token.split('.') : [];
    const at = Number(atRaw);
    const expired = () => badRequest('trim-token', 'Preview the trimming again');
    if (!sig || !Number.isFinite(at) || at > Date.now() || Date.now() - at > TRIM.previewTtlMs) throw expired();
    const { found: f, objectSizes } = await this.find();
    if (sig !== this.sign(at, f)) throw expired();
    const removed: Record<string, number> = {};
    let bytes = 0;
    const objects: string[] = [...f['orphan-objects'].ids];
    await this.db.kysely.transaction().execute(async (trx) => {
      const files = [...new Set([...f['orphan-files'].ids, ...f['missing-objects'].ids])];
      if (files.length) {
        const rows = await trx.selectFrom('attachments').select(['object_key', 'thumb_key']).where('uid', 'in', files).execute();
        for (const r of rows) objects.push(...(r.thumb_key ? [r.object_key, r.thumb_key] : [r.object_key]));
        await trx.deleteFrom('attachments').where('uid', 'in', files).execute();
      }
      for (const id of f['orphan-states'].ids) {
        const [u, n] = id.split('|');
        await trx.deleteFrom('node_state').where('user_id', '=', Number(u)).where('node_uid', '=', n ?? '').execute();
      }
      for (const id of f['orphan-lines'].ids) {
        const [u, l] = id.split('|');
        await trx.deleteFrom('line_state').where('user_id', '=', Number(u)).where('line_uid', '=', l ?? '').execute();
      }
      for (const id of f['orphan-tabs'].ids) {
        const [u, t, l] = id.split('|');
        await trx.deleteFrom('tab_lines').where('user_id', '=', Number(u)).where('tab_uid', '=', t ?? '').where('line_uid', '=', l ?? '').execute();
      }
      if (f['expired-tokens'].ids.length) await trx.deleteFrom('api_tokens').where('id', 'in', f['expired-tokens'].ids.map(Number)).execute();
      if (f['old-resets'].ids.length) await trx.deleteFrom('password_resets').where('id', 'in', f['old-resets'].ids.map(Number)).execute();
      if (f['dead-push'].ids.length) await trx.deleteFrom('push_subscriptions').where('id', 'in', f['dead-push'].ids.map(Number)).execute();
      for (const id of f['old-notifications'].ids) {
        const [u, k] = id.split('|');
        await trx.deleteFrom('notifications_sent').where('user_id', '=', Number(u)).where('nkey', '=', k ?? '').execute();
      }
      if (f['old-ips'].ids.length) {
        await trx.deleteFrom('ip_users').where('ip', 'in', f['old-ips'].ids).execute();
        await trx.deleteFrom('ip_stats').where('ip', 'in', f['old-ips'].ids).execute();
      }
    });
    await pruneChanges(this.db);
    const deleted = new Set(await withStorageCleanup(this.db, async (trx) => {
      const unused = await unprotectedObjects(trx, objects);
      if (unused.length) await this.store.delete(unused);
      return unused;
    }).catch(() => []) ?? []);
    const orphans = f['orphan-objects'];
    orphans.ids = orphans.ids.filter((key) => deleted.has(key));
    orphans.bytes = orphans.ids.reduce((total, key) => total + (objectSizes.get(key) ?? 0), 0);
    for (const [k, v] of Object.entries(f)) {
      removed[k] = v.ids.length;
      bytes += v.bytes;
    }
    await this.audit.log(admin, 'admin-trim', Object.entries(removed).filter(([, n]) => n).map(([k, n]) => `${k}: ${n}`).join(', ') || 'nothing', ip);
    return { removed, bytes };
  }
}
