import { BACKUP, HOUR_MS, MINUTE_MS } from '@plan/config';
import { sql } from 'kysely';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { alertKeyOf, intervalIndexOf } from '../../src/backup/alerts.ts';
import { readCheckpoint } from '../../src/backup/checkpoint.ts';
import { describeFailure, maskKey } from '../../src/backup/failure.ts';
import { composeStallMail } from '../../src/backup/mail.ts';
import { openIncident } from '../../src/backup/state.ts';
import { ADMIN_ACTOR, createHarness, noteUid, type Harness } from './harness.ts';

// Two embedded databases per test: generous limits when the machine is busy
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/** AP2_BACKUP_ALERTAS and AP2_BACKUP_CORREO: a stalled batch keeps the checkpoint, is shown and e-mailed per interval */

let h: Harness;
afterEach(async () => {
  await h?.close();
});

const live = (table: string) => sql.id(BACKUP.schemas.live, table);

describe('AP2_BACKUP_ALERTAS · incompatibilities', () => {
  it('a schema mismatch keeps the checkpoint, records the stall without values, and a retry resumes from it', async () => {
    h = await createHarness();
    await h.enable();
    await h.addNote(noteUid(1), 'before');
    await h.flush();
    const lastGood = (await h.service.status()).lastCopy;
    await sql`alter table ${live('notes')} drop column position`.execute(h.backup.kysely);
    await h.addNote(noteUid(2), 'secret text that must never show');
    await h.addNote(noteUid(3), 'another one');
    const cp = (await readCheckpoint(h.backup.kysely))?.commitSeq;
    const r = await h.flush();
    expect(r).toMatchObject({ action: 'failed', failure: { kind: 'incompatible', code: 'schema-mismatch', table: 'notes', column: 'position' } });
    expect((await readCheckpoint(h.backup.kysely))?.commitSeq).toBe(cp);
    const st = await h.service.status();
    expect(st.health).toBe('blocked');
    expect(st.incident).toMatchObject({ code: 'schema-mismatch', table: 'notes', column: 'position', checkpointSeq: cp, lastSuccessAt: lastGood.at, confirmed: true, resolvedAt: null });
    expect(st.incident?.diagnosticId).toMatch(/^[0-9a-f]{12}$/);
    expect(JSON.stringify(st)).not.toContain('secret');
    // Waiting: the next automatic retry is minutes away
    h.clock.advance(BACKUP.pollMs);
    expect((await h.tick()).action).toBe('waiting');
    // Fixed in the backup, then «Retry now» from the panel
    await sql`alter table ${live('notes')} add column position integer not null default 0`.execute(h.backup.kysely);
    await h.service.retry(ADMIN_ACTOR, null);
    expect(await h.tick()).toMatchObject({ action: 'applied' });
    expect(await h.sameData()).toEqual([]);
    const after = await h.service.status();
    expect(after.incident).toBeNull();
    expect(after.health).toBe('recovered');
    expect(after.lastIncident).toMatchObject({ code: 'schema-mismatch', resolution: 'recovered' });
  });

  it('a constraint the backup breaks is located (table, operation, masked key) and the batch is all or nothing', async () => {
    h = await createHarness();
    await h.enable();
    // Someone wrote into the backup by hand: a unique username the main database is about to use
    await sql`insert into ${live('users')} (id, uid, username, username_key, password_hash, role, status, api_access, token_version, created_at, updated_at) values (77, ${'C'.repeat(64)}, 'eva', 'eva', 'x', 'user', 'active', false, 1, 'x', 'x')`.execute(
      h.backup.kysely,
    );
    await h.main.kysely.transaction().execute(async (trx) => {
      await trx
        .insertInto('notes')
        .values({ uid: noteUid(1), user_id: 2, body: 'same batch', position: 0, created_at: h.clock.iso(), updated_at: h.clock.iso() })
        .execute();
      await trx
        .insertInto('users')
        .values({ uid: 'D'.repeat(64), username: 'eva', username_key: 'eva', password_hash: 'x', role: 'user', status: 'active', api_access: false, created_at: h.clock.iso(), updated_at: h.clock.iso() })
        .execute();
    });
    const r = await h.flush();
    expect(r).toMatchObject({ action: 'failed', failure: { code: 'constraint', table: 'users', operation: 'I', sqlstate: '23505' } });
    const inc = await openIncident(h.main.kysely);
    expect(inc?.record).toMatch(/^id=\d+$/);
    // Nothing of the batch reached the backup
    expect(await h.liveRows('notes')).toEqual([]);
    await sql`delete from ${live('users')} where id = 77`.execute(h.backup.kysely);
    await h.service.retry(ADMIN_ACTOR, null);
    expect((await h.tick()).action).toBe('applied');
    expect(await h.sameData()).toEqual([]);
  });

  it('an unreachable backup is «pending» first and becomes a stall after the grace time', async () => {
    let down = true;
    h = await createHarness({
      hooks: {
        apply: {
          afterStatement: () => {
            if (down) throw Object.assign(new Error('connect ECONNREFUSED 10.9.9.9:5432'), { code: 'ECONNREFUSED' });
          },
        },
      },
    });
    await h.enable();
    await h.addNote(noteUid(1), 'a');
    const r = await h.flush();
    expect(r).toMatchObject({ action: 'failed', failure: { kind: 'unreachable', code: 'unreachable' } });
    let st = await h.service.status();
    expect(st.incident?.confirmed).toBe(false);
    expect(st.health).toBe('pending');
    h.clock.advance(BACKUP.unreachableGraceMs + 1);
    await h.tick();
    st = await h.service.status();
    expect(st.incident?.confirmed).toBe(true);
    expect(st.health).toBe('blocked');
    // It answers again: the copy retries by itself and recovers
    down = false;
    await h.tickUntil((x) => x.action === 'applied', { stepMs: BACKUP.retryTransientMaxMs });
    expect((await h.service.status()).health).toBe('recovered');
  });

  it('describes driver errors without their values and masks personal keys', () => {
    const pg = Object.assign(new Error('duplicate key value violates unique constraint "users_email_key_uq" Key (email_key)=(ana@example.com) already exists.'), {
      code: '23505',
      table: 'users',
      constraint: 'users_email_key_uq',
      detail: 'Key (email_key)=(ana@example.com)',
    });
    const f = describeFailure(pg);
    expect(f).toMatchObject({ kind: 'incompatible', code: 'constraint', table: 'users', constraint: 'users_email_key_uq', sqlstate: '23505' });
    expect(JSON.stringify(f)).not.toContain('ana@');
    expect(describeFailure(Object.assign(new Error('x'), { code: '42703' })).code).toBe('schema-mismatch');
    expect(describeFailure(Object.assign(new Error('x'), { code: '22P02' })).code).toBe('data');
    expect(describeFailure(Object.assign(new Error('x'), { code: '57P01' })).kind).toBe('unreachable');
    expect(describeFailure(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })).kind).toBe('unreachable');
    expect(describeFailure(new TypeError('boom'))).toMatchObject({ kind: 'failed', code: 'unknown' });
    expect(maskKey('{"user_id": 3, "node_uid": "AbCdEfGhIjKlMnOp"}')).toBe('user_id=3, node_uid=AbCdEfGh…');
    expect(maskKey('{"ip": "10.1.2.3"}')).toBe('ip=***');
    expect(maskKey('{"endpoint_hash": "abc"}')).toBe('endpoint_hash=***');
    expect(maskKey('not json')).toBeNull();
    expect(maskKey(null)).toBeNull();
  });
});

describe('AP2_BACKUP_CORREO · one e-mail per 6-hour interval of the stall', () => {
  it('counts intervals from the start of the stall (edges)', () => {
    const s = 1_000_000;
    expect(intervalIndexOf(s, s, 6 * HOUR_MS)).toBe(0);
    expect(intervalIndexOf(s, s + 6 * HOUR_MS - 1, 6 * HOUR_MS)).toBe(0);
    expect(intervalIndexOf(s, s + 6 * HOUR_MS, 6 * HOUR_MS)).toBe(1);
    expect(intervalIndexOf(s, s + 12 * HOUR_MS + 1, 6 * HOUR_MS)).toBe(2);
    expect(intervalIndexOf(s, s - 5, 6 * HOUR_MS)).toBe(0);
    expect(alertKeyOf('abc', 2)).toBe('abc:2');
  });

  async function stall(): Promise<number> {
    await h.enable();
    await sql`alter table ${live('notes')} drop column body`.execute(h.backup.kysely);
    await h.addNote(noteUid(1), 'x');
    const r = await h.flush();
    expect(r.action).toBe('failed');
    return Date.parse((await openIncident(h.main.kysely))?.startedAt ?? '');
  }

  it('sends interval 0 and 1, never twice across a restart, and stops when it recovers just before the next', async () => {
    h = await createHarness();
    const start = await stall();
    expect(h.sender.sent.length).toBe(1);
    expect(h.sender.sent[0]?.key).toMatch(/:0$/);
    // In Spanish (the administrator's language), with what is stuck and since when
    expect(h.sender.sent[0]?.subject).toBe('Respaldo atascado: los cambios no se están copiando');
    expect(h.sender.sent[0]?.text).toContain('notes');
    // Later in the same interval: nothing more
    h.clock.ms = start + 6 * HOUR_MS - 1;
    await h.tick();
    expect(h.sender.sent.length).toBe(1);
    // Second interval (the queue is looked at every BACKUP.alertCheckMs)
    h.clock.ms = start + 6 * HOUR_MS;
    await h.tick();
    h.clock.advance(BACKUP.alertCheckMs);
    await h.tick();
    expect(h.sender.sent.length).toBe(2);
    expect(h.sender.sent[1]?.key).toMatch(/:1$/);
    // The worker restarts inside the second interval: no duplicate
    const w2 = h.newWorker('w1');
    h.clock.advance(MINUTE_MS);
    await h.tick(w2);
    h.clock.advance(MINUTE_MS);
    await h.tick(w2);
    expect(h.sender.sent.length).toBe(2);
    // Recovered just before the third interval: no third e-mail
    await sql`alter table ${live('notes')} add column body text not null default ''`.execute(h.backup.kysely);
    h.clock.ms = start + 12 * HOUR_MS - 1000;
    await h.service.retry(ADMIN_ACTOR, null);
    expect((await h.tick(w2)).action).toBe('applied');
    h.clock.ms = start + 12 * HOUR_MS + 1000;
    await h.tick(w2);
    h.clock.advance(BACKUP.alertCheckMs);
    await h.tick(w2);
    expect(h.sender.sent.length).toBe(2);
    const rows = await h.main.kysely.selectFrom('backup_alerts').select(['interval_index', 'status']).orderBy('interval_index').execute();
    expect(rows).toEqual([
      { interval_index: 0, status: 'sent' },
      { interval_index: 1, status: 'sent' },
    ]);
  });

  it('waits while mail is not ready (no admin e-mail, mail off or not verified) and sends once it is, within the interval', async () => {
    h = await createHarness();
    h.sender.ready = false;
    const start = await stall();
    expect(h.sender.sent).toEqual([]);
    expect((await h.main.kysely.selectFrom('backup_alerts').select(['status', 'last_error']).execute())[0]).toEqual({ status: 'pending', last_error: 'mail-not-ready' });
    h.sender.ready = true;
    h.clock.ms = start + HOUR_MS;
    await h.tick();
    expect(h.sender.sent.length).toBe(1);
    // An interval that passed while mail was not ready is not sent late
    h.sender.ready = false;
    h.clock.ms = start + 6 * HOUR_MS + 1;
    await h.tick();
    h.sender.ready = true;
    h.clock.ms = start + 12 * HOUR_MS + 1;
    await h.tick();
    const rows = await h.main.kysely.selectFrom('backup_alerts').select(['interval_index', 'status']).orderBy('interval_index').execute();
    expect(rows).toEqual([
      { interval_index: 0, status: 'sent' },
      { interval_index: 1, status: 'expired' },
      { interval_index: 2, status: 'sent' },
    ]);
  });

  it('a rejected e-mail is retried within its interval, its error kept without the address', async () => {
    h = await createHarness();
    h.sender.fail = true;
    await stall();
    const row = await h.main.kysely.selectFrom('backup_alerts').select(['status', 'attempts', 'last_error']).executeTakeFirstOrThrow();
    expect(row.status).toBe('failed');
    expect(row.attempts).toBe(1);
    expect(row.last_error).toBe('550 rejected for ***');
    h.sender.fail = false;
    h.clock.advance(BACKUP.alertCheckMs);
    await h.tick();
    expect(h.sender.sent.length).toBe(1);
  });

  it('turning the backup off cancels what is pending and sends nothing more', async () => {
    h = await createHarness();
    h.sender.ready = false;
    const start = await stall();
    await h.service.disable(ADMIN_ACTOR, null);
    h.sender.ready = true;
    h.clock.ms = start + 7 * HOUR_MS;
    await h.tick();
    await h.tick();
    expect(h.sender.sent).toEqual([]);
    expect((await h.main.kysely.selectFrom('backup_alerts').select('status').execute()).map((r) => r.status)).toEqual(['cancelled']);
    expect((await h.service.status()).incident).toBeNull();
  });

  it('composes the e-mail in the language of the administrator, falling back to American English', () => {
    const inc = {
      id: 'i',
      kind: 'incompatible' as const,
      code: 'constraint',
      sqlstate: '23505',
      startedAt: '2026-11-09T12:00:00.000Z',
      lastAttemptAt: '2026-11-09T12:00:00.000Z',
      attempts: 1,
      checkpointSeq: 4,
      failedSeq: 5,
      table: 'users',
      record: 'id=3',
      operation: 'I',
      column: null,
      constraint: 'users_username_key_uq',
      lastSuccessAt: '2026-11-09T11:00:00.000Z',
      diagnosticId: 'abcdef012345',
      confirmed: true,
      resolvedAt: null,
      resolution: null,
    };
    const en = composeStallMail(inc, { locale: 'xx', pending: 2, intervalMs: 6 * HOUR_MS });
    expect(en.subject).toBe('Backup stuck: changes are not being copied');
    expect(en.text).toContain('Table users, insert');
    expect(en.text).toContain('Row id=3');
    expect(en.text).toContain('abcdef012345');
    expect(en.text).toContain('every 6 hours');
    const fr = composeStallMail(inc, { locale: 'fr_CA', pending: 1, intervalMs: HOUR_MS });
    expect(fr.text).toContain('courriel toutes les heures');
  });
});
