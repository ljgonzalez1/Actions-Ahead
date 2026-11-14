import type { BlockActivation, DecisionSelection, LinePriority, Priority, ProgressStatus } from '@plan/config';
import type { DeleteKind, StepType, UploadMode } from './spec.ts';

/**
 * Canonical plan document: the normalized form of tasks.yaml (English keys only). It is what the
 * editor changes with operations and what is written back as YAML. Expressions and dates keep the
 * text the user wrote; they are parsed by the loader.
 *
 * The database stores it without the parts that have their own tables: tabs (and the tabs of each
 * line) and the progress declared in «state». A file being uploaded or downloaded carries them.
 */

export type DateText = string;

export type RequirementDoc =
  | string
  | RequirementDoc[]
  | { all?: RequirementDoc; any?: RequirementDoc[]; step?: string; label?: string; style?: 'critical' | 'normal' };

export interface OptionDoc {
  name: string;
  note?: string;
  expires?: DateText;
  detour?: boolean;
}

export interface InputDoc {
  type?: 'date';
  label: string;
  required?: boolean;
  min?: DateText;
  max?: DateText;
  help?: string;
}

export interface RepeatDoc {
  times: number;
  every?: string;
  chained?: boolean;
  title?: string;
}

export interface StateDoc {
  /** v0.8.3: pending | doing | done | cancelled | failed */
  status?: ProgressStatus;
  done?: boolean;
  at?: DateText;
  /** v0.8.3: when it entered «doing» */
  started_at?: DateText;
  choice?: string | null;
  /** v0.8.3: decisions with «selection: multiple» */
  chosen?: string[];
  discarded?: string[];
  closed?: boolean;
  value?: DateText | null;
  /** v0.8.3 quantities and money */
  achieved?: number;
  contributions?: ContributionDoc[];
  money?: MoneyEntryDoc[];
  /** v0.8.3 occurrences of a recurring step */
  occurrences?: OccurrenceDoc[];
  /** v0.8.3 attempts of a retry loop */
  attempts?: AttemptDoc[];
}

export interface ContributionDoc {
  id: string;
  amount: number;
  at?: DateText;
  note?: string;
}

export interface MoneyEntryDoc {
  id: string;
  kind: 'available' | 'reserved' | 'paid' | 'expected';
  amount: string | number;
  currency?: string;
  rate?: string | number;
  rate_date?: DateText;
  at?: DateText;
  note?: string;
}

export interface OccurrenceDoc {
  key: DateText;
  status: ProgressStatus;
  at?: DateText;
}

export interface AttemptDoc {
  n: number;
  outcome: 'failed' | 'done' | 'cancelled';
  at?: DateText;
}

export interface QuantityDoc {
  unit: string;
  required: number;
}

export interface MoneyDoc {
  currency: string;
  amount: string | number;
  mode?: 'payment' | 'funds';
}

export interface RecurrenceDoc {
  every: string;
  on?: Array<string | number>;
  from: DateText;
  until?: DateText;
  count?: number;
  duration?: string;
  zone?: string;
  exceptions?: Array<{ original: DateText; moved_to?: DateText; cancelled?: boolean }>;
  goal?: { successes: number; of?: number; period?: string };
}

export interface RetryDoc {
  exit?: string[];
  until?: RequirementDoc;
  max_attempts?: number;
}

export interface BlocksDoc {
  targets: string[];
  reason?: string;
  when?: BlockActivation;
}

export interface LinkDoc {
  text?: string;
  url: string;
}

export interface StepDoc {
  uid: string;
  id: string;
  type?: StepType;
  title: string;
  label?: string;
  description?: string;
  tags?: string[];
  requires?: RequirementDoc;
  suggested?: string[];
  shared_with?: string[];
  options?: Array<string | OptionDoc>;
  date?: DateText | { from: DateText; to?: DateText };
  duration?: string | number;
  not_before?: DateText | DateText[];
  due?: DateText | DateText[];
  deadline?: DateText | DateText[];
  auto_complete?: DateText | DateText[];
  expected?: { from?: DateText; to?: DateText } | DateText;
  validity?: string | number;
  input?: InputDoc | string | boolean;
  repeat?: RepeatDoc | number;
  restarts?: string;
  annotates?: string;
  blocked?: boolean | string;
  blocked_if?: RequirementDoc;
  address?: string;
  links?: Array<string | LinkDoc>;
  contacts?: string[];
  /** Optional checklist (the progress, «done», is kept in the database like «state») */
  checklist?: Array<string | ChecklistItemDoc>;
  state?: string | boolean | StateDoc;
  /* ── v0.8.3 (format 0.8.3) ── */
  priority?: Priority;
  group?: string;
  selection?: DecisionSelection;
  quantity?: QuantityDoc;
  money?: MoneyDoc;
  recurrence?: RecurrenceDoc;
  retry?: RetryDoc;
  blocks?: BlocksDoc;
  exclusive?: string;
}

export interface ChecklistItemDoc {
  id?: string;
  text: string;
  done?: boolean;
  items?: Array<string | ChecklistItemDoc>;
}

export interface LineDoc {
  uid: string;
  id: string;
  name: string;
  description?: string;
  goal?: string;
  order?: number;
  color?: string | number;
  priority?: LinePriority;
  /** Keys of the tabs the line belongs to (files only: stored in the tables tabs / tab_lines) */
  tabs?: string[];
  archived?: boolean;
  cancelled?: boolean;
  steps: StepDoc[];
}

export interface TimelineDoc {
  date: DateText;
  end?: DateText;
  text: string;
  kind?: 'context' | 'event' | 'deadline';
  step?: string;
}

export interface TabDoc {
  uid: string;
  id: string;
  name: string;
  icon?: string;
  color?: string | number;
  order?: number;
}

export interface PlanInfoDoc {
  uid: string;
  title: string;
  subtitle?: string;
  start?: DateText;
  goal?: string;
  workdays?: Array<string | number>;
  holidays?: DateText[];
  /** v0.8.3: IANA zone */
  zone?: string;
}

/** v0.8.3 group (box) of steps and sub-groups (AP2_SUBOBJ_MODELO) */
export interface GroupDoc {
  uid: string;
  id: string;
  name: string;
  description?: string;
  parent?: string;
  order?: number;
}

/** v0.8.3 header of a part (AP2_YAML_PARTES_FORMATO) */
export interface PartHeaderDoc {
  plan: string;
  delivery: string;
  name: string;
  index: number;
  total: number;
}

/** v0.8.3 footer of a part: the last key of the file */
export interface PartFooterDoc {
  delivery: string;
  index: number;
  total: number;
  steps: number;
  lines?: number;
}

/** v0.8.3 explicit deletion of an update (AP2_ACTUALIZAR_SIN_BORRAR) */
export interface DeleteDoc {
  uid: string;
  kind: DeleteKind;
  id?: string;
}

export interface PlanDocument {
  format: string;
  /** Files of a delivery in parts only (v0.8.3) */
  part?: PartHeaderDoc;
  /** Uploads only: «update» creates or changes what the file names and keeps what is absent */
  mode?: UploadMode;
  /** Uploads only (with mode: update): explicit deletions by uid */
  delete?: DeleteDoc[];
  plan: PlanInfoDoc;
  /** Files only (stored in the table tabs) */
  tabs?: TabDoc[];
  /** v0.8.3 groups (boxes) */
  groups?: GroupDoc[];
  timeline?: TimelineDoc[];
  lines: LineDoc[];
  /** v0.8.3: owner-only private sections of a full export (never part of the plan data) */
  private?: Record<string, unknown>;
  /** Files of a delivery in parts only (v0.8.3): the last key */
  end?: PartFooterDoc;
}

/** Keys of a step that the editor can change (everything but the identity) */
export type StepFields = Omit<StepDoc, 'uid'>;
export type LineFields = Omit<LineDoc, 'uid' | 'steps'>;
