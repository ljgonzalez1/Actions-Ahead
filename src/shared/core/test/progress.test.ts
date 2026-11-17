import { describe, expect, it } from 'vitest';
import { loadPlanText } from '../src/file/index.ts';
import type { NodeRecord } from '../src/index.ts';
import { planWith } from './helpers.ts';

const NOW = new Date(2026, 10, 7, 12, 0);

/** Problems of declared progress of a plan (code → params), with the current progress of other steps */
function progress(lines: string, states: Record<string, NodeRecord> = {}) {
  const r = loadPlanText(planWith(lines), { now: NOW, states });
  expect(r.plan, r.issues.map((i) => `${i.code} ${JSON.stringify(i.params)}`).join('\n')).toBeTruthy();
  return r.issues.filter((i) => i.code.startsWith('progress-'));
}

describe('declared progress that contradicts the plan', () => {
  it('a step done before its requirements: warns, names what is missing, keeps the file', () => {
    const r = loadPlanText(planWith(`  - { id: A, name: A, goal: A3, steps: [{ id: A1, title: One }, { id: A2, title: Two, requires: A1 }, { id: A3, title: Three, requires: A1 and A2, state: done }] }\n`), { now: NOW });
    const p = r.issues.filter((i) => i.code.startsWith('progress-'));
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ severity: 'warning', code: 'progress-early', nodeId: 'A3', params: { step: 'A3', missing: 'A1, A2', count: 2 } });
    // It points at the «state» of the step (the line of the file is found from it)
    expect(p[0]?.path?.at(-1)).toBe('state');
    expect(p[0]?.line).toBeGreaterThan(0);
    expect(r.ok).toBe(true);
  });

  it('nothing to say when the requirements are done too (in the file or already in the plan)', () => {
    expect(progress(`  - { id: A, name: A, goal: A2, steps: [{ id: A1, title: One, state: done }, { id: A2, title: Two, requires: A1, state: done }] }\n`)).toEqual([]);
    // A1 is not in the file as done, but it is done in the database
    const r = loadPlanText(planWith(`  - { id: A, name: A, goal: A2, steps: [{ id: A1, uid: ${'u'.repeat(63)}1, title: One }, { id: A2, title: Two, requires: A1, state: done }] }\n`), {
      now: NOW,
      states: { [`${'u'.repeat(63)}1`]: { checked: true, choice: null, value: null, iteration: 0, doneAt: '2026-11-01', failedAck: null, updatedAt: null } },
    });
    expect(r.issues.filter((i) => i.code.startsWith('progress-'))).toEqual([]);
  });

  it('a step of the option that was not chosen', () => {
    const p = progress(
      `  - { id: D, name: D, goal: D3, steps: [{ id: D1, type: decision, title: "Which?", options: [Bridge, Implant], state: Implant }, { id: D2, title: Take the bridge day, requires: "D1=«Bridge»", state: done }, { id: D3, title: End, requires: D2 or D1=«Implant» }] }\n`,
    );
    expect(p).toEqual([expect.objectContaining({ code: 'progress-branch', nodeId: 'D2', params: { step: 'D2', decision: 'D1', option: 'Bridge', chosen: 'Implant' } })]);
  });

  it('done while blocked, and done on a date before what it requires or in the future', () => {
    expect(progress(`  - { id: A, name: A, goal: A1, steps: [{ id: A1, title: One, blocked: The signature is missing, state: done }] }\n`)).toEqual([
      expect.objectContaining({ code: 'progress-blocked', params: { step: 'A1', reason: 'The signature is missing', condition: 0 } }),
    ]);
    const p = progress(
      `  - { id: A, name: A, goal: A3, steps: [{ id: A1, title: One, state: { done: true, at: "2026-11-05" } }, { id: A2, title: Two, requires: A1, state: { done: true, at: "2026-11-02" } }, { id: A3, title: Three, requires: A2, state: { done: true, at: "2026-12-24" } }] }\n`,
    );
    expect(p.map((i) => [i.code, i.nodeId])).toEqual([
      ['progress-order', 'A2'],
      ['progress-future', 'A3'],
    ]);
    expect(p[0]?.params).toEqual({ step: 'A2', date: '2026-11-02', ref: 'A1', refDate: '2026-11-05' });
    // The same day is fine
    expect(progress(`  - { id: A, name: A, goal: A2, steps: [{ id: A1, title: One, state: { done: true, at: "2026-11-05" } }, { id: A2, title: Two, requires: A1, state: { done: true, at: "2026-11-05" } }] }\n`)).toEqual([]);
  });

  it('the choice of a decision is the option written, also in scripts without letters a-z', () => {
    const choiceOf = (state: string) =>
      loadPlanText(planWith(`  - { id: D, name: D, goal: D1, steps: [{ id: D1, type: decision, title: "चुनें", options: ["शहर के बीच वाला", "और ढूँढना"], state: ${state} }] }\n`), { now: NOW }).plan?.nodes['D1']?.declared?.choice;
    expect(choiceOf('"और ढूँढना"')).toBe('और ढूँढना');
    expect(choiceOf('"शहर के बीच वाला"')).toBe('शहर के बीच वाला');
    // Not another option because both have no form of letters a-z
    expect(choiceOf('"वाला"')).toBeUndefined();
  });

  it('a milestone marked as done by hand: a warning (it completes when what it requires is done)', () => {
    const r = loadPlanText(planWith(`  - { id: A, name: A, goal: A2, steps: [{ id: A1, title: One }, { id: A2, type: milestone, title: End, requires: A1, state: done }] }\n`), { now: NOW });
    expect(r.issues).toContainEqual(expect.objectContaining({ severity: 'warning', code: 'state-ignored', nodeId: 'A2' }));
    const pending = loadPlanText(planWith(`  - { id: A, name: A, goal: A2, steps: [{ id: A1, title: One }, { id: A2, type: milestone, title: End, requires: A1, state: pending }] }\n`), { now: NOW });
    expect(pending.issues).toContainEqual(expect.objectContaining({ severity: 'info', code: 'state-ignored' }));
  });

  it('a completion date on a step that says it is pending', () => {
    expect(progress(`  - { id: A, name: A, goal: A1, steps: [{ id: A1, title: One, state: { done: false, at: "2026-11-01" } }] }\n`)).toEqual([
      expect.objectContaining({ code: 'progress-at-pending', params: { step: 'A1', date: '2026-11-01' } }),
    ]);
  });
});
