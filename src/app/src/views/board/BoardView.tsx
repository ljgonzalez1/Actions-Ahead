import type { CompiledPlan, Evaluation, NodeEval, PlanLane, PlanNode } from '@plan/core';
import { classifyNode, isStepHighlighted } from '@plan/core';
import { memo, useEffect, useMemo, useRef } from 'react';
import { setDevicePrefEntry, tabKeyOf, useDevicePref } from '../../app/device.ts';
import { toggleCollapse } from '../../app/edits.ts';
import { useOutsideTab } from '../../app/plan.ts';
import { toggle } from '../../app/progress.ts';
import { useStore } from '../../app/store.ts';
import { openDialog, openNode } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { categoryClass } from '../../lib/categories.ts';
import { cssVars, laneVar } from '../../lib/colors.ts';
import { statusIcon } from '../../lib/describe.ts';
import { pct } from '../../lib/format.ts';
import { markdownPlain } from '../../lib/markdown.ts';
import { BlockNote, CategoryChip } from '../ui/CategoryChip.tsx';
import { StepTimers } from '../ui/Countdown.tsx';
import { Segmented } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { groupPathOf } from './kanban.ts';
import { KanbanView } from './KanbanView.tsx';

type Filter = 'todo' | 'all' | 'done';
/** Inner tabs of the board: the automatic Kanban (default, the owner's request) and the board by lines */
export type BoardInner = 'kanban' | 'lines';

const ORDER: Record<string, number> = { available: 0, failed: 1, blocked: 2, locked: 3, done: 4, excluded: 5, cancelled: 6, info: 7 };

/**
 * AP2_TABLERO_MOVIL_MEMORIA: the inner tab of the board (and its filter, and the column in view on a
 * phone) per plan tab and per device; anything stored that is not valid any more falls back to the
 * first valid choice: the Kanban, the «to do» filter, the first line.
 */
export function resolveBoardMemory(mem: { inner?: string; filter?: string; lane?: string } | undefined, laneUids: readonly string[]): { inner: BoardInner; filter: Filter; lane: string | null } {
  const inner: BoardInner = mem?.inner === 'lines' ? 'lines' : 'kanban';
  const filter: Filter = mem?.filter === 'all' || mem?.filter === 'done' || mem?.filter === 'todo' ? mem.filter : 'todo';
  const lane = mem?.lane && laneUids.includes(mem.lane) ? mem.lane : (laneUids[0] ?? null);
  return { inner, filter, lane };
}

/**
 * The board. Inner tab «Kanban» (default): Por hacer · Haciendo · Completado, kept up to date by the
 * state of the steps (KanbanView). Inner tab «Por línea»: one column per line of the open tab with its
 * steps — the friendliest view on phones (one column per screen, swiped sideways).
 */
export function BoardView({ plan, ev, compact }: { plan: CompiledPlan; ev: Evaluation; compact: boolean }) {
  const { m } = useI18n();
  const tab = useStore((s) => s.prefs.tab);
  const board = useDevicePref('board');
  const memory = board[tabKeyOf(tab)];
  const outside = useOutsideTab();
  const lanes = plan.lanes.filter((l) => !l.synthetic && !l.archived && !outside?.has(l.id));
  const { inner, filter, lane } = resolveBoardMemory(
    memory,
    lanes.map((l) => l.uid),
  );
  const remember = (patch: { inner?: BoardInner; filter?: Filter; lane?: string }) => void setDevicePrefEntry('board', tab, { ...memory, ...patch });
  return (
    <div className={`board ${compact ? 'board-compact' : ''} board-${inner}`}>
      <div className="board-toolbar">
        <Segmented
          label={m.areas.views.board.innerLabel}
          value={inner}
          onChange={(v) => remember({ inner: v })}
          options={[
            { value: 'kanban', label: m.areas.views.board.kanban, icon: 'board' },
            { value: 'lines', label: m.areas.views.board.lines, icon: 'list' },
          ]}
        />
        {inner === 'lines' && (
          <Segmented
            label={m.board.filter}
            value={filter}
            onChange={(f) => remember({ filter: f })}
            options={[
              { value: 'todo', label: m.board.todo, icon: 'checklist' },
              { value: 'all', label: m.common.all, icon: 'list' },
              { value: 'done', label: m.status.done, icon: 'checkCircle' },
            ]}
          />
        )}
      </div>
      {inner === 'kanban' ? <KanbanView plan={plan} ev={ev} compact={compact} /> : <LinesBoard plan={plan} ev={ev} lanes={lanes} filter={filter} compact={compact} lane={lane} onLane={(uid) => remember({ lane: uid })} />}
    </div>
  );
}

/** Scroll pause after which the column in view on a phone is remembered (ms) */
const LANE_SETTLE_MS = 220;

function LinesBoard({ plan, ev, lanes, filter, compact, lane, onLane }: { plan: CompiledPlan; ev: Evaluation; lanes: PlanLane[]; filter: Filter; compact: boolean; lane: string | null; onLane: (uid: string) => void }) {
  const { m } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  // Phones: back to the column that was in view (AP2_TABLERO_MOVIL_MEMORIA), then remember the new one
  const restored = useRef(false);
  useEffect(() => {
    if (!compact || restored.current || !lane) return;
    restored.current = true;
    ref.current?.querySelector<HTMLElement>(`[data-lane-col="${CSS.escape(lane)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'start' });
  }, [compact, lane]);
  useEffect(() => {
    const el = ref.current;
    if (!el || !compact) return;
    let timer = 0;
    const onScroll = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const left = el.getBoundingClientRect().left;
        let best: { uid: string; d: number } | null = null;
        for (const col of el.querySelectorAll<HTMLElement>('[data-lane-col]')) {
          const d = Math.abs(col.getBoundingClientRect().left - left);
          if (!best || d < best.d) best = { uid: col.dataset['laneCol'] ?? '', d };
        }
        if (best?.uid && best.uid !== lane) onLane(best.uid);
      }, LANE_SETTLE_MS);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.clearTimeout(timer);
      el.removeEventListener('scroll', onScroll);
    };
  }, [compact, lane, onLane]);
  return (
    <div ref={ref} className="board-columns scroll-area" role="list" aria-label={m.nav.board}>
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
  );
}

const Column = memo(function Column({ plan, ev, lane, filter }: { plan: CompiledPlan; ev: Evaluation; lane: PlanLane; filter: Filter }) {
  const { m } = useI18n();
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
    <section className={`board-col prio-${lane.priority} ${collapsed ? 'board-col-collapsed' : ''}`} role="listitem" style={cssVars({ lc: laneVar(lane.id) })} aria-label={lane.name} data-lane-col={lane.uid}>
      <header className="board-col-head">
        <span className="line-badge">{lane.id.slice(0, 6)}</span>
        <div className="min-w-0 flex-1">
          <h2 className="board-col-title" title={lane.description ? `${lane.name}\n${markdownPlain(lane.description)}` : lane.name}>
            {lane.name}
          </h2>
          <p className="muted small">
            {m.priority.names[lane.priority]} · {le ? m.diagram.lineProgress(le.progress) : ''}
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
            <StepRow key={node.uid} plan={plan} ev={ev} node={node} ne={ne} />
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

function StepRow({ plan, ev, node, ne }: { plan: CompiledPlan; ev: Evaluation; node: PlanNode; ne: NodeEval }) {
  const { m } = useI18n();
  const busy = useStore((s) => !!s.busy[node.uid]);
  const files = useStore((s) => s.attachments.filter((a) => a.owner === node.uid).length);
  const canCheck = node.checkable && (ne.status === 'available' || ne.done || ne.status === 'failed');
  // The same classification and highlight as every view (core predicates)
  const category = classifyNode(plan, ev, node.id);
  const highlighted = isStepHighlighted(ne, ev.now);
  const path = groupPathOf(plan, node.id).map((g) => plan.groups?.[g]?.name ?? g);
  return (
    <li className={`board-step st-${ne.status} ${categoryClass(category)} ${highlighted ? 'is-highlighted' : ''}`}>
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
        {path.length > 0 && <span className="kanban-card-path">{path.join(' › ')}</span>}
        {node.description && <span className="board-step-desc">{markdownPlain(node.description)}</span>}
        <span className="board-step-meta">
          {category && <CategoryChip category={category} />}
          {files > 0 && (
            <span>
              <Icon name="attachFile" /> {files}
            </span>
          )}
        </span>
        <BlockNote plan={plan} ev={ev} id={node.id} compact />
        <StepTimers ne={ne} now={ev.now} compact />
      </button>
    </li>
  );
}
