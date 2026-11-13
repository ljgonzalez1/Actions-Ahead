import type { AssistantDraft, SessionUser } from '@plan/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/app/api.ts';
import { clearAssistantDrafts, persistAssistantDraft, readAssistantDraft, reconcileAssistantDraft, useSyncedAssistantDraft, type AssistantDraftScope } from '../src/app/assistantDrafts.ts';
import { invalidateAuthRequests } from '../src/app/http.ts';
import { initialState, update } from '../src/app/store.ts';

const scope: AssistantDraftScope = { accountUid: 'a'.repeat(64), planUid: 'p'.repeat(64), mode: 'update' };
const user: SessionUser = {
  id: 1, uid: scope.accountUid, role: 'user', locale: 'en_GB', username: 'alice',
  profile: { firstNames: null, lastNames: null, birthDate: null, phone: null, email: null },
  profileIncomplete: true, apiAccess: false, prefs: {},
};
const meta = { planUid: scope.planUid, rev: 1, hash: 'd', updatedAt: '', backup: null };
const head = { seq: 1, hash: 'h' };
const anchor = { planUid: scope.planUid, device: 'device', epoch: 1, at: 100, token: 'signed' };
const draft: AssistantDraft = { revision: null, request: 'Keep this request', structure: 'Keep this structure' };
const storage = new Map<string, string>();
function deferred<T>() {
  let finish!: (value: T) => void;
  const promise = new Promise<T>((resolve) => { finish = resolve; });
  return { promise, finish };
}

beforeEach(() => {
  storage.clear();
  vi.stubGlobal('localStorage', {
    get length() { return storage.size; },
    key: (index: number) => [...storage.keys()][index] ?? null,
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal('navigator', {});
  update({ ...initialState(), session: user, meta, head, offlineAnchor: anchor, conn: 'live' });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  invalidateAuthRequests();
  update(initialState());
});

describe('assistant drafts across sessions', () => {
  it('keeps create and update scopes separate and only retains pending work on expiry', () => {
    const create = { ...scope, mode: 'create' as const };
    expect(useSyncedAssistantDraft(create, draft)).toBe(true);
    expect(persistAssistantDraft(scope, { ...draft, request: 'Update the plan' })).toBe(true);
    clearAssistantDrafts(user.uid, false);
    expect(readAssistantDraft(create)).toBeNull();
    expect(readAssistantDraft(scope)).toMatchObject({ request: 'Update the plan', pending: true, offline: { anchor, ...head } });
    update({ session: { ...user, uid: 'b'.repeat(64) } });
    expect(readAssistantDraft(scope)).toBeNull();
    expect(persistAssistantDraft(scope, draft)).toBe(false);
    update({ session: user, meta: { ...meta, planUid: 'q'.repeat(64) } });
    expect(readAssistantDraft(scope)).toBeNull();
    update({ meta });
    clearAssistantDrafts(user.uid, true);
    expect(readAssistantDraft(scope)).toBeNull();
  });

  it('drops a sync waiting in the local scheduler after a new login to the same account', async () => {
    const request = vi.spyOn(api, 'assistantDraft').mockResolvedValue(draft);
    const pending = reconcileAssistantDraft(scope);
    invalidateAuthRequests();
    expect(await pending).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('does not apply a remote response that arrived after session replacement', async () => {
    const remote = deferred<AssistantDraft>();
    const sent = deferred<void>();
    vi.spyOn(api, 'assistantDraft').mockImplementation(() => { sent.finish(undefined); return remote.promise; });
    const pending = reconcileAssistantDraft(scope);
    await sent.promise;
    invalidateAuthRequests();
    remote.finish(draft);
    expect(await pending).toBeNull();
    expect(readAssistantDraft(scope)).toBeNull();
  });

  it('keeps text typed during a save, with the confirmed revision and original anchor', async () => {
    const remote = deferred<AssistantDraft>();
    const sent = deferred<void>();
    const save = vi.spyOn(api, 'saveAssistantDraft').mockImplementation(() => { sent.finish(undefined); return remote.promise; });
    expect(persistAssistantDraft(scope, draft)).toBe(true);
    const pending = reconcileAssistantDraft(scope);
    await sent.promise;
    const latest = { ...draft, request: 'Text entered while the request was in flight' };
    expect(persistAssistantDraft(scope, latest)).toBe(true);
    remote.finish({ ...draft, revision: 'confirmed' });
    expect(await pending).toMatchObject({ draft: { ...latest, revision: 'confirmed' }, pending: true });
    expect(readAssistantDraft(scope)).toMatchObject({ ...latest, revision: 'confirmed', offline: { anchor, ...head } });
    expect(save).toHaveBeenCalledWith({ mode: scope.mode, planUid: scope.planUid, ...draft, offline: { anchor, ...head } });
  });
});
