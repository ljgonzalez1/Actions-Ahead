import { START_KEY, START_LANE as START_LANE_ID, type BlockActivation, type DecisionSelection, type LinePriority, type Priority } from '@plan/config';
import type { MoneyEntry, MoneySpec } from './quantity/money.ts';
import type { Contribution, QuantitySpec } from './quantity/quantity.ts';
import type { CountGoalRule } from './recurrence/goals.ts';
import type { OccurrenceResults } from './recurrence/results.ts';
import type { RecurrenceRule } from './recurrence/series.ts';

/**
 * Plan model (format 8).
 *
 *   PlanDocument (canonical JSON, stored in the database; YAML on upload/download)
 *      ──(file/load.ts)──▶ PlanDefinition ──(engine/compile.ts)──▶ CompiledPlan
 *                          (expressions parsed)                    (engine, diagram)
 *
 * Identity: every line and step has a `uid` (64 random [A-Za-z0-9] characters) that is its identity
 * in the database. The `id` (a short key such as HOME_VISIT) is only used to refer to it from other
 * steps; it may change without losing progress as long as the uid stays.
 *
 * The order of lines and steps in the document does not change the result.
 */

export type NodeKind =
  | 'start' // implicit start of the plan (added by the compiler; shows the current date and time)
  | 'task' // checkable action
  | 'wait' // waiting for a third party
  | 'decision' // exactly one option is chosen
  | 'junction' // explicit merge of routes (automatic)
  | 'milestone' // milestone/result (automatic)
  | 'doc' // document to obtain (checkable)
  | 'cloud' // uncertainty to clear up (checkable)
  | 'note'; // informative note

export type EdgeKind =
  | 'flow' // normal requirement (blocks)
  | 'strong' // critical requirement (blocks, highlighted)
  | 'soft' // suggested order (does not block)
  | 'link'; // annotation (note ↔ step)

/* ───────────────────────── Expressions ───────────────────────── */

/** Elementary requirement: a step done, or a decision with a given option chosen */
export interface ReqAtom {
  id: string;
  /** When set: decision `id` must have this option chosen */
  option: string | null;
  /** Text drawn on the edge */
  label: string | null;
  /** Critical edge (thicker) */
  strong: boolean;
  /**
   * v0.8.1 (AP2_PARCIAL_MODELO, AP2_DINERO_MODELO): partial requirement «ID>=40» (units of its quantity
   * or money) or «ID>=40%» (of the required amount), inclusive. Absent: the step must be done.
   */
  min?: ReqThreshold | null;
  /** v0.8.1: «ID.available»: the free money of a money step covers its amount (without paying it) */
  measure?: 'available' | null;
}

/** Explicit threshold of a partial requirement (inclusive) */
export type ReqThreshold = { amount: number; percent: false } | { amount: number; percent: true };

/** «not»: the step is not done yet (or the option is not chosen). Used by blocked_if */
export type ReqExpr = { op: 'all'; items: ReqExpr[] } | { op: 'any'; items: ReqExpr[] } | { op: 'not'; item: ReqExpr } | { op: 'atom'; atom: ReqAtom };

export type DateUnit = 'min' | 'h' | 'd' | 'bd' | 'w' | 'mo' | 'y';

export interface DateOffset {
  n: number;
  unit: DateUnit;
}

/**
 * Fields of another step a date can refer to:
 *   ID → date (start of the range) · ID.end → end of the range (or date + duration)
 *   ID.not_before · ID.due · ID.deadline · ID.auto · ID.value (entered date) · ID.done (when it was checked)
 */
export type DateField = 'date' | 'end' | 'notBefore' | 'due' | 'deadline' | 'auto' | 'value' | 'done';

export type DateBase =
  | { type: 'abs'; iso: string; dateOnly: boolean }
  | { type: 'ref'; id: string; field: DateField }
  | { type: 'today' }
  | { type: 'start' };

export type DateExpr =
  | { type: 'calc'; base: DateBase; offsets: DateOffset[]; src: string }
  /** List: the first date that can be computed is used */
  | { type: 'first'; items: DateExpr[]; src: string };

export interface Duration {
  offsets: DateOffset[];
  src: string;
}

/* ───────────────────────── Definition ───────────────────────── */

export interface LinkRef {
  label: string;
  url: string;
}

export interface Timing {
  /** Scheduled (start of the range when it is a range) */
  date: DateExpr | null;
  /** End of the scheduled range */
  dateEnd: DateExpr | null;
  /** Duration of the activity (the end is date + duration when there is no range) */
  duration: Duration | null;
  notBefore: DateExpr | null;
  /** Soft deadline: warns, does not block */
  due: DateExpr | null;
  /** Hard deadline: when it passes without completion, the step fails */
  hard: DateExpr | null;
  /** Completes by itself on this date (waits) */
  auto: DateExpr | null;
  /** Window in which the answer is expected (uncertain) */
  expectFrom: DateExpr | null;
  expectTo: DateExpr | null;
  /** Validity from completion */
  validity: Duration | null;
}

export interface InputSpec {
  type: 'date';
  label: string;
  required: boolean;
  min: DateExpr | null;
  max: DateExpr | null;
  help: string | null;
}

export interface OptionDef {
  label: string;
  note: string | null;
  /** The option can no longer be chosen after this date (unless chosen before) */
  hard: DateExpr | null;
  /** Detour: choosing it does not discard the other branches. null = automatic (branches of a loop) */
  exception: boolean | null;
}

/** State declared in the document (applied to the database when the declaration changes) */
export interface DeclaredState {
  checked?: boolean;
  choice?: string | null;
  value?: string | null;
  /** When it was done (ISO). Without it, the moment the declaration is applied is used */
  doneAt?: string;
  /** Items of its checklist marked done in the file (ids of the items without sub-items) */
  checklist?: string[];
  /** v0.8.1 (AP2_HACIENDO_MODELO, AP2_CANCELAR_NODO, AP2_FORZAR_ESTADO): persisted phase besides done */
  phase?: ProgressPhase | null;
  /** v0.8.1: when it entered «doing» (ISO) */
  startedAt?: string;
  /** v0.8.1: decisions with several routes: the chosen options (AP2_DEC_RUTAS_MODELO) */
  chosen?: string[];
  /** v0.8.1: discarded options, apart from the chosen ones (AP2_DEC_DESCARTAR_MODELO) */
  discarded?: string[];
  /** v0.8.1: a decision with several routes whose selection is confirmed as complete */
  closed?: boolean;
  /** v0.8.1: contributions of a quantity (AP2_PARCIAL_MODELO) */
  contributions?: Contribution[];
  /** v0.8.1: money ledger of the step (AP2_DINERO_MODELO) */
  money?: MoneyEntry[];
  /** v0.8.1: results of the occurrences of a recurring step, by occurrence key (AP2_REC_CUMPLIMIENTO) */
  occurrences?: OccurrenceResults;
  /** v0.8.1: attempts of a retry loop (AP2_BUCLE_SALIDA) */
  attempts?: AttemptRecord[];
}

/**
 * v0.8.1: the persisted phase of a step that is not simply pending or done (`checked`):
 *   doing     → started (AP2_HACIENDO_MODELO): a requirement that needs it done stays pending
 *   cancelled → cancelled by the user (AP2_CANCELAR_NODO): different from failed and from done
 *   failed    → marked as failed by the user (forced, AP2_FORZAR_ESTADO)
 */
export type ProgressPhase = 'doing' | 'cancelled' | 'failed';

/** One attempt of a retry loop (AP2_BUCLE_SALIDA): the history is kept */
export interface AttemptRecord {
  /** 1, 2, 3… */
  n: number;
  outcome: 'failed' | 'done' | 'cancelled';
  /** ISO instant */
  at: string;
}

/**
 * A confirmed exception (AP2_FORZAR_ESTADO): the rules the person accepted to break when forcing
 * the state (e.g. «requirements», «deadline», «not-before», «checklist»), when and why.
 */
export interface StateException {
  rules: string[];
  at: string;
  reason?: string | null;
}

/** v0.8.1 retry loop on the same step with a reachable exit (AP2_BUCLE_SALIDA) */
export interface RetryRule {
  /** Steps it continues to when it succeeds (they require it) */
  exits: string[];
  /** Exit by condition: when it holds, the step completes by itself */
  until: ReqExpr | null;
  /** Attempts allowed (bounded work); past it the step fails */
  maxAttempts: number;
}

/** A target of a blocking event: a whole line or one step (by key; the uid is resolved when compiling) */
export interface BlockTarget {
  kind: 'line' | 'step';
  id: string;
}

/** v0.8.1 blocking event (AP2_BLOQUEO_MODELO): while active it blocks the actions of its targets */
export interface BlockRule {
  targets: BlockTarget[];
  reason: string | null;
  /** «doing»: from entering doing until leaving it · «window»: its confirmed range [from, to) */
  activation: BlockActivation;
}

/** v0.8.1 group (box) of steps and sub-groups (AP2_SUBOBJ_MODELO): containment, not a requirement */
export interface GroupDef {
  uid: string;
  id: string;
  name: string;
  description: string | null;
  /** Key of the group that contains it (null = top level) */
  parent: string | null;
  order: number | null;
  src: SourcePath | null;
}

/**
 * An item of the optional checklist of a step (APP_CHECKLIST), with its sub-items (up to
 * PLAN_LIMITS.checklistDepth levels). An item with sub-items is done when all of them are; the
 * progress keeps only the items without sub-items that are done.
 */
export interface ChecklistItem {
  /** Stable within its step (the progress refers to it) */
  id: string;
  text: string;
  items: ChecklistItem[];
}

/** Path inside the document, to locate problems (and the line and column of a YAML file) */
export type SourcePath = Array<string | number>;

export interface TaskDef {
  /** Stable identity (64 [A-Za-z0-9] characters) */
  uid: string;
  /** Key for references (requires, dates…) */
  id: string;
  /** Key of the line the step belongs to */
  lane: string;
  /** Other lines the step is shared with (it counts in them and shows their colors) */
  shared: string[];
  title: string;
  /** Short text in the diagram (may contain line breaks) */
  text: string;
  kind: NodeKind;
  description: string | null;
  tags: string[];
  address: string | null;
  links: LinkRef[];
  contacts: string[];
  req: ReqExpr | null;
  soft: string[];
  /** Manual block (reason; '' = no reason) */
  block: string | null;
  /** Conditional block */
  blockIf: ReqExpr | null;
  /** When completed, goes back to this step and restarts the loop */
  restarts: string | null;
  /** Notes: the step it accompanies */
  annotates: string | null;
  options: OptionDef[] | null;
  timing: Timing;
  input: InputSpec | null;
  /** Optional checklist: every item must be done before the step can be completed */
  checklist: ChecklistItem[] | null;
  declared: DeclaredState | null;
  series: { of: string; n: number; total: number } | null;
  src: SourcePath | null;
  /* ── v0.8.1 (format 8): optional so that older literals keep compiling; absent = null ── */
  /** Own priority (AP2_PRIORIDAD_EDITAR); null = inherits the priority of its line */
  priority?: Priority | null;
  /** Key of the group (box) it belongs to (AP2_SUBOBJ_MODELO) */
  group?: string | null;
  /** Decisions: one route or several (AP2_DEC_RUTAS_MODELO); default single */
  selection?: DecisionSelection;
  /** Partial quantity (AP2_PARCIAL_MODELO) */
  quantity?: QuantitySpec | null;
  /** Money required (AP2_DINERO_MODELO) */
  money?: MoneySpec | null;
  /** Recurrence: ONE step with a series of occurrences (AP2_REC_MODELO, AP2_BUCLE_RECURRENTE) */
  recurrence?: RecurrenceRule | null;
  /** Goal «n successes in m opportunities» of its recurrence (AP2_MATH_CUENTAS) */
  goal?: CountGoalRule | null;
  /** Retry loop on itself with an exit (AP2_BUCLE_SALIDA) */
  retry?: RetryRule | null;
  /** Blocking event (AP2_BLOQUEO_MODELO) */
  blocks?: BlockRule | null;
  /** XOR group key: at most one active occupant (AP2_BLOQUEO_MODELO) */
  exclusive?: string | null;
}

export interface LaneColor {
  hue: number;
  chroma: number;
}

export interface LaneDef {
  uid: string;
  id: string;
  name: string;
  description: string | null;
  /** Step whose completion completes the line */
  objective: string | null;
  /** Column position (lower = further left) */
  order: number | null;
  /** Color asked for in the document (otherwise derived from the uid) */
  color: LaneColor | null;
  priority: LinePriority;
  /** Keys of the tabs the line belongs to (besides the main tab) */
  tabs: string[];
  archived: boolean;
  cancelled: boolean;
  src: SourcePath | null;
}

/** A tab: a group of lines about one topic (the main tab, with every line, is implicit) */
export interface TabDef {
  uid: string;
  id: string;
  name: string;
  /** Font Awesome icon name (see TAB_ICONS) */
  icon: string | null;
  color: LaneColor | null;
  order: number | null;
  src: SourcePath | null;
}

export type TimelineKind = 'start' | 'task' | 'deadline' | 'soft-deadline' | 'expected' | 'horizon';

/** Context date of the root («timeline»): not a step */
export interface TimelineDef {
  date: DateExpr;
  until: DateExpr | null;
  label: string;
  node: string | null;
  kind: TimelineKind;
  src: SourcePath | null;
}

export interface PlanDefinition {
  format: number;
  uid: string;
  title: string;
  subtitle: string | null;
  /** Base date of relative dates («start + 2 w») */
  start: string | null;
  /** Step meaning «plan accomplished» */
  objective: string | null;
  /** ISO workdays (1 = Monday … 7 = Sunday) */
  workdays: number[];
  holidays: string[];
  tabs: TabDef[];
  lanes: LaneDef[];
  tasks: TaskDef[];
  timeline: TimelineDef[];
  /** v0.8.1: IANA zone of the plan (recurrences without a zone use it); null = UTC */
  zone?: string | null;
  /** v0.8.1: groups (boxes) of steps (AP2_SUBOBJ_MODELO) */
  groups?: GroupDef[];
}

/* ───────────────────────── Compiled ───────────────────────── */

/** Reserved key of the implicit start */
export const START_ID = START_KEY;
/** Internal line of the start (not a line of the document) */
export const START_LANE = START_LANE_ID;

export interface PlanNode extends TaskDef {
  label: string;
  auto: boolean;
  checkable: boolean;
  /** Time step (0 = start). Same rank = may happen at the same time */
  rank: number;
  topo: number;
  /** Stable order (does not depend on the order in the document) */
  order: number;
}

export interface PlanEdge {
  index: number;
  from: string;
  to: string;
  label: string | null;
  kind: EdgeKind;
  /** Return edge of a loop (`restarts`) */
  back: boolean;
  /** Decision option this edge stands for */
  option: string | null;
  /** Edge drawn from the start to steps without requirements (not a requirement) */
  implicit: boolean;
}

export interface PlanLane {
  uid: string;
  id: string;
  name: string;
  description: string | null;
  objective: string | null;
  /** Color: the document's or the one derived from the uid */
  hue: number;
  chroma: number;
  /** Color derived from the uid (to go back to «automatic») */
  autoHue: number;
  order: number;
  priority: LinePriority;
  /** Keys of the tabs the line belongs to (besides the main tab) */
  tabs: string[];
  archived: boolean;
  cancelled: boolean;
  /** Internal line of the start */
  synthetic: boolean;
}

export interface DecisionOption {
  label: string;
  exception: boolean;
  hard: DateExpr | null;
  note: string | null;
}

export interface PlanLoop {
  edge: number;
  head: string;
  tail: string;
  members: string[];
}

export interface CompiledPlan {
  uid: string;
  title: string;
  tabs: TabDef[];
  subtitle: string | null;
  start: string | null;
  objective: string | null;
  nodes: Record<string, PlanNode>;
  topo: string[];
  edges: PlanEdge[];
  lanes: PlanLane[];
  /** Diagram columns (one per line, in order; the first one is the start's) */
  columns: string[][];
  /** Incoming edges (without loop returns or annotations) */
  inEdges: Record<string, number[]>;
  /** Outgoing edges (including loop returns) */
  out: Record<string, number[]>;
  decisions: Record<string, DecisionOption[]>;
  loops: PlanLoop[];
  loopByTail: Record<string, PlanLoop>;
  uidToId: Record<string, string>;
  timeline: TimelineDef[];
  maxRank: number;
  workdays: number[];
  holidays: string[];
  /** v0.8.1: IANA zone of the plan (null = UTC) */
  zone?: string | null;
  /** v0.8.1: groups (boxes), by key, in their order (AP2_SUBOBJ_MODELO) */
  groups?: Record<string, GroupDef>;
  /** v0.8.1: XOR groups: key → member steps (AP2_BLOQUEO_MODELO) */
  exclusives?: Record<string, string[]>;
}

/* ───────────────────────── Stored state ───────────────────────── */

export interface NodeRecord {
  checked: boolean;
  choice: string | null;
  value: string | null;
  iteration: number;
  doneAt: string | null;
  /** The user accepted that this step failed (its affected route stops being highlighted) */
  failedAck: string | null;
  updatedAt: string | null;
  /** Checklist: the items (without sub-items) that are done */
  checklist?: string[];
  /* ── progress fields (optional: absent = the plain checked/unchecked meaning) ── */
  /** Phase besides done/pending: doing, cancelled or failed (AP2_HACIENDO_MODELO, AP2_CANCELAR_NODO) */
  phase?: ProgressPhase | null;
  /** When it entered «doing» the last time (ISO); kept after it is done (history) */
  startedAt?: string | null;
  /** When it was cancelled or marked as failed (ISO) */
  phaseAt?: string | null;
  /** Decisions with several routes: the chosen options */
  chosen?: string[];
  /** Discarded options (never chosen ones) */
  discarded?: string[];
  /** A decision with several routes whose selection is complete */
  closed?: boolean;
  /** Contributions of a quantity */
  contributions?: Contribution[];
  /** Money ledger */
  money?: MoneyEntry[];
  /** Results of the occurrences of a recurring step */
  occurrences?: OccurrenceResults;
  /** Attempts of a retry loop */
  attempts?: AttemptRecord[];
  /** Exception confirmed when the state was forced (AP2_FORZAR_ESTADO) */
  exception?: StateException | null;
}

export type StateMap = Readonly<Record<string, NodeRecord | undefined>>;

/** View state of a line stored in the database (archived, cancelled and color belong to the plan) */
export interface LineState {
  collapsed: boolean;
  updatedAt: string | null;
}

export type LineStateMap = Readonly<Record<string, LineState | undefined>>;

export interface NodePatch {
  checked?: boolean;
  choice?: string | null;
  value?: string | null;
  iteration?: number;
  failedAck?: boolean;
  /** Explicit completion date (declared state). Clients do not send it */
  doneAt?: string;
  /** The done items of the checklist (all of them, replacing the previous list) */
  checklist?: string[];
  /* ── v0.8.1 ── */
  /** null = back to pending/done without phase */
  phase?: ProgressPhase | null;
  chosen?: string[];
  discarded?: string[];
  closed?: boolean;
  contributions?: Contribution[];
  money?: MoneyEntry[];
  /** Results of the given occurrences (merged by key) */
  occurrences?: OccurrenceResults;
  attempts?: AttemptRecord[];
  exception?: StateException | null;
}

export type OpAction =
  | 'check'
  | 'uncheck'
  | 'choose'
  | 'unchoose'
  | 'value'
  | 'loop'
  | 'undo'
  | 'ack'
  | 'checklist'
  // v0.8.1
  | 'start'
  | 'pause'
  | 'cancel'
  | 'uncancel'
  | 'fail'
  | 'force'
  | 'discard'
  | 'restore'
  | 'close'
  | 'quantity'
  | 'money'
  | 'occurrence'
  | 'attempt';

export interface Op {
  /** Step uid (or its key, which the server translates) */
  nodeId: string;
  patch: NodePatch;
  action?: OpAction;
}

export const EMPTY_RECORD: NodeRecord = Object.freeze({
  checked: false,
  choice: null,
  value: null,
  iteration: 0,
  doneAt: null,
  failedAck: null,
  updatedAt: null,
});

export const EMPTY_LINE_STATE: LineState = Object.freeze({
  collapsed: false,
  updatedAt: null,
});

export const EMPTY_TIMING: Timing = Object.freeze({
  date: null,
  dateEnd: null,
  duration: null,
  notBefore: null,
  due: null,
  hard: null,
  auto: null,
  expectFrom: null,
  expectTo: null,
  validity: null,
});
