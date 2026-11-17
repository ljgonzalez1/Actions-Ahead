import type { Issue } from '@plan/core';
import { issueField } from '../issueField.ts';
import { CHECKLIST_TYPES, type DraftField, type DraftProblem, type EditorMode, type NodeDraft } from './draft.ts';

/**
 * REQ_EDITOR_SIMPLE, REQ_EDITOR_ADVANCED, REQ_EDITOR_TUNING: where every field of the draft lives in
 * each mode, and what happens to the place the person is at when the mode changes.
 *
 *  · simple (default): guided stages type → location → properties → requirements → review, back and
 *    forth without losing anything;
 *  · advanced: sections grouped by function with direct access to relations, dates and state.
 *
 * Changing the mode keeps the draft, the field errors and the unfinished texts (they live in the
 * draft) and moves to the place of the other mode that shows the same fields; the first field with
 * an error is focused on save in both.
 */

export type SimpleStage = 'type' | 'location' | 'properties' | 'requirements' | 'review';
export type AdvancedSection = 'basics' | 'connections' | 'dates' | 'options' | 'amounts' | 'rules' | 'checklist' | 'details' | 'files' | 'advanced' | 'state';

export const SIMPLE_STAGES: readonly SimpleStage[] = ['type', 'location', 'properties', 'requirements', 'review'];
export const ADVANCED_SECTIONS: readonly AdvancedSection[] = ['basics', 'connections', 'dates', 'options', 'amounts', 'rules', 'checklist', 'details', 'files', 'advanced', 'state'];

/** Where each field is shown in each mode */
export const FIELD_PLACE: Readonly<Record<DraftField, { stage: SimpleStage; section: AdvancedSection }>> = {
  title: { stage: 'type', section: 'basics' },
  type: { stage: 'type', section: 'basics' },
  description: { stage: 'type', section: 'basics' },
  line: { stage: 'location', section: 'basics' },
  group: { stage: 'location', section: 'basics' },
  newGroup: { stage: 'location', section: 'basics' },
  goal: { stage: 'location', section: 'basics' },
  options: { stage: 'properties', section: 'options' },
  selection: { stage: 'properties', section: 'options' },
  date: { stage: 'properties', section: 'dates' },
  dateTo: { stage: 'properties', section: 'dates' },
  duration: { stage: 'properties', section: 'dates' },
  notBefore: { stage: 'properties', section: 'dates' },
  due: { stage: 'properties', section: 'dates' },
  deadline: { stage: 'properties', section: 'dates' },
  auto: { stage: 'properties', section: 'dates' },
  expected: { stage: 'properties', section: 'dates' },
  validity: { stage: 'properties', section: 'dates' },
  money: { stage: 'properties', section: 'amounts' },
  quantity: { stage: 'properties', section: 'amounts' },
  checklist: { stage: 'properties', section: 'checklist' },
  address: { stage: 'properties', section: 'details' },
  links: { stage: 'properties', section: 'details' },
  contacts: { stage: 'properties', section: 'details' },
  tags: { stage: 'properties', section: 'details' },
  files: { stage: 'properties', section: 'files' },
  label: { stage: 'properties', section: 'advanced' },
  input: { stage: 'properties', section: 'advanced' },
  repeat: { stage: 'properties', section: 'advanced' },
  priority: { stage: 'properties', section: 'basics' },
  key: { stage: 'properties', section: 'basics' },
  req: { stage: 'requirements', section: 'connections' },
  suggested: { stage: 'requirements', section: 'connections' },
  dependents: { stage: 'requirements', section: 'connections' },
  shared: { stage: 'requirements', section: 'connections' },
  restarts: { stage: 'requirements', section: 'connections' },
  annotates: { stage: 'requirements', section: 'connections' },
  blocked: { stage: 'requirements', section: 'rules' },
  blockedIf: { stage: 'requirements', section: 'rules' },
  blocks: { stage: 'requirements', section: 'rules' },
  exclusive: { stage: 'requirements', section: 'rules' },
};

/** The order fields are visited in each mode (the first error is the first in this order) */
export function orderFields(fields: readonly DraftField[], mode: EditorMode): DraftField[] {
  const all = Object.keys(FIELD_PLACE) as DraftField[];
  const rank = (f: DraftField): number => {
    const p = FIELD_PLACE[f];
    const major = mode === 'simple' ? SIMPLE_STAGES.indexOf(p.stage) : ADVANCED_SECTIONS.indexOf(p.section);
    return major * 1000 + all.indexOf(f);
  };
  return [...new Set(fields)].sort((a, b) => rank(a) - rank(b));
}

/** The sections of the advanced mode that apply to this draft */
export function listSections(d: NodeDraft): AdvancedSection[] {
  return ADVANCED_SECTIONS.filter((s) => {
    if (s === 'options') return d.type === 'decision';
    if (s === 'amounts') return d.type !== 'decision' && d.type !== 'note';
    if (s === 'checklist') return CHECKLIST_TYPES.has(d.type);
    if (s === 'state') return d.kind === 'edit';
    return true;
  });
}

/** Field of the draft a plan issue is about (the issue's own field, mapped to the draft) */
export function draftFieldOfIssue(i: Issue): DraftField | null {
  const f = issueField(i);
  switch (f) {
    case null:
      return null;
    case 'id':
      return 'key';
    case 'requires':
      return 'req';
    case 'shared_with':
      return 'shared';
    case 'end':
      return 'date';
    case 'not_before':
    case 'notBefore':
      return 'notBefore';
    case 'auto':
    case 'auto_complete':
      return 'auto';
    case 'blocked_if':
      return 'blockedIf';
    default:
      return f in FIELD_PLACE ? (f as DraftField) : null;
  }
}

/** The editor's place and memory, the same object in both modes */
export interface EditorSession {
  mode: EditorMode;
  stage: SimpleStage;
  section: AdvancedSection;
  /** Stages left at least once (their missing answers are said from then on) */
  visited: SimpleStage[];
  /** «Save» was pressed: every missing answer is said */
  attempted: boolean;
}

export function startSession(mode: EditorMode, d: NodeDraft): EditorSession {
  return { mode, stage: d.kind === 'create' ? 'type' : 'review', section: 'basics', visited: [], attempted: false };
}

/** Goes to a stage of the simple mode (the stage left counts as visited) */
export function goToStage(s: EditorSession, stage: SimpleStage): EditorSession {
  if (stage === s.stage) return s;
  return { ...s, stage, visited: s.visited.includes(s.stage) ? s.visited : [...s.visited, s.stage] };
}

/**
 * Changes the mode keeping everything: the draft is untouched (it is not part of the session), the
 * place moves to where the other mode shows the same fields (the advanced section of the first field
 * of the current stage, or the stage of the current section).
 */
export function switchMode(s: EditorSession, to: EditorMode, d: NodeDraft): EditorSession {
  if (to === s.mode) return s;
  if (to === 'advanced') {
    const sections = listSections(d);
    const firstField = (Object.keys(FIELD_PLACE) as DraftField[]).find((f) => FIELD_PLACE[f].stage === s.stage && sections.includes(FIELD_PLACE[f].section));
    const section = s.stage === 'review' ? s.section : firstField ? FIELD_PLACE[firstField].section : 'basics';
    return { ...s, mode: to, section: sections.includes(section) ? section : 'basics' };
  }
  const field = (Object.keys(FIELD_PLACE) as DraftField[]).find((f) => FIELD_PLACE[f].section === s.section);
  const stage = s.section === 'state' ? 'review' : field ? FIELD_PLACE[field].stage : 'type';
  return { ...s, mode: to, stage };
}

/** Problems shown now: missing answers of stages not visited yet wait until they are left or «Save» */
export function visibleProblems(problems: readonly DraftProblem[], s: EditorSession): DraftProblem[] {
  const lazy = new Set(['title-missing', 'line-missing', 'options-missing']);
  return problems.filter((p) => !lazy.has(p.code) || s.attempted || s.mode === 'advanced' || s.visited.includes(FIELD_PLACE[p.field].stage) || s.stage === 'review');
}

/** Mark of a stage or section in its tab: an error, a warning or nothing */
export function markOf(problems: readonly DraftProblem[], issues: ReadonlyArray<{ field: DraftField | null; blocking: boolean }>, where: { stage?: SimpleStage; section?: AdvancedSection }): 'error' | 'warning' | null {
  const inside = (f: DraftField | null) => !!f && (where.stage ? FIELD_PLACE[f].stage === where.stage : FIELD_PLACE[f].section === where.section);
  const errs = problems.some((p) => p.severity === 'error' && inside(p.field)) || issues.some((i) => i.blocking && inside(i.field));
  if (errs) return 'error';
  return problems.some((p) => inside(p.field)) || issues.some((i) => inside(i.field)) ? 'warning' : null;
}

/** Where to go on «Save» with errors: the first field with an error, in the order of the mode */
export function placeOfFirstError(fields: readonly DraftField[], s: EditorSession): { session: EditorSession; field: DraftField } | null {
  const first = orderFields(fields, s.mode)[0];
  if (!first) return null;
  const place = FIELD_PLACE[first];
  const session = s.mode === 'simple' ? { ...goToStage(s, place.stage), attempted: true } : { ...s, section: place.section, attempted: true };
  return { session, field: first };
}
