import { PLAN_LIMITS, type LinePriority } from '@plan/config';
import { isoOf, type CompiledPlan, type Evaluation, type Issue } from '@plan/core';
import type { Messages } from '@plan/i18n';
import { cleanLine } from '../../lib/sanitize.ts';

/**
 * What can go wrong while adding a step or a line with the wizard (APP_CREAR_ERRORES,
 * APP_CREAR_FECHAS), said before «Create»: what is missing or contradictory, which date is meant
 * and how to fix it. The plan rules themselves (the ones the server applies) come from a local
 * check of the edit; these are the wizard's own questions, in its words.
 */

export type Kind = 'task' | 'decision' | 'wait' | 'milestone' | 'document' | 'note';
export type WizardStep = 'what' | 'where' | 'links' | 'when' | 'details' | 'files';
export const UNITS = ['h', 'd', 'bd', 'w', 'mo'] as const;

export interface WizardForm {
  title: string;
  description: string;
  kind: Kind;
  options: string[];
  decisionMode?: 'one' | 'many';
  group?: import('../editor/GroupFields.tsx').GroupDraft;
  lineUid: string | 'new';
  newLine: string;
  priority: LinePriority;
  tabs: string[];
  goal: boolean;
  requires: string[];
  dependents: string[];
  blocked: string;
  date: string;
  time: string;
  durationN: string;
  durationU: (typeof UNITS)[number];
  due: string;
  deadline: string;
  address: string;
  tags: string[];
  files: File[];
}

export interface Problem {
  /** Question it belongs to (null: every question) */
  step: WizardStep | null;
  severity: 'error' | 'warning' | 'info';
  /** Situation (also the plan issue it stands for, when there is one) */
  code: string;
  text: string;
  /** Something not given yet: said once the question was left, or on «Create» */
  lazy?: boolean;
}

export interface CheckInput {
  form: WizardForm;
  mode: 'step' | 'line';
  plan: CompiledPlan;
  ev: Evaluation | null;
  now: Date;
  /** Texts typed in «New option» and «New tag» but not added yet */
  pendingOption: string;
  pendingTag: string;
  m: Messages;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{2}):(\d{2})$/;

/** First instant of a local day (and time), or null */
function start(day: string, time = ''): Date | null {
  const d = DAY.exec(day);
  if (!d) return null;
  const t = TIME.exec(time);
  return new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), t ? Number(t[1]) : 0, t ? Number(t[2]) : 0);
}

/** Last instant of a local day, or the minute given */
function end(day: string, time = ''): number | null {
  const s = start(day, time);
  if (!s) return null;
  if (TIME.test(time)) return s.getTime();
  return new Date(s.getFullYear(), s.getMonth(), s.getDate() + 1).getTime() - 1;
}

/** A date as plans write it (the messages format it in the user's language) */
const planDate = (day: string, time = ''): string => (TIME.test(time) ? `${day} ${time}` : day);

const same = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' }) === 0;

/** The wizard's own checks */
export function wizardProblems(i: CheckInput): Problem[] {
  const { form, mode, plan, m } = i;
  const c = m.wizard.check;
  const out: Problem[] = [];
  const add = (step: WizardStep, severity: Problem['severity'], code: string, text: string, lazy = false) => out.push({ step, severity, code, text, ...(lazy ? { lazy } : {}) });

  const title = cleanLine(form.title, PLAN_LIMITS.title);
  const lineName = cleanLine(form.newLine, PLAN_LIMITS.title);
  const isNewLine = form.lineUid === 'new';
  const lineOnly = mode === 'line' && !title;
  const lane = isNewLine ? null : (plan.lanes.find((l) => l.uid === form.lineUid) ?? null);

  /* What */
  if (mode === 'step' && !title) add('what', 'error', 'title-missing', c.titleMissing, true);
  if (!lineOnly && title && lane) {
    const twin = Object.values(plan.nodes).find((n) => n.lane === lane.id && !n.series && same(n.title, title));
    if (twin) add('what', 'warning', 'title-repeated', c.titleRepeated({ line: lane.name }));
  }
  if (!lineOnly && form.kind === 'decision') {
    if (!form.options.length) add('what', 'error', 'decision-no-options', c.optionsMissing({ add: m.common.add }), true);
    else if (form.options.length === 1) add('what', 'warning', 'options-one', c.optionsOne);
    const pending = cleanLine(i.pendingOption, PLAN_LIMITS.option);
    if (pending && !form.options.includes(pending)) add('what', 'warning', 'option-pending', c.optionPending({ text: pending, add: m.common.add }));
  }

  /* Where */
  if (isNewLine && !lineName) add('where', 'error', 'line-name-missing', mode === 'line' ? c.lineNameMissing : c.lineNameOrPick, true);
  if (isNewLine && lineName && plan.lanes.some((l) => !l.synthetic && same(l.name, lineName))) add('where', 'warning', 'line-repeated', c.lineRepeated({ name: lineName }));
  if (!lineOnly && form.goal && lane?.objective) {
    const goal = plan.nodes[lane.objective];
    if (goal) add('where', 'warning', 'goal-replaces', c.goalReplaces({ goal: goal.title }));
  }
  if (lineOnly) return out;

  /* Links */
  for (const id of form.requires.filter((x) => form.dependents.includes(x))) add('links', 'error', 'both-ways', c.bothWays({ step: plan.nodes[id]?.title ?? id }));
  if (form.kind === 'note' && (form.requires.length || form.dependents.length)) add('links', 'info', 'note-links', c.noteLinks);
  for (const id of form.dependents) {
    const e = i.ev?.nodes[id];
    if (e?.done) add('links', 'warning', 'dependent-done', c.dependentDone({ step: plan.nodes[id]?.title ?? id }));
  }

  /* When: which date, and what to change */
  const nowMs = i.now.getTime();
  const date = start(form.date, form.time);
  const dateEnd = end(form.date, form.time);
  const due = start(form.due);
  const dueEnd = end(form.due);
  const deadline = start(form.deadline);
  const deadlineEnd = end(form.deadline);
  const dateText = planDate(form.date, form.time);
  if (date && dateEnd !== null && dateEnd < nowMs) add('when', 'warning', 'date-past', c.datePast({ date: dateText }));
  if (deadline && deadlineEnd !== null && deadlineEnd < nowMs) add('when', 'warning', 'deadline-past', c.deadlinePast({ date: form.deadline }));
  else if (due && dueEnd !== null && dueEnd < nowMs) add('when', 'warning', 'due-past', c.duePast({ date: form.due }));
  if (date && deadlineEnd !== null && date.getTime() > deadlineEnd) add('when', 'error', 'date-after-deadline', c.deadlineBeforeDate({ date: dateText, deadline: form.deadline }));
  if (date && dueEnd !== null && date.getTime() > dueEnd && !(deadlineEnd !== null && date.getTime() > deadlineEnd)) add('when', 'warning', 'due-before-date', c.dueBeforeDate({ date: dateText, due: form.due }));
  if (due && deadlineEnd !== null && due.getTime() > deadlineEnd) add('when', 'warning', 'due-after-deadline', c.dueAfterDeadline({ due: form.due, deadline: form.deadline }));
  const raw = form.durationN.trim();
  if (raw) {
    const n = Number(raw.replace(',', '.'));
    if (!Number.isFinite(n) || n <= 0) add('when', 'error', 'duration-invalid', c.durationInvalid);
    else if (!Number.isInteger(n) && form.durationU !== 'h') add('when', 'error', 'duration-decimal', c.durationDecimal({ unit: m.editor.units[form.durationU] }));
  }
  if (form.kind === 'wait' && !date) add('when', 'info', 'wait-no-date', c.waitNoDate);
  // Requirements that are planned after this date (dates that depend on progress: the plan rules
  // only compare the fixed ones)
  if (date && dateEnd !== null) {
    for (const id of form.requires) {
      const e = i.ev?.nodes[id];
      const when = e && !e.done ? (e.timing.end ?? e.timing.scheduled) : null;
      if (when && when.date.getTime() > dateEnd) add('when', 'warning', 'requirement-later', c.requirementLater({ step: plan.nodes[id]?.title ?? id, refDate: isoOf(when), date: dateText }));
    }
  }

  /* Details */
  const tag = cleanLine(i.pendingTag, PLAN_LIMITS.tag);
  if (tag && !form.tags.includes(tag)) add('details', 'warning', 'tag-pending', c.tagPending({ text: tag, add: m.common.add }));
  return out;
}

/* ───────── the plan rules, in the wizard ───────── */

/** Plan issues the wizard already says in its own words (or that it causes on purpose) */
const SAID_BY_WIZARD = new Set(['title-missing', 'decision-no-options', 'date-after-deadline', 'due-after-deadline', 'line-empty', 'note-orphan', 'uid-assigned', 'key-assigned']);

/** Question a plan issue belongs to */
export function stepOfIssue(code: string): WizardStep | null {
  if (/^(date|range|window|due|deadline|expected|duration|input-range|not-before|auto)/.test(code)) return 'when';
  if (/^(cycle|ref|requires|option-unknown|block|soft)/.test(code)) return 'links';
  if (/^(title|decision|option|checklist|type)/.test(code)) return 'what';
  if (/^(color|goal|line|tab|priority)/.test(code)) return 'where';
  return null;
}

/** Identity of an issue, to leave out the ones the plan already had */
export const issueKey = (i: Issue): string => `${i.code}|${i.nodeId ?? ''}|${JSON.stringify(i.params)}`;

/**
 * The wizard's checks and the plan issues of the edit it would send, together: only the issues
 * the edit brings (not the ones the plan already had), without those the wizard says in its own
 * words; a requirement planned too late is said once (as the plan rule, when it is one).
 */
export function combineProblems(local: readonly Problem[], found: readonly Issue[], before: ReadonlySet<string>, text: (i: Issue) => string): Problem[] {
  const said = new Set(local.map((p) => p.code));
  const plan: Problem[] = found
    .filter((i) => !before.has(issueKey(i)) && i.severity !== 'info')
    .filter((i) => !SAID_BY_WIZARD.has(i.code) && !(i.code === 'cycle' && said.has('both-ways')) && !(i.code === 'duration-invalid' && (said.has('duration-invalid') || said.has('duration-decimal'))))
    .map((i) => ({ step: stepOfIssue(i.code), severity: i.severity === 'warning' ? 'warning' : 'error', code: i.code, text: text(i) }));
  const ruled = plan.some((p) => p.code === 'date-before-requirement');
  return [...local.filter((p) => !(ruled && p.code === 'requirement-later')), ...plan];
}
