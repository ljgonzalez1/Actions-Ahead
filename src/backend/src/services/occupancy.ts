import { reserveFunds, type CompiledPlan, type NodeRecord } from '@plan/core';
import type { Transaction } from 'kysely';
import type { Database } from '../db/schema.ts';
import { nowIso } from '../db/util.ts';
import { AppError } from './errors.ts';

/**
 * Atomic rules that span several rows (AP2_BLOQUEO_EVAL, AP2_DINERO_MODELO, AP2_DB_ESCRITURAS).
 *
 *  · XOR groups: at most one active occupant. The engine already refuses a second «doing» member, and
 *    every write of an account runs under the lock of its plan row; the row of `xor_occupancy`
 *    (primary key account + group) is the database's own guarantee: two writes that race from two
 *    replicas cannot both hold the group, even through a path that skipped the engine. Entering
 *    «doing» acquires the group in the same transaction that changes the state; leaving it (done,
 *    paused, cancelled, failed, deleted) releases it.
 *  · Money: a reservation is checked against the free balance the OTHER reservations leave
 *    (reserveFunds), inside the same transaction, so the same money is never counted twice.
 */

export const exclusiveOccupied = (group: string, occupant: string) => new AppError(409, 'exclusive-occupied', 'Another step of the same exclusive group is in progress: finish or pause it first', { params: { group, occupant } });
export const moneyInsufficient = (freeMinor: number) => new AppError(409, 'money-insufficient', 'There is not enough free money for this reservation', { params: { free: freeMinor } });

export interface RecordChange {
  uid: string;
  /** Key of the step in the compiled plan */
  key: string;
  before: NodeRecord | undefined;
  after: NodeRecord;
}

const isDoing = (r: NodeRecord | undefined): boolean => r?.phase === 'doing' && !r.checked;

/** Acquires or releases the XOR groups the changes enter or leave (inside the write transaction) */
export async function updateXorOccupancy(trx: Transaction<Database>, userId: number, plan: CompiledPlan, changes: readonly RecordChange[], states: Readonly<Record<string, NodeRecord | undefined>>): Promise<void> {
  // Releases first: a write that moves the group from one member to another (pause A, start B) succeeds
  for (const ch of changes) {
    const group = plan.nodes[ch.key]?.exclusive;
    if (group && isDoing(ch.before) && !isDoing(ch.after)) await trx.deleteFrom('xor_occupancy').where('user_id', '=', userId).where('group_key', '=', group).where('occupant_uid', '=', ch.uid).execute();
  }
  for (const ch of changes) {
    const group = plan.nodes[ch.key]?.exclusive;
    if (!group || !isDoing(ch.after) || isDoing(ch.before)) continue;
    const ins = await trx
      .insertInto('xor_occupancy')
      .values({ user_id: userId, group_key: group, occupant_uid: ch.uid, since: nowIso() })
      .onConflict((oc) => oc.columns(['user_id', 'group_key']).doNothing())
      .executeTakeFirst();
    if (Number(ins.numInsertedOrUpdatedRows ?? 0n) > 0) continue;
    const row = await trx.selectFrom('xor_occupancy').select(['occupant_uid']).where('user_id', '=', userId).where('group_key', '=', group).forUpdate().executeTakeFirst();
    if (!row || row.occupant_uid === ch.uid) continue;
    // A stale row (its occupant is no longer doing, e.g. its progress was replaced by an upload) is taken over
    const occupant = changes.find((c) => c.uid === row.occupant_uid)?.after ?? states[row.occupant_uid];
    if (isDoing(occupant)) throw exclusiveOccupied(group, row.occupant_uid);
    await trx.updateTable('xor_occupancy').set({ occupant_uid: ch.uid, since: nowIso() }).where('user_id', '=', userId).where('group_key', '=', group).execute();
  }
}

/**
 * The occupancy rows agree with the progress (after an upload or a restore replaced it): members no
 * longer doing release their group; a doing member of a free group takes it (the earliest start
 * first, as the engine resolves it).
 */
export async function rebuildXorOccupancy(trx: Transaction<Database>, userId: number, plan: CompiledPlan | null, states: Readonly<Record<string, NodeRecord | undefined>>): Promise<void> {
  await trx.deleteFrom('xor_occupancy').where('user_id', '=', userId).execute();
  if (!plan?.exclusives) return;
  for (const [group, members] of Object.entries(plan.exclusives)) {
    const doing = members
      .map((k) => plan.nodes[k])
      .filter((n): n is NonNullable<typeof n> => !!n && isDoing(states[n.uid]))
      .sort((a, b) => String(states[a.uid]?.startedAt ?? '').localeCompare(String(states[b.uid]?.startedAt ?? '')));
    const first = doing[0];
    if (first) await trx.insertInto('xor_occupancy').values({ user_id: userId, group_key: group, occupant_uid: first.uid, since: states[first.uid]?.startedAt ?? nowIso() }).execute();
  }
}

/** A new or changed reservation in a money ledger fits in the free balance (AP2_DINERO_MODELO) */
export function checkMoneyReservations(before: NodeRecord | undefined, after: NodeRecord): void {
  const prev = new Map((before?.money ?? []).map((e) => [e.id, e]));
  const entries = after.money ?? [];
  const available = entries.filter((e) => e.kind === 'available').reduce((n, e) => n + Math.max(0, Math.trunc(e.amountMinor)), 0);
  const reservations = entries.filter((e) => e.kind === 'reserved').map((e) => ({ id: e.id, amountMinor: e.amountMinor }));
  for (const e of entries) {
    if (e.kind !== 'reserved') continue;
    const old = prev.get(e.id);
    if (old && old.kind === 'reserved' && old.amountMinor >= e.amountMinor) continue;
    const r = reserveFunds({ availableMinor: available }, reservations, { id: e.id, amountMinor: e.amountMinor });
    if (!r.ok) throw moneyInsufficient(r.freeMinor);
  }
}
