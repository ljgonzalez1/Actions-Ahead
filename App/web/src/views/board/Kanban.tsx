import { blockingSummary } from '../../lib/blockingLabels.ts';
import { classifyEvent, type CompiledPlan, type Evaluation, type EventStatus } from '@plan/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { kanbanDeviceKey, parseKanbanView, isKanbanFilter, KANBAN_PAGE_SIZE } from './kanbanDevice.ts';
import { inOpenTab, useOutsideTab } from '../../app/plan.ts';
import { runIntent } from '../../app/progress.ts';
import { useStore } from '../../app/store.ts';
import { openNode } from '../../app/ui.ts';
import { eventLabels } from '../../i18n/v8.ts';
import { GroupPathBadge } from '../ui/GroupPathBadge.tsx';
import { useI18n } from '../../i18n/index.ts';

type Column = 'todo' | 'doing' | 'done';
const COLUMNS: readonly Column[] = ['todo', 'doing', 'done'];
const PAGE_SIZE = 100;

export function Kanban({ plan, ev }: { plan: CompiledPlan; ev: Evaluation }) {
  const { m, locale } = useI18n();
  const labels = eventLabels(m);
  const outside = useOutsideTab();
  const readOnly = useStore((s) => !!s.share);
  const account = useStore((s) => s.session?.uid ?? '');
  const tab = useStore((s) => s.device.tab ?? s.prefs.tab);
  const key = kanbanDeviceKey(account, plan.uid, tab ?? null);
  const [view, setView] = useState(() => {
    try { return { key, ...parseKanbanView(localStorage.getItem(key)) }; }
    catch { return { key, ...parseKanbanView(null) }; }
  });
  const current = view.key === key ? view : { key, ...parseKanbanView(null) };
  const { filter, pages } = current;
  const container = useRef<HTMLDivElement | null>(null);
  const movedFocus = useRef<{ id: string; target: Column } | null>(null);
  useEffect(() => {
    try { setView({ key, ...parseKanbanView(localStorage.getItem(key)) }); }
    catch { setView({ key, ...parseKanbanView(null) }); }
  }, [key]);
  const setFilter = (value: EventStatus | 'all') => setView((before) => ({ ...(before.key === key ? before : current), filter: value, pages: { todo: 1, doing: 1, done: 1 } }));
  const setPages = (f: (pages: typeof current.pages) => typeof current.pages) => setView((before) => ({ ...(before.key === key ? before : current), pages: f(before.key === key ? before.pages : current.pages) }));
  useEffect(() => {
    if (view.key !== key) return;
    try { localStorage.setItem(key, JSON.stringify({ filter: view.filter, pages: view.pages })); } catch { /* storage may be disabled */ }
  }, [view, key]);
  const groups = useMemo(() => {
    const out: Record<Column, { id: string; status: EventStatus }[]> = { todo: [], doing: [], done: [] };
    const archived = new Set(plan.lanes.filter((l) => l.archived).map((l) => l.id));
    for (const id of plan.topo) {
      const node = plan.nodes[id];
      const ne = ev.nodes[id];
      if (!node || !ne || !inOpenTab(node, outside) || archived.has(node.lane) || (!node.checkable && node.kind !== 'decision')) continue;
      const status = classifyEvent(ne);
      if (filter !== 'all' && filter !== status) continue;
      out[status === 'doing' || status === 'done' ? status : 'todo'].push({ id, status });
    }
    return out;
  }, [plan, ev, outside, filter]);

  useEffect(() => {
    const pending = movedFocus.current;
    if (!pending) return;
    const entry = groups[pending.target].find((card) => card.id === pending.id);
    if (!entry) return;
    const element = [...(container.current?.querySelectorAll<HTMLElement>('[data-kanban-card]') ?? [])]
      .find((candidate) => candidate.dataset.kanbanCard === pending.id);
    element?.querySelector<HTMLElement>('.board-step-main')?.focus({ preventScroll: true });
    movedFocus.current = null;
  }, [groups]);

  const move = (id: string, target: Column) => {
    const ne = ev.nodes[id];
    if (!ne || readOnly) return;
    movedFocus.current = { id, target };
    const status = classifyEvent(ne);
    if (target === 'doing' && status === 'todo') void runIntent({ type: 'phase', nodeId: id, phase: 'doing' });
    if (target === 'todo' && status === 'doing') void runIntent({ type: 'phase', nodeId: id, phase: null });
    if (target === 'todo' && status === 'done') void runIntent({ type: 'uncheck', nodeId: id });
    if (target === 'done' && status !== 'done') void runIntent({ type: 'check', nodeId: id });
  };

  return (
    <>
      <label className="board-toolbar">
        {m.board.filter}
        <select value={filter} onChange={(e) => { if (isKanbanFilter(e.target.value)) setFilter(e.target.value); }}>
          <option value="all">{m.common.all}</option>
          {Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <div ref={container} className="board-columns scroll-area" aria-label="Kanban">
        {COLUMNS.map((column) => (
          <section className="board-col" key={column} onDragOver={(e) => { if (!readOnly) e.preventDefault(); }} onDrop={(e) => {
            e.preventDefault();
            const id = e.dataTransfer.getData('application/x-action-plan-step');
            if (id) move(id, column);
          }}>
            <h2 className="board-col-head">{labels[column]} ({groups[column].length})</h2>
            <ul className="board-steps">
              {groups[column].slice(0, pages[column] * KANBAN_PAGE_SIZE).map(({ id, status }) => (
                <li className="board-step" key={id} data-kanban-card={id} draggable={!readOnly && !!plan.nodes[id]?.checkable} onDragStart={(e) => e.dataTransfer.setData('application/x-action-plan-step', id)}>
                  <button type="button" className="board-step-main" onClick={() => openNode(id, { sheet: true })}>
                    <span className="board-step-title">{plan.nodes[id]?.title}</span>
                    {plan.nodes[id] && <GroupPathBadge uid={plan.nodes[id]!.uid} />}
                    <span className="muted small">{labels[status]}</span>
                    {ev.nodes[id]?.blockedBy[0] && <span className="muted small">{blockingSummary(ev.nodes[id]!.blockedBy[0]!, plan, locale)}</span>}
                  </button>
                  {!readOnly && plan.nodes[id]?.checkable && (status === 'todo' || status === 'doing' || status === 'done') && (
                    <select value="" aria-label={`${m.common.change}: ${plan.nodes[id]?.title ?? id}`} onChange={(e) => move(id, e.target.value as Column)}>
                      <option value="" disabled>{m.common.change}</option>
                      {COLUMNS.filter((target) => target !== column && (status !== 'done' || target === 'todo')).map((target) => <option key={target} value={target}>{labels[target]}</option>)}
                    </select>
                  )}
                </li>
              ))}
            </ul>
            {groups[column].length > pages[column] * KANBAN_PAGE_SIZE && <button type="button" className="btn btn-text" onClick={() => setPages((p) => ({ ...p, [column]: p[column] + 1 }))}>{m.common.more}</button>}
          </section>
        ))}
      </div>
    </>
  );
}
