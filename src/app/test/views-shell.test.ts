import { applyOps, evaluatePlan, type CompiledPlan, type SessionUser } from '@plan/core';
import { checkDevicePref, sanitizeDevicePrefs } from '@plan/core/offline';
import { loadPlanText } from '@plan/core/file';
import { localeSync } from '@plan/i18n/all';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { setDevicePrefsBackend } from '../src/app/devicePrefsAdapter.ts';
import { FreshLoginWatcher } from '../src/views/shell/freshLogin.ts';
import { FORMAT_VERSION } from '@plan/config';

/**
 * REQ_TABS_START (a new sign-in vs a reload or an offline start), REQ_BOARD_MOBILE_MEMORY (the filter
 * and the line of the board, and the column of the Kanban, per plan tab and device, with their fallbacks),
 * the views (the Kanban and the board by line are two views), the owner's hotkey of the
 * automatic Kanban (in the registry: listed, rebindable, no conflict), the Steps panel without the events blocked
 * for more than three days (and back when they can be done), REQ_BLOCKING_UI (what blocks a step, told
 * apart), and the shared category helpers.
 */

vi.mock('../src/i18n/index.ts', () => ({ t: () => localeSync('en_US').m }));

let board: typeof import('../src/views/board/BoardView.tsx');
let kanbanCmd: typeof import('../src/views/board/commands.ts');
let shortcuts: typeof import('../src/app/shortcuts.ts');
let commands: typeof import('../src/app/commands.ts');
let steps: typeof import('../src/views/panel/stepsFilter.ts');
let cats: typeof import('../src/lib/categories.ts');
let store: typeof import('../src/app/store.ts');
let searchState: typeof import('../src/views/search/searchState.ts');

beforeAll(async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  g['window'] ??= globalThis;
  g['matchMedia'] ??= () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
  g['document'] ??= { documentElement: {}, cookie: '', addEventListener: () => undefined, visibilityState: 'visible' };
  const data = new Map<string, string>();
  setDevicePrefsBackend({ read: (k) => data.get(k) ?? null, write: (k, v) => void data.set(k, v), remove: (k) => void data.delete(k) });
  board = await import('../src/views/board/BoardView.tsx');
  kanbanCmd = await import('../src/views/board/commands.ts');
  shortcuts = await import('../src/app/shortcuts.ts');
  commands = await import('../src/app/commands.ts');
  steps = await import('../src/views/panel/stepsFilter.ts');
  cats = await import('../src/lib/categories.ts');
  store = await import('../src/app/store.ts');
  searchState = await import('../src/views/search/searchState.ts');
});

const user = (uid: string): SessionUser => ({ uid, role: 'user', username: uid }) as unknown as SessionUser;

describe('tab chooser after a NEW sign-in (REQ_TABS_START)', () => {
  it('a reload with a valid session, or opening the cached copy offline, restores the last view: no chooser', () => {
    const w = new FreshLoginWatcher();
    w.observe(undefined);
    w.observe(user('a'));
    expect(w.waiting).toBe(false);
  });

  it('a sign-in (the sign-in screen was shown first) opens the chooser once', () => {
    const w = new FreshLoginWatcher();
    w.observe(undefined);
    w.observe(null);
    w.observe(user('a'));
    expect(w.waiting).toBe(true);
    // The same session object refreshed (a new token, prefs): not another sign-in
    w.done();
    w.observe({ ...user('a') });
    expect(w.waiting).toBe(false);
  });

  it('an expired session then a sign-in, or signing out and in with another account: the chooser again', () => {
    const w = new FreshLoginWatcher();
    w.observe(user('a'));
    expect(w.waiting).toBe(false);
    w.observe(null);
    expect(w.waiting).toBe(false);
    w.observe(user('b'));
    expect(w.waiting).toBe(true);
    w.done();
    w.observe(null);
    w.observe(user('a'));
    expect(w.waiting).toBe(true);
  });

  it('signing out while the chooser waits cancels it; the administrator never gets it', () => {
    const w = new FreshLoginWatcher();
    w.observe(null);
    w.observe(user('a'));
    w.observe(null);
    expect(w.waiting).toBe(false);
    w.observe({ ...user('admin'), role: 'admin' } as unknown as SessionUser);
    expect(w.waiting).toBe(false);
  });
});

describe('board memory per plan tab and device (REQ_BOARD_MOBILE_MEMORY)', () => {
  const L1 = 'a'.repeat(64);
  const L2 = 'b'.repeat(64);
  it('the board starts on «to do» and the first line; a stored choice comes back; what disappeared falls back to a valid one', () => {
    expect(board.resolveBoardMemory(undefined, [L1, L2])).toEqual({ filter: 'todo', lane: L1 });
    expect(board.resolveBoardMemory({ filter: 'done', lane: L2 }, [L1, L2])).toEqual({ filter: 'done', lane: L2 });
    // A line removed from the tab (or deleted), an unknown filter: the first valid choice
    expect(board.resolveBoardMemory({ filter: 'weird', lane: 'c'.repeat(64) }, [L1, L2])).toEqual({ filter: 'todo', lane: L1 });
    expect(board.resolveBoardMemory({ lane: L1 }, [])).toEqual({ filter: 'todo', lane: null });
  });

  it('the Kanban and the board by line are two views, in the order of the side bar', () => {
    expect(checkDevicePref('view', 'kanban')).toBe('kanban');
    expect(checkDevicePref('view', 'board')).toBe('board');
    expect(checkDevicePref('view', 'lines')).toBeUndefined();
    expect(sanitizeDevicePrefs({ view: 'kanban' }).view).toBe('kanban');
  });

  it('the device record keeps the board (filter, line) and the Kanban (phone column) per tab apart; bad values are dropped, never sent', () => {
    const tab = 't'.repeat(64);
    expect(checkDevicePref('board', { main: { filter: 'todo' }, [tab]: { filter: 'all', lane: L1 } })).toEqual({ main: { filter: 'todo' }, [tab]: { filter: 'all', lane: L1 } });
    expect(checkDevicePref('kanban', { main: { column: 'doing' }, [tab]: { column: 'done' } })).toEqual({ main: { column: 'doing' }, [tab]: { column: 'done' } });
    // The inner tab of the board is gone: an old key is dropped, never kept
    expect(checkDevicePref('board', { main: { inner: 'lines', filter: 'done' } })).toEqual({ main: { filter: 'done' } });
    expect(checkDevicePref('board', { main: { filter: '<script>', lane: 'x y' } })).toEqual({});
    expect(checkDevicePref('kanban', { main: { column: 'x y' } })).toEqual({});
    // The calendar: Complete / Summary real and the hidden categories of this device
    expect(checkDevicePref('calendar', { summary: 'real', hide: ['done', 'done', 'nope', 7], cursor: '2027-01-05', mode: 'week' })).toEqual({ summary: 'real', hide: ['done'], cursor: '2027-01-05', mode: 'week' });
    expect(sanitizeDevicePrefs({ calendar: { summary: 'everything' } }).calendar).toEqual({});
  });
});

describe('the hotkey of the automatic Kanban (owner: «Add the matching hotkey»)', () => {
  it('is a command of the registry: listed in the key map group «views», Alt+2 (its place in the side bar) and the numpad twin, rebindable, no conflict with the defaults', () => {
    commands.registerDefaultCommands();
    const off = kanbanCmd.registerKanbanCommand();
    try {
      const cmd = shortcuts.commandById(kanbanCmd.KANBAN_COMMAND_ID)!;
      expect(cmd.group).toBe('views');
      expect(cmd.keys).toEqual(['Alt+Digit2', 'Alt+Numpad2']);
      expect(cmd.rebindable).not.toBe(false);
      expect(shortcuts.listCommands().some((c) => c.id === kanbanCmd.KANBAN_COMMAND_ID)).toBe(true);
      expect(shortcuts.bindingConflicts().filter((c) => c.a === kanbanCmd.KANBAN_COMMAND_ID || c.b === kanbanCmd.KANBAN_COMMAND_ID)).toEqual([]);
      // Rebinding it (Settings → Shortcuts) works as for any other command
      const chord = shortcuts.parseChord('Alt+KeyK')!;
      expect(shortcuts.bindingProblems(kanbanCmd.KANBAN_COMMAND_ID, chord)).toEqual([]);
      expect(shortcuts.setBinding(kanbanCmd.KANBAN_COMMAND_ID, chord)).toEqual({ ok: true });
      expect(shortcuts.bindingsOf(kanbanCmd.KANBAN_COMMAND_ID).map(shortcuts.chordText)).toEqual(['Alt+KeyK']);
      shortcuts.setBinding(kanbanCmd.KANBAN_COMMAND_ID, null);
      expect(shortcuts.bindingsOf(kanbanCmd.KANBAN_COMMAND_ID).map(shortcuts.chordText)).toEqual(['Alt+Digit2', 'Alt+Numpad2']);
      // The other views follow the side bar: diagram 1, board by line 3, calendar 4
      expect(shortcuts.commandById('view.diagram')?.keys).toEqual(['Alt+Digit1', 'Alt+Numpad1']);
      expect(shortcuts.commandById('view.board')?.keys).toEqual(['Alt+Digit3', 'Alt+Numpad3']);
      expect(shortcuts.commandById('view.calendar')?.keys).toEqual(['Alt+Digit4', 'Alt+Numpad4']);
    } finally {
      off();
    }
  });

  it('opens the Kanban view on the Doing column, then focuses the first card in progress', () => {
    const calls: string[] = [];
    const later: Array<() => void> = [];
    store.update({ prefs: { ...store.getState().prefs, tab: 't'.repeat(64) } });
    kanbanCmd.openKanbanDoing({
      setView: (v) => calls.push(`view:${v}`),
      closeSection: () => calls.push('close-section'),
      remember: (tab) => calls.push(`remember:${tab === 't'.repeat(64) ? 'tab' : 'main'}`),
      focusDoing: () => calls.push('focus'),
      later: (fn) => void later.push(fn),
    });
    expect(calls).toEqual(['close-section', 'remember:tab', 'view:kanban']);
    later.forEach((fn) => fn());
    expect(calls.at(-1)).toBe('focus');
  });

  it('the search has its command too (Ctrl+Shift+F) and a visible button: one open box at a time', () => {
    const off = searchState.registerSearchCommand();
    try {
      expect(shortcuts.commandById(searchState.SEARCH_COMMAND_ID)?.keys).toEqual(['Mod+Shift+KeyF']);
      expect(shortcuts.reservedKind(shortcuts.parseChord('Mod+Shift+KeyF')!)).toBeNull();
      searchState.openSearch();
      searchState.openSearch();
      expect(searchState.isSearchOpen()).toBe(true);
      searchState.closeSearch();
      expect(searchState.isSearchOpen()).toBe(false);
    } finally {
      off();
    }
  });
});

const NOW = new Date('2026-11-10T12:00:00');
const STEPS = `format: ${FORMAT_VERSION}
plan:
  title: Steps
  start: "2026-11-01"
lines:
  - id: L
    name: Line
    steps:
      - { id: NOW_ONE, title: Available }
      - { id: FAR, title: Available in five days, not_before: "2026-11-15 12:00" }
      - { id: EXACT, title: Available in exactly three days, not_before: "2026-11-13 12:00" }
      - { id: AFTERWARDS, title: After far away, requires: FAR }
      - { id: DOING, title: In progress }
      - { id: READY, title: Done }
  - id: ROOM
    name: Room
    steps:
      - { id: MANT, title: Room maintenance, date: { from: "2026-11-10 09:00", to: "2026-11-16 13:00" }, blocks: { targets: [REHEARSAL], reason: Paint } }
      - { id: REHEARSAL, title: Rehearse }
      - { id: SHORT, title: Short cut, date: { from: "2026-11-10 09:00", to: "2026-11-10 18:00" }, blocks: { targets: [TRIAL] } }
      - { id: TRIAL, title: Test the lights, requires: NOW_ONE }
`;

function stepsPlan(): CompiledPlan {
  const r = loadPlanText(STEPS, { now: NOW });
  if (!r.plan) throw new Error(r.issues.map((i) => `${i.code} ${JSON.stringify(i.params)}`).join('\n'));
  return r.plan;
}

describe('Steps panel: events blocked for more than three days out of the actions (owner)', () => {
  const state = () =>
    applyOps(
      {},
      [
        { nodeId: 'DOING', action: 'start', patch: { phase: 'doing' } },
        { nodeId: 'READY', action: 'check', patch: { checked: true } },
      ],
      NOW.toISOString(),
    );

  it('the filters follow the classification; blocked > 3 days are split apart and lose the check', () => {
    const plan = stepsPlan();
    const ev = evaluatePlan(plan, state(), NOW);
    const all = plan.topo.filter((id) => plan.nodes[id]?.kind !== 'start');
    const pending = all.filter((id) => steps.stepMatches('pending', plan, ev, id));
    expect(pending).not.toContain('READY');
    expect(all.filter((id) => steps.stepMatches('doing', plan, ev, id))).toEqual(['DOING']);
    expect(all.filter((id) => steps.stepMatches('done', plan, ev, id))).toEqual(['READY']);
    const split = steps.splitLongBlocked(plan, ev, pending, 'pending');
    // Five days away, and what depends on it; an event blocking for six days: out of the actions
    expect(split.longBlocked.sort()).toEqual(['AFTERWARDS', 'FAR', 'REHEARSAL']);
    // Exactly 72 h is not «more than three days»; a block that ends today is not either
    expect(split.actions).toEqual(expect.arrayContaining(['NOW_ONE', 'EXACT', 'DOING', 'TRIAL']));
    expect(steps.canCheckInPanel(plan, ev, 'FAR')).toBe(false);
    expect(steps.canCheckInPanel(plan, ev, 'NOW_ONE')).toBe(true);
    expect(steps.canCheckInPanel(plan, ev, 'READY')).toBe(true);
    // «All» and «done» keep every step where it is
    expect(steps.splitLongBlocked(plan, ev, pending, 'all').longBlocked).toEqual([]);
  });

  it('when the step can be done again, the predicate turns false and the check comes back by itself', () => {
    const plan = stepsPlan();
    // 71 h before the event ends, 47 h before the «not before»
    const later = evaluatePlan(plan, state(), new Date('2026-11-13T14:00:00'));
    expect(steps.splitLongBlocked(plan, later, ['FAR', 'REHEARSAL'], 'available').longBlocked).toEqual([]);
    const arrived = evaluatePlan(plan, state(), new Date('2026-11-15T12:00:00'));
    expect(steps.canCheckInPanel(plan, arrived, 'FAR')).toBe(true);
  });
});

describe('what blocks a step, told apart (REQ_BLOCKING_UI, views part)', () => {
  it('a blocking event (which one, until when), a requirement, a «not before»; the event says what it holds', () => {
    const plan = stepsPlan();
    const ev = evaluatePlan(plan, {}, NOW);
    expect(cats.describeBlock(plan, ev, 'REHEARSAL')).toMatchObject({ kind: 'event', controllers: ['MANT'], reason: 'Paint' });
    expect(cats.describeBlock(plan, ev, 'REHEARSAL')?.until?.getTime()).toBe(new Date('2026-11-16T13:00:00').getTime());
    // Blocked by an event AND still waiting for a requirement afterwards
    const prueba = cats.describeBlock(plan, evaluatePlan(plan, {}, NOW), 'TRIAL');
    expect(prueba?.kind).toBe('event');
    expect(prueba?.remaining).toEqual(['NOW_ONE']);
    expect(cats.describeBlock(plan, ev, 'AFTERWARDS')).toMatchObject({ kind: 'requirements', remaining: ['FAR'] });
    expect(cats.describeBlock(plan, ev, 'FAR')).toMatchObject({ kind: 'not-before' });
    expect(cats.describeBlock(plan, ev, 'NOW_ONE')).toBeNull();
    expect(cats.describeBlocking(plan, ev, 'MANT')).toMatchObject({ lines: [], steps: ['Rehearse'] });
    // Another client ends the event: the next evaluation has nothing blocking
    const ended = applyOps({}, [{ nodeId: 'MANT', action: 'check', patch: { checked: true } }], NOW.toISOString());
    const after = evaluatePlan(plan, ended, NOW);
    expect(cats.describeBlock(plan, after, 'REHEARSAL')).toBeNull();
    expect(cats.describeBlocking(plan, after, 'MANT')).toBeNull();
    // A step already done keeps its history: no block shown
    const done = applyOps({}, [{ nodeId: 'REHEARSAL', action: 'check', patch: { checked: true } }], '2026-11-09T10:00:00.000Z');
    expect(cats.describeBlock(plan, evaluatePlan(plan, done, NOW), 'REHEARSAL')).toBeNull();
  });

  it('a discarded option and a manual block are not «pending requirements»', () => {
    const r = loadPlanText(
      `format: ${FORMAT_VERSION}\nplan:\n  title: D\n  start: "2026-11-01"\nlines:\n  - id: L\n    name: L\n    steps:\n      - { id: DEC, title: Choose, type: decision, selection: multiple, options: [One, Two] }\n      - { id: ONE, title: With one, requires: "DEC=«One»" }\n      - { id: HAND, title: Blocked, blocked: "Waiting for the technician" }\n`,
      { now: NOW },
    );
    const plan = r.plan!;
    const s = applyOps({}, [{ nodeId: 'DEC', action: 'discard', patch: { discarded: ['One'] } }], NOW.toISOString());
    const ev = evaluatePlan(plan, s, NOW);
    expect(cats.describeBlock(plan, ev, 'ONE')?.kind).toBe('discarded');
    expect(cats.describeBlock(plan, ev, 'HAND')).toMatchObject({ kind: 'manual', reason: 'Waiting for the technician' });
  });

  it('category helpers: the eight categories in core order, unknown values dropped, toggling keeps the order', () => {
    expect(cats.sanitizeCategories(['todo', 'done', 'x', 'done', 3])).toEqual(['done', 'todo']);
    expect(cats.sanitizeCategories('done')).toEqual([]);
    expect(cats.toggleCategory(['todo'], 'failed')).toEqual(['failed', 'todo']);
    expect(cats.toggleCategory(['failed', 'todo'], 'failed')).toEqual(['todo']);
    expect(cats.categoryClass('off_route')).toBe('cat-off_route');
    expect(cats.categoryClass(null)).toBe('');
    expect(Object.keys(cats.CATEGORY_ICON)).toHaveLength(8);
  });
});
