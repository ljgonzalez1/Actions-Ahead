import type { DraftInfo, DraftResponse, DraftSaveRequest } from '@plan/core';
import { describe, expect, it, vi } from 'vitest';
import { createDraftController, draftKey, type DraftDeps, type DraftFlow } from '../../src/app/drafts.ts';
import { ApiError } from '../../src/app/http.ts';

/**
 * REQ_DOC_DRAFTS (UI): debounced saving per account + flow (+ plan), pending/saved states, the
 * copy of this device, restoring on open, a late answer never replacing newer text, and a conflict
 * shown with both versions when both changed.
 */

class MemoryStorage {
  map = new Map<string, string>();
  getItem = (k: string) => this.map.get(k) ?? null;
  setItem = (k: string, v: string) => void this.map.set(k, v);
  removeItem = (k: string) => void this.map.delete(k);
}

/** A server keeping one draft per flow, with revisions; answers can be held to simulate a slow network */
function fakeServer(initial: DraftInfo | null = null) {
  let draft = initial;
  const saves: DraftSaveRequest[] = [];
  let hold: Array<() => void> | null = null;
  let fail: ApiError | null = null;
  const api: DraftDeps['api'] = {
    get: vi.fn(async (): Promise<DraftResponse> => {
      if (fail) throw fail;
      return { draft };
    }),
    save: vi.fn(async (flow: DraftFlow, body: DraftSaveRequest): Promise<DraftResponse> => {
      saves.push(body);
      if (hold) await new Promise<void>((r) => hold?.push(r));
      if (fail) throw fail;
      if (draft && body.baseRevision !== draft.revision) throw new ApiError(409, 'draft-conflict' as never, 'Another version', { params: { revision: draft.revision } });
      draft = { flow, planUid: null, text: body.text, revision: (draft?.revision ?? 0) + 1, updatedAt: '2026-11-09T10:00:00.000Z' };
      return { draft };
    }),
  };
  return {
    api,
    saves,
    get draft() {
      return draft;
    },
    setDraft: (d: DraftInfo | null) => void (draft = d),
    holdSaves: () => void (hold = []),
    release: () => {
      const h = hold ?? [];
      hold = null;
      for (const r of h) r();
    },
    failWith: (e: ApiError | null) => void (fail = e),
  };
}

function setup(server: ReturnType<typeof fakeServer>, storage = new MemoryStorage(), plan: string | null = null, flow: DraftFlow = 'create') {
  vi.useFakeTimers();
  const deps: DraftDeps = { api: server.api, storage, setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>), now: () => new Date('2026-11-09T10:00:00Z'), debounceMs: 1000, retryMs: 5000 };
  const c = createDraftController({ flow, account: 'acc1', plan, deps });
  return { c, storage, deps };
}

const tick = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
};

describe('REQ_DOC_DRAFTS · saving', () => {
  it('waits for a pause in the typing, then saves once (pending → saving → saved)', async () => {
    const server = fakeServer();
    const { c } = setup(server);
    await c.open();
    expect(c.getState().status).toBe('empty');
    c.edit('Organise the move');
    c.edit('Organise the move in March');
    expect(c.getState().status).toBe('pending');
    await tick(999);
    expect(server.saves).toHaveLength(0);
    await tick(1);
    expect(server.saves).toEqual([{ text: 'Organise the move in March', baseRevision: null }]);
    expect(c.getState()).toMatchObject({ status: 'saved', revision: 1 });
    vi.useRealTimers();
  });

  it('a late answer never replaces what was typed meanwhile: the newer text is sent next, on the new revision', async () => {
    const server = fakeServer();
    const { c } = setup(server);
    await c.open();
    server.holdSaves();
    c.edit('uno');
    await tick(1000);
    expect(c.getState().status).toBe('saving');
    c.edit('one two');
    server.release();
    await tick(0);
    expect(c.getState()).toMatchObject({ text: 'one two', status: 'pending', revision: 1 });
    await tick(1000);
    expect(server.saves.at(-1)).toEqual({ text: 'one two', baseRevision: 1 });
    expect(c.getState()).toMatchObject({ text: 'one two', status: 'saved', revision: 2 });
    vi.useRealTimers();
  });

  it('without connection the text stays on this device (local) and is sent when it comes back', async () => {
    const server = fakeServer();
    const { c, storage } = setup(server);
    await c.open();
    server.failWith(new ApiError(0, 'unavailable', 'offline', {}, true));
    c.edit('Pay the electricity');
    await tick(1000);
    expect(c.getState().status).toBe('local');
    expect(JSON.parse(storage.getItem(draftKey('acc1', 'create', null)) ?? '{}')).toMatchObject({ text: 'Pay the electricity', dirty: true });
    server.failWith(null);
    c.retryNow();
    await tick(0);
    expect(c.getState().status).toBe('saved');
    expect(server.draft?.text).toBe('Pay the electricity');
    vi.useRealTimers();
  });

  it('a refused text stays here with its error (no retry loop)', async () => {
    const server = fakeServer();
    const { c } = setup(server);
    await c.open();
    server.failWith(new ApiError(400, 'invalid-body', 'too long'));
    c.edit('x');
    await tick(1000);
    expect(c.getState()).toMatchObject({ status: 'error', text: 'x', error: { code: 'invalid-body' } });
    await tick(20_000);
    expect(server.saves).toHaveLength(1);
    vi.useRealTimers();
  });
});

describe('REQ_DOC_DRAFTS · restoring', () => {
  it('restores the server draft when opened again, even after closing the page', async () => {
    const server = fakeServer({ flow: 'create', planUid: null, text: 'My study plan', revision: 4, updatedAt: '2026-11-08T10:00:00Z' });
    const { c } = setup(server);
    await c.open();
    expect(c.getState()).toMatchObject({ text: 'My study plan', revision: 4, status: 'saved' });
    vi.useRealTimers();
  });

  it('shows the copy of this device at once and keeps it offline', async () => {
    const server = fakeServer();
    const storage = new MemoryStorage();
    storage.setItem(draftKey('acc1', 'create', null), JSON.stringify({ v: 1, text: 'local text', base: null, dirty: true, at: '' }));
    server.failWith(new ApiError(0, 'unavailable', 'offline', {}, true));
    const { c } = setup(server, storage);
    const opening = c.open();
    expect(c.getState().text).toBe('local text');
    await opening;
    expect(c.getState().status).toBe('local');
    vi.useRealTimers();
  });

  it('a local change on top of the server version is newer: it is sent', async () => {
    const server = fakeServer({ flow: 'create', planUid: null, text: 'base', revision: 2, updatedAt: '' });
    const storage = new MemoryStorage();
    storage.setItem(draftKey('acc1', 'create', null), JSON.stringify({ v: 1, text: 'base and more', base: 2, dirty: true, at: '' }));
    const { c } = setup(server, storage);
    await c.open();
    await tick(0);
    expect(server.saves).toEqual([{ text: 'base and more', baseRevision: 2 }]);
    expect(c.getState()).toMatchObject({ status: 'saved', revision: 3 });
    vi.useRealTimers();
  });

  it('when both changed (another device saved meanwhile) both versions are shown and the person chooses', async () => {
    const server = fakeServer({ flow: 'create', planUid: null, text: 'of the other device', revision: 5, updatedAt: '' });
    const storage = new MemoryStorage();
    storage.setItem(draftKey('acc1', 'create', null), JSON.stringify({ v: 1, text: 'of this device', base: 3, dirty: true, at: '' }));
    const { c } = setup(server, storage);
    await c.open();
    expect(c.getState()).toMatchObject({ status: 'conflict', conflict: { local: 'of this device', server: { text: 'of the other device' } } });
    await tick(10_000);
    expect(server.saves).toHaveLength(0);
    c.resolveConflict('local');
    await tick(0);
    expect(server.saves).toEqual([{ text: 'of this device', baseRevision: 5 }]);
    expect(c.getState().status).toBe('saved');
    vi.useRealTimers();
  });

  it('a save answered 409 shows the conflict; choosing the server version keeps it', async () => {
    const server = fakeServer({ flow: 'create', planUid: null, text: 'v1', revision: 1, updatedAt: '' });
    const { c } = setup(server);
    await c.open();
    server.setDraft({ flow: 'create', planUid: null, text: 'v2 de other', revision: 2, updatedAt: '' });
    c.edit('v1 editado');
    await tick(1000);
    expect(c.getState().status).toBe('conflict');
    c.resolveConflict('server');
    expect(c.getState()).toMatchObject({ text: 'v2 de other', revision: 2, status: 'saved' });
    vi.useRealTimers();
  });

  it('keeps drafts apart by account, flow and plan (an edit belongs to its plan)', () => {
    expect(draftKey('a', 'create', 'p1')).toBe(draftKey('a', 'create', 'p2'));
    expect(draftKey('a', 'update', 'p1')).not.toBe(draftKey('a', 'update', 'p2'));
    expect(draftKey('a', 'update', 'p1')).not.toBe(draftKey('b', 'update', 'p1'));
    expect(draftKey('a', 'create', null)).not.toBe(draftKey('a', 'update', null));
  });

  it('text typed while the saved draft is still being read wins (it is the newest)', async () => {
    const server = fakeServer({ flow: 'create', planUid: null, text: 'guardado', revision: 1, updatedAt: '' });
    const { c } = setup(server);
    const opening = c.open();
    c.edit('written now');
    await opening;
    await tick(1000);
    expect(server.saves).toEqual([{ text: 'written now', baseRevision: 1 }]);
    expect(c.getState().text).toBe('written now');
    vi.useRealTimers();
  });
  it('an edit’s draft says which plan it was written for; a plan replaced meanwhile keeps the text here, unsent to the new plan', async () => {
    const server = fakeServer();
    const { c } = setup(server, new MemoryStorage(), 'plan-A', 'update');
    await c.open();
    c.edit('Add the visa');
    await tick(1000);
    expect(server.saves).toEqual([{ text: 'Add the visa', baseRevision: null, planUid: 'plan-A' }]);
    // The plan was replaced on another device: the server refuses to file this text under the new one
    server.failWith(new ApiError(409, 'draft-plan-changed' as never, 'The plan was replaced'));
    c.edit('Add the visa and the insurance');
    await tick(1000);
    expect(c.getState()).toMatchObject({ status: 'error', text: 'Add the visa and the insurance' });
    expect(c.getState().error?.code).toBe('draft-plan-changed');
    // No retry loop: nothing more is sent until the person types again
    const sent = server.saves.length;
    await tick(10_000);
    expect(server.saves.length).toBe(sent);
    vi.useRealTimers();
  });
});

/**
 * A server with one draft per account, like the real one: a save is filed under the account of the
 * session (the one signed in now) and refused when the text says it belongs to another account.
 */
function accountServer(session: () => string | null) {
  const drafts = new Map<string, DraftInfo>();
  const sent: Array<{ session: string | null; body: DraftSaveRequest }> = [];
  const api: DraftDeps['api'] = {
    get: vi.fn(async (): Promise<DraftResponse> => ({ draft: drafts.get(session() ?? '') ?? null })),
    save: vi.fn(async (flow: DraftFlow, body: DraftSaveRequest): Promise<DraftResponse> => {
      const who = session() ?? '';
      sent.push({ session: who, body });
      if (typeof body.accountUid === 'string' && body.accountUid !== who) throw new ApiError(409, 'draft-account-changed' as never, 'Another account');
      const prev = drafts.get(who);
      const draft: DraftInfo = { flow, planUid: null, text: body.text, revision: (prev?.revision ?? 0) + 1, updatedAt: '2026-11-09T10:00:00.000Z' };
      drafts.set(who, draft);
      return { draft };
    }),
  };
  return { api, sent, drafts };
}

describe('REQ_DOC_DRAFTS · a draft belongs to the account that wrote it', () => {
  function twoAccounts() {
    vi.useFakeTimers();
    let signedIn: string | null = 'acc-A';
    const server = accountServer(() => signedIn);
    const storage = new MemoryStorage();
    const deps: DraftDeps = { api: server.api, storage, setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>), now: () => new Date('2026-11-09T10:00:00Z'), debounceMs: 1000, retryMs: 5000, signedIn: () => signedIn };
    return { server, storage, deps, signIn: (who: string | null) => void (signedIn = who), of: (account: string) => createDraftController({ flow: 'create', account, plan: null, deps }) };
  }

  it('a text pending when another account signs in is never saved for it, and is sent later for its own account', async () => {
    const t = twoAccounts();
    const a = t.of('acc-A');
    await a.open();
    a.edit('The private request of A');
    // The device adopts the session of B before the pause in the typing ends; the dialog unmounts
    t.signIn('acc-B');
    await a.flush();
    a.dispose();
    await tick(10_000);
    expect(t.server.sent).toEqual([]);
    expect(t.server.drafts.get('acc-B')).toBeUndefined();
    // Kept on this device under A only
    expect(JSON.parse(t.storage.getItem(draftKey('acc-A', 'create', null)) ?? 'null')).toMatchObject({ text: 'The private request of A', dirty: true });
    expect(t.storage.getItem(draftKey('acc-B', 'create', null))).toBeNull();
    // B opens its own assistant: nothing of A
    const b = t.of('acc-B');
    await b.open();
    expect(b.getState().text).toBe('');
    b.dispose();
    // A signs in again here: its text is recovered and sent for A
    t.signIn('acc-A');
    const again = t.of('acc-A');
    await again.open();
    expect(again.getState().text).toBe('The private request of A');
    await tick(0);
    expect(t.server.sent).toEqual([{ session: 'acc-A', body: { text: 'The private request of A', baseRevision: null, accountUid: 'acc-A' } }]);
    expect(t.server.drafts.get('acc-A')?.text).toBe('The private request of A');
    expect(t.server.drafts.get('acc-B')).toBeUndefined();
    again.dispose();
    vi.useRealTimers();
  });

  it('a retry when the connection comes back does not send it under another account', async () => {
    const t = twoAccounts();
    const a = t.of('acc-A');
    await a.open();
    a.edit('Text of A');
    t.signIn('acc-B');
    a.retryNow();
    await tick(10_000);
    expect(t.server.sent).toEqual([]);
    expect(a.getState()).toMatchObject({ status: 'local', text: 'Text of A' });
    a.dispose();
    vi.useRealTimers();
  });

  it('the server refusing a text of another account keeps it here (no retry loop, nothing discarded)', async () => {
    const t = twoAccounts();
    const a = t.of('acc-A');
    await a.open();
    a.edit('Text of A');
    // The page still believes A is signed in, but the server's session is already B's
    const realSignedIn = t.deps.signedIn;
    t.deps.signedIn = () => 'acc-A';
    t.signIn('acc-B');
    await tick(1000);
    expect(t.server.sent).toHaveLength(1);
    expect(t.server.drafts.get('acc-B')).toBeUndefined();
    expect(a.getState()).toMatchObject({ status: 'local', text: 'Text of A' });
    await tick(20_000);
    expect(t.server.sent).toHaveLength(1);
    expect(JSON.parse(t.storage.getItem(draftKey('acc-A', 'create', null)) ?? 'null')).toMatchObject({ text: 'Text of A', dirty: true });
    t.deps.signedIn = realSignedIn;
    a.dispose();
    vi.useRealTimers();
  });

  it('the saved draft read while another account signed in is not taken as this one', async () => {
    const t = twoAccounts();
    // B has a draft on the server
    t.server.drafts.set('acc-B', { flow: 'create', planUid: null, text: 'Text of B', revision: 3, updatedAt: '2026-11-09T09:00:00.000Z' });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const read = t.server.api.get;
    t.server.api.get = vi.fn(async (flow: DraftFlow) => {
      await gate;
      return read(flow);
    });
    const a = t.of('acc-A');
    const opening = a.open();
    t.signIn('acc-B');
    release();
    await opening;
    expect(a.getState().text).toBe('');
    expect(a.getState().text).not.toContain('Text of B');
    a.dispose();
    vi.useRealTimers();
  });
});
