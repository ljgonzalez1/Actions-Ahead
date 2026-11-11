import { describe, expect, it } from 'vitest';
import { DEFAULT_KANBAN_VIEW, KANBAN_PAGE_SIZE, isKanbanFilter, kanbanDeviceKey, parseKanbanView } from '../src/views/board/kanbanDevice.ts';

describe('per-device and per-tab Kanban presentation', () => {
  it('keeps account, plan and tab identities separate and safely encoded', () => {
    const first = kanbanDeviceKey('ana', 'plan-a', 'personal');
    expect(first).not.toBe(kanbanDeviceKey('bea', 'plan-a', 'personal'));
    expect(first).not.toBe(kanbanDeviceKey('ana', 'plan-b', 'personal'));
    expect(first).not.toBe(kanbanDeviceKey('ana', 'plan-a', 'projects'));
    expect(kanbanDeviceKey('a:b', 'c', null)).not.toBe(kanbanDeviceKey('a', 'b:c', null));
  });
  it('recovers filter and pagination without imposing a business column quota', () => {
    const view = parseKanbanView(JSON.stringify({ filter: 'doing', pages: { todo: 100, doing: 20, done: 90 } }));
    expect(view).toEqual({ filter: 'doing', pages: { todo: 100, doing: 20, done: 90 } });
    expect(KANBAN_PAGE_SIZE).toBeGreaterThan(0);
  });
  it('only permits actual engine event statuses, including todo and waiting', () => {
    expect(isKanbanFilter('todo')).toBe(true);
    expect(isKanbanFilter('waiting')).toBe(true);
    expect(isKanbanFilter('outside')).toBe(true);
    expect(isKanbanFilter('available')).toBe(false);
    expect(parseKanbanView(JSON.stringify({ filter: 'todo' })).filter).toBe('todo');
    expect(parseKanbanView(JSON.stringify({ filter: 'waiting' })).filter).toBe('waiting');
    expect(parseKanbanView(JSON.stringify({ filter: 'available' })).filter).toBe('all');
  });
  it('discards corrupted or unsafe saved presentation, not the plan data', () => {
    expect(parseKanbanView(null)).toEqual(DEFAULT_KANBAN_VIEW);
    expect(parseKanbanView('{bad JSON')).toEqual(DEFAULT_KANBAN_VIEW);
    expect(parseKanbanView(JSON.stringify({ filter: 'unknown', pages: { todo: -1, doing: 1e12, done: 2.5 } }))).toEqual(DEFAULT_KANBAN_VIEW);
  });
});
