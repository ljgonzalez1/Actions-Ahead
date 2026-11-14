import { describe, expect, it } from 'vitest';
import { applyOps, evaluatePlan, planIntent, type CompiledPlan, type Intent, type StateMap } from '../src/index.ts';
import { loadPlanText } from '../src/file/index.ts';

const NOW = new Date('2026-11-10T12:00:00.000Z');
const uid = (c: string): string => c.repeat(64);
const ids = { plan: uid('p'), line: uid('l'), decision: uid('d'), controller: uid('c'), quota: uid('q'), partial: uid('r'), money: uid('m'), partialAfter: uid('a'), moneyAfter: uid('b') };

function fixture(notBefore = ''): CompiledPlan {
  const text = `format: 8
plan:
  uid: ${ids.plan}
  title: Quantitative gates
  start: '2026-11-01'
  funds:
    - { id: budget, currency: CLP, available: '100', decimals: 0 }
lines:
  - uid: ${ids.line}
    id: L
    name: L
    goal: AFTER_PARTIAL
    steps:
      - uid: ${ids.decision}
        id: DEC
        title: Decision
        type: decision
        selection: single
        options:
          - { uid: ${uid('n')}, name: 'Open' }
          - { uid: ${uid('s')}, name: 'Closed' }
      - uid: ${ids.controller}
        id: CTRL
        title: Controller
        blocks:
          targets:
            - { step: ${ids.quota} }
            - { step: ${ids.partial} }
            - { step: ${ids.money} }
          when: doing
      - uid: ${ids.quota}
        id: QUOTA
        title: Quota
${notBefore ? `        not_before: '${notBefore}'\n` : ''}        requires: 'DEC=«Open»'
        quota:
          required: 1
          time_zone: America/Santiago
          opportunities:
            - { id: a, label: A }
            - { id: b, label: B }
      - uid: ${ids.partial}
        id: PARTIAL
        title: Partial
${notBefore ? `        not_before: '${notBefore}'\n` : ''}        requires: 'DEC=«Open»'
        partial: { required: '10', unit: points, decimals: 0, thresholds: ['5'] }
      - uid: ${ids.money}
        id: MONEY
        title: Money
${notBefore ? `        not_before: '${notBefore}'\n` : ''}        requires: 'DEC=«Open»'
        money: { fund: budget, currency: CLP, required: '10', min: '0', max: '100', step: '1' }
      - uid: ${ids.partialAfter}
        id: AFTER_PARTIAL
        title: After quantity
        requires: { step: PARTIAL, at_least: '5' }
      - uid: ${ids.moneyAfter}
        id: AFTER_MONEY
        title: After payment
        requires: { step: MONEY, paid_at_least: '5' }
`;
  const parsed = loadPlanText(text, { now: NOW });
  expect(parsed.issues.filter((issue) => issue.severity === 'fatal' || issue.severity === 'error')).toEqual([]);
  expect(parsed.plan).not.toBeNull();
  return parsed.plan!;
}

function attempt(plan: CompiledPlan, state: StateMap, intent: Intent) {
  return planIntent(plan, evaluatePlan(plan, state, NOW), intent);
}
function doIntent(plan: CompiledPlan, state: StateMap, intent: Intent): StateMap {
  const result = attempt(plan, state, intent);
  expect(result.rejected, `${intent.type} on ${intent.nodeId}: ${result.msg.code}: ${result.detail ?? ''}`).not.toBe(true);
  return applyOps(state, result.ops, NOW.toISOString());
}
function opened(plan: CompiledPlan): StateMap {
  return doIntent(plan, {}, { type: 'choose', nodeId: 'DEC', option: 'Open' });
}
function blocking(plan: CompiledPlan, state: StateMap): StateMap {
  return doIntent(plan, state, { type: 'phase', nodeId: 'CTRL', phase: 'doing' });
}

const quota = (id: string, opportunity: string, outcome: 'success' | 'failure' | 'pending', reason?: string): Intent =>
  ({ type: 'quota.result', nodeId: 'QUOTA', id, period: 'default', opportunity, outcome, ...(reason ? { reason } : {}) });
const partial = (id: string, amount: string | null, reason?: string): Intent =>
  ({ type: 'partial.update', nodeId: 'PARTIAL', id, contribution: 'first', amount, ...(reason ? { reason } : {}) });
const set = (id: string, amount: string): Intent =>
  ({ type: 'money.set', nodeId: 'MONEY', id, amount, confirm: true });
const pay = (id: string, amount: string): Intent =>
  ({ type: 'money.pay', nodeId: 'MONEY', id, amount, confirm: true });
const refund = (id: string, amount: string): Intent =>
  ({ type: 'money.refund', nodeId: 'MONEY', id, amount, reason: 'Corrected receipt', confirm: true });

function denied(plan: CompiledPlan, state: StateMap, intent: Intent) {
  const result = attempt(plan, state, intent);
  expect(result.rejected, `${intent.type} unexpectedly accepted`).toBe(true);
  expect(result.ops).toEqual([]);
}

describe('metric progress follows ordinary eligibility and keeps reversible history', () => {
  it('rejects positive quantity, quota success, reservation and payment during an active controller', () => {
    const plan = fixture();
    let state = opened(plan);
    state = doIntent(plan, state, set('reserve-first', '5'));
    state = blocking(plan, state);
    for (const source of ['QUOTA', 'PARTIAL', 'MONEY']) expect(evaluatePlan(plan, state, NOW).nodes[source]?.status).toBe('blocked');
    denied(plan, state, quota('new-success', 'a', 'success'));
    denied(plan, state, partial('new-partial', '5'));
    denied(plan, state, set('reserve-more', '10'));
    denied(plan, state, pay('pay', '5'));
    // A historical correction is not a new success, and releasing a reservation is safe.
    state = doIntent(plan, state, quota('actual-failure', 'a', 'failure'));
    state = doIntent(plan, state, set('release-reservation', '0'));
    expect(evaluatePlan(plan, state, NOW).nodes['MONEY']?.metrics?.money?.reserved).toBe('0');
  });

  it('rejects forward progress while not_before is in the future, even without a controller', () => {
    const plan = fixture('2026-12-20');
    const state = opened(plan);
    for (const source of ['QUOTA', 'PARTIAL', 'MONEY']) {
      const ne = evaluatePlan(plan, state, NOW).nodes[source];
      expect(ne?.status).toBe('locked');
      expect(ne?.timing.notYet).toBe(true);
    }
    denied(plan, state, quota('a', 'a', 'success'));
    denied(plan, state, partial('a', '5'));
    denied(plan, state, set('a', '5'));
  });

  it('keeps prior corrections and refunds available when a controller starts or a route closes', () => {
    const plan = fixture();
    let state = opened(plan);
    state = doIntent(plan, state, partial('quantity', '5'));
    state = doIntent(plan, state, set('reserve', '5'));
    state = doIntent(plan, state, pay('pay', '5'));
    state = doIntent(plan, state, quota('success', 'a', 'success'));
    state = blocking(plan, state);
    denied(plan, state, partial('more', '7', 'Attempted new work'));
    state = doIntent(plan, state, partial('correction', '3', 'Correcting a receipt'));
    state = doIntent(plan, state, refund('refund', '2'));
    state = doIntent(plan, state, quota('correction', 'a', 'pending', 'Correction of earlier success'));
    expect(evaluatePlan(plan, state, NOW).nodes['PARTIAL']?.metrics?.partial?.acquired).toBe('3');
    expect(evaluatePlan(plan, state, NOW).nodes['MONEY']?.metrics?.money?.paid).toBe('3');
    expect(evaluatePlan(plan, state, NOW).nodes['QUOTA']?.metrics?.quota?.successes).toBe(0);
    state = doIntent(plan, state, { type: 'choose', nodeId: 'DEC', option: 'Closed' });
    expect(evaluatePlan(plan, state, NOW).nodes['PARTIAL']?.status).toBe('excluded');
    state = doIntent(plan, state, partial('remove', null, 'Cancelled purchase'));
    state = doIntent(plan, state, refund('refund-rest', '3'));
    expect(evaluatePlan(plan, state, NOW).nodes['PARTIAL']?.metrics?.partial?.acquired).toBe('0');
    expect(evaluatePlan(plan, state, NOW).nodes['MONEY']?.metrics?.money?.paid).toBe('0');
  });

  it('does not unlock threshold dependents from excluded or cancelled sources and restores them when reopened', () => {
    const plan = fixture();
    let state = opened(plan);
    state = doIntent(plan, state, partial('quantity', '5'));
    state = doIntent(plan, state, set('reserve', '5'));
    state = doIntent(plan, state, pay('payment', '5'));
    expect(evaluatePlan(plan, state, NOW).nodes['AFTER_PARTIAL']?.status).toBe('available');
    expect(evaluatePlan(plan, state, NOW).nodes['AFTER_MONEY']?.status).toBe('available');
    state = doIntent(plan, state, { type: 'choose', nodeId: 'DEC', option: 'Closed' });
    const closed = evaluatePlan(plan, state, NOW);
    expect(closed.nodes['PARTIAL']?.metrics?.partial?.acquired).toBe('5');
    expect(closed.nodes['MONEY']?.metrics?.money?.paid).toBe('5');
    expect(closed.nodes['PARTIAL']?.status).toBe('excluded');
    expect(closed.nodes['MONEY']?.status).toBe('excluded');
    expect(closed.nodes['AFTER_PARTIAL']?.status).toBe('excluded');
    expect(closed.nodes['AFTER_MONEY']?.status).toBe('excluded');
    state = doIntent(plan, state, { type: 'choose', nodeId: 'DEC', option: 'Open' });
    expect(evaluatePlan(plan, state, NOW).nodes['AFTER_PARTIAL']?.status).toBe('available');
    expect(evaluatePlan(plan, state, NOW).nodes['AFTER_MONEY']?.status).toBe('available');
    // Explicit cancellation must take precedence over retained values as well.
    const cancelled = applyOps(state, [{ nodeId: 'PARTIAL', patch: { phase: 'cancelled' } }], NOW.toISOString());
    expect(evaluatePlan(plan, cancelled, NOW).nodes['AFTER_PARTIAL']?.status).toBe('excluded');
  });
});
