import { describe, expect, it, vi } from 'vitest';
import type { CompiledPlan, Evaluation, NodeEval, PlanNode } from '@plan/core';

// Keep the status and chip assertions independent of the user's current locale and clock.
// Formatting and translation are separately exercised by their own suites.
vi.mock('../src/i18n/index.ts', () => {
  const text = (label: string) => (v: Record<string, unknown>) => `${label}:${Object.values(v).join('|')}`;
  return { t: () => ({
    chips: {
      impossible: 'impossible', failed: 'failed', failedUpstream: 'upstream-failed', failedDownstream: 'downstream-failed',
      chosen: text('chosen'), choose: 'choose', failsIn: text('fails-in'), missing: text('missing'),
      overdue: text('overdue'), dueAndDeadline: text('due-deadline'), deadline: text('deadline'), due: text('due'),
      auto: text('auto'), from: text('from'), expected: text('expected'), risk: 'risk', value: text('value'),
      validityExpired: text('expired'), validUntil: text('valid-until'), attempt: text('attempt'),
    },
    statusText: {
      chosen: text('chosen'), autoDone: 'auto-done', done: 'done', excludedCancel: 'excluded-cancel',
      excludedPrune: 'excluded-prune', excludedRoute: 'excluded-route', cancelled: 'cancelled',
      failedUpstream: text('failed-upstream'), failedDownstream: 'failed-downstream', failedDeadline: text('failed-deadline'), failedLate: 'failed-late',
      blockedCondition: text('blocked-condition'), blocked: text('blocked'), note: 'note',
      chooseOption: 'choose-option', autoStep: 'auto-step', availableNow: 'available-now',
      lateCheckBefore: text('late-check-before'), deadlineRel: text('deadline-rel'), overdueSince: text('overdue-since'), dueRel: text('due-rel'),
      from: text('from'), suggestedAfter: text('suggested-after'), availableFrom: text('available-from'),
      waiting: 'waiting', requires: text('requires'), someStep: 'unknown-step',
    },
    status: { done: 'DONE', available: 'AVAILABLE', failed: 'FAILED', blocked: 'BLOCKED', locked: 'LOCKED', waiting: 'WAITING' },
    stepAria: { line: text('line'), upcoming: 'upcoming', roadblock: 'roadblock', suggested: 'suggested' },
  }) };
});
vi.mock('../src/lib/format.ts', () => ({
  short: (v?: { date: Date } | null) => v ? v.date.toISOString().slice(0, 10) : '',
  relDays: () => 'soon',
  untilShort: () => 'shortly',
}));
import { ariaFor, stationChip, statusLine, statusIcon, kindIcon } from '../src/lib/describe.ts';

const TODAY = new Date('2026-11-13T12:00:00Z');
const at = (date = '2026-11-15T12:00:00Z') => ({ date: new Date(date), dateOnly: true });
const plan = {
  nodes: {
    A: { id: 'A', title: 'Prepare', lane: 'L' },
    B: { id: 'B', title: 'Publish', lane: 'L' },
  },
  lanes: [{ id: 'L', name: 'Release', synthetic: false }],
  loops: [{ head: 'LOOP' }],
} as unknown as CompiledPlan;
const node = (patch: Record<string, unknown> = {}) => ({
  id: 'A', lane: 'L', title: 'Prepare', kind: 'task', auto: false, input: null, ...patch,
}) as unknown as PlanNode;
const status = (patch: Record<string, unknown> = {}): NodeEval => ({
  status: 'available', done: false, impossible: false, risk: false, roadblock: false,
  choices: [], waitingOn: [], softWaitingOn: [], failRoots: [],
  record: { iteration: 0, value: null }, timing: {}, ...patch,
}) as unknown as NodeEval;
const ev = (patch: Record<string, unknown> = {}) => ({ now: TODAY, suggested: null, ...patch }) as unknown as Evaluation;
const chip = (n: Record<string, unknown>, e: Record<string, unknown>) => stationChip(plan, node(n), status(e), TODAY);
const line = (n: Record<string, unknown>, e: Record<string, unknown>) => statusLine(plan, node(n), status(e), ev());

describe('station statuses and accessible text', () => {
  it.each([
    ['done', {}, { status: 'done', done: true }, 'done'],
    ['auto done', { auto: true }, { status: 'done', done: true }, 'auto-done'],
    ['chosen option', { kind: 'decision' }, { status: 'done', done: true, choices: ['Yes'] }, 'chosen:Yes'],
    ['cancelled', {}, { status: 'cancelled' }, 'cancelled'],
    ['excluded by cancellation', {}, { status: 'excluded', excludedBy: 'cancel' }, 'excluded-cancel'],
    ['excluded by pruning', {}, { status: 'excluded', excludedBy: 'prune' }, 'excluded-prune'],
    ['excluded by decision', {}, { status: 'excluded', excludedBy: 'decision' }, 'excluded-route'],
    ['failed upstream', {}, { status: 'failed', failedBy: 'upstream', failRoots: ['B'] }, 'failed-upstream:Publish'],
    ['failed downstream', {}, { status: 'failed', failedBy: 'downstream' }, 'failed-downstream'],
    ['failed deadline', {}, { status: 'failed', failedBy: 'deadline', timing: { hard: at() } }, 'failed-deadline:2026-11-15'],
    ['failed late', {}, { status: 'failed', failedBy: 'late' }, 'failed-late'],
    ['manual block', {}, { status: 'blocked', blockReason: { kind: 'manual', text: 'Pause' } }, 'blocked:Pause'],
    ['note', { kind: 'note' }, { status: 'info' }, 'note'],
    ['choice needed', { kind: 'decision' }, { status: 'available' }, 'choose-option'],
    ['automated task', { auto: true }, { status: 'available' }, 'auto-step'],
    ['ordinary task', {}, { status: 'available' }, 'available-now'],
    ['waiting on nothing', {}, { status: 'locked' }, 'waiting'],
    ['waiting on prerequisites', {}, { status: 'locked', waitingOn: ['A', 'B'] }, 'requires:Prepare, Publish|0'],
  ] as const)('%s', (_name, n, e, expected) => {
    expect(line(n, e)).toBe(expected);
  });
  it('keeps unknown dependency IDs visible instead of silently discarding them', () => {
    expect(line({}, { status: 'locked', waitingOn: ['UNKNOWN'] })).toBe('requires:UNKNOWN|0');
  });
  it('reports the date a locked task becomes available', () => {
    expect(line({}, { status: 'locked', timing: { notYet: true, notBefore: at() } })).toBe('available-from:2026-11-15');
  });
  it('an available overdue task includes both its state and date', () => {
    expect(line({}, { timing: { due: at(), overdue: true, upcoming: true } })).toBe('available-now · overdue-since:2026-11-15');
  });
  it('screen-reader label combines actual title, line, status and useful callouts', () => {
    const label = ariaFor(plan, node(), status({ timing: { upcoming: true }, roadblock: true }), ev({ suggested: 'A' }));
    expect(label).toContain('Prepare');
    expect(label).toContain('line:Release');
    expect(label).toContain('AVAILABLE');
    expect(label).toContain('upcoming');
    expect(label).toContain('roadblock');
    expect(label).toContain('suggested');
  });
});

describe('station chips prioritize danger over warnings and informational metadata', () => {
  it('does not manufacture a chip when nothing is notable', () => {
    expect(chip({}, {})).toBeNull();
  });
  it('impossible conditions are dangerous even without a failure status', () => {
    expect(chip({}, { impossible: true })).toMatchObject({ text: 'impossible', tone: 'danger' });
  });
  it('failure source wins over ordinary dates', () => {
    expect(chip({}, { status: 'failed', failedBy: 'upstream', timing: { due: at() } })).toMatchObject({ text: 'upstream-failed', tone: 'danger' });
    expect(chip({}, { status: 'failed', failedBy: 'downstream' })).toMatchObject({ text: 'downstream-failed', tone: 'danger' });
  });
  it('unselected available decisions offer a choice; selected decisions show their selection', () => {
    expect(chip({ kind: 'decision' }, {})).toEqual({ text: 'choose', tone: 'warn' });
    expect(chip({ kind: 'decision' }, { choices: ['Plan A'] })).toEqual({ text: 'chosen:Plan A', tone: 'ok' });
  });
  it('late timing and overdue dates remain separate clauses, with danger taking priority', () => {
    const c = chip({}, { timing: { late: true, failAt: TODAY, overdue: true, due: at() } });
    expect(c?.text).toContain('fails-in:shortly');
    expect(c?.text).toContain('overdue:2026-11-15');
    expect(c?.tone).toBe('danger');
  });
  it('renders separate due date and deadline when they differ', () => {
    expect(chip({}, { timing: { due: at(), hard: at('2026-11-16T12:00:00Z') } })?.text).toContain('due-deadline:2026-11-15|2026-11-16');
  });
  it('a hard deadline alone is a warning only when approaching', () => {
    expect(chip({}, { timing: { hard: at(), upcoming: true } })?.tone).toBe('warn');
    expect(chip({}, { timing: { hard: at(), upcoming: false } })?.tone).toBe('neutral');
  });
  it('required input is labelled with the real input label, even with a due date', () => {
    const c = chip({ input: { label: 'Delivery proof number' } }, { needsInput: true, timing: { due: at() } });
    expect(c?.text).toContain('missing:Delivery proof number');
  });
  it('records and dates on a completed task show validity, not the old due state', () => {
    expect(chip({}, { done: true, status: 'done', timing: { validUntil: at(), validityExpired: false } })).toMatchObject({ text: 'valid-until:2026-11-15', tone: 'neutral' });
    expect(chip({}, { done: true, status: 'done', timing: { validUntil: at(), validityExpired: true } })).toMatchObject({ text: 'expired:2026-11-15', tone: 'danger' });
  });
  it('records values that are not date strings without discarding their original content', () => {
    expect(chip({ input: { label: 'Result code' } }, { record: { value: 'ABC-123', iteration: 0 } })?.text).toContain('value:Result code|ABC-123');
  });
  it('risk, automated time and expectation window are all visible', () => {
    const c = chip({}, { risk: true, timing: { autoAt: at(), expectFrom: at(), expectTo: at('2026-11-20T12:00:00Z') } });
    expect(c?.text).toContain('auto:2026-11-15');
    expect(c?.text).toContain('expected:2026-11-15|2026-11-20');
    expect(c?.tone).toBe('warn');
  });
  it('a loop shows the visible attempt number after the first iteration', () => {
    const n = node({ id: 'LOOP' });
    const result = stationChip(plan, n, status({ record: { value: null, iteration: 2 } }), TODAY);
    expect(result?.text).toContain('attempt:3');
  });
  it('symbol mapping covers cancellation, information, junction and start', () => {
    expect(statusIcon('task', status({ status: 'cancelled' }))).toBe('cancel');
    expect(statusIcon('task', status({ status: 'info' }))).toBe('note');
    expect(kindIcon('junction')).toBe('merge');
    expect(kindIcon('start')).toBe('flag');
  });
});
