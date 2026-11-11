import { SYNC } from '@plan/config';
import type { Change, ChangeBody, Head, SyncResponse } from '@plan/core';
import { sql, type Transaction } from 'kysely';
import type { Db } from '../db/connection.ts';
import type { Database } from '../db/schema.ts';
import { nowIso, parseJson, sha256, type Q } from '../db/util.ts';

/**
 * Change log of every account: each change (made from any tab, device or app) gets the next
 * number and a hash chained to the previous one. Clients keep the head they know (number and
 * hash) and ask what changed since then; a head that does not match the log (pruned, or from
 * another database) means «reload everything».
 */

export const chain = (prev: string, seq: number, kind: string, payload: string): string => sha256(`${prev}|${seq}|${kind}|${payload}`);

export async function headOf(q: Q, userId: number): Promise<Head> {
  const r = await q.selectFrom('plans').select(['seq', 'seq_hash']).where('user_id', '=', userId).executeTakeFirst();
  return { seq: Number(r?.seq ?? 0), hash: r?.seq_hash ?? '' };
}

/** The content revision of the plan (AP2_SYNC_CONTENIDO): monotonic, raised by every change of the document */
async function revOf(q: Q, userId: number): Promise<number> {
  const r = await q.selectFrom('plans').select(['rev']).where('user_id', '=', userId).executeTakeFirst();
  return Number(r?.rev ?? 0);
}

/** Appends a change inside the transaction that holds the account lock */
export async function appendChange(trx: Transaction<Database>, userId: number, body: ChangeBody, touched: readonly string[] = []): Promise<Head> {
  const head = await headOf(trx, userId);
  const seq = head.seq + 1;
  const payload = JSON.stringify(body);
  const hash = chain(head.hash, seq, body.kind, payload);
  await trx.insertInto('changes').values({ user_id: userId, seq, hash, kind: body.kind, payload, touched: JSON.stringify([...new Set(touched)]), created_at: nowIso() }).execute();
  await trx.updateTable('plans').set({ seq, seq_hash: hash }).where('user_id', '=', userId).execute();
  return { seq, hash };
}

/** What changed after the head a client knows */
export async function changesSince(db: Db, userId: number, seq: number, hash: string): Promise<SyncResponse> {
  // The head carries the content revision: a client that sees a gap (reset) asks for the snapshot
  const head = { ...(await headOf(db.kysely, userId)), rev: await revOf(db.kysely, userId) };
  if (seq === head.seq && hash === head.hash) return { ...head, reset: false, changes: [] };
  if (seq > head.seq || seq < 0) return { ...head, reset: true };
  if (seq > 0) {
    const known = await db.kysely.selectFrom('changes').select('hash').where('user_id', '=', userId).where('seq', '=', seq).executeTakeFirst();
    if (!known || known.hash !== hash) return { ...head, reset: true };
  } else if (hash !== '') return { ...head, reset: true };
  const rows = await db.kysely
    .selectFrom('changes')
    .select(['seq', 'payload'])
    .where('user_id', '=', userId)
    .where('seq', '>', seq)
    .orderBy('seq')
    .limit(SYNC.maxPerAnswer + 1)
    .execute();
  if (rows.length > SYNC.maxPerAnswer || !rows.length || Number(rows[0]?.seq) !== seq + 1) return { ...head, reset: true };
  const changes: Change[] = rows.map((r) => ({ ...parseJson<ChangeBody>(r.payload, { kind: 'plan', rev: 0, ops: null, reason: 'edit' }), seq: Number(r.seq) }) as Change);
  return { ...head, reset: false, changes };
}

/** Uids touched by the plan changes after a revision (null when one replaced the whole plan) */
export async function touchedSince(trx: Transaction<Database>, userId: number, rev: number): Promise<Set<string> | null> {
  const rows = await trx.selectFrom('changes').select(['payload', 'touched']).where('user_id', '=', userId).where('kind', '=', 'plan').orderBy('seq', 'desc').limit(SYNC.keepPerUser).execute();
  const out = new Set<string>();
  let reached = false;
  for (const r of rows) {
    const body = parseJson<{ rev?: number; ops?: unknown }>(r.payload, {});
    if ((body.rev ?? 0) <= rev) {
      reached = true;
      break;
    }
    if (!body.ops) return null;
    for (const u of parseJson<string[]>(r.touched, [])) out.add(u);
  }
  return reached || rev === 0 ? out : null;
}

/** Keeps the last changes of every account (and none older than SYNC.keepMs) */
export async function pruneChanges(db: Db): Promise<number> {
  const cutoff = new Date(Date.now() - SYNC.keepMs).toISOString();
  const old = await db.kysely.deleteFrom('changes').where('created_at', '<', cutoff).executeTakeFirst();
  // Per account: everything below (head - keepPerUser)
  const r = await sql`delete from changes where seq <= (select p.seq from plans p where p.user_id = changes.user_id) - ${SYNC.keepPerUser}`.execute(db.kysely);
  return Number(old.numDeletedRows ?? 0n) + Number(r.numAffectedRows ?? 0n);
}
