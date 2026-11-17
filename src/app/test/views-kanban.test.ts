import { FORMAT_VERSION, KANBAN } from '@plan/config';
import { applyOps, evaluatePlan, type CompiledPlan, type Intent, type NodePatch, type NodeRecord, type VersionedRecord } from '@plan/core';
import { loadPlanText } from '@plan/core/file';
import { localeSync } from '@plan/i18n/all';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AppState } from '../src/app/types.ts';

/**
 * REQ_KANBAN_VIEW, REQ_KANBAN_DRAG, REQ_DOING_UI and the owner's «an automatic kanban that keeps
 * track of what I am doing now»: the three columns derived from core's classification (no
 * limit anywhere, closed ones never as done), the stable order, windows that keep every card
 * reachable, and the drop as a state-transition command — the same for a drag, the menu and the keyboard.
 */

vi.mock('../src/i18n/index.ts', () => ({ t: () => localeSync('en_US').m }));

let kanban: typeof import('../src/views/board/kanban.ts');
let moves: typeof import('../src/views/board/kanbanMoves.ts');

beforeAll(async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  g['window'] ??= globalThis;
  g['matchMedia'] ??= () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
  g['document'] ??= { documentElement: {}, cookie: '', addEventListener: () => undefined, visibilityState: 'visible' };
  kanban = await import('../src/views/board/kanban.ts');
  moves = await import('../src/views/board/kanbanMoves.ts');
});

const NOW = new Date('2026-11-10T12:00:00');
const ISO = NOW.toISOString();

const TEXT = `format: ${FORMAT_VERSION}
plan:
  title: Board test
  start: "2026-11-01"
lines:
  - id: HOUSE
    name: House
    steps:
      - { id: PAINT, title: Paint the room, tags: [home] }
      - { id: SAND, title: Sand the door }
      - { id: VARNISH, title: Varnish the door, requires: SAND }
      - { id: LIST, title: Check list, checklist: [{ id: a, text: One }, { id: b, text: Two }] }
      - { id: DECIDE, title: Choose a colour, type: decision, options: [Blue, Green] }
      - { id: BLUE, title: Buy blue, requires: "DECIDE=«Blue»" }
      - { id: GREEN, title: Buy green, requires: "DECIDE=«Green»" }
  - id: BANK
    name: Bank
    steps:
      - { id: LOAN, title: Ask for a loan, deadline: "2026-11-05" }
      - { id: INSURANCE, title: Get insurance }
      - { id: ACCOUNT, title: Open an account, not_before: "2026-11-20" }
      - { id: OLD_ONE, title: Old paperwork }
`;

function compile(text = TEXT): CompiledPlan {
  const r = loadPlanText(text, { now: NOW });
  if (!r.plan) throw new Error(r.issues.map((i) => `${i.code} ${JSON.stringify(i.params)}`).join('\n'));
  return r.plan;
}

const patch = (state: Record<string, NodeRecord>, ops: Array<[string, NodePatch]>, at = ISO) =>
  applyOps(
    state,
    ops.map(([nodeId, p]) => ({ nodeId, action: 'check' as const, patch: p })),
    at,
  );

/** Started SAND, done PAINT, cancelled OLD_ONE, chose Green (BLUE off route) */
function baseState(): Record<string, NodeRecord> {
  let s = patch({}, [['PAINT', { checked: true }]], '2026-11-08T10:00:00.000Z');
  s = patch(s, [['SAND', { phase: 'doing' }]], '2026-11-09T09:00:00.000Z');
  s = patch(s, [['INSURANCE', { phase: 'doing' }]], '2026-11-08T09:00:00.000Z');
  s = patch(s, [['OLD_ONE', { phase: 'cancelled' }]]);
  s = patch(s, [['DECIDE', { choice: 'Green' }]]);
  return s;
}

const ids = (cards: ReadonlyArray<{ id: string }>) => cards.map((c) => c.id);

describe('the automatic Kanban: columns from the classification (REQ_KANBAN_VIEW, REQ_DOING_UI)', () => {
  it('To do / Doing / Done follow core categories; failed, cancelled and off route stay closed, never done', () => {
    const plan = compile();
    const ev = evaluatePlan(plan, baseState(), NOW);
    const b = kanban.buildKanban(plan, ev);
    // Doing: the steps in «doing», the one that started first first
    expect(ids(b.zones.doing)).toEqual(['INSURANCE', 'SAND']);
    expect(ids(b.zones.done)).toEqual(expect.arrayContaining(['PAINT', 'DECIDE']));
    // To do: available, waiting (requirements, a «not before») — with their own category
    expect(ids(b.zones.todo)).toEqual(expect.arrayContaining(['VARNISH', 'LIST', 'GREEN', 'ACCOUNT']));
    expect(b.zones.todo.find((c) => c.id === 'VARNISH')?.category).toBe('waiting');
    expect(b.zones.todo.find((c) => c.id === 'ACCOUNT')?.category).toBe('waiting');
    // Closed: failed (deadline passed), cancelled, off route: not in Done
    const closed = Object.fromEntries(b.zones.closed.map((c) => [c.id, c.category]));
    expect(closed).toEqual({ BLUE: 'off_route', LOAN: 'failed', OLD_ONE: 'cancelled' });
    expect(ids(b.zones.done)).not.toContain('LOAN');
    expect(ids(b.zones.done)).not.toContain('OLD_ONE');
    expect(b.total).toBe(plan.topo.filter((id) => plan.nodes[id]?.kind !== 'start').length);
  });

  it('a change made anywhere moves the card by itself: the column is the state (no board storage)', () => {
    const plan = compile();
    const s = baseState();
    expect(kanban.zoneOfNode(plan, evaluatePlan(plan, s, NOW), 'SAND')).toBe('doing');
    // Another device completes it: the next evaluation has it in Done
    const after = patch(s, [['SAND', { checked: true }]]);
    expect(kanban.zoneOfNode(plan, evaluatePlan(plan, after, NOW), 'SAND')).toBe('done');
    // and what required it is available now
    expect(kanban.buildKanban(plan, evaluatePlan(plan, after, NOW)).zones.todo.find((c) => c.id === 'VARNISH')?.category).toBe('todo');
  });

  it('filters by category, line and text; counters count what the line and text filters keep (accents and case ignored)', () => {
    const plan = compile();
    const ev = evaluatePlan(plan, baseState(), NOW);
    const onlyBank = kanban.buildKanban(plan, ev, { filters: { hidden: [], line: 'BANK', text: '' } });
    expect([...ids(onlyBank.zones.todo), ...ids(onlyBank.zones.doing), ...ids(onlyBank.zones.closed)].sort()).toEqual(['ACCOUNT', 'INSURANCE', 'LOAN', 'OLD_ONE']);
    const text = kanban.buildKanban(plan, ev, { filters: { hidden: [], line: null, text: 'LOAN' } });
    expect(ids(text.zones.closed)).toEqual(['LOAN']);
    expect(kanban.buildKanban(plan, ev, { filters: { hidden: [], line: null, text: 'LÓAN' } }).total).toBe(1);
    const hidden = kanban.buildKanban(plan, ev, { filters: { hidden: ['waiting', 'done'], line: null, text: '' } });
    expect(hidden.zones.done).toEqual([]);
    expect(hidden.zones.todo.every((c) => c.category !== 'waiting')).toBe(true);
    // The chips still count the hidden categories (so they can be shown again)
    expect(hidden.categoryCounts.waiting).toBeGreaterThan(0);
    expect(hidden.categoryCounts.done).toBe(2);
    // The open tab: steps outside it are not cards
    const inTab = kanban.buildKanban(plan, ev, { inTab: (n) => n.lane === 'HOUSE' });
    expect([...ids(inTab.zones.todo), ...ids(inTab.zones.closed)].some((id) => plan.nodes[id]?.lane === 'BANK')).toBe(false);
  });

  it('no WIP limit: 600 steps in doing are all in the column and counted; the drawing is windowed but every card is reachable', () => {
    const steps = Array.from({ length: 600 }, (_, i) => `      - { id: T${i}, title: Task ${i} }`).join('\n');
    const plan = compile(`format: ${FORMAT_VERSION}\nplan:\n  title: Many\n  start: "2026-11-01"\nlines:\n  - id: L\n    name: Line\n    steps:\n${steps}\n`);
    const state = patch(
      {},
      plan.topo.filter((id) => id.startsWith('T')).map((id): [string, NodePatch] => [id, { phase: 'doing' }]),
    );
    const b = kanban.buildKanban(plan, evaluatePlan(plan, state, NOW));
    expect(b.zones.doing).toHaveLength(600);
    expect(b.zones.todo).toHaveLength(0);
    const size = KANBAN.windowCards;
    expect(kanban.windowFor(b.zones.doing, size, size, null)).toBe(size);
    // A card beyond the window (reached by search, keyboard or a remote change) grows the window to it
    const far = b.zones.doing[450]!;
    const w = kanban.windowFor(b.zones.doing, size, size, far.uid);
    expect(w).toBeGreaterThan(450);
    expect(w % size).toBe(0);
    expect(kanban.windowFor(b.zones.doing, size * 3, size, b.zones.doing[5]!.uid)).toBe(size * 3);
  });

  it('the container path of a card (groups inside groups)', () => {
    const plan = compile(
      `format: ${FORMAT_VERSION}\nplan:\n  title: Boxes\n  start: "2026-11-01"\ngroups:\n  - { id: BOX, name: Moving }\n  - { id: SUB, name: Kitchen, parent: BOX }\nlines:\n  - id: L\n    name: L\n    steps:\n      - { id: A, title: One, group: SUB }\n      - { id: B, title: Two }\n`,
    );
    expect(kanban.groupPathOf(plan, 'A').map((g) => plan.groups?.[g]?.name)).toEqual(['Moving', 'Kitchen']);
    expect(kanban.groupPathOf(plan, 'B')).toEqual([]);
  });

  it('keyboard: the neighbour column (the closed zone goes back to To do), nothing past the ends', () => {
    expect(kanban.adjacentColumn('todo', 1)).toBe('doing');
    expect(kanban.adjacentColumn('doing', -1)).toBe('todo');
    expect(kanban.adjacentColumn('doing', 1)).toBe('done');
    expect(kanban.adjacentColumn('done', 1)).toBeNull();
    expect(kanban.adjacentColumn('todo', -1)).toBeNull();
    expect(kanban.adjacentColumn('closed', 1)).toBe('todo');
    expect(kanban.adjacentColumn('closed', -1)).toBeNull();
  });
});

describe('the drop is a state-transition command (REQ_KANBAN_DRAG)', () => {
  const input = (state: Record<string, NodeRecord>) => {
    const plan = compile();
    return { plan, ev: evaluatePlan(plan, state, NOW), state };
  };

  it('to do → doing starts it; doing → to do pauses; doing → done completes it; done → to do unchecks', () => {
    const i = input(baseState());
    expect(kanban.planKanbanMove(i, 'GREEN', 'doing')).toEqual({ kind: 'intents', intents: [{ type: 'start', nodeId: 'GREEN' }], to: 'doing' });
    expect(kanban.planKanbanMove(i, 'SAND', 'todo')).toEqual({ kind: 'intents', intents: [{ type: 'pause', nodeId: 'SAND' }], to: 'todo' });
    expect(kanban.planKanbanMove(i, 'SAND', 'done')).toEqual({ kind: 'intents', intents: [{ type: 'toggle', nodeId: 'SAND' }], to: 'done' });
    expect(kanban.planKanbanMove(i, 'PAINT', 'todo')).toEqual({ kind: 'intents', intents: [{ type: 'uncheck', nodeId: 'PAINT' }], to: 'todo' });
    // Done → doing: unchecked first, then started (each one checked again when it is sent)
    expect(kanban.planKanbanMove(i, 'PAINT', 'doing')).toEqual({
      kind: 'intents',
      intents: [
        { type: 'uncheck', nodeId: 'PAINT' },
        { type: 'start', nodeId: 'PAINT' },
      ],
      to: 'doing',
    });
    // A cancelled step goes back to to do by «uncancel»
    expect(kanban.planKanbanMove(i, 'OLD_ONE', 'todo')).toEqual({ kind: 'intents', intents: [{ type: 'uncancel', nodeId: 'OLD_ONE' }], to: 'todo' });
    // Same column: nothing to do
    expect(kanban.planKanbanMove(i, 'GREEN', 'todo')).toEqual({ kind: 'none' });
  });

  it('refused by the same rules as everywhere: missing requirements, a decision, a route not taken; the card stays', () => {
    const i = input(baseState());
    const req = kanban.planKanbanMove(i, 'VARNISH', 'doing');
    expect(req.kind).toBe('reject');
    if (req.kind === 'reject') {
      expect(req.rules).toContain('requirements');
      expect(req.preview?.explanation).not.toBeNull();
    }
    expect(kanban.planKanbanMove(i, 'DECIDE', 'todo')).toMatchObject({ kind: 'intents', intents: [{ type: 'choose', nodeId: 'DECIDE', option: null }] });
    const decision = input({});
    expect(kanban.planKanbanMove(decision, 'DECIDE', 'done')).toMatchObject({ kind: 'reject', msg: { code: 'choose-needed' } });
    const off = kanban.planKanbanMove(i, 'BLUE', 'done');
    expect(off.kind).toBe('reject');
    if (off.kind === 'reject') expect(off.rules).toContain('excluded');
  });

  it('what only a confirmed exception allows is a forced transition (a checklist still pending)', () => {
    const i = input(baseState());
    const list = kanban.planKanbanMove(i, 'LIST', 'done');
    expect(list).toMatchObject({ kind: 'force', to: 'done' });
    if (list.kind === 'force') expect(list.preview.exceptionsNeeded).toEqual(['checklist']);
  });

  it('a move the engine allows against a date of the step («not before» not arrived) asks first, with the rule', () => {
    const i = input(baseState());
    const early = kanban.planKanbanMove(i, 'ACCOUNT', 'doing');
    expect(early).toMatchObject({ kind: 'confirm', to: 'doing', intents: [{ type: 'start', nodeId: 'ACCOUNT' }], rules: ['not-before'] });
    // Once the date arrives it is a plain move
    const later = { ...i, ev: evaluatePlan(i.plan, i.state, new Date('2026-11-20T08:00:00')) };
    expect(kanban.planKanbanMove(later, 'ACCOUNT', 'doing')).toMatchObject({ kind: 'intents' });
  });

  it('a step whose deadline passed is dropped in Done through the late confirmation of the normal flow', () => {
    const i = input(baseState());
    // The intent is sent: runIntent opens the «late» dialog (planIntent says needsLateConfirm)
    expect(kanban.planKanbanMove(i, 'LOAN', 'done')).toEqual({ kind: 'intents', intents: [{ type: 'toggle', nodeId: 'LOAN' }], to: 'done' });
  });
});

describe('moveCard: one command for the drag, the menu and Shift+arrows', () => {
  function stateOf(plan: CompiledPlan, records: Record<string, NodeRecord>, extra: Partial<AppState> = {}): AppState {
    const nodes: Record<string, VersionedRecord> = {};
    for (const [key, rec] of Object.entries(records)) nodes[plan.nodes[key]!.uid] = { ...rec, version: 1 };
    return { data: { plan } as AppState['data'], nodes, lines: {}, nowMs: NOW.getTime(), share: null, busy: {}, dialog: null, offline: { pending: 0, localUids: {} } as unknown as AppState['offline'], ...extra } as AppState;
  }

  /** A fake runIntent that applies the intent with the engine (as the server would) */
  function fakeServer(plan: CompiledPlan, box: { s: AppState }, opts: { refuse?: boolean; dialog?: boolean } = {}) {
    return async (intent: Intent) => {
      if (opts.dialog) {
        box.s = { ...box.s, dialog: { kind: 'late', nodeId: intent.nodeId, title: '', since: ISO, reason: 'late' } };
        return;
      }
      if (opts.refuse) return;
      const { planIntent } = await import('@plan/core');
      const records: Record<string, NodeRecord> = {};
      for (const [uid, rec] of Object.entries(box.s.nodes)) records[plan.uidToId[uid]!] = rec;
      const ev = evaluatePlan(plan, records, NOW);
      const r = planIntent(plan, ev, intent);
      if (r.rejected) return;
      const next = applyOps(records, r.ops, ISO);
      box.s = stateOf(plan, next);
    };
  }

  it('drag and menu give the same result: the card is in the new column after the command', async () => {
    const plan = compile();
    const box = { s: stateOf(plan, baseState()) };
    const r = await moves.moveCard('GREEN', 'doing', { getState: () => box.s, runIntent: fakeServer(plan, box), forced: () => null, confirm: async () => true });
    expect(r).toEqual({ ok: true });
    expect(box.s.nodes[plan.nodes['GREEN']!.uid]?.phase).toBe('doing');
    // And back with the keyboard: the same command
    const back = await moves.moveCard('GREEN', 'todo', { getState: () => box.s, runIntent: fakeServer(plan, box), forced: () => null, confirm: async () => true });
    expect(back).toEqual({ ok: true });
    expect(box.s.nodes[plan.nodes['GREEN']!.uid]?.phase ?? null).toBeNull();
  });

  it('refused locally: the card stays and the reason says what to resolve', async () => {
    const plan = compile();
    const box = { s: stateOf(plan, baseState()) };
    const run = vi.fn(fakeServer(plan, box));
    const r = await moves.moveCard('VARNISH', 'doing', { getState: () => box.s, runIntent: run, forced: () => null, confirm: async () => true });
    expect(r.ok).toBe(false);
    if (r.ok === false) {
      expect(r.reason).toMatch(/requirements/i);
      expect(r.openDetail).toBe(true);
    }
    expect(run).not.toHaveBeenCalled();
  });

  it('refused by the server (nothing changed): not moved, never shown as moved', async () => {
    const plan = compile();
    const box = { s: stateOf(plan, baseState()) };
    const r = await moves.moveCard('GREEN', 'done', { getState: () => box.s, runIntent: fakeServer(plan, box, { refuse: true }), forced: () => null, confirm: async () => true });
    expect(r).toMatchObject({ ok: false });
  });

  it('a dialog of the normal flow takes over (late confirmation): the board waits for it', async () => {
    const plan = compile();
    const box = { s: stateOf(plan, baseState()) };
    expect(await moves.moveCard('LOAN', 'done', { getState: () => box.s, runIntent: fakeServer(plan, box, { dialog: true }), forced: () => null, confirm: async () => true })).toEqual({ ok: 'dialog' });
  });

  it('a forced transition asks the registered handler; without one the card stays and the detail is offered', async () => {
    const plan = compile();
    const box = { s: stateOf(plan, baseState()) };
    const none = await moves.moveCard('LIST', 'done', { getState: () => box.s, runIntent: fakeServer(plan, box), forced: () => null, confirm: async () => true });
    expect(none).toMatchObject({ ok: false, openDetail: true });
    const handler = vi.fn(async () => 'done' as const);
    expect(await moves.moveCard('LIST', 'done', { getState: () => box.s, runIntent: fakeServer(plan, box), forced: () => handler, confirm: async () => true })).toEqual({ ok: true });
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ nodeId: 'LIST', to: 'done' }));
    const cancelled = await moves.moveCard('LIST', 'done', { getState: () => box.s, runIntent: fakeServer(plan, box), forced: () => async () => 'cancelled' as const, confirm: async () => true });
    expect(cancelled).toMatchObject({ ok: false });
  });

  it('a move against a date: sent only when confirmed (cancelling keeps the card where it was)', async () => {
    const plan = compile();
    const box = { s: stateOf(plan, baseState()) };
    const asked = vi.fn(async () => false);
    const no = await moves.moveCard('ACCOUNT', 'doing', { getState: () => box.s, runIntent: fakeServer(plan, box), forced: () => null, confirm: asked });
    expect(no).toMatchObject({ ok: false });
    expect(asked).toHaveBeenCalledWith(expect.stringContaining('Open an account'), expect.stringMatching(/start date/i), expect.any(String));
    expect(box.s.nodes[plan.nodes['ACCOUNT']!.uid]).toBeUndefined();
    const yes = await moves.moveCard('ACCOUNT', 'doing', { getState: () => box.s, runIntent: fakeServer(plan, box), forced: () => null, confirm: async () => true });
    expect(yes).toEqual({ ok: true });
    expect(box.s.nodes[plan.nodes['ACCOUNT']!.uid]?.phase).toBe('doing');
  });

  it('read only (shared link) and a step still being saved: nothing is sent', async () => {
    const plan = compile();
    const run = vi.fn(async () => undefined);
    const shared = stateOf(plan, baseState(), { share: { token: 't', status: 'ready', label: null, expiresAt: null, all: true, hiddenLine: null } });
    expect((await moves.moveCard('GREEN', 'doing', { getState: () => shared, runIntent: run, forced: () => null, confirm: async () => true })).ok).toBe(false);
    const busy = stateOf(plan, baseState(), { busy: { [plan.nodes['GREEN']!.uid]: 'check' } });
    expect((await moves.moveCard('GREEN', 'doing', { getState: () => busy, runIntent: run, forced: () => null, confirm: async () => true })).ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('describeRefusal names the state in the interface language and the rules', () => {
    const text = moves.describeRefusal({ code: 'state-not-allowed', params: { title: 'Paint', status: 'doing' } }, ['requirements']);
    expect(text).toContain('Doing');
    expect(text).toMatch(/requirements/i);
  });
});
