import type { QuotaSpec, PartialSpec, MoneySpec, FundSpec, MetricsRecord } from '../metrics.ts';
import type { LinePriority } from '@plan/config';
import type { StepType } from './spec.ts';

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
  | { all?: RequirementDoc; any?: RequirementDoc[]; step?: string; label?: string; style?: 'critical' | 'normal'; at_least?: string; paid_at_least?: string };

export interface OptionDoc {
  uid?: string;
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
  metrics?: MetricsRecord;
  phase?: "doing" | "cancelled";
  done?: boolean;
  at?: DateText;
  choice?: string | null;
  choices?: string[];
  discarded?: string[];
  value?: DateText | null;
}

export interface LinkDoc {
  text?: string;
  url: string;
}

/** Targets are persistent identities, not mutable YAML keys. */
export interface BlockRuleDoc {
  targets: Array<{ step?: string; line?: string }>;
  reason?: string;
  when?: 'doing' | 'window';
  from?: DateText;
  until?: DateText;
}

export interface XorRuleDoc {
  group: string;
  when?: 'doing' | 'window';
  from?: DateText;
  until?: DateText;
}

export interface StepDoc {
  priority?: LinePriority;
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
  selection?: 'single' | 'multiple';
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
  blocks?: BlockRuleDoc;
  xor?: XorRuleDoc;
  address?: string;
  links?: Array<string | LinkDoc>;
  contacts?: string[];
  /** Optional checklist (the progress, «done», is kept in the database like «state») */
  checklist?: Array<string | ChecklistItemDoc>;
  quota?: QuotaSpec;
  partial?: PartialSpec;
  money?: MoneySpec;
  state?: string | boolean | StateDoc;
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
  funds?: FundSpec[];
}

export interface PlanDocument {
  format: number;
  /** Uploads only: «lines» replaces just the lines present in the file */
  mode?: 'full' | 'lines';
  /** Uploads only (with mode: lines): keys of the lines to delete */
  remove_lines?: string[];
  plan: PlanInfoDoc;
  /** Files only (stored in the table tabs) */
  tabs?: TabDoc[];
  timeline?: TimelineDoc[];
  lines: LineDoc[];
}

/** Keys of a step that the editor can change (everything but the identity) */
export type StepFields = Omit<StepDoc, 'uid'>;
export type LineFields = Omit<LineDoc, 'uid' | 'steps'>;
