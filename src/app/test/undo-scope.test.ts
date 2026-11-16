// @vitest-environment jsdom
import { FORMAT_VERSION } from '@plan/config';
import type { PlanResponse } from '@plan/core';
import { loadPlanText } from '@plan/core/file';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initLocale, setLocale } from '../src/i18n/index.ts';
import { applySnapshot, forgetPlan } from '../src/app/plan.ts';
import { getState, initialOffline, update } from '../src/app/store.ts';
import { canUndoStep, clearUndo, currentUndoScope, pushUndo, redoLast, undoLast, type UndoEntry } from '../src/app/undo.ts';

/**
 * REQ_TOOLS · an undo entry belongs to the account, the plan and the steps (by uid) it was recorded
 * in: signing out, another account or another plan empties the stacks; a late answer is not kept;
 * a key that now names another step refuses the entry; reading the same plan again keeps the history.
 */

const ANA = 'A'.repeat(64);
const BEA = 'B'.repeat(64);
const PLAN_1 = 'P'.repeat(64);
const PLAN_2 = 'Q'.repeat(64);

/** A plan whose step «S1» has the uid given (the same key may name different steps in different plans) */
function planResponse(planUid: string, stepUid: string, title = 'Buy paint'): PlanResponse {
  const text = `format: ${FORMAT_VERSION}
plan:
  uid: "${planUid}"
  title: Test plan
lines:
  - uid: "${'L'.repeat(64)}"
    id: HOUSE
    name: House
    steps:
      - { uid: "${stepUid}", id: S1, title: ${title} }
`;
  const r = loadPlanText(text);
  if (!r.document) throw new Error(JSON.stringify(r.issues));
  return {
    document: r.document,
    rev: 1,
    hash: 'r1',
    updatedAt: '2026-11-09T12:00:00.000Z',
    nodes: {},
    lines: {},
    tabs: [],
    lineTabs: {},
    attachments: [],
    storage: { used: 0, quota: 1, warn: 1 },
    backup: null,
    issues: [],
    seq: 0,
    seqHash: 'h0',
  } as unknown as PlanResponse;
}

const user = (uid: string) => ({ id: uid === ANA ? 7 : 8, uid, username: uid === ANA ? 'ana' : 'bea', role: 'user' as const, locale: 'es_CL' as const, profile: {} as never, profileIncomplete: false, apiAccess: false, prefs: {} });

/** The account and plan on the screen */
function show(account: string, plan: PlanResponse): void {
  update({ session: user(account), offline: initialOffline() });
  applySnapshot(plan);
}

/** An entry that records whether it ran (its own checks always say «still as it left it») */
function entry(label = 'checked S1'): UndoEntry & { undone: ReturnType<typeof vi.fn>; redone: ReturnType<typeof vi.fn> } {
  const undone = vi.fn(async () => true);
  const redone = vi.fn(async () => true);
  return { label, steps: ['S1'], conflict: () => null, undo: undone, redo: redone, redoConflict: () => null, undone, redone };
}

beforeAll(async () => {
  await initLocale();
  await setLocale('en_US');
});

beforeEach(() => {
  forgetPlan();
  update({ session: null, meta: null, data: null });
  clearUndo();
});

describe('REQ_TOOLS · undo belongs to its account, plan and steps', () => {
  it('another account signing in empties the stacks: its «S1» (another step) is never changed', async () => {
    show(ANA, planResponse(PLAN_1, 'u'.repeat(64)));
    const e = entry();
    pushUndo(e);
    expect(canUndoStep('S1')).toBe(true);
    // Ana signs out and Bea signs in; her plan also has a step «S1» (another uid)
    forgetPlan();
    update({ session: null });
    show(BEA, planResponse(PLAN_2, 'v'.repeat(64)));
    expect(canUndoStep('S1')).toBe(false);
    expect(await undoLast()).toEqual({ ok: false, reason: 'empty' });
    expect(await redoLast()).toEqual({ ok: false, reason: 'empty' });
    expect(e.undone).not.toHaveBeenCalled();
  });

  it('another plan of the same account empties the stacks too', async () => {
    show(ANA, planResponse(PLAN_1, 'u'.repeat(64)));
    pushUndo(entry());
    show(ANA, planResponse(PLAN_2, 'u'.repeat(64)));
    expect(await undoLast()).toEqual({ ok: false, reason: 'empty' });
  });

  it('a change whose answer arrives after the account changed is not kept', async () => {
    show(ANA, planResponse(PLAN_1, 'u'.repeat(64)));
    const recordedIn = currentUndoScope();
    expect(recordedIn).toEqual({ account: ANA, plan: PLAN_1 });
    // The answer of Ana's change arrives after Bea signed in
    show(BEA, planResponse(PLAN_2, 'v'.repeat(64)));
    const late = entry();
    pushUndo(late, recordedIn);
    expect(await undoLast()).toEqual({ ok: false, reason: 'empty' });
    expect(late.undone).not.toHaveBeenCalled();
  });

  it('the plan replaced with the same uid: a key naming another step refuses undo and redo', async () => {
    show(ANA, planResponse(PLAN_1, 'u'.repeat(64)));
    const first = entry('first');
    pushUndo(first);
    // Replaced by an upload: «S1» is now another step (same plan uid, same key, another uid)
    applySnapshot(planResponse(PLAN_1, 'w'.repeat(64), 'Another step'));
    const r = await undoLast();
    expect(r).toMatchObject({ ok: false, reason: 'conflict', label: 'first' });
    expect(first.undone).not.toHaveBeenCalled();
    // Redo: undone on the first plan, then the plan replaced
    applySnapshot(planResponse(PLAN_1, 'u'.repeat(64)));
    const second = entry('second');
    pushUndo(second);
    expect(await undoLast()).toEqual({ ok: true, label: 'second' });
    applySnapshot(planResponse(PLAN_1, 'w'.repeat(64), 'Another step'));
    expect(await redoLast()).toMatchObject({ ok: false, reason: 'conflict', label: 'second' });
    expect(second.redone).not.toHaveBeenCalled();
  });

  it('reading the same plan again (a refresh, a change elsewhere) keeps the history: undo and redo work', async () => {
    show(ANA, planResponse(PLAN_1, 'u'.repeat(64)));
    const e = entry();
    pushUndo(e);
    applySnapshot(planResponse(PLAN_1, 'u'.repeat(64), 'Buy white paint'));
    update({ nowMs: getState().nowMs + 1000 });
    expect(await undoLast()).toEqual({ ok: true, label: 'checked S1' });
    expect(e.undone).toHaveBeenCalledOnce();
    expect(await redoLast()).toEqual({ ok: true, label: 'checked S1' });
    expect(e.redone).toHaveBeenCalledOnce();
  });

  it('an undo whose answer arrives after signing out is not offered for redo', async () => {
    show(ANA, planResponse(PLAN_1, 'u'.repeat(64)));
    let finish: (v: boolean) => void = () => undefined;
    const slow: UndoEntry = { label: 'slow', steps: ['S1'], conflict: () => null, undo: () => new Promise<boolean>((r) => (finish = r)), redo: async () => true };
    pushUndo(slow);
    const undoing = undoLast();
    forgetPlan();
    update({ session: null, meta: null });
    finish(true);
    expect(await undoing).toEqual({ ok: true, label: 'slow' });
    show(ANA, planResponse(PLAN_1, 'u'.repeat(64)));
    expect(await redoLast()).toEqual({ ok: false, reason: 'empty' });
  });
});
