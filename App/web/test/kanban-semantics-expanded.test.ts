import { classifyEvent, type NodeEval } from '@plan/core';
import { describe, expect, it } from 'vitest';
import { DEFAULT_KANBAN_VIEW, KANBAN_PAGE_SIZE, isKanbanFilter, kanbanDeviceKey, parseKanbanView } from '../src/views/board/kanbanDevice.ts';
const status = (patch: Record<string, unknown>) => classifyEvent({ done: false, status: 'available', impossible: false, excludedBy: null, record: { phase: null }, ...patch } as unknown as NodeEval);
describe('12.2: deterministic Kanban states and local view persistence', () => {
  it('available not started is in Todo', () => expect(status({})).toBe('todo'));
  it('phase doing is Doing', () => expect(status({ record: { phase: 'doing' } })).toBe('doing'));
  it('finished is Done even if the old phase was doing', () => expect(status({ done: true, record: { phase: 'doing' } })).toBe('done'));
  it('requirements pending are waiting, not available Todo', () => expect(status({ status: 'locked' })).toBe('waiting'));
  it('a cancelled task cannot be counted as Todo', () => expect(status({ status: 'cancelled' })).toBe('cancelled'));
  it('an excluded branch is outside', () => expect(status({ status: 'excluded' })).toBe('outside'));
  it('impossible prerequisites are a conflict', () => expect(status({ status: 'locked', impossible: true })).toBe('conflict'));
  it('failed state is not treated as Done', () => expect(status({ status: 'failed' })).toBe('failed'));
  it('filters accept every production state and reject unrelated values', () => {
    for (const value of ['todo', 'doing', 'done', 'waiting', 'outside', 'conflict', 'failed', 'cancelled', 'all']) expect(isKanbanFilter(value)).toBe(true);
    for (const value of ['pending', 'available', 'DONE']) expect(isKanbanFilter(value)).toBe(false);
  });
  it('persists a deep page count for thousands of cards without imposing a WIP cap', () => {
    const view = parseKanbanView(JSON.stringify({ filter: 'doing', pages: { todo: 1, doing: 81, done: 1 } }));
    expect(view.pages.doing * KANBAN_PAGE_SIZE).toBeGreaterThan(5_000);
    expect(view.filter).toBe('doing');
  });
  it('separates saved selection by device account, plan and tab', () => {
    const a = kanbanDeviceKey('ana', 'one', 'today');
    expect(a).not.toBe(kanbanDeviceKey('ana', 'one', 'tomorrow'));
    expect(a).not.toBe(kanbanDeviceKey('ana', 'two', 'today'));
    expect(a).not.toBe(kanbanDeviceKey('berta', 'one', 'today'));
  });
  it('rejects invalid or corrupted saved state without mutating workflow data', () => {
    expect(parseKanbanView('bad JSON')).toEqual(DEFAULT_KANBAN_VIEW);
    expect(parseKanbanView(JSON.stringify({ filter: 'done', pages: { done: -8, doing: Number.MAX_SAFE_INTEGER } })).pages).toEqual(DEFAULT_KANBAN_VIEW.pages);
  });
});
