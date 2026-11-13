import { describe, expect, it } from 'vitest';
import { dueNotifications, evaluatePlan, planIntent, type StateMap } from '../src/index.ts';
import { loadPlanDocument } from '../src/file/index.ts';
import { done } from './helpers.ts';

const date = (time: string) => new Date(`2032-07-12T${time}Z`);
const uid = (id: string) => id.padEnd(64, 'x');
const step = (id: string, options = {}) => ({ id, uid: uid(id), title: id, requires: 'none', ...options });
const lane = (id: string, steps: unknown[]) => ({ id, uid: uid(id), name: id, steps });
const load = (lines: unknown[], timezone = 'UTC') => loadPlanDocument({
  format: 8, plan: { title: 'Gate windows', timezone }, lines,
}, { now: date('12:00:00') });
const pending = { ...done(), checked: false, doneAt: null } as const;
const group = step('GROUP', { type: 'milestone', group: { container: true } });
const member = step('MEMBER', { group: { parent: uid('GROUP') } });

function compiled(result: ReturnType<typeof load>) {
  if (!result.plan || !result.ok) throw new Error(JSON.stringify(result.issues));
  return result.plan;
}

describe('gate windows based on derived dates', () => {
  it.each([
    ['11:59:59.999', 'available'], ['12:00:00', 'blocked'],
    ['12:59:59.999', 'blocked'], ['13:00:00', 'available'],
  ])('evaluates a gate based on GROUP.done at %s (%s)', (time, status) => {
    const plan = compiled(load([
      lane('AA', [step('TARGET')]),
      lane('ZZ', [step('EVENT', {
        date: { from: 'GROUP.done + 1 h', to: 'GROUP.done + 2 h' },
        gate: { mode: 'scheduled', targets: [uid('TARGET')] },
      }), group, member]),
    ]));
    const ev = evaluatePlan(plan, { MEMBER: done(date('11:00:00').toISOString()) }, date(time));
    expect(ev.nodes.TARGET?.status).toBe(status);
    if (status === 'blocked') {
      expect(ev.nodes.TARGET?.gateReason).toEqual({ kind: 'event', controllers: ['EVENT'], until: date('13:00:00') });
      expect(planIntent(plan, ev, { type: 'check', nodeId: 'TARGET' }).rejected).toBe(true);
    }
  });

  it('resolves dates through an alias that was read before its automatic wait completed', () => {
    const plan = compiled(load([lane('AA', [
      step('ALIAS', { date: ['TIMER.done + 1 h', '2032-07-13 12:00'] }),
      step('EARLY', { due: 'ALIAS.date' }),
      step('TARGET'),
      step('TIMER', { type: 'wait', auto_complete: '2032-07-12 11:00' }),
      step('EVENT', { date: 'ALIAS.date', duration: '1 h', gate: { mode: 'scheduled', targets: [uid('TARGET')] } }),
    ])]));
    const ev = evaluatePlan(plan, {}, date('12:10:00'));
    expect(ev.nodes.TIMER?.done).toBe(true);
    expect(ev.nodes.EVENT?.timing.scheduled?.date).toEqual(date('12:00:00'));
    expect(ev.nodes.TARGET?.gateReason?.until).toEqual(date('13:00:00'));
  });

  it('does not use an incomplete, cancelled or failed anchor', () => {
    const plan = compiled(load([lane('AA', [
      step('TARGET'), group, member,
      step('EVENT', { date: 'GROUP.done + 1 h', duration: '1 h', gate: { mode: 'scheduled', targets: [uid('TARGET')] } }),
    ])]));
    const states: StateMap[] = [{}, { MEMBER: { ...pending, phase: 'cancelled' } }, { MEMBER: { ...pending, phase: 'failed' } }];
    for (const state of states) expect(evaluatePlan(plan, state, date('12:00:00')).nodes.TARGET?.gateReason).toBeUndefined();
  });

  it('applies the winning XOR gate across a lane and releases it when cancelled', () => {
    const plan = compiled(load([
      lane('AA', [step('FIRST'), step('SECOND')]),
      lane('ZZ', [group, member,
        step('EVENT', { date: 'GROUP.done + 1 h', duration: '1 h', gate: { mode: 'scheduled', targets: [uid('AA'), uid('FIRST')], exclusive: 'room' } }),
        step('PEER', { gate: { mode: 'doing', exclusive: 'room' } }),
      ]),
    ]));
    const state = { MEMBER: done(date('11:00:00').toISOString()) };
    const ev = evaluatePlan(plan, state, date('12:00:00'));
    expect(ev.nodes.FIRST?.gateReason?.controllers).toEqual(['EVENT']);
    expect(ev.nodes.SECOND?.gateReason?.controllers).toEqual(['EVENT']);
    expect(ev.nodes.PEER?.gateReason?.kind).toBe('exclusive');
    expect(evaluatePlan(plan, { ...state, EVENT: { ...pending, phase: 'cancelled' } }, date('12:00:00')).nodes.FIRST?.status).toBe('available');
    const doing = evaluatePlan(plan, { ...state, PEER: { ...pending, phase: 'doing' } }, date('12:00:00'));
    expect(doing.nodes.EVENT?.gateReason?.controllers).toEqual(['PEER']);
    expect(doing.nodes.SECOND?.status).toBe('available');
  });

  it('reports a cycle when the target controls the date that gates its own automatic work', () => {
    const result = load([lane('AA', [
      step('TARGET', { type: 'wait', auto_complete: '2032-07-12 11:00' }),
      step('EVENT', { date: 'TARGET.done + 1 h', duration: '1 h', gate: { mode: 'scheduled', targets: [uid('TARGET')] } }),
    ])]);
    expect(result.ok).toBe(false);
    expect(result.issues).toContainEqual(expect.objectContaining({ code: 'date-cycle', severity: 'fatal' }));
  });
});

describe('notification civil dates', () => {
  it('retains the all-day date when the delivery instant is on the previous UTC day', () => {
    const plan = compiled(load([lane('AA', [step('VISIT', { date: '2032-07-13' })])], 'Pacific/Auckland'));
    const now = date('12:00:00');
    const reminders = dueNotifications(plan, evaluatePlan(plan, {}, now), date('00:00:00'), new Date('2032-07-13T10:00:00Z'))
      .filter(({ nodeId, field }) => nodeId === 'VISIT' && field === 'date');
    expect(reminders.length).toBeGreaterThan(0);
    expect(reminders.every(({ target, calendarDate }) => target.toISOString() === '2032-07-12T21:00:00.000Z' && calendarDate === '2032-07-13')).toBe(true);
  });

  it('keeps an exact instant for a timed event and excludes a send exactly at the lower bound', () => {
    const plan = compiled(load([lane('AA', [step('VISIT', { date: '2032-07-13 09:00' })])], 'Pacific/Auckland'));
    const ev = evaluatePlan(plan, {}, date('12:00:00'));
    const end = new Date('2032-07-13T10:00:00Z');
    const first = dueNotifications(plan, ev, date('00:00:00'), end).find(({ field }) => field === 'date')!;
    expect(first.target).toEqual(date('21:00:00'));
    expect(first.calendarDate).toBeNull();
    expect(dueNotifications(plan, ev, first.at, end).map(({ key }) => key)).not.toContain(first.key);
    expect(dueNotifications(plan, ev, new Date(first.at.getTime() - 1), first.at).map(({ key }) => key)).toContain(first.key);
  });
});
