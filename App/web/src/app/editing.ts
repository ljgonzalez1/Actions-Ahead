import { PLAN_LIMITS } from '@plan/config';
import type { Issue } from '@plan/core';
import type { EditOp } from '@plan/core/edit';
import { t } from '../i18n/index.ts';
import { ApiError } from './api.ts';
import { editRequest } from './edits.ts';
import { getState } from './store.ts';
import type { AppState } from './types.ts';
import { changeFailed, showSnack } from './ui.ts';

/**
 * Edits made in the editors (lines, steps, the plan). They are checked here first, with the same
 * rules as the server, so conflicts show while editing; the server checks again and decides,
 * and only then is the change applied here.
 */

export type EditResult = { ok: true; uidMap: Record<string, string> } | { ok: false; issues: Issue[] };

let editModule: Promise<typeof import('@plan/core/edit')> | null = null;
export const loadEditModule = (): Promise<typeof import('@plan/core/edit')> => (editModule ??= import('@plan/core/edit'));

/** Steps a plan may have (the server's PLAN_STEPS_MAX, from /api/config) */
const stepsMax = (): number => getState().config?.stepsMax ?? PLAN_LIMITS.steps;

function editValidation(state: AppState) {
  const states = Object.keys(state.offlineProjection).length ? { ...state.nodes, ...state.offlineProjection } : state.nodes;
  return { now: new Date(state.nowMs), previous: state.data?.definition, maxSteps: stepsMax(), states };
}

/** Local check: the problems an edit would cause (conflicts first; warnings when it is valid) */
export async function checkEdit(ops: EditOp[]): Promise<Issue[]> {
  const s = getState();
  if (!s.data) return [];
  const { planEdit } = await loadEditModule();
  const r = planEdit(s.data.document, ops, editValidation(s));
  return r.ok ? r.issues.filter((i) => i.severity === 'warning') : r.issues.filter((i) => i.severity !== 'info');
}

export async function applyEdit(ops: EditOp[], success?: string, opts: { lineTabs?: Record<string, string[]> } = {}): Promise<EditResult> {
  const s = getState();
  if (!s.data || !s.meta) return { ok: false, issues: [] };
  const { planEdit } = await loadEditModule();
  const local = planEdit(s.data.document, ops, editValidation(s));
  if (!local.ok) return { ok: false, issues: local.issues.filter((i) => i.severity !== 'info') };
  try {
    const r = await editRequest(ops, opts);
    if (!r.ok) return { ok: false, issues: [] };
    if (success) showSnack(success);
    return { ok: true, uidMap: r.uidMap };
  } catch (e) {
    if (e instanceof ApiError && e.code === 'plan-invalid') return { ok: false, issues: e.extra.issues ?? [] };
    changeFailed(e, t().sync.saveFailed);
    return { ok: false, issues: [] };
  }
}
