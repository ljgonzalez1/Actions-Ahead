import { EVENT_CATEGORIES, KANBAN_CATEGORY_COLUMN, type EventCategory, type KanbanColumn, type ProgressStatus } from '@plan/config';
import {
  classifyNode,
  isStepHighlighted,
  listGroupAncestors,
  planIntent,
  previewTransition,
  type BrokenRule,
  type CompiledPlan,
  type Evaluation,
  type Intent,
  type IntentMessage,
  type LineStateMap,
  type PlanNode,
  type StateMap,
  type TransitionPreview,
} from '@plan/core';

/**
 * AP2_KANBAN_VISTA, AP2_KANBAN_ARRASTRE, AP2_HACIENDO_UI (owner: «un kanban automático que lleve
 * cuenta de lo que estoy haciendo ahora»). Pure logic of the automatic board, apart from React so
 * it can be tested as it is:
 *
 *  · buildKanban derives the three columns (Por hacer · Haciendo · Completado) from core's single
 *    classification (classifyNode), the same one the calendar, the Steps panel and the legend use.
 *    Nothing is stored for the board: the column of a card IS the state of its step, so a change made
 *    anywhere (the diagram, another device, the offline queue) moves the card by itself, and the Doing
 *    column always shows what is in «doing». Failed, cancelled and off-route steps go to a closed zone
 *    with their own category: never into Completado. No column has a limit: the counters count every
 *    card the filters keep, the drawing is only windowed (KANBAN.windowCards).
 *  · planKanbanMove turns «drop this card in that column» into the progress intents of the step
 *    (start, pause, toggle/uncheck, uncancel), validated with the same engine as everywhere: what the
 *    engine refuses is refused with its reason (the card stays), what a confirmed exception could
 *    allow is a forced transition (previewTransition) that needs an explicit confirmation.
 */

export type KanbanZone = KanbanColumn | 'closed';
export const KANBAN_ZONES: readonly KanbanZone[] = ['todo', 'doing', 'done', 'closed'];

export const zoneOfCategory = (c: EventCategory): KanbanZone => KANBAN_CATEGORY_COLUMN[c];

/** Persisted progress a column stands for */
export const PROGRESS_OF_COLUMN: Readonly<Record<KanbanColumn, ProgressStatus>> = { todo: 'pending', doing: 'doing', done: 'done' };

export interface KanbanCard {
  id: string;
  uid: string;
  category: EventCategory;
  zone: KanbanZone;
  /** AP2_PRIORIDAD_DESTACAR: inside the highlight window of its effective priority */
  highlighted: boolean;
}

export interface KanbanFilters {
  /** Categories hidden (none: every card) */
  hidden: readonly EventCategory[];
  /** Key of a line (null: every line of the open tab) */
  line: string | null;
  /** Free text (title, description, tags, line, groups); accents and case are ignored */
  text: string;
}

export const NO_FILTERS: KanbanFilters = { hidden: [], line: null, text: '' };

export interface KanbanBoard {
  zones: Record<KanbanZone, KanbanCard[]>;
  /** Cards of every category kept by the line and text filters (what each category chip would show) */
  categoryCounts: Record<EventCategory, number>;
  /** Every card the filters keep */
  total: number;
}

/** Text for matching: lower case, without accents («Mudanza» finds «mudánza») */
export const foldText = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** The groups that contain a step, outermost first (AP2_SUBOBJ_VISTA: the container path of a card) */
export function groupPathOf(plan: CompiledPlan, nodeId: string): string[] {
  const g = plan.nodes[nodeId]?.group;
  const groups = plan.groups ?? {};
  if (!g || !groups[g]) return [];
  return [g, ...listGroupAncestors(groups, g)].reverse();
}

const emptyCounts = (): Record<EventCategory, number> => Object.fromEntries(EVENT_CATEGORIES.map((c) => [c, 0])) as Record<EventCategory, number>;

/** Stable order inside each zone: plan order; Doing by when it started; Completado by when it was done, newest first */
function sortZone(zone: KanbanZone, cards: KanbanCard[], plan: CompiledPlan, ev: Evaluation): KanbanCard[] {
  const topo = (c: KanbanCard) => plan.nodes[c.id]?.topo ?? 0;
  const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) || 0 : 0);
  if (zone === 'doing') return cards.sort((a, b) => ms(ev.nodes[a.id]?.startedAt) - ms(ev.nodes[b.id]?.startedAt) || topo(a) - topo(b));
  if (zone === 'done') return cards.sort((a, b) => ms(ev.nodes[b.id]?.record.doneAt) - ms(ev.nodes[a.id]?.record.doneAt) || topo(a) - topo(b));
  return cards.sort((a, b) => topo(a) - topo(b));
}

/**
 * The board of the open tab. `inTab`: whether a step belongs to the open tab (app/plan.ts inOpenTab);
 * steps of archived lines, notes and the start are not cards.
 */
export function buildKanban(plan: CompiledPlan, ev: Evaluation, opts: { filters?: KanbanFilters; inTab?: (node: PlanNode) => boolean } = {}): KanbanBoard {
  const filters = opts.filters ?? NO_FILTERS;
  const hidden = new Set(filters.hidden);
  const text = foldText(filters.text.trim());
  const zones: Record<KanbanZone, KanbanCard[]> = { todo: [], doing: [], done: [], closed: [] };
  const counts = emptyCounts();
  let total = 0;
  const laneName = new Map(plan.lanes.map((l) => [l.id, l.name]));
  for (const id of plan.topo) {
    const node = plan.nodes[id];
    const ne = ev.nodes[id];
    if (!node || !ne) continue;
    if (ev.lanes[node.lane]?.archived) continue;
    if (opts.inTab && !opts.inTab(node)) continue;
    const category = classifyNode(plan, ev, id);
    if (category === null) continue;
    if (filters.line && node.lane !== filters.line && !node.shared.includes(filters.line)) continue;
    if (text) {
      const groups = groupPathOf(plan, id).map((g) => plan.groups?.[g]?.name ?? g);
      const hay = foldText([node.title, node.description ?? '', node.id, laneName.get(node.lane) ?? '', ...node.tags, ...groups].join('\n'));
      if (!hay.includes(text)) continue;
    }
    counts[category]++;
    if (hidden.has(category)) continue;
    const zone = zoneOfCategory(category);
    zones[zone].push({ id, uid: node.uid, category, zone, highlighted: isStepHighlighted(ne, ev.now) });
    total++;
  }
  for (const z of KANBAN_ZONES) sortZone(z, zones[z], plan, ev);
  return { zones, categoryCounts: counts, total };
}

/** Where a card is now (null: not a card) */
export function zoneOfNode(plan: CompiledPlan, ev: Evaluation, nodeId: string): KanbanZone | null {
  const c = classifyNode(plan, ev, nodeId);
  return c === null ? null : zoneOfCategory(c);
}

/* ───────────── Moving a card (the drop is a state-transition command) ───────────── */

export type KanbanMove =
  /** Already there */
  | { kind: 'none' }
  /** Progress intents to send, in order (each one validated again when it is sent) */
  | { kind: 'intents'; intents: Intent[]; to: KanbanColumn }
  /** Refused by the rules: the card stays and `msg` says why (`rules`: what the transition would break) */
  | { kind: 'reject'; msg: IntentMessage; rules: BrokenRule[]; preview: TransitionPreview | null }
  /** Only possible as a confirmed exception (AP2_FORZAR_ESTADO): ask first, then commit the forced transition */
  | { kind: 'force'; to: KanbanColumn; preview: TransitionPreview }
  /**
   * Allowed by the engine, but against a date of the step («not before» not arrived, a timer not due):
   * the warning of the forced states is shown first and the intents are sent only once confirmed
   */
  | { kind: 'confirm'; intents: Intent[]; to: KanbanColumn; rules: BrokenRule[]; preview: TransitionPreview };

export interface KanbanMoveInput {
  plan: CompiledPlan;
  ev: Evaluation;
  /** Progress by step key and the lines' states (to preview a forced transition) */
  state: StateMap;
  lineStates?: LineStateMap;
}

const say = (code: IntentMessage['code'], params: IntentMessage['params'] = {}): IntentMessage => ({ code, params });

/** Rules about the dates of the step itself that the engine lets pass but the person must confirm */
const DATE_RULES: ReadonlySet<BrokenRule> = new Set(['not-before', 'timer-early']);

/** The intents that take a step from where it is to `to` (null: no intent can do it) */
function intentsFor(plan: CompiledPlan, ev: Evaluation, id: string, to: KanbanColumn): Intent[] | null {
  const node = plan.nodes[id];
  const ne = ev.nodes[id];
  if (!node || !ne) return null;
  const nodeId = id;
  const cancelled = ne.record.phase === 'cancelled';
  const undone = (): Intent => (node.kind === 'decision' ? ((node.selection ?? 'single') === 'multiple' ? { type: 'choose-many', nodeId, options: [] } : { type: 'choose', nodeId, option: null }) : { type: 'uncheck', nodeId });
  switch (to) {
    case 'doing':
      if (ne.done) return node.kind === 'decision' ? null : [undone(), { type: 'start', nodeId }];
      if (cancelled)
        return [
          { type: 'uncancel', nodeId },
          { type: 'start', nodeId },
        ];
      return [{ type: 'start', nodeId }];
    case 'todo':
      if (ne.doing) return [{ type: 'pause', nodeId }];
      if (ne.done) return [undone()];
      if (cancelled) return [{ type: 'uncancel', nodeId }];
      return null;
    case 'done':
      if (node.kind === 'decision') return null;
      return [{ type: ne.done ? 'check' : 'toggle', nodeId }];
  }
}

/**
 * «Drop card `nodeId` in column `to`»: what to do, validated with the engine (planIntent for the
 * normal transition, previewTransition for what only an exception could allow).
 */
export function planKanbanMove(input: KanbanMoveInput, nodeId: string, to: KanbanColumn): KanbanMove {
  const { plan, ev } = input;
  const node = plan.nodes[nodeId];
  const ne = ev.nodes[nodeId];
  if (!node || !ne) return { kind: 'reject', msg: say('step-unknown'), rules: [], preview: null };
  const from = zoneOfNode(plan, ev, nodeId);
  if (from === null) return { kind: 'reject', msg: say('auto-step', { title: node.title }), rules: [], preview: null };
  if (from === to) return { kind: 'none' };
  const intents = intentsFor(plan, ev, nodeId, to);
  const preview = () => previewTransition(plan, input.state, ev.now, { nodeId, to: PROGRESS_OF_COLUMN[to] }, input.lineStates ?? {});
  if (!intents) {
    const p = preview();
    const code = node.kind === 'decision' && to === 'done' ? 'choose-needed' : 'state-not-allowed';
    return { kind: 'reject', msg: say(code, { title: node.title, status: PROGRESS_OF_COLUMN[to] }), rules: p.forbidden, preview: p };
  }
  const first = intents[0] as Intent;
  // The second intent of a pair (uncheck → start) is checked again when it is sent: only the first one
  // can be judged on the state of now
  const r = planIntent(plan, ev, first);
  // The late and the input dialogs of the normal flow ask by themselves
  if (r.needsLateConfirm || r.needsInput) return { kind: 'intents', intents, to };
  if (!r.rejected) {
    // «Usar los avisos y acciones de forzado cuando haya … fechas incoherentes»: a date the move goes against
    const p = preview();
    const dates = p.exceptionsNeeded.filter((x) => DATE_RULES.has(x));
    return dates.length ? { kind: 'confirm', intents, to, rules: dates, preview: p } : { kind: 'intents', intents, to };
  }
  // Refused as a normal transition: would a confirmed exception allow it?
  const p = preview();
  if (p.allowed && !p.forbidden.length && p.exceptionsNeeded.length) return { kind: 'force', to, preview: p };
  return { kind: 'reject', msg: r.msg, rules: p.forbidden.length ? p.forbidden : p.brokenRules, preview: p };
}

/* ───────────── Keyboard: the next column, the next card ───────────── */

const COLUMNS: readonly KanbanColumn[] = ['todo', 'doing', 'done'];

/** The column at `dir` of a zone (the closed zone moves back into Por hacer); null at the ends */
export function adjacentColumn(zone: KanbanZone, dir: -1 | 1): KanbanColumn | null {
  if (zone === 'closed') return dir < 0 ? null : 'todo';
  const i = COLUMNS.indexOf(zone);
  return COLUMNS[i + dir] ?? null;
}

/**
 * The window of cards drawn in a column so that `focusUid` (a card reached by keyboard, search or a
 * remote change) is inside it: never fewer than `size`, grown by whole windows.
 */
export function windowFor(cards: readonly KanbanCard[], shown: number, size: number, focusUid: string | null): number {
  const base = Math.max(size, shown);
  if (!focusUid) return base;
  const i = cards.findIndex((c) => c.uid === focusUid);
  if (i < base) return base;
  return Math.ceil((i + 1) / size) * size;
}
