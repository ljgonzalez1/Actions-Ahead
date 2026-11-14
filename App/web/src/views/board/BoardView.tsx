import { blockingSummary } from '../../lib/blockingLabels.ts';
import { classifyEvent } from '@plan/core';
import { eventLabels, priorityLabel } from '../../i18n/v8.ts';
import { setKanban } from '../../app/ui.ts';
import { Kanban } from './Kanban.tsx';
import type { CompiledPlan, Evaluation, NodeEval, PlanLane, PlanNode } from '@plan/core';
import { memo, useMemo, useState } from 'react';
import { toggleCollapse } from '../../app/edits.ts';
import { useOutsideTab } from '../../app/plan.ts';
import { toggle } from '../../app/progress.ts';
import { useStore } from '../../app/store.ts';
import { openDialog, openNode } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { cssVars, laneVar } from '../../lib/colors.ts';
import { statusIcon } from '../../lib/describe.ts';
import { pct } from '../../lib/format.ts';
import { StepTimers } from '../ui/Countdown.tsx';
import { Segmented } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { markdownPlain } from '../../lib/markdown.ts';
import { GroupPathBadge } from '../ui/GroupPathBadge.tsx';

type Filter = 'todo' | 'all' | 'done';

const ORDER: Record<string, number> = { available: 0, failed: 1, blocked: 2, locked: 3, done: 4, excluded: 5, cancelled: 6, info: 7 };

/**
 * Board: one column per line (in the open tab) with its steps as a list — what can be done now
 * first. It is the friendliest view on phones (one column per screen, swiped sideways) and a
 * quick overview on large screens. Everything the diagram does is here too: open, check, add.
 */
export function BoardView({ plan, ev, compact }: { plan: CompiledPlan; ev: Evaluation; compact: boolean }) {
  const { m } = useI18n();
  const [filter, setFilter] = useState<Filter>('todo');
  const kanban = useStore((s) => s.device.kanban === true);
  const outside = useOutsideTab();
  const lanes = plan.lanes.filter((l) => !l.synthetic && !l.archived && !outside?.has(l.id));
  return (
    <div className={`board ${compact ? 'board-compact' : ''}`}>
      <div className="board-toolbar">
        <button className="btn btn-tonal" type="button" aria-pressed={kanban} onClick={() => setKanban(!kanban)}>Kanban</button>
      </div>
      {kanban ? <Kanban plan={plan} ev={ev} /> : <>
      <div className="board-toolbar">
        <Segmented
          label={m.board.filter}
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'todo', label: m.board.todo, icon: 'checklist' },
            { value: 'all', label: m.common.all, icon: 'list' },
            { value: 'done', label: m.status.done, icon: 'checkCircle' },
          ]}
        />
      </div>
      <div className="board-columns scroll-area" role="list" aria-label={m.nav.board}>
        {lanes.map((l) => (
          <Column key={l.uid} plan={plan} ev={ev} lane={l} filter={filter} />
        ))}
        <div className="board-add" role="listitem">
          <button type="button" className="btn btn-tonal" onClick={() => openDialog({ kind: 'wizard', mode: 'line', line: null })}>
            <Icon name="add" />
            {m.wizard.newLine}
          </button>
        </div>
      </div>
      </>}
    </div>
  );
}

const Column = memo(function Column({ plan, ev, lane, filter }: { plan: CompiledPlan; ev: Evaluation; lane: PlanLane; filter: Filter }) {
  const { m, locale } = useI18n();
  const collapsed = useStore((s) => s.lines[lane.uid]?.collapsed ?? false);
  const le = ev.lanes[lane.id];
  const steps = useMemo(() => {
    const ids = plan.topo.filter((id) => plan.nodes[id]?.lane === lane.id && plan.nodes[id]?.kind !== 'note' && plan.nodes[id]?.kind !== 'start');
    return ids
      .map((id) => ({ node: plan.nodes[id] as PlanNode, ne: ev.nodes[id] as NodeEval }))
      .filter(({ ne }) => !!ne && (filter === 'all' || (filter === 'done' ? ne.done : !ne.done && ne.status !== 'excluded' && ne.status !== 'cancelled')))
      .sort((a, b) => (ORDER[a.ne.status] ?? 9) - (ORDER[b.ne.status] ?? 9));
  }, [plan, ev, lane.id, filter]);
  const progress = le ? pct(le.progress.done, le.progress.total) : 0;
  return (
    <section className={`board-col prio-${lane.priority} ${collapsed ? 'board-col-collapsed' : ''}`} role="listitem" style={cssVars({ lc: laneVar(lane.id) })} aria-label={lane.name}>
      <header className="board-col-head">
        <span className="line-badge">{lane.id.slice(0, 6)}</span>
        <div className="min-w-0 flex-1">
          <h2 className="board-col-title" title={lane.description ? `${lane.name}\n${markdownPlain(lane.description)}` : lane.name}>
            {lane.name}
          </h2>
          <p className="muted small">
            {priorityLabel(m, locale, lane.priority)} · {le ? m.diagram.lineProgress(le.progress) : ''}
          </p>
        </div>
        <div className="board-ring" aria-label={`${progress}%`}>
          <svg viewBox="0 0 36 36" aria-hidden="true">
            <circle cx="18" cy="18" r="15.5" className="ring-bg" />
            <circle cx="18" cy="18" r="15.5" className="ring-fg" pathLength={100} strokeDasharray={`${progress} 100`} />
          </svg>
        </div>
        <button type="button" className="icon-btn" aria-expanded={!collapsed} aria-label={collapsed ? m.diagram.expand : m.diagram.collapse} onClick={() => void toggleCollapse(lane.uid)}>
          <Icon name={collapsed ? 'expandMore' : 'expandLess'} />
        </button>
      </header>
      {!collapsed && (
        <ul className="board-steps">
          {steps.map(({ node, ne }) => (
            <StepRow key={node.uid} node={node} ne={ne} now={ev.now} plan={plan} />
          ))}
          {!steps.length && <li className="muted small board-empty">{filter === 'done' ? m.board.noneDone : m.board.noneTodo}</li>}
          <li>
            <button type="button" className="btn btn-text btn-sm board-add-step" onClick={() => openDialog({ kind: 'wizard', mode: 'step', line: lane.uid })}>
              <Icon name="add" />
              {m.diagram.addStep}
            </button>
          </li>
        </ul>
      )}
    </section>
  );
});

function StepRow({ node, ne, now, plan }: { node: PlanNode; ne: NodeEval; now: Date; plan: CompiledPlan }) {
  const { m, locale } = useI18n();
  const busy = useStore((s) => !!s.busy[node.uid]);
  const files = useStore((s) => s.attachments.filter((a) => a.owner === node.uid).length);
  const canCheck = node.checkable && (ne.status === 'available' || ne.done || ne.status === 'failed');
  return (
    <li className={`board-step st-${ne.status}`}>
      {node.checkable ? (
        <button type="button" className="board-check" aria-label={ne.done ? m.sheet.uncheck : m.sheet.check} aria-pressed={ne.done} disabled={!canCheck || busy} onClick={() => void toggle(node.id)}>
          {busy ? <Busy /> : <Icon name={ne.done ? 'checkCircle' : statusIcon(node.kind, ne)} />}
        </button>
      ) : (
        <span className="board-check board-check-static" aria-hidden="true">
          <Icon name={statusIcon(node.kind, ne)} />
        </span>
      )}
      <button type="button" className="board-step-main" onClick={() => openNode(node.id, { sheet: true })}>
        <span className="board-step-title">{node.title}</span>
        <GroupPathBadge uid={node.uid} />
        {node.description && <span className="board-step-desc">{markdownPlain(node.description)}</span>}
        {ne.blockedBy.map((source, i) => <span key={`${source.controller}-${i}`} className="muted small">{blockingSummary(source, plan, locale)}</span>)}
        <span className="board-step-meta">
          <span>{eventLabels(m)[classifyEvent(ne)]}</span>
          {files > 0 && (
            <span>
              <Icon name="attachFile" /> {files}
            </span>
          )}
        </span>
        <StepTimers ne={ne} now={now} compact />
      </button>
    </li>
  );
}
