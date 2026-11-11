/** Dependency-free runtime checks using Node's built-in TypeScript type stripping. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decimalUnits, unitsText, updateQuota, quotaSummary, validateQuotaSpec,
  partialSummary, updatePartial, assertMetricsRecord, updateMoney, releaseMoney,
  assertFunds, fundBalances, metricSummary, convertedUnits,
} from '../shared/core/src/metrics.ts';

const quota = { required: 2, time_zone: 'America/Santiago', periods: [{ id: 'period_1', start: '2026-09-01T00:00:00-04:00', end: '2026-09-08T00:00:00-03:00' }], opportunities: ['a','b','c'].map(id => ({ id, label: id, period: 'period_1' })) };
const partial = { required: '10.50', unit: 'km', decimals: 2, thresholds: ['5.25'] };
const fund = { id: 'fund_1', currency: 'CLP', decimals: 0, available: '1000' };
const money = { fund: 'fund_1', currency: 'CLP', required: '600', min: '0', max: '1400', step: '1' };
const t = new Date('2026-09-02T12:00:00Z');

test('exact large decimals and half-up explicit FX', () => {
  assert.equal(decimalUnits('9007199254740993.25', 2), 900719925474099325n);
  assert.equal(unitsText(1205n, 2), '12.05');
  assert.equal(convertedUnits('1', 0, '1.005', 2), 101n);
  assert.throws(() => decimalUnits('12.345', 2));
});
test('n out of m, deduplication, corrections and impossibility', () => {
  validateQuotaSpec(quota);
  const rec1 = updateQuota(quota, undefined, {id:'event1', period:'period_1', opportunity:'a', outcome:'success'}, t);
  assert.equal(updateQuota(quota, rec1, {id:'event1', period:'period_1', opportunity:'a', outcome:'success'}, t).events.length, 1);
  assert.throws(() => updateQuota(quota, rec1, {id:'event2', period:'period_1', opportunity:'a', outcome:'failure'}, t));
  const rec2 = updateQuota(quota, rec1, {id:'event2', period:'period_1', opportunity:'a', outcome:'failure', reason:'rechecked'}, t);
  const rec3 = updateQuota(quota, rec2, {id:'event3', period:'period_1', opportunity:'b', outcome:'failure'}, t);
  assert.equal(quotaSummary(quota, rec3, t)[0].impossible, true);
  assertMetricsRecord({quota}, {quota:rec3}, []);
});
test('DST half-open intervals and corrected archived periods', () => {
  const spec={required:1,time_zone:'America/Santiago',periods:[{id:'dst',start:'2026-09-05T00:00:00-04:00',end:'2026-09-07T00:00:00-03:00'}],opportunities:[{id:'hit',label:'hit',period:'dst'}]};
  validateQuotaSpec(spec);
  assert.equal(quotaSummary(spec, undefined, new Date('2026-09-07T02:59:59Z'))[0].impossible,false);
  const at=new Date('2026-09-07T03:00:00Z');
  let r=updateQuota(spec,undefined,{id:'close',period:'dst',close:true},at);
  assert.equal(r.closures[0].impossible,true);
  r=updateQuota(spec,r,{id:'correct',period:'dst',opportunity:'hit',outcome:'success',reason:'official'},at);
  assert.equal(r.closures.at(-1).reached,true);
  assertMetricsRecord({quota:spec}, {quota:r}, []);
});
test('reversible partial contributions, threshold independent of full completion', () => {
  let r=updatePartial(partial, undefined, {id:'add1',contribution:'walk1',amount:'5.25'},t);
  assert.equal(partialSummary(partial,r).thresholds['5.25'],true);
  assert.equal(partialSummary(partial,r).reached,false);
  r=updatePartial(partial,r,{id:'add2',contribution:'walk2',amount:'10.25'},t);
  assert.equal(partialSummary(partial,r).acquired,'15.5');
  r=updatePartial(partial,r,{id:'correction',contribution:'walk2',amount:null,reason:'duplicate'},t);
  assert.equal(partialSummary(partial,r).reached,false);
  assertMetricsRecord({partial}, {partial:r}, []);
});
test('shared exact funds: reserved vs paid, immutable replay, refund', () => {
  let a=updateMoney(money,fund,undefined,{id:'r1',action:'reserve',amount:'700'},t);
  let b=updateMoney(money,fund,undefined,{id:'r2',action:'reserve',amount:'300'},t);
  assert.deepEqual(fundBalances([fund],{a:{money},b:{money}},{a:{metrics:{money:a}},b:{metrics:{money:b}}}),{fund_1:'0'});
  assert.throws(() => assertFunds([fund],{a:{money},b:{money}},{a:{metrics:{money:a}},b:{metrics:{money:{...b,reserved:'301'}}}}));
  a=updateMoney(money,fund,a,{id:'p1',action:'pay',amount:'600'},t);
  assert.equal(metricSummary({quota:null,partial:null,money},{metrics:{money:a}},[fund],{fund_1:'0'},t).completed,true);
  a=updateMoney(money,fund,a,{id:'f1',action:'refund',amount:'100',reason:'reversed'},t);
  a=releaseMoney(fund,a,{id:'x1',amount:'100',reason:'released'},t);
  assert.equal(a.paid,'500');
  assertMetricsRecord({money},{money:a},[fund]);
});

test('implicit quota sentinel accepts IANA time zones; explicit wrong offsets are still rejected', () => {
  const spec = { ...quota, periods: [], opportunities: quota.opportunities.map(({ period, ...o }) => o) };
  assert.doesNotThrow(() => validateQuotaSpec(spec));
  const state = updateQuota(spec, undefined, {id:'default_evt', period:'default', opportunity:spec.opportunities[0].id, outcome:'success'}, t);
  assert.equal(quotaSummary(spec, state, t)[0].successes, 1);
  assert.throws(() => validateQuotaSpec({ ...spec, periods:[{id:'default',start:'2026-11-01T00:00:00Z',end:'2026-12-01T00:00:00Z'}] }), /offset/i);
});
test('IANA boundary offset mismatches are rejected instead of silently shifting DST periods', () => {
  assert.throws(() => validateQuotaSpec({ ...quota, periods: [{ ...quota.periods[0], end:'2026-09-08T00:00:00-04:00' }] }), /offset/);
});
test('replayed contribution journals and forged monetary balances are rejected', () => {
  const r=updatePartial(partial, undefined, {id:'add1', contribution:'run1', amount:'1.25'}, t);
  assert.throws(() => assertMetricsRecord({partial},{partial:{...r,contributions:[{...r.contributions[0],amount:'3.5'}]}},[]));
  const m=updateMoney(money,fund,undefined,{id:'r1',action:'reserve',amount:'10'},t);
  assert.throws(() => assertMetricsRecord({money},{money:{...m,paid:'10'}},[fund]));
  assert.throws(() => updateMoney({...money,currency:'USD'},fund,undefined,{id:'r2',action:'reserve',amount:'5'},t), /currency/);
});
