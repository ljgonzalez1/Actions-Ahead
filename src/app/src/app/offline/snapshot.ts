import { OFFLINE_SYNC } from '@plan/config';
import type { NoteInfo, PlanResponse, PublicConfig, SessionUser } from '@plan/core';
import { BUILD_ID } from '../../config.ts';
import { confirmedPlan, onConfirmedChange } from '../plan.ts';
import { getState, update } from '../store.ts';
import { scopeKey, vault, VaultError, type AccountPointer, type Installation, type QueueEntry, type SnapshotRecord } from './vault.ts';

/**
 * The copy of the plan kept on this device for working offline (AP2_OFFLINE_ABRIR, the request
 * «Mantener el plan completo visible sin conexión»): after every confirmed change (a load, an edit,
 * progress, tabs, files…) the whole confirmed state the account reads — document, progress, lines,
 * tabs, files (their references), notes, the session and the settings needed to draw the diagram,
 * the board and the calendar — is written to IndexedDB, grouped (one write every
 * OFFLINE_SYNC.snapshotDebounceMs at most) and in one transaction: the previous copy stays until the
 * new one is written. A full device is reported once (the previous copy is kept) with a way out.
 *
 * The pointer (meta «pointer») says which account used this installation last, so the start can
 * open its copy without the network; signing out marks it, so the copy is not opened again.
 */

const POINTER = 'pointer';
/** localStorage marker: this profile had a copy (tells a first visit from a copy the browser evicted) */
const HAD_COPY = 'ap:offline:had-copy';

interface PersistContext {
  installation: Installation;
  session: SessionUser;
  config: PublicConfig | null;
  epoch: string | null;
}

let ctx: PersistContext | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let writing: Promise<void> | null = null;
let again = false;
let unsubscribe: (() => void) | null = null;
let notes: NoteInfo[] | null = null;
/** Reported once per page: the device is full */
let quotaReported = false;
let onQuota: (() => void) | null = null;

export const setQuotaHandler = (h: (() => void) | null): void => {
  onQuota = h;
};

/** The snapshot of the confirmed state now (null without a plan) */
export function buildSnapshot(): SnapshotRecord | null {
  const c = confirmedPlan();
  const s = getState();
  if (!ctx || !c || s.share) return null;
  const planUid = c.response.document.plan.uid;
  const plan: PlanResponse = { ...c.response, seq: s.head?.seq ?? c.response.seq, seqHash: s.head?.hash ?? c.response.seqHash };
  return {
    key: scopeKey(ctx.session.uid, planUid),
    format: OFFLINE_SYNC.snapshotFormat,
    installationId: ctx.installation.id,
    accountUid: ctx.session.uid,
    planUid,
    savedAt: new Date().toISOString(),
    // The last moment the server confirmed this state (a load or a synchronization check)
    confirmedAt: s.offline.copyAt ?? new Date().toISOString(),
    epoch: ctx.epoch,
    build: BUILD_ID,
    session: getState().session ?? ctx.session,
    config: getState().config ?? ctx.config,
    plan,
    notes,
  };
}

async function writeNow(): Promise<void> {
  // Only what came from the server is written (restoring the copy itself never rewrites it)
  if (getState().offline.source !== 'server') return;
  const rec = buildSnapshot();
  if (!rec) return;
  const v = await vault();
  try {
    await v.writeSnapshot(rec);
    await v.setMeta(POINTER, { accountUid: rec.accountUid, username: rec.session.username, planUid: rec.planUid, at: rec.savedAt, signedOut: false } satisfies AccountPointer);
    try {
      localStorage.setItem(HAD_COPY, rec.accountUid);
    } catch {
      /* the marker is a hint only */
    }
    if (getState().offline.storage === 'quota') update((s) => ({ offline: { ...s.offline, storage: v.kind === 'memory' ? 'memory' : 'ok' } }));
    markDom('offlineCopy', rec.savedAt);
  } catch (e) {
    // The previous copy stays (the write was one transaction)
    if (e instanceof VaultError && e.kind === 'quota') {
      update((s) => ({ offline: { ...s.offline, storage: 'quota' } }));
      if (!quotaReported) {
        quotaReported = true;
        onQuota?.();
      }
    } else console.warn('[plan] The offline copy was not saved', e);
  }
}

/**
 * Marks on <html> for the browser tests (docs/v0.8.1/contracts/offline.md, «Playwright»): when the copy
 * was last written, where the plan on the screen comes from, how many changes wait. No data of the
 * plan is ever put there.
 */
export function markDom(key: 'offlineCopy' | 'offlineSource' | 'offlinePending', value: string): void {
  try {
    if (typeof document !== 'undefined' && document.documentElement?.dataset) document.documentElement.dataset[key] = value;
  } catch {
    /* no document */
  }
}

/** Writes the copy soon (grouped) */
export function saveSnapshotSoon(): void {
  if (!ctx) return;
  if (timer !== null) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void flushSnapshot();
  }, OFFLINE_SYNC.snapshotDebounceMs);
}

/** Writes the copy now (leaving the page, after a replayed change) */
export async function flushSnapshot(): Promise<void> {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  if (writing) {
    again = true;
    return writing;
  }
  writing = (async () => {
    try {
      do {
        again = false;
        await writeNow();
      } while (again);
    } finally {
      writing = null;
    }
  })();
  return writing;
}

/** From now on, every confirmed change of this account's plan is kept on the device */
export function startPersisting(next: PersistContext): void {
  ctx = next;
  unsubscribe?.();
  unsubscribe = onConfirmedChange(() => saveSnapshotSoon());
  if (typeof window !== 'undefined' && !listening) {
    listening = true;
    // Leaving or hiding the page: the last confirmed state is written at once
    window.addEventListener('pagehide', () => void flushSnapshot());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void flushSnapshot();
    });
  }
}
let listening = false;

export function setPersistEpoch(epoch: string): void {
  if (ctx) ctx = { ...ctx, epoch };
}

export function stopPersisting(): void {
  unsubscribe?.();
  unsubscribe = null;
  if (timer !== null) clearTimeout(timer);
  timer = null;
  ctx = null;
  notes = null;
}

/** The notes of the account, kept with the copy (read-only offline) */
export function keepNotes(list: NoteInfo[]): void {
  notes = list;
  saveSnapshotSoon();
}

/** The notes kept with the copy (offline, the notes section shows them) */
export const cachedNotes = (): NoteInfo[] | null => notes;

/** The notes of a restored copy */
export function restoreNotes(list: NoteInfo[] | null): void {
  notes = list;
}

/* ───────────── The start: what this device has ───────────── */

export type LocalStart =
  | { kind: 'copy'; record: SnapshotRecord; pointer: AccountPointer; pending: QueueEntry[] }
  /** Nothing kept (a first visit, or the last account signed out) */
  | { kind: 'none' }
  /** This profile had a copy and the browser deleted it (storage pressure) */
  | { kind: 'evicted' }
  /** A copy that cannot be used (broken, or of another installation) */
  | { kind: 'corrupt' }
  /** Written by a newer version of the app (kept; this version does not read it) */
  | { kind: 'incompatible' }
  /** No storage at all */
  | { kind: 'unavailable' };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whether a stored copy can be used by this version for this installation */
export function checkSnapshot(rec: unknown, installation: Installation, pointer: AccountPointer): 'ok' | 'corrupt' | 'incompatible' | 'foreign' {
  if (!isRecord(rec)) return 'corrupt';
  const r = rec as unknown as SnapshotRecord;
  if (typeof r.format !== 'number') return 'corrupt';
  if (r.format > OFFLINE_SYNC.snapshotFormat) return 'incompatible';
  if (r.format < OFFLINE_SYNC.snapshotFormat) return 'corrupt';
  if (r.installationId !== installation.id) return 'foreign';
  if (r.accountUid !== pointer.accountUid || r.planUid !== pointer.planUid) return 'foreign';
  if (!isRecord(r.session) || r.session.uid !== r.accountUid || r.session.role !== 'user') return 'corrupt';
  const p = r.plan as unknown;
  if (!isRecord(p) || !isRecord(p['document']) || !isRecord((p['document'] as Record<string, unknown>)['plan'])) return 'corrupt';
  const doc = p['document'] as { plan: { uid?: unknown }; lines?: unknown };
  if (doc.plan.uid !== r.planUid || !Array.isArray(doc.lines)) return 'corrupt';
  if (typeof p['rev'] !== 'number' || !isRecord(p['nodes']) || !isRecord(p['lines']) || !Array.isArray(p['tabs']) || !isRecord(p['lineTabs']) || !Array.isArray(p['attachments'])) return 'corrupt';
  return 'ok';
}

/** Reads what this device has for the last account (no network involved) */
export async function readLocalStart(installation: Installation): Promise<LocalStart> {
  let v;
  try {
    v = await vault();
  } catch {
    return { kind: 'unavailable' };
  }
  if (v.kind === 'memory') return { kind: 'unavailable' };
  let hadCopy: string | null = null;
  try {
    hadCopy = localStorage.getItem(HAD_COPY);
  } catch {
    hadCopy = null;
  }
  const pointer = await v.getMeta<AccountPointer>(POINTER).catch(() => null);
  if (!pointer || !pointer.planUid) return hadCopy ? { kind: 'evicted' } : { kind: 'none' };
  if (pointer.signedOut) return { kind: 'none' };
  let rec: SnapshotRecord | null;
  try {
    rec = await v.readSnapshot(scopeKey(pointer.accountUid, pointer.planUid));
  } catch {
    return { kind: 'corrupt' };
  }
  if (!rec) return { kind: 'evicted' };
  const verdict = checkSnapshot(rec, installation, pointer);
  if (verdict === 'incompatible') return { kind: 'incompatible' };
  if (verdict !== 'ok') return { kind: 'corrupt' };
  const pending = await v.listQueue(rec.key).catch(() => []);
  return { kind: 'copy', record: rec, pointer, pending };
}

/** Signing out: the copy of the account is not opened again (its pending changes stay private) */
export async function markSignedOut(accountUid: string): Promise<void> {
  const v = await vault();
  const p = await v.getMeta<AccountPointer>(POINTER).catch(() => null);
  if (p && p.accountUid === accountUid) await v.setMeta(POINTER, { ...p, signedOut: true }).catch(() => undefined);
  try {
    localStorage.removeItem(HAD_COPY);
  } catch {
    /* hint only */
  }
}

/** Tests: start again */
export function resetSnapshotForTests(): void {
  stopPersisting();
  quotaReported = false;
  writing = null;
  again = false;
}
