import type { UploadChangeDetail } from '../api.ts';
import type { NodeRecord } from '../model.ts';
import type { PlanDocument, StepDoc } from './document.ts';
import { isPlainObject } from './normalize.ts';
import { stateOf } from './render.ts';

function equal(before: unknown, after: unknown): boolean {
  if (before === after) return true;
  if (Array.isArray(before) && Array.isArray(after)) return before.length === after.length && before.every((value, index) => equal(value, after[index]));
  if (isPlainObject(before) && isPlainObject(after)) {
    return Object.keys(before).length === Object.keys(after).length && Object.entries(before).every(([key, value]) => Object.hasOwn(after, key) && equal(value, after[key]));
  }
  return false;
}

function change(target: UploadChangeDetail['target'], label: string, before: object | undefined, after: object | undefined, uid?: string): UploadChangeDetail | null {
  const left = (before ?? {}) as Record<string, unknown>;
  const right = (after ?? {}) as Record<string, unknown>;
  const fields = [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .filter((name) => !equal(left[name], right[name]))
    .map((name) => ({ name, before: left[name], after: right[name] }));
  return fields.length ? { kind: !before ? 'create' : !after ? 'delete' : 'change', target, uid, label, fields } : null;
}

function* compareEntities<T extends { uid: string }>(
  target: UploadChangeDetail['target'], before: readonly T[], after: readonly T[], label: (value: T) => string,
): Generator<UploadChangeDetail> {
  const previous = new Map(before.map((item) => [item.uid, item]));
  for (const item of after) {
    const next = change(target, label(item), previous.get(item.uid), item, item.uid);
    if (next) yield next;
    previous.delete(item.uid);
  }
  for (const item of previous.values()) {
    const next = change(target, label(item), item, undefined, item.uid);
    if (next) yield next;
  }
}

/** Field-level proposal, independent of the abbreviated summary. UIDs associate renames and moves. */
export function* compareUpload(
  before: PlanDocument, after: PlanDocument, states: Readonly<Record<string, NodeRecord | undefined>>,
  files: { perLine: Readonly<Record<string, number>>; perStep: Readonly<Record<string, number>> },
): Generator<UploadChangeDetail> {
  const plan = change('plan', after.plan.title, before.plan, after.plan, after.plan.uid);
  if (plan) yield plan;
  yield* compareEntities('tab', before.tabs ?? [], after.tabs ?? [], (tab) => tab.name);

  // Context dates have no UID. Compare their positions to expose changes to content and order.
  for (let index = 0; index < Math.max(before.timeline?.length ?? 0, after.timeline?.length ?? 0); index++) {
    const oldEntry = before.timeline?.[index];
    const newEntry = after.timeline?.[index];
    const entry = change('timeline', newEntry?.text ?? oldEntry?.text ?? String(index + 1), oldEntry, newEntry);
    if (entry) yield entry;
  }

  const previousLines = before.lines.map(({ steps: _steps, ...line }, index) => ({ ...line, position: index + 1, tabs: line.tabs ?? [], attachments: files.perLine[line.uid] || undefined }));
  const nextLines = after.lines.map(({ steps: _steps, ...line }, index) => ({ ...line, position: index + 1, tabs: line.tabs ?? [] }));
  yield* compareEntities('line', previousLines, nextLines, (line) => line.name);

  const oldSteps = new Map<string, { step: StepDoc; index: number; line: string }>();
  for (const line of before.lines) for (const [index, step] of line.steps.entries()) oldSteps.set(step.uid, { step, index, line: line.uid });
  for (const line of after.lines) for (const [index, step] of line.steps.entries()) {
    const previous = oldSteps.get(step.uid);
    const oldState = previous && step.state !== undefined ? stateOf(previous.step, states[step.uid]) : undefined;
    const left = previous ? { ...previous.step, state: oldState, line_uid: previous.line, position: previous.index + 1 } : undefined;
    const right = { ...step, line_uid: line.uid, position: index + 1 };
    const entry = change('step', step.title, left, right, step.uid);
    if (entry) yield entry;
    oldSteps.delete(step.uid);
  }
  for (const { step, line, index } of oldSteps.values()) {
    const entry = change('step', step.title, { ...step, state: stateOf(step, states[step.uid]), line_uid: line, position: index + 1, attachments: files.perStep[step.uid] || undefined }, undefined, step.uid);
    if (entry) yield entry;
  }
}
