import type { Ctx } from './ctx.ts';
import type { PlanDocument } from './document.ts';
import { isPlainObject } from './normalize.ts';

/**
 * Upload of some lines («mode: lines»): every line of the file replaces the whole line with the
 * same uid (or key) in the current plan, or is added when there is none; «remove_lines» deletes
 * lines by key or uid. «plan» (when present) changes the given plan fields, «timeline» (when
 * present) replaces the context dates and «tabs» adds or replaces tabs. Everything else stays.
 */

export interface MergeResult {
  doc: Record<string, unknown>;
  /** Line index in the merged document → line index in the uploaded file */
  fromUpload: Map<number, number>;
  replaced: string[];
  added: string[];
  removed: string[];
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export function mergeLines(current: PlanDocument, upload: Record<string, unknown>, ctx: Ctx): MergeResult {
  const base = structuredClone(current) as unknown as Record<string, unknown>;
  let lines = (Array.isArray(base['lines']) ? base['lines'] : []).filter(isPlainObject);
  const upLines = Array.isArray(upload['lines']) ? upload['lines'] : [];
  const fromUpload = new Map<number, number>();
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

  upLines.forEach((ul, ui) => {
    if (!isPlainObject(ul)) return;
    const uid = text(ul['uid']);
    const id = text(ul['id']);
    let idx = uid ? lines.findIndex((l) => text(l['uid']) === uid) : -1;
    if (idx < 0 && id) idx = lines.findIndex((l) => text(l['id']) === id);
    if (idx >= 0) {
      const prev = lines[idx] as Record<string, unknown>;
      // A file without uids keeps the identity of the line it replaces
      lines[idx] = { ...ul, uid: uid || prev['uid'] };
      fromUpload.set(idx, ui);
      replaced.push(text(ul['name']) || id);
    } else {
      lines.push(ul);
      fromUpload.set(lines.length - 1, ui);
      added.push(text(ul['name']) || id);
    }
  });

  // Tabs of the file are added, or replace the tab with the same uid (or key); the others stay
  const tabs = (Array.isArray(base['tabs']) ? base['tabs'] : []).filter(isPlainObject);
  for (const ut of Array.isArray(upload['tabs']) ? upload['tabs'] : []) {
    if (!isPlainObject(ut)) continue;
    const uid = text(ut['uid']);
    const id = text(ut['id']);
    let idx = uid ? tabs.findIndex((t) => text(t['uid']) === uid) : -1;
    if (idx < 0 && id) idx = tabs.findIndex((t) => text(t['id']) === id);
    if (idx >= 0) tabs[idx] = { ...ut, uid: uid || tabs[idx]?.['uid'] };
    else tabs.push(ut);
  }

  const plan = isPlainObject(base['plan']) ? base['plan'] : {};
  const doc: Record<string, unknown> = {
    ...base,
    tabs,
    plan: isPlainObject(upload['plan']) ? { ...plan, ...upload['plan'], uid: plan['uid'] } : plan,
    timeline: Array.isArray(upload['timeline']) ? upload['timeline'] : base['timeline'],
    lines,
  };
  return { doc, fromUpload, replaced, added, removed };
}
