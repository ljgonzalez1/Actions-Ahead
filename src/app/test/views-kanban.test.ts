import { KANBAN } from '@plan/config';
import { applyOps, evaluatePlan, type CompiledPlan, type Intent, type NodePatch, type NodeRecord, type VersionedRecord } from '@plan/core';
import { loadPlanText } from '@plan/core/file';
import { localeSync } from '@plan/i18n/all';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AppState } from '../src/app/types.ts';

/**
 * AP2_KANBAN_VISTA, AP2_KANBAN_ARRASTRE, AP2_HACIENDO_UI and the owner's «kanban automático que lleve
 * cuenta de lo que estoy haciendo ahora»: the three columns derived from core's classification (no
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

const TEXT = `format: 0.8.3
plan:
  title: Prueba del tablero
  start: "2026-11-01"
lines:
  - id: CASA
    name: Casa
    steps:
      - { id: PINTAR, title: Pintar la pieza, tags: [casa] }
      - { id: LIJAR, title: Lijar la puerta }
      - { id: BARNIZAR, title: Barnizar, requires: LIJAR }
      - { id: LISTA, title: Revisar lista, checklist: [{ id: a, text: Uno }, { id: b, text: Dos }] }
      - { id: DECIDIR, title: Elegir color, type: decision, options: [Azul, Verde] }
      - { id: AZUL, title: Comprar azul, requires: "DECIDIR=«Azul»" }
      - { id: VERDE, title: Comprar verde, requires: "DECIDIR=«Verde»" }
  - id: BANCO
    name: Banco
    steps:
      - { id: CREDITO, title: Pedir crédito, deadline: "2026-11-05" }
      - { id: SEGURO, title: Contratar seguro }
      - { id: CUENTA, title: Abrir cuenta, not_before: "2026-11-20" }
      - { id: ANTIGUO, title: Trámite antiguo }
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

/** Started LIJAR, done PINTAR, cancelled ANTIGUO, chose Verde (AZUL off route) */
function baseState(): Record<string, NodeRecord> {
  let s = patch({}, [['PINTAR', { checked: true }]], '2026-11-08T10:00:00.000Z');
  s = patch(s, [['LIJAR', { phase: 'doing' }]], '2026-11-09T09:00:00.000Z');
  s = patch(s, [['SEGURO', { phase: 'doing' }]], '2026-11-08T09:00:00.000Z');
  s = patch(s, [['ANTIGUO', { phase: 'cancelled' }]]);
  s = patch(s, [['DECIDIR', { choice: 'Verde' }]]);
  return s;
}

const ids = (cards: ReadonlyArray<{ id: string }>) => cards.map((c) => c.id);

describe('the automatic Kanban: columns from the classification (AP2_KANBAN_VISTA, AP2_HACIENDO_UI)', () => {
  it('Por hacer / Haciendo / Completado follow core categories; failed, cancelled and off route stay closed, never done', () => {
    const plan = compile();
    const ev = evaluatePlan(plan, baseState(), NOW);
    const b = kanban.buildKanban(plan, ev);
    // Doing: the steps in «doing», the one that started first first
    expect(ids(b.zones.doing)).toEqual(['SEGURO', 'LIJAR']);
    expect(ids(b.zones.done)).toEqual(expect.arrayContaining(['PINTAR', 'DECIDIR']));
    // To do: available, waiting (requirements, a «not before») — with their own category
    expect(ids(b.zones.todo)).toEqual(expect.arrayContaining(['BARNIZAR', 'LISTA', 'VERDE', 'CUENTA']));
    expect(b.zones.todo.find((c) => c.id === 'BARNIZAR')?.category).toBe('waiting');
    expect(b.zones.todo.find((c) => c.id === 'CUENTA')?.category).toBe('waiting');
    // Closed: failed (deadline passed), cancelled, off route: not in Completado
    const closed = Object.fromEntries(b.zones.closed.map((c) => [c.id, c.category]));
    expect(closed).toEqual({ AZUL: 'off_route', CREDITO: 'failed', ANTIGUO: 'cancelled' });
    expect(ids(b.zones.done)).not.toContain('CREDITO');
    expect(ids(b.zones.done)).not.toContain('ANTIGUO');
    expect(b.total).toBe(plan.topo.filter((id) => plan.nodes[id]?.kind !== 'start').length);
  });

  it('a change made anywhere moves the card by itself: the column is the state (no board storage)', () => {
    const plan = compile();
    const s = baseState();
    expect(kanban.zoneOfNode(plan, evaluatePlan(plan, s, NOW), 'LIJAR')).toBe('doing');
    // Another device completes it: the next evaluation has it in Completado
    const after = patch(s, [['LIJAR', { checked: true }]]);
    expect(kanban.zoneOfNode(plan, evaluatePlan(plan, after, NOW), 'LIJAR')).toBe('done');
    // and what required it is available now
    expect(kanban.buildKanban(plan, evaluatePlan(plan, after, NOW)).zones.todo.find((c) => c.id === 'BARNIZAR')?.category).toBe('todo');
  });

  it('filters by category, line and text; counters count what the line and text filters keep (accents and case ignored)', () => {
    const plan = compile();
    const ev = evaluatePlan(plan, baseState(), NOW);
    const onlyBank = kanban.buildKanban(plan, ev, { filters: { hidden: [], line: 'BANCO', text: '' } });
    expect([...ids(onlyBank.zones.todo), ...ids(onlyBank.zones.doing), ...ids(onlyBank.zones.closed)].sort()).toEqual(['ANTIGUO', 'CREDITO', 'CUENTA', 'SEGURO']);
    const text = kanban.buildKanban(plan, ev, { filters: { hidden: [], line: null, text: 'CREDITO' } });
    expect(ids(text.zones.closed)).toEqual(['CREDITO']);
    expect(kanban.buildKanban(plan, ev, { filters: { hidden: [], line: null, text: 'crédito' } }).total).toBe(1);
    const hidden = kanban.buildKanban(plan, ev, { filters: { hidden: ['waiting', 'done'], line: null, text: '' } });
    expect(hidden.zones.done).toEqual([]);
    expect(hidden.zones.todo.every((c) => c.category !== 'waiting')).toBe(true);
    // The chips still count the hidden categories (so they can be shown again)
    expect(hidden.categoryCounts.waiting).toBeGreaterThan(0);
    expect(hidden.categoryCounts.done).toBe(2);
    // The open tab: steps outside it are not cards
    const inTab = kanban.buildKanban(plan, ev, { inTab: (n) => n.lane === 'CASA' });
    expect([...ids(inTab.zones.todo), ...ids(inTab.zones.closed)].some((id) => plan.nodes[id]?.lane === 'BANCO')).toBe(false);
  });

  it('no WIP limit: 600 steps in doing are all in the column and counted; the drawing is windowed but every card is reachable', () => {
    const steps = Array.from({ length: 600 }, (_, i) => `      - { id: T${i}, title: Tarea ${i} }`).join('\n');
    const plan = compile(`format: 0.8.3\nplan:\n  title: Muchas\n  start: "2026-11-01"\nlines:\n  - id: L\n    name: Línea\n    steps:\n${steps}\n`);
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
      `format: 0.8.3\nplan:\n  title: Cajas\n  start: "2026-11-01"\ngroups:\n  - { id: CAJA, name: Mudanza }\n  - { id: SUB, name: Cocina, parent: CAJA }\nlines:\n  - id: L\n    name: L\n    steps:\n      - { id: A, title: Uno, group: SUB }\n      - { id: B, title: Dos }\n`,
    );
    expect(kanban.groupPathOf(plan, 'A').map((g) => plan.groups?.[g]?.name)).toEqual(['Mudanza', 'Cocina']);
    expect(kanban.groupPathOf(plan, 'B')).toEqual([]);
  });

  it('keyboard: the neighbour column (the closed zone goes back to Por hacer), nothing past the ends', () => {
    expect(kanban.adjacentColumn('todo', 1)).toBe('doing');
    expect(kanban.adjacentColumn('doing', -1)).toBe('todo');
    expect(kanban.adjacentColumn('doing', 1)).toBe('done');
    expect(kanban.adjacentColumn('done', 1)).toBeNull();
    expect(kanban.adjacentColumn('todo', -1)).toBeNull();
    expect(kanban.adjacentColumn('closed', 1)).toBe('todo');
    expect(kanban.adjacentColumn('closed', -1)).toBeNull();
  });
});

describe('the drop is a state-transition command (AP2_KANBAN_ARRASTRE)', () => {
  const input = (state: Record<string, NodeRecord>) => {
    const plan = compile();
    return { plan, ev: evaluatePlan(plan, state, NOW), state };
  };

  it('to do → doing starts it; doing → to do pauses; doing → done completes it; done → to do unchecks', () => {
    const i = input(baseState());
    expect(kanban.planKanbanMove(i, 'VERDE', 'doing')).toEqual({ kind: 'intents', intents: [{ type: 'start', nodeId: 'VERDE' }], to: 'doing' });
    expect(kanban.planKanbanMove(i, 'LIJAR', 'todo')).toEqual({ kind: 'intents', intents: [{ type: 'pause', nodeId: 'LIJAR' }], to: 'todo' });
    expect(kanban.planKanbanMove(i, 'LIJAR', 'done')).toEqual({ kind: 'intents', intents: [{ type: 'toggle', nodeId: 'LIJAR' }], to: 'done' });
    expect(kanban.planKanbanMove(i, 'PINTAR', 'todo')).toEqual({ kind: 'intents', intents: [{ type: 'uncheck', nodeId: 'PINTAR' }], to: 'todo' });
    // Done → doing: unchecked first, then started (each one checked again when it is sent)
    expect(kanban.planKanbanMove(i, 'PINTAR', 'doing')).toEqual({
      kind: 'intents',
      intents: [
        { type: 'uncheck', nodeId: 'PINTAR' },
        { type: 'start', nodeId: 'PINTAR' },
      ],
      to: 'doing',
    });
    // A cancelled step goes back to to do by «uncancel»
    expect(kanban.planKanbanMove(i, 'ANTIGUO', 'todo')).toEqual({ kind: 'intents', intents: [{ type: 'uncancel', nodeId: 'ANTIGUO' }], to: 'todo' });
    // Same column: nothing to do
    expect(kanban.planKanbanMove(i, 'VERDE', 'todo')).toEqual({ kind: 'none' });
  });

  it('refused by the same rules as everywhere: missing requirements, a decision, a route not taken; the card stays', () => {
    const i = input(baseState());
    const req = kanban.planKanbanMove(i, 'BARNIZAR', 'doing');
    expect(req.kind).toBe('reject');
    if (req.kind === 'reject') {
      expect(req.rules).toContain('requirements');
      expect(req.preview?.explanation).not.toBeNull();
    }
    expect(kanban.planKanbanMove(i, 'DECIDIR', 'todo')).toMatchObject({ kind: 'intents', intents: [{ type: 'choose', nodeId: 'DECIDIR', option: null }] });
    const decision = input({});
    expect(kanban.planKanbanMove(decision, 'DECIDIR', 'done')).toMatchObject({ kind: 'reject', msg: { code: 'choose-needed' } });
    const off = kanban.planKanbanMove(i, 'AZUL', 'done');
    expect(off.kind).toBe('reject');
    if (off.kind === 'reject') expect(off.rules).toContain('excluded');
  });

  it('what only a confirmed exception allows is a forced transition (a checklist still pending)', () => {
    const i = input(baseState());
    const list = kanban.planKanbanMove(i, 'LISTA', 'done');
    expect(list).toMatchObject({ kind: 'force', to: 'done' });
    if (list.kind === 'force') expect(list.preview.exceptionsNeeded).toEqual(['checklist']);
  });

  it('a move the engine allows against a date of the step («not before» not arrived) asks first, with the rule', () => {
    const i = input(baseState());
    const early = kanban.planKanbanMove(i, 'CUENTA', 'doing');
    expect(early).toMatchObject({ kind: 'confirm', to: 'doing', intents: [{ type: 'start', nodeId: 'CUENTA' }], rules: ['not-before'] });
    // Once the date arrives it is a plain move
    const later = { ...i, ev: evaluatePlan(i.plan, i.state, new Date('2026-11-20T08:00:00')) };
    expect(kanban.planKanbanMove(later, 'CUENTA', 'doing')).toMatchObject({ kind: 'intents' });
  });

  it('a step whose deadline passed is dropped in Completado through the late confirmation of the normal flow', () => {
    const i = input(baseState());
    // The intent is sent: runIntent opens the «late» dialog (planIntent says needsLateConfirm)
    expect(kanban.planKanbanMove(i, 'CREDITO', 'done')).toEqual({ kind: 'intents', intents: [{ type: 'toggle', nodeId: 'CREDITO' }], to: 'done' });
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
    const r = await moves.moveCard('VERDE', 'doing', { getState: () => box.s, runIntent: fakeServer(plan, box), forced: () => null, confirm: async () => true });
    expect(r).toEqual({ ok: true });
    expect(box.s.nodes[plan.nodes['VERDE']!.uid]?.phase).toBe('doing');
    // And back with the keyboard: the same command
    const back = await moves.moveCard('VERDE', 'todo', { getState: () => box.s, runIntent: fakeServer(plan, box), forced: () => null, confirm: async () => true });
    expect(back).toEqual({ ok: true });
    expect(box.s.nodes[plan.nodes['VERDE']!.uid]?.phase ?? null).toBeNull();
  });

  it('refused locally: the card stays and the reason says what to resolve', async () => {
    const plan = compile();
    const box = { s: stateOf(plan, baseState()) };
    const run = vi.fn(fakeServer(plan, box));
    const r = await moves.moveCard('BARNIZAR', 'doing', { getState: () => box.s, runIntent: run, forced: () => null, confirm: async () => true });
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
    const r = await moves.moveCard('VERDE', 'done', { getState: () => box.s, runIntent: fakeServer(plan, box, { refuse: true }), forced: () => null, confirm: async () => true });
    expect(r).toMatchObject({ ok: false });
  });

  it('a dialog of the normal flow takes over (late confirmation): the board waits for it', async () => {
    const plan = compile();
    const box = { s: stateOf(plan, baseState()) };
    expect(await moves.moveCard('CREDITO', 'done', { getState: () => box.s, runIntent: fakeServer(plan, box, { dialog: true }), forced: () => null, confirm: async () => true })).toEqual({ ok: 'dialog' });
  });

  it('a forced transition asks the registered handler; without one the card stays and the detail is offered', async () => {
    const plan = compile();
    const box = { s: stateOf(plan, baseState()) };
    const none = await moves.moveCard('LISTA', 'done', { getState: () => box.s, runIntent: fakeServer(plan, box), forced: () => null, confirm: async () => true });
    expect(none).toMatchObject({ ok: false, openDetail: true });
    const handler = vi.fn(async () => 'done' as const);
    expect(await moves.moveCard('LISTA', 'done', { getState: () => box.s, runIntent: fakeServer(plan, box), forced: () => handler, confirm: async () => true })).toEqual({ ok: true });
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ nodeId: 'LISTA', to: 'done' }));
    const cancelled = await moves.moveCard('LISTA', 'done', { getState: () => box.s, runIntent: fakeServer(plan, box), forced: () => async () => 'cancelled' as const, confirm: async () => true });
    expect(cancelled).toMatchObject({ ok: false });
  });

  it('a move against a date: sent only when confirmed (cancelling keeps the card where it was)', async () => {
    const plan = compile();
    const box = { s: stateOf(plan, baseState()) };
    const asked = vi.fn(async () => false);
    const no = await moves.moveCard('CUENTA', 'doing', { getState: () => box.s, runIntent: fakeServer(plan, box), forced: () => null, confirm: asked });
    expect(no).toMatchObject({ ok: false });
    expect(asked).toHaveBeenCalledWith(expect.stringContaining('Abrir cuenta'), expect.stringMatching(/start date/i), expect.any(String));
    expect(box.s.nodes[plan.nodes['CUENTA']!.uid]).toBeUndefined();
    const yes = await moves.moveCard('CUENTA', 'doing', { getState: () => box.s, runIntent: fakeServer(plan, box), forced: () => null, confirm: async () => true });
    expect(yes).toEqual({ ok: true });
    expect(box.s.nodes[plan.nodes['CUENTA']!.uid]?.phase).toBe('doing');
  });

  it('read only (shared link) and a step still being saved: nothing is sent', async () => {
    const plan = compile();
    const run = vi.fn(async () => undefined);
    const shared = stateOf(plan, baseState(), { share: { token: 't', status: 'ready', label: null, expiresAt: null, all: true, hiddenLine: null } });
    expect((await moves.moveCard('VERDE', 'doing', { getState: () => shared, runIntent: run, forced: () => null, confirm: async () => true })).ok).toBe(false);
    const busy = stateOf(plan, baseState(), { busy: { [plan.nodes['VERDE']!.uid]: 'check' } });
    expect((await moves.moveCard('VERDE', 'doing', { getState: () => busy, runIntent: run, forced: () => null, confirm: async () => true })).ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('describeRefusal names the state in the interface language and the rules', () => {
    const text = moves.describeRefusal({ code: 'state-not-allowed', params: { title: 'Pintar', status: 'doing' } }, ['requirements']);
    expect(text).toContain('Doing');
    expect(text).toMatch(/requirements/i);
  });
});
