import type { AssistantDraft, OfflineWrite } from '@plan/core';
import { api, ApiError } from './api.ts';
import { authRequestGeneration } from './http.ts';
import { getState } from './store.ts';

const PREFIX = 'ap:assistant-draft:8:';
const EMPTY: AssistantDraft = { revision: null, request: '', structure: '' };
const writes = new Map<string, Promise<DraftSync>>();

export interface AssistantDraftScope {
  accountUid: string;
  mode: 'create' | 'update';
  planUid: string;
}

interface LocalDraft extends AssistantDraft {
  nonce: string;
  pending: boolean;
  offline: OfflineWrite | null;
}

type DraftSync = { draft: AssistantDraft; review?: AssistantDraft; pending: boolean } | null;

function keyOf(scope: AssistantDraftScope): string {
  return `${PREFIX}${scope.accountUid}:${scope.mode === 'create' ? 'create' : scope.planUid}`;
}

function read(key: string): LocalDraft | null {
  try {
    const raw = localStorage.getItem(key);
    const value = raw ? JSON.parse(raw) as Partial<LocalDraft> | null : null;
    if (value && typeof value.request === 'string' && typeof value.structure === 'string' && typeof value.nonce === 'string' && typeof value.pending === 'boolean' && (typeof value.revision === 'string' || value.revision === null)) return value as LocalDraft;
  } catch {
    // Local storage can be unavailable or evicted.
  }
  return null;
}

function active(scope: AssistantDraftScope): boolean {
  const state = getState();
  return state.session?.uid === scope.accountUid && state.meta?.planUid === scope.planUid;
}

export function readAssistantDraft(scope: AssistantDraftScope): LocalDraft | null {
  return active(scope) ? read(keyOf(scope)) : null;
}

function write(key: string, value: LocalDraft): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function persistAssistantDraft(scope: AssistantDraftScope, draft: AssistantDraft): boolean {
  if (!active(scope)) return false;
  const { offlineAnchor, head } = getState();
  const key = keyOf(scope);
  const before = read(key);
  const offline = before?.pending ? before.offline : offlineAnchor && head ? { anchor: offlineAnchor, ...head } : null;
  return write(key, { ...draft, pending: true, nonce: crypto.randomUUID(), offline });
}

export function useSyncedAssistantDraft(scope: AssistantDraftScope, draft: AssistantDraft): boolean {
  return active(scope) && write(keyOf(scope), { ...draft, nonce: '', pending: false, offline: null });
}

/** Automatic saves always carry the original server anchor. Only a separate user choice clears it. */
export function reconcileAssistantDraft(scope: AssistantDraftScope, override?: { revision: string | null }): Promise<DraftSync> {
  const key = keyOf(scope);
  const generation = authRequestGeneration();
  const stillActive = () => generation === authRequestGeneration() && active(scope);
  const work = async (): Promise<DraftSync> => {
    if (!stillActive() || getState().conn !== 'live') return null;
    const local = read(key);
    if (!local?.pending) {
      const remote = await api.assistantDraft(scope.mode, scope.planUid);
      if (!stillActive() || read(key)?.pending) return null;
      useSyncedAssistantDraft(scope, remote);
      return { draft: remote, pending: false };
    }

    let saved: AssistantDraft | undefined;
    if (override || local.offline) {
      try {
        saved = await api.saveAssistantDraft({ mode: scope.mode, planUid: scope.planUid, request: local.request, structure: local.structure, revision: override ? override.revision : local.revision, ...(override ? {} : { offline: local.offline ?? undefined }) });
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 409) throw error;
      }
    }
    if (!saved) {
      if (!stillActive()) return null;
      const remote = await api.assistantDraft(scope.mode, scope.planUid);
      if (!stillActive()) return null;
      if (local.request !== remote.request || local.structure !== remote.structure) return { draft: local, review: remote, pending: true };
      saved = remote;
    }
    if (!stillActive()) return null;
    const latest = read(key);
    if (!latest?.pending) return null;
    if (latest.nonce !== local.nonce) {
      if (latest.revision !== local.revision) return null;
      const rebased = { ...latest, revision: saved.revision };
      write(key, rebased);
      return { draft: rebased, pending: true };
    }
    useSyncedAssistantDraft(scope, saved);
    return { draft: saved, pending: false };
  };

  const run = () => typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request(key, work) : work();
  const task = (writes.get(key) ?? Promise.resolve(null)).catch(() => null).then(run);
  writes.set(key, task);
  return task.finally(() => { if (writes.get(key) === task) writes.delete(key); });
}

export function syncAssistantDrafts(): void {
  const { session, meta } = getState();
  if (session?.role !== 'user' || !meta) return;
  for (const mode of ['create', 'update'] as const) {
    const scope = { accountUid: session.uid, planUid: meta.planUid, mode };
    if (readAssistantDraft(scope)?.pending) void reconcileAssistantDraft(scope).catch(() => undefined);
  }
}

export function clearAssistantDrafts(accountUid: string, pendingToo: boolean): void {
  try {
    const prefix = `${PREFIX}${accountUid}:`;
    for (let index = localStorage.length - 1; index >= 0; index--) {
      const key = localStorage.key(index);
      if (key?.startsWith(prefix) && (pendingToo || !read(key)?.pending)) localStorage.removeItem(key);
    }
  } catch {
    // The session authorization has already been removed.
  }
}

export const emptyAssistantDraft = (): AssistantDraft => ({ ...EMPTY });
