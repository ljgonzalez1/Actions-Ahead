import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/* Exercise the real UI controller, not a mocked controller. Only the environment is stubbed. */
const h = vi.hoisted(() => ({
  state: {} as Record<string, any>,
  patches: [] as Record<string, unknown>[],
  saved: [] as Array<{ device: unknown; uid: unknown }>,
  announced: [] as string[],
  revealed: [] as Array<[unknown, unknown]>,
  scheduled: [] as Array<() => void>,
}));
vi.mock('../src/app/api.ts', () => ({ ApiError: class extends Error {
  constructor(public status: number, public code: string, message: string, public extra: Record<string, unknown> = {}, public network = false) { super(message); }
} }));
vi.mock('../src/app/store.ts', () => ({
  getState: () => h.state,
  update: (patch: Record<string, unknown> | ((state: Record<string, any>) => Record<string, unknown>)) => {
    const p = typeof patch === 'function' ? patch(h.state) : patch;
    h.patches.push(p);
    Object.assign(h.state, p);
  },
}));
vi.mock('../src/app/prefs.ts', () => ({ saveDevice: (device: unknown, uid: unknown) => h.saved.push({ device, uid }) }));
vi.mock('../src/lib/announce.ts', () => ({ announce: (message: string) => h.announced.push(message) }));
vi.mock('../src/app/groups.ts', () => ({ revealStepGroups: (doc: unknown, uid: unknown) => h.revealed.push([doc, uid]) }));
vi.mock('../src/i18n/index.ts', () => ({ t: () => ({
  common: { unknownError: 'Unknown error' },
  errors: { unavailable: () => 'Server unavailable', 'plan-conflict': () => 'Plan conflict', 'state-conflict': () => 'State conflict' },
}) }));

import { ApiError } from '../src/app/api.ts';
import * as ui from '../src/app/ui.ts';

beforeEach(() => {
  h.state = {
    prefs: { tab: 'old' }, device: { tab: 'old', sidebarOpen: true, kanban: false, view: 'diagram' },
    section: null, sheetOpen: false, sheetFrom: null, selected: null, multiSelection: ['x'],
    tabs: [], lineTabs: {}, data: null, share: null, fitSeq: 1, busy: {},
    session: { uid: 'account-1' }, snack: null, editor: null, dialog: null, working: null,
  };
  h.patches.length = h.saved.length = h.announced.length = h.revealed.length = h.scheduled.length = 0;
  vi.stubGlobal('window', { setTimeout: (fn: () => void) => { h.scheduled.push(fn); return h.scheduled.length; } });
  vi.stubGlobal('performance', { now: () => 42 });
  vi.stubGlobal('clearTimeout', () => undefined);
});

afterEach(() => vi.unstubAllGlobals());

describe('UI state transitions and failure containment', () => {
  it('shows only the latest transient notice, and can dismiss it explicitly', () => {
    ui.showSnack('first');
    const first = h.state.snack.id;
    ui.showSnack('second', undefined, 'error');
    expect(h.announced).toEqual(['first', 'second']);
    expect(h.state.snack.message).toBe('second');
    const second = h.state.snack.id;
    expect(second).toBeGreaterThan(first);
    h.scheduled[h.scheduled.length - 2]!(); // a stale timeout must not erase a newer message
    expect(h.state.snack.message).toBe('second');
    h.scheduled[h.scheduled.length - 1]!();
    expect(h.state.snack).toBeNull();
    ui.showSnack('dismiss');
    ui.hideSnack();
    expect(h.state.snack).toBeNull();
  });

  it('distinguishes unknown, server and connectivity errors, including conflicts', () => {
    expect(ui.errorInfo(new Error('oops'))).toMatchObject({ code: 'unknown', message: 'oops' });
    expect(ui.errorText('bad')).toBe('Unknown error');
    const failure = new ApiError(503, 'unavailable', 'offline', { detail: 'details', params: {} }, true);
    expect(ui.errorInfo(failure)).toMatchObject({ code: 'unavailable', detail: 'details' });
    expect(ui.errorText(failure)).toBe('Server unavailable');
    ui.changeFailed(failure, 'Failed');
    expect(h.state.snack.tone).toBe('error');
    ui.changeFailed(new ApiError(409, 'plan-conflict', 'conflict'), 'Failed');
    expect(h.state.dialog).toEqual({ kind: 'conflict' });
    ui.changeFailed(new Error('other'), 'Failed');
    expect(h.state.dialog).toMatchObject({ kind: 'error', title: 'Failed', error: { message: 'other' } });
    ui.closeDialog();
    expect(h.state.dialog).toBeNull();
    ui.showError(new Error('explicit'), 'Alert');
    expect(h.state.dialog.title).toBe('Alert');
  });

  it('opens and closes navigation, preserving per-device state and isolating shares', () => {
    ui.setKanban(true);
    expect(h.state.device).toMatchObject({ view: 'board', kanban: true });
    ui.setView('calendar');
    ui.setSidebar(false);
    expect(h.saved).toHaveLength(3);
    expect(h.saved[2]?.uid).toBe('account-1');
    ui.setTab('new');
    expect(h.state.prefs.tab).toBe('new');
    expect(h.saved).toHaveLength(4);
    h.state.share = { id: 'public' };
    ui.setTab('public-tab');
    expect(h.saved).toHaveLength(4); // shared views never save to the account
    ui.toggleSection('next');
    expect(h.state.section).toBe('next');
    ui.toggleSection('next');
    expect(h.state.section).toBeNull();
    h.state.sheetOpen = true;
    ui.toggleSection('settings');
    expect(h.state.sheetOpen).toBe(false);
    ui.closeSection();
    expect(h.state.section).toBeNull();
  });

  it('keeps selection, focus, and list return behaviour deterministic', () => {
    ui.openNode('STEP', { from: 'notes', zoom: true });
    expect(h.state).toMatchObject({ selected: 'STEP', sheetOpen: true, sheetFrom: 'notes', section: null });
    expect(ui.sheetOpenedAt).toBe(42);
    expect(h.state.focus).toMatchObject({ id: 'STEP', zoom: true });
    ui.backToList();
    expect(h.state).toMatchObject({ sheetOpen: false, section: 'notes' });
    ui.openNode('STEP', { sheet: false });
    expect(h.state.sheetOpen).toBe(false);
    ui.closeSheet();
    ui.clearSelection();
    expect(h.state).toMatchObject({ selected: null, multiSelection: [] });
    ui.requestFit();
    expect(h.state.fitSeq).toBe(2);
    ui.openEditor({ kind: 'line', uid: 'line-1' } as never);
    expect(h.state.editor).toBeTruthy();
    ui.closeEditor();
    expect(h.state.editor).toBeNull();
  });

  it('reveals a nested step, switches to its visible tab, and centres the diagram', () => {
    const doc = { lines: [] };
    h.state.data = { document: doc, plan: {
      nodes: { STEP: { id: 'STEP', uid: 'uid-step', lane: 'lane-id' } },
      lanes: [{ id: 'lane-id', uid: 'lane-uid' }],
    } };
    h.state.lineTabs = { 'lane-uid': ['visible-tab'] };
    h.state.tabs = [{ uid: 'visible-tab' }];
    h.state.prefs.tab = 'hidden-tab';
    ui.openNode('STEP');
    ui.showOnDiagram('STEP');
    expect(h.revealed).toHaveLength(2);
    expect(h.state.prefs.tab).toBe('visible-tab');
    expect(h.state.device.view).toBe('diagram');
    expect(h.state.focus).toMatchObject({ id: 'STEP', zoom: true });
    h.state.sheetFrom = null;
    ui.backToList();
    expect(h.state.section).toBe('next');
    ui.rememberScroll('notes', 76);
    expect(ui.scrollOf('notes')).toBe(76);
    expect(ui.scrollOf('missing')).toBe(0);
  });

  it('updates busy flags independently and always releases a working veil', async () => {
    ui.setBusy('step-a', 'upload');
    ui.setBusy('step-b', 'check');
    expect(h.state.busy).toEqual({ 'step-a': 'upload', 'step-b': 'check' });
    ui.setBusy('step-a', null);
    expect(h.state.busy).toEqual({ 'step-b': 'check' });
    const result = await ui.working('saving', async () => {
      expect(h.state.working).toBe('saving');
      return 5;
    });
    expect(result).toBe(5);
    await expect(ui.working('failed save', async () => { throw Error('failed'); })).rejects.toThrow('failed');
    expect(h.state.working).toBeNull();
    ui.confirmAction({ title: 'Confirm', message: 'Delete', onConfirm: () => undefined } as never);
    expect(h.state.dialog.kind).toBe('confirm');
  });
});
