import type { LinePriority } from '@plan/config';
import type { AmountRules, Funds, Quantity } from '../engine/quantities.ts';
import type { StepType } from './spec.ts';
import type { DecisionMode, DecisionState, StateExceptions, WorkPhase } from '../model.ts';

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
  timezone?: string;
  times: number;
  successes?: number;
  closes?: DateText;
  occurrences?: Array<{ n: number; date?: DateText | { from: DateText; to?: DateText }; state?: StateDoc | string | boolean }>;
  every?: string;
  chained?: boolean;
  title?: string;
}

export interface StateDoc {
  phase?: WorkPhase;
  exceptions?: StateExceptions;
  timer_paused?: boolean;
  done?: boolean;
  at?: DateText;
  started_at?: DateText;
  choice?: string | null;
  decision?: DecisionState;
  value?: DateText | null;
}

export interface LinkDoc {
  text?: string;
  url: string;
}

export interface StepDoc {
  priority?: LinePriority;
  group?: { container?: boolean; parent?: string; order?: number };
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
  decision_mode?: DecisionMode;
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
  quantity?: Quantity;
  funds?: Funds;
  amounts?: AmountRules;
  gate?: { mode: 'doing' | 'scheduled'; targets?: string[]; exclusive?: string; reason?: string };
  address?: string;
  links?: Array<string | LinkDoc>;
  contacts?: string[];
  /** Optional checklist (the progress, «done», is kept in the database like «state») */
  checklist?: Array<string | ChecklistItemDoc>;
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
  timezone?: string;
  goal?: string;
  workdays?: Array<string | number>;
  holidays?: DateText[];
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
