import { describe, expect, it } from 'vitest';
import { createDateResolver, EMPTY_TIMING, evaluatePlan, parseDateString, parseLocal, validateIntent, type DateBase, type DateExpr, type DateField, type DatePlanView, type Timing } from '../src/index.ts';
import { loadPlanDocument } from '../src/file/index.ts';

const instant = new Date('2032-08-01T12:00:00.000Z');
const calc = (base: DateBase): DateExpr => ({ type: 'calc', base, offsets: [], src: '' });
const absolute = calc({ type: 'abs', iso: '2032-08-01', dateOnly: true });
const ref = (id: string, field: DateField = 'date'): DateExpr => calc({ type: 'ref', id, field });
const view = (timing: Record<string, Partial<Timing>>): DatePlanView => ({
  nodes: Object.fromEntries(Object.entries(timing).map(([id, spec]) => [id, { timing: { ...EMPTY_TIMING, ...spec } }])),
  start: null, timezone: 'UTC', workdays: [], holidays: [],
});

describe('date reference chains', () => {
  it('resolves 5,501 aliases in reverse dependency order and applies each offset once', () => {
    const steps = Array.from({ length: 5_501 }, (_, index) => {
      const n = 5_500 - index;
      return { id: `N${n}`, title: `Node ${n}`, requires: 'none', date: n ? `N${n - 1}.date + 1 min` : '2032-08-01' };
    });
    const loaded = loadPlanDocument({
      format: 8, plan: { title: 'Long date chain', timezone: 'UTC' }, lines: [{ id: 'LINE', name: 'Line', steps }],
    }, { now: instant });
    if (!loaded.ok || !loaded.plan) throw new Error(JSON.stringify(loaded.issues.slice(0, 4)));
    const date = evaluatePlan(loaded.plan, {}, instant).nodes['N5500']?.timing.scheduled;
    expect(date?.date.toISOString()).toBe('2032-08-04T19:40:00.000Z');
    expect(date?.dateOnly).toBe(false);
  });

  it('updates cached aliases, first choices and ends when an automatic completion arrives', () => {
    const dates = createDateResolver(view({
      STARTING: { auto: absolute },
      CHOICE: { date: { type: 'first', items: [ref('STARTING', 'done'), absolute], src: '' } },
      ALIAS: { date: ref('CHOICE') },
      EVENT: { date: absolute, dateEnd: ref('STARTING', 'done'), duration: { src: '2 h', offsets: [{ n: 2, unit: 'h' }] } },
    }), {}, instant, { evaluated: true });
    expect(dates.field('ALIAS', 'date')?.date.toISOString()).toBe('2032-08-01T00:00:00.000Z');
    expect(dates.field('EVENT', 'end')?.date.toISOString()).toBe('2032-08-01T02:00:00.000Z');
    dates.setDone('STARTING', { date: instant, dateOnly: false, zone: 'UTC' });
    expect(dates.field('ALIAS', 'date')?.date.toISOString()).toBe(instant.toISOString());
    expect(dates.field('EVENT', 'end')?.date.toISOString()).toBe(instant.toISOString());
  });

  it('skips unresolved references and keeps evaluating the remaining fallback dates', () => {
    const dates = createDateResolver(view({
      FIRST: { date: { type: 'first', items: [ref('FIRST'), ref('unknown'), absolute], src: '' } },
    }), {}, instant);
    expect(dates.field('unknown', 'date')).toBeNull();
    expect(dates.field('FIRST', 'date')?.date.toISOString()).toBe('2032-08-01T00:00:00.000Z');
  });
});

describe('civil dates and completion timestamps', () => {
  it.each(['2031-02-29', '2032-02-30', '2032-08-01 24:00', '2032-08-01 14:05:60'])('rejects %s at the progress API boundary', (value) => {
    const nodeId = 'n'.repeat(64);
    expect(parseLocal(value, 'UTC')).toBeNull();
    expect(validateIntent({ version: 0, intent: { type: 'value', nodeId, value } })).toEqual({ ok: false, field: 'value' });
    expect(validateIntent({ version: 0, intent: { type: 'check', nodeId, value } })).toEqual({ ok: false, field: 'value' });
  });

  it('keeps seconds from plan dates and milliseconds and offsets from stored completions', () => {
    expect(parseDateString('2032-02-29 14:05:59')).toMatchObject({ base: { iso: '2032-02-29T14:05:59' } });
    expect(parseLocal('2032-02-29T14:05:59.456-03:00', 'UTC')?.date.toISOString()).toBe('2032-02-29T17:05:59.456Z');
    expect(parseLocal('2032-02-30T00:00:00Z')).toBeNull();
    expect(parseLocal('2032-02-29T24:00:00Z')).toBeNull();
    expect(validateIntent({ version: 0, intent: { type: 'value', nodeId: 'n'.repeat(64), value: '2032-02-29T14:05:59' } }).ok).toBe(true);
  });
});
