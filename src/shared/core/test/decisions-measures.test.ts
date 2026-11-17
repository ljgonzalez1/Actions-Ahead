import { MONEY_LIMITS, QUANTITY_LIMITS } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { renderYaml } from '../src/file/index.ts';
import { applyOps, evaluatePlan, planIntent, type CompiledPlan, type Intent, type NodeRecord } from '../src/index.ts';
import { describeIssues, loadYaml, planWith } from './helpers.ts';

const NOW = new Date('2026-11-10T12:00:00');

function compile(lines: string): CompiledPlan {
  const r = loadYaml(planWith(lines), NOW);
  if (!r.plan) throw new Error(describeIssues(r));
  return r.plan;
}

function apply(plan: CompiledPlan, state: Record<string, NodeRecord>, intents: Intent[]): Record<string, NodeRecord> {
  let s = state;
  for (const intent of intents) {
    const r = planIntent(plan, evaluatePlan(plan, s, NOW), intent);
    if (r.rejected) throw new Error(`${intent.type} ${intent.nodeId}: ${r.msg.code}`);
    s = applyOps(s, r.ops, NOW.toISOString());
  }
  return s;
}

const decision = (selection: 'single' | 'multiple') => `  - id: L
    name: Line
    goal: FINISH
    steps:
      - { id: DEC, title: Choose routes, type: decision, selection: ${selection}, options: [Bus, Train, Plane] }
      - { id: BUS, title: Buy bus, requires: "DEC=«Bus»" }
      - { id: TRAIN, title: Buy train, requires: "DEC=«Train»" }
      - { id: PLANE, title: Buy plane, requires: "DEC=«Plane»" }
      - { id: BOTH, title: Bus and train, requires: "DEC=«Bus» and DEC=«Train»" }
      - { id: FINISH, title: Trip ready, requires: BUS or TRAIN or PLANE }
`;

describe('decisions of one or several routes (REQ_DECISION_ROUTES_MODEL)', () => {
  it('multiple: the chosen set enables every chosen branch at once; AND and OR are evaluated by membership', () => {
    const plan = compile(decision('multiple'));
    const s = apply(plan, {}, [{ type: 'choose-many', nodeId: 'DEC', options: ['Bus', 'Train'] }]);
    const ev = evaluatePlan(plan, s, NOW);
    expect(ev.decisions['DEC']).toMatchObject({ selection: 'multiple', chosen: ['Bus', 'Train'], discarded: [], pending: ['Plane'], closed: false });
    expect(ev.nodes['BUS']?.status).toBe('available');
    expect(ev.nodes['TRAIN']?.status).toBe('available');
    expect(ev.nodes['BOTH']?.status).toBe('available');
    // An open option of an open multiple decision stays possible
    expect(ev.nodes['PLANE']?.status).toBe('locked');
    expect(ev.nodes['DEC']?.done).toBe(false);
    // Closing the selection: the decision is done and the options left out are off the route
    const closed = apply(plan, s, [{ type: 'choose-many', nodeId: 'DEC', options: ['Bus', 'Train'], close: true }]);
    const ev2 = evaluatePlan(plan, closed, NOW);
    expect(ev2.nodes['DEC']?.done).toBe(true);
    expect(ev2.nodes['PLANE']?.status).toBe('excluded');
  });

  it('single: one option; several chosen options are refused (a change of cardinality needs a resolution)', () => {
    const plan = compile(decision('single'));
    expect(planIntent(plan, evaluatePlan(plan, {}, NOW), { type: 'choose-many', nodeId: 'DEC', options: ['Bus', 'Train'] })).toMatchObject({ rejected: true, msg: { code: 'selection-incompatible' } });
    const s = apply(plan, {}, [{ type: 'choose', nodeId: 'DEC', option: 'Train' }]);
    const ev = evaluatePlan(plan, s, NOW);
    expect(ev.nodes['TRAIN']?.status).toBe('available');
    expect(ev.nodes['BUS']?.status).toBe('excluded');
    // The file declares two chosen options for a single decision: a validation issue asking to resolve it
    const r = loadYaml(planWith(decision('single').replace('options: [Bus, Train, Plane] }', 'options: [Bus, Train, Plane], state: { chosen: [Bus, Train] } }')), NOW);
    expect(r.issues.find((i) => i.code === 'decision-selection-incompatible')).toMatchObject({ severity: 'error', params: { step: 'DEC', chosen: 'Bus, Train' } });
    // A recorded state with two chosen options after the decision became single counts none until it is resolved
    const legacy = { DEC: { ...s['DEC']!, choice: null, chosen: ['Bus', 'Train'] } };
    expect(evaluatePlan(plan, legacy, NOW).decisions['DEC']?.chosen).toEqual([]);
  });
});

describe('discarded options without closing the decision (REQ_DECISION_DISCARD_MODEL)', () => {
  it('discarding one by one keeps the decision open even with one option left; restoring re-enables it', () => {
    const plan = compile(decision('single'));
    let s = apply(plan, {}, [
      { type: 'discard', nodeId: 'DEC', option: 'Bus' },
      { type: 'discard', nodeId: 'DEC', option: 'Plane' },
    ]);
    let ev = evaluatePlan(plan, s, NOW);
    expect(ev.decisions['DEC']).toMatchObject({ discarded: ['Bus', 'Plane'], pending: ['Train'], chosen: [], closed: false });
    expect(ev.nodes['DEC']).toMatchObject({ done: false, status: 'available' });
    expect(ev.nodes['BUS']).toMatchObject({ status: 'excluded', excludedBy: 'discard' });
    // Train is not chosen automatically
    expect(ev.nodes['TRAIN']?.status).toBe('locked');
    expect(ev.options['DEC']?.find((o) => o.label === 'Bus')).toMatchObject({ discarded: true, disabled: true, selected: false });
    s = apply(plan, s, [{ type: 'restore', nodeId: 'DEC', option: 'Bus' }]);
    ev = evaluatePlan(plan, s, NOW);
    expect(ev.decisions['DEC']?.discarded).toEqual(['Plane']);
    expect(ev.nodes['BUS']?.status).toBe('locked');
  });

  it('options must exist and the sets never overlap; choosing a discarded option is refused', () => {
    const plan = compile(decision('multiple'));
    expect(planIntent(plan, evaluatePlan(plan, {}, NOW), { type: 'discard', nodeId: 'DEC', option: 'Boat' })).toMatchObject({ rejected: true, msg: { code: 'option-unknown' } });
    const s = apply(plan, {}, [{ type: 'choose-many', nodeId: 'DEC', options: ['Bus'] }]);
    expect(planIntent(plan, evaluatePlan(plan, s, NOW), { type: 'discard', nodeId: 'DEC', option: 'Bus' })).toMatchObject({ rejected: true, msg: { code: 'selection-incompatible' } });
    const overlap = loadYaml(planWith(decision('multiple').replace('options: [Bus, Train, Plane] }', 'options: [Bus, Train, Plane], state: { chosen: [Bus], discarded: [Bus] } }')), NOW);
    expect(overlap.issues.find((i) => i.code === 'decision-discard-overlap')).toMatchObject({ params: { step: 'DEC', option: 'Bus' } });
    const unknown = loadYaml(planWith(decision('multiple').replace('options: [Bus, Train, Plane] }', 'options: [Bus, Train, Plane], state: { discarded: [Boat] } }')), NOW);
    expect(unknown.issues.find((i) => i.code === 'option-unknown')?.params['option']).toBe('Boat');
  });

  it('chosen and discarded options survive an export → import cycle', () => {
    const r = loadYaml(planWith(decision('multiple')), NOW);
    const plan = r.plan!;
    const s = apply(plan, {}, [
      { type: 'choose-many', nodeId: 'DEC', options: ['Bus', 'Train'] },
      { type: 'discard', nodeId: 'DEC', option: 'Plane' },
    ]);
    const byUid = { [plan.nodes['DEC']!.uid]: s['DEC'] };
    const yaml = renderYaml(r.document!, { states: byUid });
    const back = loadYaml(yaml, NOW);
    expect(back.ok, describeIssues(back)).toBe(true);
    expect(back.definition?.tasks.find((t) => t.id === 'DEC')?.declared).toMatchObject({ chosen: ['Bus', 'Train'], discarded: ['Plane'] });
  });
});

const QUANTITY = `  - id: L
    name: Line
    goal: TOTAL
    steps:
      - { id: RUNNING, title: Run 100 km, quantity: { unit: km, required: 100 } }
      - { id: HALF, title: 60 % is enough, requires: "RUNNING>=60%" }
      - { id: FORTY, title: 40 km is enough, requires: "RUNNING>=40" }
      - { id: TOTAL, title: With the total, requires: RUNNING }
      - { id: SOME, title: One of two, requires: "RUNNING>=90% or ANOTHER>=1" }
      - { id: ANOTHER, title: Another amount, quantity: { unit: libros, required: 3 } }
`;

describe('partial quantities (REQ_PARTIAL_MODEL)', () => {
  const plan = compile(QUANTITY);
  const at = (amounts: number[]) =>
    evaluatePlan(
      plan,
      apply(
        plan,
        {},
        amounts.map((amount, i) => ({ type: 'contribute', nodeId: 'RUNNING', contribution: { id: `c${i}`, amount, at: null } })),
      ),
      NOW,
    );

  it('below, exactly at and above an explicit threshold; partial is not total', () => {
    expect(at([59.5]).nodes['HALF']?.status).toBe('locked');
    const exact = at([30, 30]);
    expect(exact.nodes['RUNNING']?.quantity).toMatchObject({ achieved: 60, required: 100, percent: 60, complete: false });
    expect(exact.nodes['HALF']?.status).toBe('available');
    expect(exact.nodes['FORTY']?.status).toBe('available');
    // 60 % never completes the step: what needs the total waits
    expect(exact.nodes['RUNNING']?.done).toBe(false);
    expect(exact.nodes['TOTAL']?.status).toBe('locked');
    const full = at([70, 30.5]);
    expect(full.nodes['RUNNING']?.done).toBe(true);
    expect(full.nodes['TOTAL']?.status).toBe('available');
  });

  it('OR of thresholds, and removing a contribution lowers what is available', () => {
    expect(at([90]).nodes['SOME']?.status).toBe('available');
    let s = apply(plan, {}, [
      { type: 'contribute', nodeId: 'RUNNING', contribution: { id: 'a', amount: 50, at: null } },
      { type: 'contribute', nodeId: 'RUNNING', contribution: { id: 'b', amount: 20, at: null } },
    ]);
    expect(evaluatePlan(plan, s, NOW).nodes['HALF']?.status).toBe('available');
    s = apply(plan, s, [{ type: 'uncontribute', nodeId: 'RUNNING', id: 'b' }]);
    expect(evaluatePlan(plan, s, NOW).nodes['HALF']?.status).toBe('locked');
    // Correcting a contribution by id never sums twice
    s = apply(plan, s, [{ type: 'contribute', nodeId: 'RUNNING', contribution: { id: 'a', amount: 55, at: null } }]);
    expect(evaluatePlan(plan, s, NOW).nodes['RUNNING']?.quantity?.achieved).toBe(55);
  });

  it('checking a quantity step by hand is refused: it completes with its amount', () => {
    expect(planIntent(plan, evaluatePlan(plan, {}, NOW), { type: 'check', nodeId: 'RUNNING' })).toMatchObject({ rejected: true, msg: { code: 'quantity-pending' } });
  });

  it('a threshold on a step without quantity or money is refused when reading', () => {
    const r = loadYaml(planWith(`  - id: L\n    name: L\n    goal: B\n    steps:\n      - { id: A, title: One }\n      - { id: B, title: Two, requires: "A>=50%" }\n`), NOW);
    expect(r.issues.find((i) => i.code === 'requires-threshold-invalid')).toMatchObject({ params: { owner: 'B', ref: 'A' } });
  });

  it('declared progress (achieved / contributions) is read from the YAML', () => {
    const r = loadYaml(planWith(QUANTITY.replace('quantity: { unit: km, required: 100 } }', 'quantity: { unit: km, required: 100 }, state: { contributions: [{ id: c1, amount: 25 }, { id: c2, amount: 40 }] } }')), NOW);
    expect(r.ok, describeIssues(r)).toBe(true);
    expect(r.definition?.tasks.find((t) => t.id === 'RUNNING')?.declared?.contributions?.map((c) => c.amount)).toEqual([25, 40]);
  });
});

const MONEY = `  - id: L
    name: Line
    goal: AFTERWARDS
    steps:
      - { id: PAYMENT, title: Pay the tuition, money: { currency: CLP, amount: "150000" } }
      - { id: AFTERWARDS, title: Sign up, requires: PAYMENT }
      - { id: IF_ANY, title: Book, requires: PAYMENT.available }
      - { id: HALFWAY, title: Half fee, requires: "PAYMENT>=50%" }
      - { id: FUND, title: Have funds, money: { currency: USD, amount: "100.50", mode: funds } }
      - { id: WITH_FUND, title: Use funds, requires: FUND }
`;

describe('money required, available and paid (REQ_MONEY_MODEL)', () => {
  const plan = compile(MONEY);
  const entry = (id: string, kind: 'available' | 'reserved' | 'paid' | 'expected', amountMinor: number, currency = 'CLP') => ({
    type: 'money' as const,
    nodeId: currency === 'CLP' ? 'PAYMENT' : 'FUND',
    entry: { id, kind, amountMinor, currency, original: null, at: null, note: null },
  });

  it('having the money is not paying it: a payment opens only with a confirmed payment', () => {
    const s = apply(plan, {}, [entry('m1', 'available', 200000)]);
    const ev = evaluatePlan(plan, s, NOW);
    expect(ev.nodes['PAYMENT']?.money).toMatchObject({ availableMinor: 200000, paidMinor: 0, fundsReady: true, paidInFull: false, satisfied: false });
    expect(ev.nodes['IF_ANY']?.status).toBe('available');
    expect(ev.nodes['AFTERWARDS']?.status).toBe('locked');
    const paid = apply(plan, s, [entry('m2', 'paid', 150000)]);
    expect(evaluatePlan(plan, paid, NOW).nodes['AFTERWARDS']?.status).toBe('available');
  });

  it('expected money (a loan applied for) is never available; reservations reduce the free balance; partial payments', () => {
    const s = apply(plan, {}, [entry('e', 'expected', 500000), entry('a', 'available', 160000), entry('r', 'reserved', 20000), entry('p', 'paid', 75000)]);
    const ev = evaluatePlan(plan, s, NOW);
    expect(ev.nodes['PAYMENT']?.money).toMatchObject({ freeMinor: 140000, fundsReady: false, expectedMinor: 500000 });
    expect(ev.nodes['IF_ANY']?.status).toBe('locked');
    expect(ev.nodes['HALFWAY']?.status).toBe('available');
  });

  it('funds mode completes with the free money; an entry in another currency is refused', () => {
    const s = apply(plan, {}, [entry('f', 'available', 10050, 'USD')]);
    expect(evaluatePlan(plan, s, NOW).nodes['WITH_FUND']?.status).toBe('available');
    expect(planIntent(plan, evaluatePlan(plan, {}, NOW), entry('x', 'available', 1, 'EUR'))).toMatchObject({ rejected: true });
    const r = loadYaml(planWith(MONEY.replace('money: { currency: CLP, amount: "150000" } }', 'money: { currency: CLP, amount: "150000" }, state: { money: [{ id: m1, kind: paid, amount: "100", currency: USD }] } }')), NOW);
    expect(r.issues.find((i) => i.code === 'money-currency-mismatch')).toMatchObject({ params: { step: 'PAYMENT', currency: 'USD', expected: 'CLP' } });
    const decimals = loadYaml(planWith(MONEY.replace('amount: "150000"', 'amount: "150000.50"')), NOW);
    expect(decimals.issues.some((i) => i.code === 'money-invalid' && i.params['step'] === 'PAYMENT')).toBe(true);
  });
  it('a correction keeps the entry in its place in the ledger; past the limit of a step a new entry is refused, a correction is not', () => {
    const s = apply(plan, {}, [entry('a', 'available', 100), entry('b', 'paid', 50), entry('a', 'available', 120)]);
    expect(s['PAYMENT']?.money?.map((e) => `${e.id}:${e.amountMinor}`)).toEqual(['a:120', 'b:50']);
    const full = Array.from({ length: MONEY_LIMITS.entries }, (_, i) => ({ id: `m${i}`, kind: 'available' as const, amountMinor: 1, currency: 'CLP', original: null, at: null, note: null }));
    const state: Record<string, NodeRecord> = { PAYMENT: { checked: false, choice: null, value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: null, money: full } };
    const ev = evaluatePlan(plan, state, NOW);
    expect(planIntent(plan, ev, entry('otra', 'paid', 10))).toMatchObject({ rejected: true, msg: { code: 'entries-limit', params: { max: MONEY_LIMITS.entries } } });
    expect(planIntent(plan, ev, entry('m3', 'paid', 10)).rejected).toBeFalsy();
  });
});

describe('the limits of a step hold for intents as for files', () => {
  it('a quantity with as many contributions as a step may have refuses a new one, and accepts a correction', () => {
    const plan = compile(QUANTITY);
    const contributions = Array.from({ length: QUANTITY_LIMITS.contributions }, (_, i) => ({ id: `c${i}`, amount: 0.001, at: null }));
    const state: Record<string, NodeRecord> = { RUNNING: { checked: false, choice: null, value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: null, contributions } };
    const ev = evaluatePlan(plan, state, NOW);
    expect(planIntent(plan, ev, { type: 'contribute', nodeId: 'RUNNING', contribution: { id: 'nueva', amount: 1, at: null } })).toMatchObject({ rejected: true, msg: { code: 'entries-limit' } });
    expect(planIntent(plan, ev, { type: 'contribute', nodeId: 'RUNNING', contribution: { id: 'c5', amount: 2, at: null } }).rejected).toBeFalsy();
  });
});
