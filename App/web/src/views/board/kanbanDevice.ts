/** Local-only Kanban presentation. Never merge these preferences into account or plan state. */
import type { EventStatus } from '@plan/core';

export type KanbanFilter = 'all' | EventStatus;
/** The filter must match values returned by classifyEvent, not unrelated display labels. */
const FILTERS: ReadonlySet<string> = new Set(['all', 'todo', 'doing', 'done', 'waiting', 'failed', 'cancelled', 'outside', 'conflict']);
export const isKanbanFilter = (value: string): value is KanbanFilter => FILTERS.has(value);
export interface KanbanViewState { filter: KanbanFilter; pages: { todo: number; doing: number; done: number }; }
export const KANBAN_PAGE_SIZE = 100;
export const DEFAULT_KANBAN_VIEW: KanbanViewState = { filter: 'all', pages: { todo: 1, doing: 1, done: 1 } };
export function kanbanDeviceKey(account: string, plan: string, tab: string | null): string {
  return `ap:kanban:v8:${encodeURIComponent(account)}:${encodeURIComponent(plan)}:${encodeURIComponent(tab ?? '')}`;
}
export function parseKanbanView(value: string | null): KanbanViewState {
  if (!value || value.length > 1024) return { filter: 'all', pages: { ...DEFAULT_KANBAN_VIEW.pages } };
  try {
    const raw: unknown = JSON.parse(value);
    if (!raw || typeof raw !== 'object') throw Error('bad state');
    const obj = raw as Record<string, unknown>;
    const pages = obj.pages && typeof obj.pages === 'object' ? obj.pages as Record<string, unknown> : {};
    const count = (name: string): number => { const value = pages[name]; return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 100_000 ? value : 1; };
    const filter = typeof obj.filter === 'string' && isKanbanFilter(obj.filter) ? obj.filter : 'all';
    return { filter, pages: { todo: count('todo'), doing: count('doing'), done: count('done') } };
  } catch { return { filter: 'all', pages: { ...DEFAULT_KANBAN_VIEW.pages } }; }
}
