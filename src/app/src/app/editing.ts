import { PLAN_LIMITS } from '@plan/config';
import type { Issue } from '@plan/core';
import type { EditOp } from '@plan/core/edit';
import { t } from '../i18n/index.ts';
import { ApiError } from './api.ts';
import { editRequest, failedWithRetry } from './edits.ts';
import { retryable } from './offline/commands.ts';
import { getState } from './store.ts';
import { changeFailed, showSnack } from './ui.ts';

/**
 * Edits made in the editors (lines, steps, the plan). They are checked here first, with the same
 * rules as the server, so conflicts show while editing; the server checks again and decides,
 * and only then is the change applied here.
 */

/**
 * `queued`: saved on this device only (offline). A failure that can be tried again carries
 * `retry`: the same change, sent again without applying it twice (the editor keeps its draft).
 */
export type EditResult = { ok: true; uidMap: Record<string, string>; queued?: boolean } | { ok: false; issues: Issue[]; retry?: () => Promise<EditResult> };

let editModule: Promise<typeof import('@plan/core/edit')> | null = null;
export const loadEditModule = (): Promise<typeof import('@plan/core/edit')> => (editModule ??= import('@plan/core/edit'));

/** Steps a plan may have (the server's PLAN_STEPS_MAX, from /api/config) */
const stepsMax = (): number => getState().config?.stepsMax ?? PLAN_LIMITS.steps;

/** Local check: the problems an edit would cause (conflicts first; warnings when it is valid) */
export async function checkEdit(ops: EditOp[]): Promise<Issue[]> {
  const s = getState();
  if (!s.data) return [];
  const { planEdit } = await loadEditModule();
  const r = planEdit(s.data.document, ops, { now: new Date(s.nowMs), previous: s.data.definition, maxSteps: stepsMax() });
  return r.ok ? r.issues.filter((i) => i.severity === 'warning') : r.issues.filter((i) => i.severity !== 'info');
}

export async function applyEdit(ops: EditOp[], success?: string, opts: { lineTabs?: Record<string, string[]> } = {}): Promise<EditResult> {
  const s = getState();
  if (!s.data || !s.meta) return { ok: false, issues: [] };
  const { planEdit } = await loadEditModule();
  const local = planEdit(s.data.document, ops, { now: new Date(s.nowMs), previous: s.data.definition, maxSteps: stepsMax() });
  if (!local.ok) return { ok: false, issues: local.issues.filter((i) => i.severity !== 'info') };
  try {
    const r = await editRequest(ops, opts);
    if (success && !r.queued) showSnack(success);
    return { ok: true, uidMap: r.uidMap, ...(r.queued ? { queued: true } : {}) };
  } catch (e) {
    if (e instanceof ApiError && e.code === 'plan-invalid') return { ok: false, issues: e.extra.issues ?? [] };
    // «Volver a intentar»: the same operations again (the editor keeps its form open meanwhile)
    const retry = (): Promise<EditResult> => applyEdit(ops, success, opts);
    if (retryable(e)) {
      failedWithRetry(e, t().sync.saveFailed, () => void retry());
      return { ok: false, issues: [], retry };
    }
    changeFailed(e, t().sync.saveFailed);
    return { ok: false, issues: [] };
  }
}
