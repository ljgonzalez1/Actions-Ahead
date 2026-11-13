import { evaluatePlan, type CompiledPlan, type NodeRecord, type StateMap } from '@plan/core';
import { loadPlanText } from '@plan/core/file';
import { localeSync } from '@plan/i18n/all';
import { describe, expect, it } from 'vitest';
import { describeEffects, inverseIntent, listStepCommands, listTitles, type StepCommandId } from '../src/views/sheet/stepCommands.ts';
import { FORMAT_VERSION } from '@plan/config';

/**
 * REQ_DOING_UI, REQ_CANCEL_NODE, REQ_FORCE_STATE, REQ_TIMERS_FORCE, REQ_EXPLAIN_BLOCKERS:
 * the state commands of a step are the same list for the menu, the sheet and the editor; a rejected
 * one says why; an overridable rule offers a forced variant with its preview; a rule that can never
 * be forced does not.
 */

const NOW = new Date(2026, 10, 10, 12, 0);
const m = localeSync('en_US').m;
const es = localeSync('es_CL').m;

const YAML = `format: ${FORMAT_VERSION}
plan:
  title: House
  start: "2026-11-01"
lines:
  - id: HOUSE
    name: House
    steps:
      - { id: PAINT, title: Paint the room }
      - { id: DRY, title: Wait for it to dry, requires: PAINT }
      - { id: FURNITURE, title: Put the furniture back, requires: "PAINT or CLEAN" }
      - { id: CLEAN, title: Clean }
      - { id: VISIT, title: Technical visit, not_before: "2026-12-01" }
      - { id: BLOQ, title: Ask for the permit, blocked: "The signature is missing" }
      - { id: LETTER, type: wait, title: Wait for the letter, date: "2026-11-20" }
      - { id: NOTE, type: note, title: Note, annotates: PAINT }
      - { id: ROUTE, type: decision, title: Choose a colour, options: [White, Grey] }
      - { id: WHITE, title: Buy white, requires: "ROUTE=«White»" }
`;

function fixture(): CompiledPlan {
  const r = loadPlanText(YAML, { now: NOW });
  if (!r.plan) throw new Error(r.issues.map((i) => i.code).join(', '));
  return r.plan;
}

const plan = fixture();
const rec = (p: Partial<NodeRecord> = {}): NodeRecord => ({ checked: false, choice: null, value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: null, ...p });

function commands(id: string, state: StateMap = {}, readOnly = false, msgs = m) {
  const ev = evaluatePlan(plan, state, NOW);
  return listStepCommands({ plan, ev, state, now: NOW, id, readOnly, m: msgs });
}
const ids = (list: ReturnType<typeof commands>): StepCommandId[] => list.map((c) => c.id);

describe('REQ_DOING_UI · start and pause', () => {
  it('an available step can be started; nothing is forced', () => {
    const list = commands('PAINT');
    expect(ids(list)).toEqual(['start', 'cancel', 'fail']);
    const start = list[0];
    expect(start?.disabled).toBe(false);
    expect(start?.intent).toEqual({ type: 'start', nodeId: 'PAINT' });
    expect(start?.confirm).toBe('none');
  });

  it('a step in doing offers pause (and no start)', () => {
    const list = commands('PAINT', { PAINT: rec({ phase: 'doing', startedAt: '2026-11-10T10:00:00.000Z' }) });
    expect(ids(list)).toContain('pause');
    expect(ids(list)).not.toContain('start');
    expect(list.find((c) => c.id === 'pause')?.intent).toEqual({ type: 'pause', nodeId: 'PAINT' });
  });

  it('a done step has no state commands', () => {
    expect(commands('PAINT', { PAINT: rec({ checked: true, doneAt: '2026-11-09T10:00:00.000Z' }) })).toEqual([]);
  });

  it('start of a step whose requirements are pending is disabled with the reason, never forced', () => {
    const list = commands('DRY');
    const start = list.find((c) => c.id === 'start');
    expect(start?.disabled).toBe(true);
    expect(start?.hint).toBe(m.intents['requirements-pending']({}));
    expect(ids(list)).not.toContain('force-start');
    expect(ids(list)).not.toContain('complete-forced');
    // The preview says the rule cannot be overridden and carries the staged plan to solve it
    expect(start?.preview?.forbidden).toContain('requirements');
    expect(start?.preview?.explanation?.stages.at(-1)?.steps.map((s) => s.node)).toContain('DRY');
  });
});

describe('REQ_FORCE_STATE / REQ_TIMERS_FORCE · forced variants', () => {
  it('a manual block: start anyway and complete anyway need the exception', () => {
    const list = commands('BLOQ');
    const force = list.find((c) => c.id === 'force-start');
    expect(force?.confirm).toBe('exception');
    expect(force?.intent).toBeNull();
    expect(force?.hint).toBe(m.intents['blocked-manual']({ reason: 'The signature is missing' }));
    expect(force?.preview?.exceptionsNeeded).toEqual(['blocked']);
    expect(force?.preview?.forbidden).toEqual([]);
    const done = list.find((c) => c.id === 'complete-forced');
    expect(done?.label).toBe(m.areas.editor.commands.completeForced);
    expect(done?.preview?.exceptionsNeeded).toContain('blocked');
    expect(done?.preview?.digest).toMatch(/\S/);
  });

  it('«not before» is guidance of the engine: starting is a normal transition', () => {
    const list = commands('VISIT');
    expect(list.find((c) => c.id === 'start')?.disabled).toBe(false);
    expect(ids(list)).not.toContain('force-start');
  });

  it('a wait before its time: «complete before its time» (timer-early)', () => {
    const list = commands('LETTER');
    const early = list.find((c) => c.id === 'complete-forced');
    expect(early?.label).toBe(m.areas.editor.commands.completeEarly);
    expect(early?.preview?.exceptionsNeeded).toContain('timer-early');
  });

  it('the same input gives the same digest (the commit compares it)', () => {
    const a = commands('BLOQ').find((c) => c.id === 'complete-forced')?.preview?.digest;
    const b = commands('BLOQ').find((c) => c.id === 'complete-forced')?.preview?.digest;
    expect(a).toBe(b);
  });
});

describe('REQ_CANCEL_NODE · cancel, its effects and restore', () => {
  it('the hint separates the successors that leave the route from those still open through an alternative', () => {
    const cancel = commands('PAINT').find((c) => c.id === 'cancel');
    expect(cancel?.confirm).toBe('effects');
    expect(cancel?.danger).toBe(true);
    // The note of the step follows it: it is not told as an effect
    expect(cancel?.preview?.effects.nowExcluded).toContain('DRY');
    expect(cancel?.hint).not.toContain('Note');
    expect(cancel?.preview?.effects.stillOpen).toContain('FURNITURE');
    expect(cancel?.hint).toContain(m.areas.editor.effects.excluded({ steps: 'Wait for it to dry' }));
    expect(cancel?.hint).toContain('Put the furniture back');
  });

  it('a step without successors says nothing else changes', () => {
    expect(commands('CLEAN').find((c) => c.id === 'cancel')?.hint).toContain(m.areas.editor.effects.stillOpen({ steps: 'Put the furniture back' }).slice(0, 10));
    expect(commands('VISIT').find((c) => c.id === 'cancel')?.hint).toBe(m.areas.editor.commands.cancelNoEffects);
  });

  it('a cancelled step offers to undo the cancellation only', () => {
    const list = commands('PAINT', { PAINT: rec({ phase: 'cancelled', phaseAt: '2026-11-10T09:00:00.000Z' }) });
    expect(ids(list)).toEqual(['uncancel']);
    expect(list[0]?.intent).toEqual({ type: 'uncancel', nodeId: 'PAINT' });
  });

  it('a failed step can still be cancelled but not failed again nor started', () => {
    const list = commands('PAINT', { PAINT: rec({ phase: 'failed', phaseAt: '2026-11-10T09:00:00.000Z' }) });
    expect(ids(list)).not.toContain('start');
    expect(ids(list)).not.toContain('fail');
  });
});

describe('scope of the commands', () => {
  it('a shared link (read only), a note and the start have none', () => {
    expect(commands('PAINT', {}, true)).toEqual([]);
    expect(commands('NOTE')).toEqual([]);
    expect(commands('missing')).toEqual([]);
  });

  it('a decision is cancelled or failed, never started', () => {
    const list = ids(commands('ROUTE'));
    expect(list).not.toContain('start');
    expect(list).toContain('cancel');
  });

  it('labels follow the language of the person', () => {
    expect(commands('PAINT', {}, false, es)[0]?.label).toBe(es.areas.editor.commands.start);
  });
});

describe('helpers', () => {
  it('lists titles with «and N more»', () => {
    expect(listTitles(plan, ['PAINT', 'DRY'], m)).toBe('Paint the room, Wait for it to dry');
    expect(listTitles(plan, ['PAINT', 'DRY', 'CLEAN', 'VISIT'], m, 2)).toBe('Paint the room, Wait for it to dry and 2 more');
  });

  it('describes every kind of effect, and none', () => {
    const e = { nowAvailable: ['CLEAN'], nowWaiting: ['VISIT'], nowExcluded: ['DRY'], nowFailed: ['LETTER'], stillOpen: ['FURNITURE', 'DRY'], datesChanged: ['WHITE'] };
    const lines = describeEffects(plan, e, m);
    expect(lines).toHaveLength(6);
    // A step that leaves the route is never also «still open»
    expect(lines[1]).toBe(m.areas.editor.effects.stillOpen({ steps: 'Put the furniture back' }));
    expect(describeEffects(plan, { nowAvailable: [], nowWaiting: [], nowExcluded: [], nowFailed: [], stillOpen: [], datesChanged: [] }, m)).toEqual([]);
  });

  it('undo pairs: start ↔ pause, cancel ↔ uncancel; fail has none', () => {
    expect(inverseIntent({ type: 'start', nodeId: 'A' })).toEqual({ type: 'pause', nodeId: 'A' });
    expect(inverseIntent({ type: 'pause', nodeId: 'A' })).toEqual({ type: 'start', nodeId: 'A' });
    expect(inverseIntent({ type: 'cancel', nodeId: 'A' })).toEqual({ type: 'uncancel', nodeId: 'A' });
    expect(inverseIntent({ type: 'uncancel', nodeId: 'A' })).toEqual({ type: 'cancel', nodeId: 'A' });
    expect(inverseIntent({ type: 'fail', nodeId: 'A' })).toBeNull();
  });
});
