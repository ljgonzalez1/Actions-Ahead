import type { DraftInfo, DraftResponse, DraftSaveRequest } from '@plan/core';
import { describe, expect, it, vi } from 'vitest';
import { createDraftController, draftKey, type DraftDeps, type DraftFlow } from '../../src/app/drafts.ts';
import { ApiError } from '../../src/app/http.ts';

/**
 * AP2_DOC_BORRADORES (UI): debounced saving per account + flow (+ plan), pending/saved states, the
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

describe('AP2_DOC_BORRADORES · saving', () => {
  it('waits for a pause in the typing, then saves once (pending → saving → saved)', async () => {
    const server = fakeServer();
    const { c } = setup(server);
    await c.open();
    expect(c.getState().status).toBe('empty');
    c.edit('Organizar la mudanza');
    c.edit('Organizar la mudanza en marzo');
    expect(c.getState().status).toBe('pending');
    await tick(999);
    expect(server.saves).toHaveLength(0);
    await tick(1);
    expect(server.saves).toEqual([{ text: 'Organizar la mudanza en marzo', baseRevision: null }]);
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
    c.edit('uno dos');
    server.release();
    await tick(0);
    expect(c.getState()).toMatchObject({ text: 'uno dos', status: 'pending', revision: 1 });
    await tick(1000);
    expect(server.saves.at(-1)).toEqual({ text: 'uno dos', baseRevision: 1 });
    expect(c.getState()).toMatchObject({ text: 'uno dos', status: 'saved', revision: 2 });
    vi.useRealTimers();
  });

  it('without connection the text stays on this device (local) and is sent when it comes back', async () => {
    const server = fakeServer();
    const { c, storage } = setup(server);
    await c.open();
    server.failWith(new ApiError(0, 'unavailable', 'offline', {}, true));
    c.edit('Pagar la luz');
    await tick(1000);
    expect(c.getState().status).toBe('local');
    expect(JSON.parse(storage.getItem(draftKey('acc1', 'create', null)) ?? '{}')).toMatchObject({ text: 'Pagar la luz', dirty: true });
    server.failWith(null);
    c.retryNow();
    await tick(0);
    expect(c.getState().status).toBe('saved');
    expect(server.draft?.text).toBe('Pagar la luz');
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

describe('AP2_DOC_BORRADORES · restoring', () => {
  it('restores the server draft when opened again, even after closing the page', async () => {
    const server = fakeServer({ flow: 'create', planUid: null, text: 'Mi plan de estudio', revision: 4, updatedAt: '2026-11-08T10:00:00Z' });
    const { c } = setup(server);
    await c.open();
    expect(c.getState()).toMatchObject({ text: 'Mi plan de estudio', revision: 4, status: 'saved' });
    vi.useRealTimers();
  });

  it('shows the copy of this device at once and keeps it offline', async () => {
    const server = fakeServer();
    const storage = new MemoryStorage();
    storage.setItem(draftKey('acc1', 'create', null), JSON.stringify({ v: 1, text: 'texto local', base: null, dirty: true, at: '' }));
    server.failWith(new ApiError(0, 'unavailable', 'offline', {}, true));
    const { c } = setup(server, storage);
    const opening = c.open();
    expect(c.getState().text).toBe('texto local');
    await opening;
    expect(c.getState().status).toBe('local');
    vi.useRealTimers();
  });

  it('a local change on top of the server version is newer: it is sent', async () => {
    const server = fakeServer({ flow: 'create', planUid: null, text: 'base', revision: 2, updatedAt: '' });
    const storage = new MemoryStorage();
    storage.setItem(draftKey('acc1', 'create', null), JSON.stringify({ v: 1, text: 'base y más', base: 2, dirty: true, at: '' }));
    const { c } = setup(server, storage);
    await c.open();
    await tick(0);
    expect(server.saves).toEqual([{ text: 'base y más', baseRevision: 2 }]);
    expect(c.getState()).toMatchObject({ status: 'saved', revision: 3 });
    vi.useRealTimers();
  });

  it('when both changed (another device saved meanwhile) both versions are shown and the person chooses', async () => {
    const server = fakeServer({ flow: 'create', planUid: null, text: 'del otro equipo', revision: 5, updatedAt: '' });
    const storage = new MemoryStorage();
    storage.setItem(draftKey('acc1', 'create', null), JSON.stringify({ v: 1, text: 'de este equipo', base: 3, dirty: true, at: '' }));
    const { c } = setup(server, storage);
    await c.open();
    expect(c.getState()).toMatchObject({ status: 'conflict', conflict: { local: 'de este equipo', server: { text: 'del otro equipo' } } });
    await tick(10_000);
    expect(server.saves).toHaveLength(0);
    c.resolveConflict('local');
    await tick(0);
    expect(server.saves).toEqual([{ text: 'de este equipo', baseRevision: 5 }]);
    expect(c.getState().status).toBe('saved');
    vi.useRealTimers();
  });

  it('a save answered 409 shows the conflict; choosing the server version keeps it', async () => {
    const server = fakeServer({ flow: 'create', planUid: null, text: 'v1', revision: 1, updatedAt: '' });
    const { c } = setup(server);
    await c.open();
    server.setDraft({ flow: 'create', planUid: null, text: 'v2 de otro', revision: 2, updatedAt: '' });
    c.edit('v1 editado');
    await tick(1000);
    expect(c.getState().status).toBe('conflict');
    c.resolveConflict('server');
    expect(c.getState()).toMatchObject({ text: 'v2 de otro', revision: 2, status: 'saved' });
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
    c.edit('escrito ahora');
    await opening;
    await tick(1000);
    expect(server.saves).toEqual([{ text: 'escrito ahora', baseRevision: 1 }]);
    expect(c.getState().text).toBe('escrito ahora');
    vi.useRealTimers();
  });
  it('an edit’s draft says which plan it was written for; a plan replaced meanwhile keeps the text here, unsent to the new plan', async () => {
    const server = fakeServer();
    const { c } = setup(server, new MemoryStorage(), 'plan-A', 'update');
    await c.open();
    c.edit('Agregar la visa');
    await tick(1000);
    expect(server.saves).toEqual([{ text: 'Agregar la visa', baseRevision: null, planUid: 'plan-A' }]);
    // The plan was replaced on another device: the server refuses to file this text under the new one
    server.failWith(new ApiError(409, 'draft-plan-changed' as never, 'The plan was replaced'));
    c.edit('Agregar la visa y el seguro');
    await tick(1000);
    expect(c.getState()).toMatchObject({ status: 'error', text: 'Agregar la visa y el seguro' });
    expect(c.getState().error?.code).toBe('draft-plan-changed');
    // No retry loop: nothing more is sent until the person types again
    const sent = server.saves.length;
    await tick(10_000);
    expect(server.saves.length).toBe(sent);
    vi.useRealTimers();
  });
});
