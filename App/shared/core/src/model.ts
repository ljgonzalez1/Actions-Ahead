import type { FundSpec, MoneySpec, PartialSpec, QuotaSpec, MetricsRecord } from './metrics.ts';
import { START_KEY, START_LANE as START_LANE_ID, type LinePriority } from '@plan/config';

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
  | 'decision' // single- or multi-route choice, with independently reversible discards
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
  /** Exact partial-quantity threshold. Only valid on a partial step. */
  atLeast?: string | null;
  /** Confirmed payment threshold. Only valid on a money step. */
  paidAtLeast?: string | null;
}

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
  | { type: 'calc'; base: DateBase; offsets: DateOffset[]; src: string; zone?: string }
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

/** A directed block emitted by a controller, independently of the controlled node's dependencies. */
export interface BlockRule {
  targets: Array<{ kind: 'step' | 'line'; uid: string }>;
  reason: string;
  when: 'doing' | 'window';
  from: DateExpr | null;
  until: DateExpr | null;
}

/** Exclusive resource lease: an active member prevents other members from starting. */
export interface XorRule {
  group: string;
  when: 'doing' | 'window';
  from: DateExpr | null;
  until: DateExpr | null;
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
  /** Stable option identity, retained through label changes when supplied in the plan. */
  uid: string;
  label: string;
  note: string | null;
  /** The option can no longer be chosen after this date (unless chosen before) */
  hard: DateExpr | null;
  /** Detour: choosing it does not discard the other branches. null = automatic (branches of a loop) */
  exception: boolean | null;
}

/** State declared in the document (applied to the database when the declaration changes) */
export type WorkPhase = "doing" | "cancelled";

export interface DeclaredState {
  metrics?: MetricsRecord;
  phase?: WorkPhase | null;
  checked?: boolean;
  choice?: string | null;
  /** Option labels in a YAML declaration. */
  choices?: string[];
  discarded?: string[];
  value?: string | null;
  /** When it was done (ISO). Without it, the moment the declaration is applied is used */
  doneAt?: string;
  /** Items of its checklist marked done in the file (ids of the items without sub-items) */
  checklist?: string[];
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
  priority?: LinePriority;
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
  blocks: BlockRule | null;
  xor: XorRule | null;
  /** When completed, goes back to this step and restarts the loop */
  restarts: string | null;
  /** Notes: the step it accompanies */
  annotates: string | null;
  options: OptionDef[] | null;
  selection: 'single' | 'multiple';
  timing: Timing;
  input: InputSpec | null;
  /** Optional checklist: every item must be done before the step can be completed */
  checklist: ChecklistItem[] | null;
  quota?: QuotaSpec | null;
  partial?: PartialSpec | null;
  money?: MoneySpec | null;
  declared: DeclaredState | null;
  series: { of: string; n: number; total: number } | null;
  src: SourcePath | null;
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
  timezone?: string;
  /** Step meaning «plan accomplished» */
  objective: string | null;
  /** ISO workdays (1 = Monday … 7 = Sunday) */
  workdays: number[];
  holidays: string[];
  funds?: FundSpec[];
  tabs: TabDef[];
  lanes: LaneDef[];
  tasks: TaskDef[];
  timeline: TimelineDef[];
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
  uid: string;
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
  timezone?: string;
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
  gates?: string[];
  groups?: GroupIndex;
  uidToId: Record<string, string>;
  timeline: TimelineDef[];
  maxRank: number;
  workdays: number[];
  holidays: string[];
  funds?: FundSpec[];
}

/* ───────────────────────── Stored state ───────────────────────── */

export interface NodeRecord {
  phase?: WorkPhase | null;
  checked: boolean;
  choice: string | null;
  /** Stable option UIDs. Old records only carry `choice`. */
  choices?: string[];
  discarded?: string[];
  value: string | null;
  iteration: number;
  doneAt: string | null;
  /** The user accepted that this step failed (its affected route stops being highlighted) */
  failedAck: string | null;
  updatedAt: string | null;
  /** Checklist: the items (without sub-items) that are done */
  checklist?: string[];
  /** Quantitative progress, audit histories and confirmed transactions. */
  metrics?: MetricsRecord;
}

export type StateMap = Readonly<Record<string, NodeRecord | undefined>>;

/** View state of a line stored in the database (archived, cancelled and color belong to the plan) */
export interface LineState {
  collapsed: boolean;
  updatedAt: string | null;
}

export type LineStateMap = Readonly<Record<string, LineState | undefined>>;

export interface NodePatch {
  phase?: WorkPhase | null;
  checked?: boolean;
  choice?: string | null;
  /** Replace the complete selection/discard set, by option UID. */
  choices?: string[];
  discarded?: string[];
  value?: string | null;
  iteration?: number;
  failedAck?: boolean;
  /** Explicit completion date (declared state). Clients do not send it */
  doneAt?: string;
  /** The done items of the checklist (all of them, replacing the previous list) */
  checklist?: string[];
  metrics?: MetricsRecord;
}

export type OpAction = 'check' | 'uncheck' | 'choose' | 'unchoose' | 'discard' | 'restore' | 'value' | 'loop' | 'undo' | 'ack' | 'checklist';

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
