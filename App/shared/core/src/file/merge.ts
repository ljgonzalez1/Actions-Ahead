import type { Ctx } from './ctx.ts';
import type { PlanDocument } from './document.ts';
import type { SourcePath } from '../model.ts';
import { isPlainObject } from './normalize.ts';

/**
 * Upload of some lines («mode: lines»): updates the supplied lines and steps by UID (or key if
 * a UID was omitted), preserving omitted steps and line fields. «remove_lines» deletes
 * lines by key or uid. «plan» (when present) changes the given plan fields, «timeline» (when
 * present) replaces the context dates and «tabs» adds or replaces tabs. Everything else stays.
 */

export interface MergeResult {
  doc: Record<string, unknown>;
  /** Path in the merged document → path in the uploaded file */
  source: (path: SourcePath) => SourcePath | null;
  replaced: string[];
  added: string[];
  removed: string[];
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export function mergeLines(current: PlanDocument, upload: Record<string, unknown>, ctx: Ctx): MergeResult {
  const base = structuredClone(current) as unknown as Record<string, unknown>;
  let lines = (Array.isArray(base['lines']) ? base['lines'] : []).filter(isPlainObject);
  const upLines = Array.isArray(upload['lines']) ? upload['lines'] : [];
  const fromUpload = new Map<number, { line: number; steps: Map<number, number> }>();
  const replaced: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];

  // Lines present in the file are never removed, even when listed in «remove_lines»
  const inFile = new Set<string>();
  for (const ul of upLines) if (isPlainObject(ul)) for (const k of [text(ul['uid']), text(ul['id'])]) if (k) inFile.add(k);
  const removals = Array.isArray(upload['remove_lines']) ? upload['remove_lines'].map(text).filter(Boolean) : [];
  removals.forEach((key, i) => {
    if (inFile.has(key)) {
      ctx.issue('warning', 'line-remove-kept', { line: key }, ['remove_lines', i]);
      return;
    }
    const idx = lines.findIndex((l) => text(l['id']) === key || text(l['uid']) === key);
    if (idx < 0) {
      ctx.issue('warning', 'line-remove-unknown', { line: key }, ['remove_lines', i]);
      return;
    }
    removed.push(text(lines[idx]?.['name']) || key);
    lines = lines.filter((_, n) => n !== idx);
  });

  const uploadedUids = new Set<string>();
  for (const line of upLines) {
    if (!isPlainObject(line) || !Array.isArray(line.steps)) continue;
    for (const step of line.steps) {
      if (!isPlainObject(step)) continue;
      const uid = text(step.uid);
      if (uid) uploadedUids.add(uid);
    }
  }
  const uploaded = (step: unknown) => isPlainObject(step) && uploadedUids.has(text(step.uid));

  upLines.forEach((ul, ui) => {
    if (!isPlainObject(ul)) return;
    const uid = text(ul['uid']);
    const id = text(ul['id']);
    let idx = uid ? lines.findIndex((l) => text(l['uid']) === uid) : -1;
    if (idx < 0 && id) idx = lines.findIndex((l) => text(l['id']) === id);
    const steps = Array.isArray(ul.steps) ? ul.steps : [];
    if (idx >= 0) {
      if (fromUpload.has(idx)) {
        ctx.issue('error', 'value-not-allowed', { field: 'lines', value: id || uid, allowed: 'one declaration per line' }, ['lines', ui]);
        return;
      }
      const prev = lines[idx] as Record<string, unknown>;
      const existing = Array.isArray(prev.steps) ? prev.steps : [];
      const byUid = new Map<string, number>();
      const byKey = new Map<string, number>();
      steps.forEach((step, index) => {
        if (!isPlainObject(step)) return;
        const stepUid = text(step.uid);
        if (stepUid) byUid.set(stepUid, index);
        else byKey.set(text(step.id), index);
      });
      const stepSources = new Map<number, number>();
      const mergedSteps: unknown[] = [];
      const consumed = new Set<number>();
      const append = (index: number) => {
        stepSources.set(mergedSteps.length, index);
        mergedSteps.push(steps[index]);
        consumed.add(index);
      };
      if (existing.every((step) => uploaded(step) || (isPlainObject(step) && byKey.has(text(step.id))))) steps.forEach((_, index) => append(index));
      else {
        for (const step of existing) {
          const index = isPlainObject(step) ? byUid.get(text(step.uid)) ?? byKey.get(text(step.id)) : undefined;
          if (index !== undefined) append(index);
          else if (!uploaded(step)) mergedSteps.push(step);
        }
        steps.forEach((_, index) => { if (!consumed.has(index)) append(index); });
      }
      lines[idx] = { ...prev, ...ul, uid: uid || prev.uid, steps: mergedSteps };
      fromUpload.set(idx, { line: ui, steps: stepSources });
      replaced.push(text(ul['name']) || id);
    } else {
      lines.push(ul);
      fromUpload.set(lines.length - 1, { line: ui, steps: new Map(steps.map((_, index) => [index, index])) });
      added.push(text(ul['name']) || id);
    }
  });
  // A move by UID can leave from a line that the upload otherwise leaves alone.
  for (const [index, line] of lines.entries()) {
    if (!fromUpload.has(index) && Array.isArray(line.steps)) line.steps = line.steps.filter((step) => !uploaded(step));
  }

  // Tabs of the file are added, or replace the tab with the same uid (or key); the others stay
  const tabs = (Array.isArray(base['tabs']) ? base['tabs'] : []).filter(isPlainObject);
  for (const ut of Array.isArray(upload['tabs']) ? upload['tabs'] : []) {
    if (!isPlainObject(ut)) continue;
    const uid = text(ut['uid']);
    const id = text(ut['id']);
    let idx = uid ? tabs.findIndex((t) => text(t['uid']) === uid) : -1;
    if (idx < 0 && id) idx = tabs.findIndex((t) => text(t['id']) === id);
    if (idx >= 0) tabs[idx] = { ...tabs[idx], ...ut, uid: uid || tabs[idx]?.['uid'] };
    else tabs.push(ut);
  }

  const plan = isPlainObject(base['plan']) ? base['plan'] : {};
  if (isPlainObject(upload['plan']) && upload['plan'].uid !== undefined && upload['plan'].uid !== plan.uid) {
    ctx.issue('error', 'value-not-allowed', { field: 'plan.uid', value: text(upload['plan'].uid), allowed: text(plan.uid) }, ['plan', 'uid']);
  }
  const doc: Record<string, unknown> = {
    ...base,
    tabs,
    plan: isPlainObject(upload['plan']) ? { ...plan, ...upload['plan'], uid: plan['uid'] } : plan,
    timeline: Array.isArray(upload['timeline']) ? upload['timeline'] : base['timeline'],
    lines,
  };
  const source = (path: SourcePath): SourcePath | null => {
    const [head, line, field, step, ...rest] = path;
    if (head === 'lines' && typeof line === 'number') {
      const from = fromUpload.get(line);
      if (!from) return null;
      if (field === 'steps' && typeof step === 'number') {
        const index = from.steps.get(step);
        return index === undefined ? null : ['lines', from.line, 'steps', index, ...rest];
      }
      return ['lines', from.line, ...path.slice(2)];
    }
    if (head === 'plan' && upload.plan !== undefined) return path;
    if (head === 'timeline' && upload.timeline !== undefined) return path;
    if (head === 'remove_lines' || head === 'format' || head === 'mode') return path;
    return null;
  };
  return { doc, source, replaced, added, removed };
}
