/** Real, dependency-free domain regressions. Exercise production functions, not reimplementations. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { collectBlocking } from '../shared/core/src/engine/blocking.ts';
import { addBusinessDays, isBusinessDay, makeCalendar, parseLocal, toISODate } from '../shared/core/src/dates.ts';
import { withinReplayWindow, OFFLINE_REPLAY_LIMIT_MS } from '../shared/core/src/offline.ts';
import { decimalUnits, fundBalances, metricSummary, partialSummary, quotaSummary, updateMoney, updatePartial, updateQuota, validateQuotaSpec, validatePartialSpec } from '../shared/core/src/metrics.ts';

const now = new Date('2026-11-10T15:00:00.000Z');
const t = (iso) => new Date(iso);
const record = (phase = null, checked = false) => ({ phase, checked, choice: null, iteration: 0, doneAt: checked ? now.toISOString() : null, updatedAt: null, value: null, failedAck: null });
const step = (id, props = {}) => ({ id, uid: id.repeat(64), lane: 'L', shared: [], blocks: null, xor: null, ...props });
const block = (targets, when = 'doing') => ({ when, reason: 'Scheduled maintenance', targets, from: 'from', until: 'until' });
const xor = (when = 'doing') => ({ group: 'exclusive', when, from: 'from', until: 'until' });
const plan = (nodes) => ({ nodes: Object.fromEntries(nodes.map(n => [n.id, n])), uidToId: Object.fromEntries(nodes.map(n => [n.uid, n.id])), lanes: [{ id: 'L', uid: 'l'.repeat(64), cancelled: false }] });
const dates = (start, end) => ({ resolve(expr) { return expr === 'from' ? { date: start, dateOnly: false } : expr === 'until' ? { date: end, dateOnly: false } : null; } });
const target = { kind: 'step', uid: 'C'.repeat(64) };
const blockers = (state, at = now, nodes = [step('A', { blocks: block([target]) }), step('B'), step('C')], dateResolver = dates(t('2026-11-10T14:00:00Z'), t('2026-11-10T16:00:00Z'))) => collectBlocking(plan(nodes), state, at, dateResolver);

test('directed controller inactive, active, completed and cancelled states', () => {
  assert.equal(blockers({}).byStep.C, undefined);
  assert.equal(blockers({ A: record('doing') }).byStep.C?.length, 1);
  assert.equal(blockers({ A: record('doing', true) }).byStep.C, undefined);
  assert.equal(blockers({ A: record('cancelled') }).byStep.C, undefined);
});
test('two independent controllers keep restriction until both release', () => {
  const nodes = [step('A', { blocks: block([target]) }), step('B', { blocks: block([target]) }), step('C')];
  assert.equal(blockers({ A: record('doing'), B: record('doing') }, now, nodes).byStep.C.length, 2);
  assert.equal(blockers({ A: record('cancelled'), B: record('doing') }, now, nodes).byStep.C.length, 1);
  assert.equal(blockers({ A: record('cancelled'), B: record('cancelled') }, now, nodes).byStep.C, undefined);
});
test('event window is exactly [start,end); moving it recomputes blocking', () => {
  const nodes = [step('A', { blocks: block([target], 'window') }), step('C')];
  const interval = dates(t('2026-11-10T14:00:00Z'), t('2026-11-10T16:00:00Z'));
  assert.equal(blockers({}, t('2026-11-10T13:59:59.999Z'), nodes, interval).byStep.C, undefined);
  assert.equal(blockers({}, t('2026-11-10T14:00:00Z'), nodes, interval).byStep.C.length, 1);
  assert.equal(blockers({}, t('2026-11-10T15:59:59.999Z'), nodes, interval).byStep.C.length, 1);
  assert.equal(blockers({}, t('2026-11-10T16:00:00Z'), nodes, interval).byStep.C, undefined);
  assert.equal(blockers({}, t('2026-11-10T15:00:00Z'), nodes, dates(t('2026-11-11T14:00:00Z'), t('2026-11-11T16:00:00Z'))).byStep.C, undefined);
});
test('XOR ownership never treats a waiting member as an occupant', () => {
  const nodes = [step('A', { xor: xor() }), step('B', { xor: xor() })];
  const a = blockers({ A: record('doing') }, now, nodes);
  assert.deepEqual(a.occupants.exclusive, ['A']);
  assert.equal(a.byStep.B?.[0]?.controller, 'A');
  const b = blockers({ B: record('doing') }, now, nodes);
  assert.deepEqual(b.occupants.exclusive, ['B']);
  assert.equal(b.byStep.A?.[0]?.controller, 'B');
  const conflict = blockers({ A: record('doing'), B: record('doing') }, now, nodes);
  assert.deepEqual(conflict.conflicts.exclusive, ['A', 'B']);
  assert.equal(conflict.byStep.A?.[0]?.kind, 'xor-conflict');
  assert.equal(conflict.byStep.B?.[0]?.kind, 'xor-conflict');
});
test('XOR cancelled and completed occupants release without touching peers', () => {
  const nodes = [step('A', { xor: xor() }), step('B', { xor: xor() })];
  for (const s of [record('cancelled'), record('doing', true), record()]) {
    assert.deepEqual(blockers({ A: s }, now, nodes).occupants.exclusive, []);
  }
});

test('Friday completion + Monday holiday skips Saturday, Sunday and Monday', () => {
  const calendar = makeCalendar([1,2,3,4,5], ['2026-11-16']);
  const friday = parseLocal('2026-11-13')?.date;
  assert.ok(friday);
  assert.equal(toISODate(addBusinessDays(friday, 0, calendar)), '2026-11-13');
  assert.equal(toISODate(addBusinessDays(friday, 1, calendar)), '2026-11-17');
  assert.equal(toISODate(addBusinessDays(friday, 2, calendar)), '2026-11-18');
  assert.equal(isBusinessDay(parseLocal('2026-11-16').date, calendar), false);
  assert.equal(toISODate(addBusinessDays(friday, -1, calendar)), '2026-11-12');
  assert.equal(toISODate(addBusinessDays(friday, 1, makeCalendar([1,2,3,4,5], []))), '2026-11-16');
});

test('calendar days and elapsed hours differ across the Santiago daylight-saving transition', () => {
  const dates = new URL('../shared/core/src/dates.ts', import.meta.url).href;
  const result = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { applyOffset, daysUntil, makeCalendar, parseLocal, toISODate } from ${JSON.stringify(dates)};
    const start = parseLocal('2026-09-05 12:00');
    const calendar = makeCalendar([1, 2, 3, 4, 5], []);
    const day = applyOffset(start, { n: 1, unit: 'd' }, calendar);
    const hours = applyOffset(start, { n: 24, unit: 'h' }, calendar);
    assert.equal(toISODate(day.date), '2026-09-06');
    assert.equal(day.date.getHours(), 12);
    assert.equal(hours.date.getHours(), 13);
    assert.equal(day.date.getTime() - start.date.getTime(), 23 * 3_600_000);
    assert.equal(daysUntil(day, start.date), 1);
  `], { env: { ...process.env, TZ: 'America/Santiago' }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('n-of-m: 5 of 7, duplicate events, correction and impossible closed period', () => {
  const spec = { required: 5, time_zone: 'UTC', periods: [{ id: 'week', start: '2026-11-09T00:00:00Z', end: '2026-11-16T00:00:00Z' }], opportunities: Array.from({ length: 7 }, (_, i) => ({ id: `try_${i+1}`, label: `Trial ${i+1}`, period: 'week' })) };
  validateQuotaSpec(spec);
  assert.throws(() => validateQuotaSpec({ ...spec, required: 8 }));
  assert.throws(() => validateQuotaSpec({ ...spec, required: 0 }));
  let state;
  for (let i = 1; i <= 4; i++) state = updateQuota(spec, state, { id: `event_${i}`, period: 'week', opportunity: `try_${i}`, outcome: 'success' }, now);
  assert.deepEqual([quotaSummary(spec, state, now)[0].successes, quotaSummary(spec, state, now)[0].reached], [4, false]);
  state = updateQuota(spec, state, { id: 'event_4', period: 'week', opportunity: 'try_4', outcome: 'success' }, now);
  assert.equal(state.events.length, 4);
  state = updateQuota(spec, state, { id: 'event_5', period: 'week', opportunity: 'try_5', outcome: 'success' }, now);
  assert.equal(quotaSummary(spec, state, now)[0].reached, true);
  state = updateQuota(spec, state, { id: 'event_6', period: 'week', opportunity: 'try_5', outcome: 'failure', reason: 'Official correction' }, now);
  assert.equal(quotaSummary(spec, state, now)[0].reached, false);
  let impossible;
  for (let i = 1; i <= 4; i++) impossible = updateQuota(spec, impossible, { id: `fail_${i}`, period: 'week', opportunity: `try_${i}`, outcome: 'failure' }, now);
  assert.equal(quotaSummary(spec, impossible, now)[0].impossible, true);
  assert.equal(quotaSummary(spec, state, t('2026-11-16T00:00:00Z'))[0].impossible, true);
});
test('partial quantities: zero, exact threshold, above threshold, revocation', () => {
  const spec = { required: '10.50', decimals: 2, unit: 'km', thresholds: ['5.25'] };
  validatePartialSpec(spec);
  assert.deepEqual(partialSummary(spec, undefined).thresholds, { '5.25': false });
  assert.equal(partialSummary(spec, undefined).acquired, '0');
  let state = updatePartial(spec, undefined, { id: 'add_1', contribution: 'walk_1', amount: '5.25' }, now);
  assert.equal(partialSummary(spec, state).thresholds['5.25'], true);
  state = updatePartial(spec, state, { id: 'add_2', contribution: 'walk_2', amount: '6.00' }, now);
  assert.equal(partialSummary(spec, state).reached, true);
  state = updatePartial(spec, state, { id: 'remove', contribution: 'walk_1', amount: null, reason: 'Invalid contribution' }, now);
  assert.equal(partialSummary(spec, state).reached, false);
  assert.equal(decimalUnits(partialSummary(spec, state).acquired, 2), 600n);
});
test('money: reservation is not payment; funds remain global and exact', () => {
  const fund = { id: 'shared', currency: 'CLP', available: '1000', decimals: 0 };
  const m = { fund: 'shared', currency: 'CLP', required: '600', min: '0', max: '1000', step: '1' };
  const reserved = updateMoney(m, fund, undefined, { id: 'reserve_1', action: 'reserve', amount: '700' }, now);
  const nodes = { A: { money: m }, B: { money: m } };
  const states = { A: { metrics: { money: reserved } } };
  assert.equal(fundBalances([fund], nodes, states).shared, '300');
  assert.equal(metricSummary({ money: m }, states.A, [fund], { shared: '300' }, now).money.reached, false);
  assert.throws(() => updateMoney(m, { ...fund, currency: 'USD' }, undefined, { id: 'wrong', action: 'reserve', amount: '10' }, now));
  assert.throws(() => decimalUnits('1.001', 2));
  const paid = updateMoney(m, fund, reserved, { id: 'pay_1', action: 'pay', amount: '600' }, now);
  assert.equal(metricSummary({ money: m }, { metrics: { money: paid } }, [fund], { shared: '300' }, now).money.reached, true);
  assert.equal(fundBalances([fund], nodes, { A: { metrics: { money: paid } } }).shared, '300');
  const sum = fundBalances([fund], nodes, { A: { metrics: { money: reserved } }, B: { metrics: { money: reserved } } });
  assert.equal(sum.shared, '-400'); // Explicit diagnostic; API must reject this while holding the account lock.
});
test('offline six-hour gate accepts exact border, fails closed on clock rollback and malformed anchors', () => {
  const anchor = 1_800_000_000_000;
  assert.equal(withinReplayWindow(anchor, anchor + OFFLINE_REPLAY_LIMIT_MS - 1_000), true);
  assert.equal(withinReplayWindow(anchor, anchor + OFFLINE_REPLAY_LIMIT_MS), true);
  assert.equal(withinReplayWindow(anchor, anchor + OFFLINE_REPLAY_LIMIT_MS + 1_000), false);
  assert.equal(withinReplayWindow(anchor, anchor - 1), false);
  assert.equal(withinReplayWindow(NaN, anchor), false);
  assert.equal(withinReplayWindow(anchor, Infinity), false);
  assert.equal(withinReplayWindow(-1, 0), true); // Numeric window alone does not authenticate the anchor.
});

// Exercise the actual compiler/evaluator without a YAML library or simulated date arithmetic.
// The full YAML round trip is separately exercised by Vitest.
import { buildDefinition } from '../shared/core/src/file/build.ts';
import { makeCtx } from '../shared/core/src/file/ctx.ts';
import { compileDefinition } from '../shared/core/src/engine/compile.ts';
import { evaluatePlan } from '../shared/core/src/engine/evaluate.ts';
const compile = (steps, { holidays = [], start = '2026-11-04' } = {}) => {
  const ctx = makeCtx();
  const raw = { format: 8, plan: { uid: 'p'.repeat(64), title: 'QA', start, holidays }, lines: [{ uid: 'l'.repeat(64), id: 'L', name: 'Lane', goal: steps.at(-1)?.id, steps }] };
  const built = buildDefinition(raw, ctx, now);
  const result = compileDefinition(built.definition);
  const errors = [...ctx.issues, ...result.issues].filter(i => i.severity === 'error' || i.severity === 'fatal');
  assert.deepEqual(errors, []);
  assert.ok(result.plan);
  return result.plan;
};
const done = (iso) => ({ checked: true, choice: null, phase: null, value: null, iteration: 0, doneAt: iso, failedAck: null, updatedAt: iso });

test('repeat compiler expands stable independent occurrences and preserves their IDs across recompilation', () => {
  const steps = [{ id: 'SESSION', uid: 's'.repeat(64), title: 'Session', date: '2026-11-10', repeat: { times: 3, every: '1 w', chained: false } }];
  const first = compile(steps);
  const again = compile(steps);
  assert.deepEqual(['SESSION_1','SESSION_2','SESSION_3','SESSION'].map(id => first.nodes[id].uid), ['SESSION_1','SESSION_2','SESSION_3','SESSION'].map(id => again.nodes[id].uid));
  assert.equal(new Set(['SESSION_1','SESSION_2','SESSION_3','SESSION'].map(id => first.nodes[id].uid)).size, 4);
  const ev = evaluatePlan(first, { SESSION_1: done('2026-11-10T15:00:00Z') }, now);
  assert.equal(ev.nodes.SESSION_1.done, true);
  assert.equal(ev.nodes.SESSION_2.done, false);
  assert.equal(ev.nodes.SESSION.done, false);
  assert.deepEqual(['SESSION_1','SESSION_2','SESSION_3'].map(id => toISODate(ev.dates.field(id, 'date').date)), ['2026-11-10','2026-11-17','2026-11-24']);
});
test('business-day anchors recompute after correction and disappearing completion', () => {
  const steps = [{ id: 'FORM', title: 'Application' }, { id: 'NEXT', title: 'Visit', requires: 'FORM', date: 'FORM.done + 2 bd' }];
  const p = compile(steps, { holidays: ['2026-11-16'] });
  assert.equal(evaluatePlan(p, {}, now).dates.field('NEXT', 'date'), null);
  const friday = evaluatePlan(p, { FORM: done('2026-11-13T12:00:00Z') }, now);
  assert.equal(toISODate(friday.dates.field('NEXT', 'date').date), '2026-11-18');
  const corrected = evaluatePlan(p, { FORM: done('2026-11-12T12:00:00Z') }, now);
  assert.equal(toISODate(corrected.dates.field('NEXT', 'date').date), '2026-11-17');
  const changedCal = compile(steps);
  assert.equal(toISODate(evaluatePlan(changedCal, { FORM: done('2026-11-13T12:00:00Z') }, now).dates.field('NEXT','date').date), '2026-11-17');
});
test('automatic wait at five o\'clock requires the prerequisite and never completes twice on reevaluation', () => {
  const p = compile([{ id: 'REQUIRE', title: 'Prerequisite' }, { id: 'WAIT', title: 'Wait', type: 'wait', requires: 'REQUIRE', auto_complete: '2026-11-11 05:00' }]);
  const state = { REQUIRE: done('2026-11-10T15:00:00Z') };
  const before = evaluatePlan(p, state, new Date(2026,10,11,4,59,59));
  const instant = new Date(2026,10,11,5,0,0);
  const after = evaluatePlan(p, state, instant);
  assert.equal(before.nodes.WAIT.done, false);
  assert.equal(after.nodes.WAIT.done, true);
  assert.equal(after.dates.field('WAIT','done').date.getTime(), evaluatePlan(p, state, instant).dates.field('WAIT','done').date.getTime());
  assert.equal(evaluatePlan(p, {}, new Date(2026,10,11,12)).nodes.WAIT.done, false);
});
