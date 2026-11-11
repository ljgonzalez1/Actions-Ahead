import { STORAGE_CATALOG } from '@plan/config';
import type { StorageObjectKind, StoragePurgeCandidate, StoragePurgePreview, StoragePurgeReason, StoragePurgeResult } from '@plan/core';
import { createHmac, randomBytes } from 'node:crypto';
import type { Db } from '../../db/connection.ts';
import { parseJson } from '../../db/util.ts';
import type { Actor, Audit } from '../audit.ts';
import { AppError } from '../errors.ts';
import type { StorageCatalog } from './catalog.ts';
import { ownerUidOfKey } from './keys.ts';

/**
 * Purge of stored objects nothing uses (AP2_S3_RECORTAR), from the administration:
 *
 *  1. preview (dry run): candidates are the catalog objects without references (review), the uploads
 *     that never got confirmed (pending for longer than pendingGraceMs) and the objects found only in
 *     the store under «users/» (older than strayGraceMs). Objects a restorable backup still needs are
 *     left out (retention providers). The candidates are saved as a run that expires.
 *  2. purge (confirmation, with the token of the preview): only those candidates, each re-checked in a
 *     transaction under its row lock (still without references, not retained) before its deletion is
 *     queued; then the deletions run (conditional where the store allows) and every result is logged.
 *     A candidate that got a reference meanwhile (an upload, an avatar change, a restoration) is
 *     skipped. Failed deletions stay pending and are retried safely (retryPending).
 */

/** Every object of the accounts lives under this prefix */
const USERS_PREFIX = 'users/';

const runIdOf = (): string => randomBytes(12).toString('hex');

export class StoragePurge {
  constructor(
    private readonly db: Db,
    private readonly catalog: StorageCatalog,
    private readonly audit: Audit,
    private readonly secret: string,
  ) {}

  private sign(runId: string): string {
    return createHmac('sha256', this.secret).update(`storage-purge|${runId}`).digest('base64url');
  }

  private iso(offsetMs = 0): string {
    return new Date(this.catalog.now() + offsetMs).toISOString();
  }

  async preview(admin: Actor): Promise<StoragePurgePreview> {
    const store = this.catalog.store.identity;
    const q = this.db.kysely;
    const pendingEdge = this.iso(-STORAGE_CATALOG.pendingGraceMs);
    const rows = await q
      .selectFrom('storage_objects as o')
      .leftJoin('users as u', 'u.id', 'o.user_id')
      .select(['o.id', 'o.object_key', 'o.kind', 'o.size', 'o.state', 'o.updated_at', 'u.username'])
      .where('o.store', '=', store)
      .where((eb) => eb.or([eb('o.state', '=', 'review'), eb.and([eb('o.state', '=', 'pending'), eb('o.updated_at', '<', pendingEdge)])]))
      .where((eb) => eb.not(eb.exists(eb.selectFrom('storage_refs as r').select('r.object_id').whereRef('r.object_id', '=', 'o.id'))))
      .orderBy('o.id')
      .limit(STORAGE_CATALOG.purgeBatchMax)
      .execute();
    const all: StoragePurgeCandidate[] = rows.map((r) => ({
      ref: `o${r.id}`,
      key: r.object_key,
      kind: r.kind as StorageObjectKind,
      sizeBytes: Number(r.size),
      owner: r.username ?? null,
      reason: (r.state === 'pending' ? 'incomplete' : 'unreferenced') satisfies StoragePurgeReason,
      since: r.updated_at,
    }));
    // Objects only in the store: listed (a store that cannot be listed now leaves them for later)
    let stored: Awaited<ReturnType<typeof this.catalog.store.list>> = [];
    try {
      stored = await this.catalog.store.list(USERS_PREFIX);
    } catch {
      stored = [];
    }
    if (stored.length) {
      const known = new Set<string>();
      const keys = stored.map((o) => o.key);
      for (let i = 0; i < keys.length; i += 1000) {
        const part = keys.slice(i, i + 1000);
        for (const r of await q.selectFrom('storage_objects').select('object_key').where('store', '=', store).where('object_key', 'in', part).execute()) known.add(r.object_key);
      }
      const strayEdge = this.catalog.now() - STORAGE_CATALOG.strayGraceMs;
      const owners = new Map((await q.selectFrom('users').select(['uid', 'username']).execute()).map((u) => [u.uid, u.username]));
      for (const o of stored) {
        if (known.has(o.key) || all.length >= STORAGE_CATALOG.purgeBatchMax) continue;
        if (!o.modified || Date.parse(o.modified) >= strayEdge) continue;
        const ownerUid = ownerUidOfKey(o.key);
        all.push({ ref: `k${o.key}`, key: o.key, kind: 'stray', sizeBytes: o.size, owner: ownerUid ? (owners.get(ownerUid) ?? null) : null, reason: 'stray', since: o.modified });
      }
    }
    const retained = await this.catalog.retainedKeys(all.map((c) => c.key));
    const candidates = all.filter((c) => !retained.has(c.key));
    const runId = runIdOf();
    const bytes = candidates.reduce((n, c) => n + c.sizeBytes, 0);
    const expiresAt = this.iso(STORAGE_CATALOG.purgePreviewTtlMs);
    await q
      .insertInto('storage_purge_runs')
      .values({ run_id: runId, admin: admin.username, status: 'preview', refs: JSON.stringify(candidates.map((c) => c.ref)), total: candidates.length, bytes, created_at: this.iso(), expires_at: expiresAt, finished_at: null })
      .execute();
    return {
      token: `${runId}.${this.sign(runId)}`,
      expiresAt,
      candidates: candidates.slice(0, STORAGE_CATALOG.purgeListMax),
      total: candidates.length,
      bytes,
      retained: all.length - candidates.length,
      truncated: candidates.length > STORAGE_CATALOG.purgeListMax,
    };
  }

  /** Applies a preview (only its candidates, each re-checked) */
  async purge(admin: Actor, token: unknown, ip: string): Promise<StoragePurgeResult> {
    const [runId, sig] = typeof token === 'string' ? token.split('.') : [];
    if (!runId || !sig || !/^[0-9a-f]{24}$/.test(runId) || sig !== this.sign(runId)) throw new AppError(400, 'purge-token', 'Preview the purge again');
    // Taking the run (preview → running) once: a second confirmation of the same preview does nothing again
    const taken = await this.db.kysely.updateTable('storage_purge_runs').set({ status: 'running' }).where('run_id', '=', runId).where('status', '=', 'preview').where('expires_at', '>', this.iso()).returning(['refs']).executeTakeFirst();
    if (!taken) throw new AppError(409, 'purge-token', 'This preview expired or was already applied: preview the purge again');
    const refs = parseJson<string[]>(taken.refs, []);
    const keys = await this.keysOf(refs);
    const retained = await this.catalog.retainedKeys([...keys.values()]);
    const queued: number[] = [];
    let skipped = 0;
    for (const ref of refs) {
      const r = ref.startsWith('o')
        ? await this.catalog.queueCandidate(Number(ref.slice(1)), runId, retained)
        : ref.startsWith('k') && !retained.has(ref.slice(1))
          ? await this.catalog.queueStray(ref.slice(1), runId)
          : { queued: null, detail: 'retained by a backup' };
      if (r.queued !== null) queued.push(r.queued);
      else skipped++;
    }
    const entries = await this.catalog.processDeletions({ ids: queued });
    await this.db.kysely.updateTable('storage_purge_runs').set({ status: 'done', finished_at: this.iso() }).where('run_id', '=', runId).execute();
    const deleted = entries.filter((e) => e.status === 'deleted').length;
    const failed = entries.filter((e) => e.status === 'failed' || e.status === 'pending').length;
    skipped += entries.filter((e) => e.status === 'skipped').length;
    await this.audit.log(admin, 'storage-purge', `run ${runId.slice(0, 8)}: ${deleted} deleted, ${skipped} skipped, ${failed} failed`, ip);
    return { runId, deleted, skipped, failed, entries };
  }

  /** The key behind each reference of a run */
  private async keysOf(refs: readonly string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const ids = refs.filter((r) => r.startsWith('o')).map((r) => Number(r.slice(1)));
    for (let i = 0; i < ids.length; i += 1000) {
      for (const r of await this.db.kysely
        .selectFrom('storage_objects')
        .select(['id', 'object_key'])
        .where('id', 'in', ids.slice(i, i + 1000))
        .execute())
        out.set(`o${r.id}`, r.object_key);
    }
    for (const r of refs) if (r.startsWith('k')) out.set(r, r.slice(1));
    return out;
  }

  /** Every pending or failed deletion again (each one re-checked as the first time) */
  async retryPending(admin: Actor, ip: string): Promise<StoragePurgeResult> {
    const runId = runIdOf();
    const entries = await this.catalog.processDeletions({ includeFailed: true });
    const deleted = entries.filter((e) => e.status === 'deleted').length;
    const skipped = entries.filter((e) => e.status === 'skipped').length;
    const failed = entries.length - deleted - skipped;
    await this.audit.log(admin, 'storage-retry', `${deleted} deleted, ${skipped} skipped, ${failed} failed`, ip);
    return { runId, deleted, skipped, failed, entries };
  }

  /** Old previews are removed */
  async pruneRuns(): Promise<void> {
    await this.db.kysely.deleteFrom('storage_purge_runs').where('created_at', '<', this.iso(-STORAGE_CATALOG.logKeepMs)).execute();
  }
}
