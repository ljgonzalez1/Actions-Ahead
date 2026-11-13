import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CompiledPlan, LineState, NodeRecord, VersionedRecord, VersionedLineState } from '@plan/core';
import { loadPlanText } from '@plan/core/file';

// The store should not need a browser or saved preferences in tests of its selectors.
vi.mock('../src/app/prefs.ts', () => ({
  loadPrefs: () => ({ tab: null }), loadDevice: () => ({}),
}));
vi.mock('../src/app/offline.ts', () => ({ writeOfflineSnapshot: vi.fn(async () => undefined) }));
import { getState, initialState, none, shallowEqual, store, update } from '../src/app/store.ts';
import { evaluationOf, inOpenTab, linesByKey, mergeLines, mergeRecords, outsideTab, planOf, stateByKey } from '../src/app/plan.ts';

const YAML = `format: 8
plan: { title: Coverage }
lines:
  - id: FIRST
    name: First line
    steps:
      - { id: ONE, title: First step }
  - id: SECOND
    name: Second line
    steps:
      - { id: TWO, title: Second step, requires: ONE }
`;
const fixture = (): CompiledPlan => {
  const result = loadPlanText(YAML, { now: new Date('2026-11-13T12:00:00Z') });
  if (!result.plan) throw new Error(`Invalid fixture: ${result.issues.map((i) => i.code)}`);
  return result.plan;
};
const plan = fixture();
const first = plan.lanes.find((l) => l.id === 'FIRST')!;
const second = plan.lanes.find((l) => l.id === 'SECOND')!;

// Do not leave state from this test file in the singleton observed by another test.
afterEach(() => update(initialState()));

describe('store selectors avoid spurious rerenders and preserve real mutations', () => {
  it('a structurally identical shallow object compares equal even if allocated anew', () => {
    expect(shallowEqual({ a: 1, b: 'x' }, { b: 'x', a: 1 })).toBe(true);
    expect(shallowEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(shallowEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
  });
  it('compares arrays element-by-element, not by string representation', () => {
    expect(shallowEqual([1, '2', null], [1, '2', null])).toBe(true);
    expect(shallowEqual([1], ['1'])).toBe(false);
    expect(shallowEqual([1], [1, 2])).toBe(false);
    expect(shallowEqual([1], { 0: 1, length: 1 })).toBe(false);
  });
  it('rejects different prototypes, nulls and nested objects with different references', () => {
    expect(shallowEqual(new Date(0), new Date(0))).toBe(false);
    expect(shallowEqual(null, {})).toBe(false);
    expect(shallowEqual(1, '1')).toBe(false);
    expect(shallowEqual({ nested: {} }, { nested: {} })).toBe(false);
  });
  it('uses one immutable, shared empty list to keep selectors referentially stable', () => {
    expect(none<string>()).toBe(none<number>());
    expect(Object.isFrozen(none<string>())).toBe(true);
    expect(none()).toEqual([]);
  });
  it('does not broadcast a no-op update, but does broadcast a changed value', () => {
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    try {
      const current = getState().nowMs;
      update({ nowMs: current });
      expect(listener).not.toHaveBeenCalled();
      update((s) => ({ nowMs: s.nowMs + 10 }));
      expect(listener).toHaveBeenCalledOnce();
      expect(getState().nowMs).toBe(current + 10);
    } finally { unsubscribe(); }
  });
});

describe('client plan transformations and memoization', () => {
  it('maps versioned records by stable UID, never by display text', () => {
    const uid = plan.nodes['ONE']!.uid;
    const rec = { checked: true, version: 4 } as unknown as NodeRecord;
    const input = { [uid]: rec, noSuchUid: { version: 1 } as VersionedRecord };
    expect(stateByKey(plan, input)).toEqual({ ONE: rec });
    expect(stateByKey(plan, input)).toBe(stateByKey(plan, input));
    expect(stateByKey(plan, { ...input })).not.toBe(stateByKey(plan, input));
  });
  it('converts line states to IDs, excluding entries for unknown UID', () => {
    const state = { collapsed: true, version: 3 } as unknown as LineState;
    const input = { [first.uid]: state, absentUid: state };
    expect(linesByKey(plan, input)).toEqual({ FIRST: state });
    expect(linesByKey(plan, input)).toBe(linesByKey(plan, input));
  });
  it('does not manufacture an evaluation when the snapshot has no plan', () => {
    expect(planOf({ data: null })).toBeNull();
    expect(evaluationOf({ data: null, nodes: {}, lines: {}, nowMs: 1 })).toBeNull();
  });
  it('reuses evaluation only when all inputs are the identical confirmed snapshot', () => {
    const base = { data: { plan }, nodes: {}, lines: {}, nowMs: Date.parse('2026-11-13T12:00:00Z') };
    const a = evaluationOf(base as unknown as Parameters<typeof evaluationOf>[0]);
    expect(a).not.toBeNull();
    expect(evaluationOf(base as unknown as Parameters<typeof evaluationOf>[0])).toBe(a);
    expect(evaluationOf({ ...base, nowMs: base.nowMs + 60_000 } as unknown as Parameters<typeof evaluationOf>[0])).not.toBe(a);
    expect(evaluationOf({ ...base, nodes: {} } as unknown as Parameters<typeof evaluationOf>[0])).not.toBe(a);
  });
  it('older asynchronous records cannot overwrite newer local progress', () => {
    const uid = plan.nodes['ONE']!.uid;
    const latest = { version: 10, checked: true } as VersionedRecord;
    const stale = { version: 9, checked: false } as VersionedRecord;
    update({ nodes: { [uid]: latest } });
    mergeRecords({ [uid]: stale });
    expect(getState().nodes[uid]).toBe(latest);
    mergeRecords({ [uid]: { version: 10, checked: false } as VersionedRecord });
    expect(getState().nodes[uid]?.checked).toBe(false); // equal versions may carry the canonical answer
  });
  it('new record UIDs and newer versions are merged without discarding unrelated keys', () => {
    const uidA = plan.nodes['ONE']!.uid;
    const uidB = plan.nodes['TWO']!.uid;
    update({ nodes: { [uidA]: { version: 1 } as VersionedRecord } });
    mergeRecords({ [uidA]: { version: 2 } as VersionedRecord, [uidB]: { version: 1 } as VersionedRecord });
    expect(Object.keys(getState().nodes).sort()).toEqual([uidA, uidB].sort());
    expect(getState().nodes[uidA]!.version).toBe(2);
  });
  it('merges line states by version, independently for each line', () => {
    update({ lines: { [first.uid]: { version: 7, collapsed: true } as VersionedLineState } });
    mergeLines({
      [first.uid]: { version: 6, collapsed: false } as VersionedLineState,
      [second.uid]: { version: 1, collapsed: true } as VersionedLineState,
    });
    expect(getState().lines[first.uid]?.version).toBe(7);
    expect(getState().lines[second.uid]?.version).toBe(1);
    mergeLines({ [first.uid]: { version: 8, collapsed: false } as VersionedLineState });
    expect(getState().lines[first.uid]?.collapsed).toBe(false);
  });
});

describe('tab scoping does not leak hidden lines into lists and calendars', () => {
  const state = (tab: string | null, tabs: Record<string, string[]>) => ({
    data: { plan }, prefs: { tab }, lineTabs: tabs,
  }) as unknown as Parameters<typeof outsideTab>[0];

  it('main tab includes every visible line', () => {
    expect(outsideTab(state(null, {}))).toBeNull();
    expect(outsideTab({ ...state('any', {}), data: null })).toBeNull();
  });
  it('a selected tab hides lines not assigned to it', () => {
    const result = outsideTab(state('important', { [first.uid]: ['important'], [second.uid]: ['other'] }));
    expect(result?.has('FIRST')).toBe(false);
    expect(result?.has('SECOND')).toBe(true);
  });
  it('memoizes a tab by plan, selected tab and exact assignment reference', () => {
    const s = state('important', { [first.uid]: ['important'] });
    const result = outsideTab(s);
    expect(outsideTab(s)).toBe(result);
    expect(outsideTab(state('other', s.lineTabs))).not.toBe(result);
  });
  it('a node is visible on its own line, or a shared visible line', () => {
    const invisible = new Set(['FIRST']);
    expect(inOpenTab(undefined, invisible)).toBe(false);
    expect(inOpenTab({ lane: 'FIRST', shared: [] }, null)).toBe(true);
    expect(inOpenTab({ lane: 'FIRST', shared: [] }, invisible)).toBe(false);
    expect(inOpenTab({ lane: 'FIRST', shared: ['SECOND'] }, invisible)).toBe(true);
    expect(inOpenTab({ lane: 'SECOND', shared: [] }, invisible)).toBe(true);
  });
});
