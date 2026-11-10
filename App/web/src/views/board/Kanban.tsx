import { classifyEvent, type CompiledPlan, type Evaluation, type EventStatus } from '@plan/core';
import { useMemo, useState } from 'react';
import { inOpenTab, useOutsideTab } from '../../app/plan.ts';
import { runIntent } from '../../app/progress.ts';
import { useStore } from '../../app/store.ts';
import { openNode } from '../../app/ui.ts';
import { eventLabels } from '../../i18n/v8.ts';
import { Segmented } from '../ui/Field.tsx';
import { useI18n } from '../../i18n/index.ts';

type Column = 'todo' | 'doing' | 'done';
const COLUMNS: readonly Column[] = ['todo', 'doing', 'done'];
const PAGE_SIZE = 100;

const isColumn = (value: string | null): value is Column => COLUMNS.some((column) => column === value);

export function Kanban({ plan, ev, compact }: { plan: CompiledPlan; ev: Evaluation; compact: boolean }) {
  const { m, locale } = useI18n();
  const labels = eventLabels(locale);
  const outside = useOutsideTab();
  const readOnly = useStore((s) => !!s.share);
  const { account, tab } = useStore((s) => ({ account: s.session?.uid, tab: s.prefs.tab }));
  const scope = account ? `ap:board-column:${account}:${plan.uid}:${tab ?? 'all'}` : null;
  const [mobile, setMobile] = useState<{ scope: string | null; column: Column } | null>(null);
  const selected = useMemo<Column>(() => {
    if (mobile && mobile.scope === scope) return mobile.column;
    try {
      const value = scope ? localStorage.getItem(scope) : null;
      return isColumn(value) ? value : 'todo';
    } catch { return 'todo'; }
  }, [mobile, scope]);
  const [filter, setFilter] = useState<EventStatus | 'all'>('all');
  const [pages, setPages] = useState({ todo: 1, doing: 1, done: 1 });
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

  const move = (id: string, target: Column) => {
    const ne = ev.nodes[id];
    if (!ne || readOnly) return;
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
        <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
          <option value="all">{m.common.all}</option>
          {Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      {compact && <Segmented label="Kanban" value={selected} options={COLUMNS.map((column) => ({ value: column, label: labels[column] }))}
        onChange={(column) => {
          setMobile({ scope, column });
          try { if (scope) localStorage.setItem(scope, column); } catch { /* Storage is optional. */ }
        }} />}
      <div className="board-columns scroll-area" aria-label="Kanban">
        {(compact ? [selected] : COLUMNS).map((column) => (
          <section className="board-col" key={column} onDragOver={(e) => { if (!readOnly) e.preventDefault(); }} onDrop={(e) => {
            e.preventDefault();
            const id = e.dataTransfer.getData('application/x-action-plan-step');
            if (id) move(id, column);
          }}>
            <h2 className="board-col-head">{labels[column]} ({groups[column].length})</h2>
            <ul className="board-steps">
              {groups[column].slice(0, pages[column] * PAGE_SIZE).map(({ id, status }) => (
                <li className="board-step" key={id} draggable={!readOnly && !!plan.nodes[id]?.checkable} onDragStart={(e) => e.dataTransfer.setData('application/x-action-plan-step', id)}>
                  <button type="button" className="board-step-main" onClick={() => openNode(id, { sheet: true })}>
                    <span className="board-step-title">{plan.nodes[id]?.title}</span>
                    <span className="muted small">{labels[status]}</span>
                  </button>
                  {!readOnly && plan.nodes[id]?.checkable && (status === 'todo' || status === 'doing' || status === 'done') && (
                    <select value="" aria-label={m.common.change} onChange={(e) => move(id, e.target.value as Column)}>
                      <option value="" disabled>{m.common.change}</option>
                      {COLUMNS.filter((target) => target !== column && (status !== 'done' || target === 'todo')).map((target) => <option key={target} value={target}>{labels[target]}</option>)}
                    </select>
                  )}
                </li>
              ))}
            </ul>
            {groups[column].length > pages[column] * PAGE_SIZE && <button type="button" className="btn btn-text" onClick={() => setPages((p) => ({ ...p, [column]: p[column] + 1 }))}>{m.common.more}</button>}
          </section>
        ))}
      </div>
    </>
  );
}
