import { ASSISTANT_FLOW } from '@plan/config';
import type { DraftInfo, DraftResponse, DraftSaveRequest } from '@plan/core';
import type { ErrorInfo } from './types.ts';
import { errorInfo } from './ui.ts';

/**
 * Drafts of the request for an assistant (REQ_DOC_DRAFTS): what the person writes is kept per
 * account and flow (and per plan for an edit), in PostgreSQL through the API and, until the server
 * confirms it, on this device. Saving waits for a pause in the typing (debounce), never depends on
 * generating the Word, and a late answer never replaces newer text. Opening again restores the
 * draft: the copy of this device first (it shows at once, also offline), then the server's. When
 * both changed since they last agreed, the person sees both and chooses (nothing is overwritten
 * silently). The suggestion shown in the empty box is never part of the draft.
 *
 * A draft belongs to the account that wrote it: it is sent only while that account is the one signed
 * in (and the server checks it again, 409 «draft-account-changed»). After the device changed accounts,
 * a text that waited to be sent stays on this device under its own account, never under the new one.
 */

export type DraftFlow = DraftInfo['flow'];

/**
 * loading: reading the saved draft · empty: nothing written · pending: written, not sent yet ·
 * saving · saved: the server has this text · local: kept on this device only (no connection; it is
 * sent when the connection comes back) · conflict: the server has another version · error: the
 * server refused it (the text stays here)
 */
export type DraftStatus = 'loading' | 'empty' | 'pending' | 'saving' | 'saved' | 'local' | 'conflict' | 'error';

export interface DraftState {
  text: string;
  status: DraftStatus;
  /** The server revision this text is based on (null: none yet) */
  revision: number | null;
  savedAt: string | null;
  /** Both versions, when they differ (the person chooses one) */
  conflict: { server: DraftInfo; local: string } | null;
  error: ErrorInfo | null;
}

/** The copy kept on this device (localStorage), until the server confirms it */
interface LocalCopy {
  v: 1;
  text: string;
  base: number | null;
  dirty: boolean;
  at: string;
}

export interface DraftDeps {
  api: { get(flow: DraftFlow): Promise<DraftResponse>; save(flow: DraftFlow, body: DraftSaveRequest): Promise<DraftResponse> };
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(id: unknown): void;
  now(): Date;
  debounceMs?: number;
  retryMs?: number;
  /**
   * The account signed in now (uid). Given, the server is asked and written only while it is the
   * account the draft belongs to; otherwise the text stays on this device («local»).
   */
  signedIn?: () => string | null;
}

/** Key of the copy of this device: the account, the flow and (for an edit) the plan */
export const draftKey = (account: string, flow: DraftFlow, plan: string | null): string => `ap:draft:v1:${account}:${flow}:${flow === 'update' ? (plan ?? '-') : '-'}`;

function readLocal(storage: DraftDeps['storage'], key: string): LocalCopy | null {
  if (!storage) return null;
  try {
    const v = JSON.parse(storage.getItem(key) ?? 'null') as Partial<LocalCopy> | null;
    if (!v || v.v !== 1 || typeof v.text !== 'string' || typeof v.dirty !== 'boolean') return null;
    return { v: 1, text: v.text, base: typeof v.base === 'number' ? v.base : null, dirty: v.dirty, at: typeof v.at === 'string' ? v.at : '' };
  } catch {
    return null;
  }
}

function writeLocal(storage: DraftDeps['storage'], key: string, copy: Omit<LocalCopy, 'v'>): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify({ v: 1, ...copy }));
  } catch {
    /* full or blocked storage: the draft still goes to the server */
  }
}

/** The server refused the text because it belongs to another account than the one signed in */
const ACCOUNT_CHANGED = 'draft-account-changed';

const isNetwork = (info: ErrorInfo, e: unknown): boolean => info.code === 'unavailable' || info.code === 'ack-timeout' || info.code === 'maintenance' || (e instanceof Error && 'network' in e && (e as { network?: boolean }).network === true);

export function createDraftController(opts: { flow: DraftFlow; account: string; plan: string | null; deps: DraftDeps }) {
  const { flow, deps } = opts;
  const key = draftKey(opts.account, flow, opts.plan);
  const debounceMs = deps.debounceMs ?? ASSISTANT_FLOW.draftSaveDebounceMs;
  const retryMs = deps.retryMs ?? ASSISTANT_FLOW.draftRetryMs;
  let state: DraftState = { text: '', status: 'loading', revision: null, savedAt: null, conflict: null, error: null };
  const listeners = new Set<() => void>();
  let timer: unknown = null;
  let inFlight: Promise<void> | null = null;
  let disposed = false;
  /** Text typed before the saved draft was read (it wins: it is the newest) */
  let typedWhileLoading = false;
  /** The account the draft belongs to is the one signed in (always, when the caller does not say) */
  const ownAccount = (): boolean => !deps.signedIn || (opts.account !== '' && deps.signedIn() === opts.account);
  /** Kept on this device for its own account (another one is signed in): nothing is sent */
  const keepForOwner = () => {
    stopTimer();
    set({ status: 'local', error: null });
    keepLocal(true);
  };

  const set = (patch: Partial<DraftState>) => {
    state = { ...state, ...patch };
    for (const l of listeners) l();
  };
  const stopTimer = () => {
    if (timer !== null) deps.clearTimer(timer);
    timer = null;
  };
  const schedule = (ms: number) => {
    stopTimer();
    if (disposed) return;
    timer = deps.setTimer(() => {
      timer = null;
      void save();
    }, ms);
  };
  const keepLocal = (dirty: boolean) => writeLocal(deps.storage, key, { text: state.text, base: state.revision, dirty, at: deps.now().toISOString() });

  async function save(): Promise<void> {
    if (disposed || state.status === 'conflict' || state.status === 'loading') return;
    if (!ownAccount()) return keepForOwner();
    if (inFlight) {
      // A save is on its way: another one follows when it ends (with the newest text)
      await inFlight;
      if (state.status === 'pending') return save();
      return;
    }
    const sent = state.text;
    set({ status: 'saving', error: null });
    inFlight = (async () => {
      try {
        // An edit's draft says which plan it was written for (the server never files it under another one)
        const r = await deps.api.save(flow, { text: sent, baseRevision: state.revision, ...(flow === 'update' && opts.plan ? { planUid: opts.plan } : {}), ...(deps.signedIn ? { accountUid: opts.account } : {}) });
        const d = r.draft;
        const revision = d?.revision ?? state.revision;
        if (state.text === sent) {
          set({ status: 'saved', revision, savedAt: d?.updatedAt ?? deps.now().toISOString() });
          keepLocal(false);
        } else {
          // Typed while it was being saved: the newer text is sent next, on the new revision
          set({ status: 'pending', revision, savedAt: d?.updatedAt ?? state.savedAt });
          keepLocal(true);
          schedule(debounceMs);
        }
      } catch (e) {
        const info = errorInfo(e);
        if ((info.code as string) === 'draft-conflict') {
          await loadConflict();
          return;
        }
        if ((info.code as string) === ACCOUNT_CHANGED) {
          keepForOwner();
          return;
        }
        if (isNetwork(info, e)) {
          // Kept on this device; sent again later (and as soon as the connection comes back)
          set({ status: 'local', error: null });
          keepLocal(true);
          schedule(retryMs);
          return;
        }
        set({ status: 'error', error: info });
        keepLocal(true);
      }
    })();
    try {
      await inFlight;
    } finally {
      inFlight = null;
    }
  }

  async function loadConflict(): Promise<void> {
    try {
      if (!ownAccount()) return keepForOwner();
      const r = await deps.api.get(flow);
      // Another account signed in meanwhile: its answer is not this draft's
      if (!ownAccount()) return keepForOwner();
      const server = r.draft;
      if (!server || server.text === state.text) {
        set({ status: 'pending', revision: server?.revision ?? null, conflict: null });
        schedule(0);
        return;
      }
      set({ status: 'conflict', conflict: { server, local: state.text } });
      keepLocal(true);
    } catch {
      set({ status: 'local' });
      keepLocal(true);
      schedule(retryMs);
    }
  }

  return {
    getState: (): DraftState => state,
    subscribe(l: () => void): () => void {
      listeners.add(l);
      return () => listeners.delete(l);
    },

    /** Restores the draft: this device's copy at once, then the server's (a conflict when both changed) */
    async open(): Promise<void> {
      const local = readLocal(deps.storage, key);
      if (local) set({ text: local.text, revision: local.base, status: local.dirty ? 'pending' : 'saved' });
      if (!ownAccount()) {
        // Another account is signed in: only this device's copy, never the server's (it would be the other account's)
        set({ status: local?.text ? 'local' : 'empty' });
        return;
      }
      let server: DraftInfo | null;
      try {
        server = (await deps.api.get(flow)).draft;
        // The account changed while it was read: that answer belongs to the other account
        if (!ownAccount()) {
          if (!disposed) set({ status: local?.text || typedWhileLoading ? 'local' : 'empty' });
          return;
        }
      } catch {
        if (disposed) return;
        // Offline: the copy of this device (if any) is the draft; it is sent when the connection is back
        if (typedWhileLoading || local?.dirty) {
          set({ status: 'local' });
          schedule(retryMs);
        } else set({ status: local?.text ? 'local' : 'empty' });
        return;
      }
      if (disposed) return;
      if (typedWhileLoading) {
        // The person is already writing: that text is the newest; it is saved on the server's revision unless the server changed too
        if (server && local && server.revision !== local.base && server.text !== state.text) set({ status: 'conflict', conflict: { server, local: state.text } });
        else {
          set({ revision: server?.revision ?? null, status: 'pending' });
          schedule(debounceMs);
        }
        return;
      }
      if (!server) {
        // The server has none: this device's copy (if any) is sent again, so nothing written is lost
        if (local?.text) {
          set({ status: 'pending', revision: null });
          schedule(0);
        } else set({ text: '', status: 'empty', revision: null });
        return;
      }
      if (!local || !local.dirty || server.text === local.text) {
        set({ text: server.text, revision: server.revision, savedAt: server.updatedAt, status: server.text ? 'saved' : 'empty', conflict: null });
        keepLocal(false);
        return;
      }
      if (local.base === server.revision) {
        // Written here on top of the server's version: this one is newer
        set({ revision: server.revision, status: 'pending' });
        schedule(0);
        return;
      }
      set({ status: 'conflict', conflict: { server, local: local.text } });
    },

    /** What the person types (never the suggestion) */
    edit(text: string): void {
      if (disposed || text === state.text) return;
      if (state.status === 'loading') typedWhileLoading = true;
      const waiting = state.status === 'loading' || state.status === 'conflict';
      set({ text, status: waiting ? state.status : 'pending', error: null });
      keepLocal(true);
      if (!waiting) schedule(debounceMs);
    },

    /** Sends what is pending now (closing the dialog, downloading the Word) */
    async flush(): Promise<void> {
      if (state.status === 'pending' || state.status === 'local' || state.status === 'error') {
        stopTimer();
        await save();
      } else if (inFlight) await inFlight;
    },

    /** The person chose one of the two versions */
    resolveConflict(choice: 'server' | 'local'): void {
      const c = state.conflict;
      if (!c) return;
      if (choice === 'server') {
        set({ text: c.server.text, revision: c.server.revision, savedAt: c.server.updatedAt, status: 'saved', conflict: null });
        keepLocal(false);
      } else {
        set({ revision: c.server.revision, status: 'pending', conflict: null });
        keepLocal(true);
        schedule(0);
      }
    },

    /** The connection came back: what was kept here is sent */
    retryNow(): void {
      if (state.status === 'local' || state.status === 'error') schedule(0);
    },

    dispose(): void {
      disposed = true;
      stopTimer();
      listeners.clear();
    },
  };
}

export type DraftController = ReturnType<typeof createDraftController>;
