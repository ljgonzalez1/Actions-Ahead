import { buildTimeline, classifyNode, isStepHighlighted, type CompiledPlan, type Evaluation, type TimelineEntry } from '@plan/core';
import { useEffect, useMemo, useRef } from 'react';
import { inOpenTab, useOutsideTab } from '../../app/plan.ts';
import { showOnDiagram } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { cssVars, laneVar } from '../../lib/colors.ts';
import { cap, monthName, short } from '../../lib/format.ts';
import type { IconName } from '../../lib/icons.ts';
import { categoryClass } from '../../lib/categories.ts';
import { Icon } from '../ui/Icon.tsx';

const KIND: Record<TimelineEntry['kind'], { icon: IconName; tone: string }> = {
  start: { icon: 'flag', tone: 'text-muted' },
  task: { icon: 'event', tone: 'text-primary' },
  deadline: { icon: 'warning', tone: 'text-error' },
  'soft-deadline': { icon: 'schedule', tone: 'text-warn' },
  expected: { icon: 'hourglass', tone: 'text-wait' },
  horizon: { icon: 'info', tone: 'text-muted' },
  from: { icon: 'calendar', tone: 'text-muted' },
};

/** «Dates» tab: every date of the plan (of the open tab) in order, grouped by month, with today marked */
export function DatesSection({ plan, ev }: { plan: CompiledPlan; ev: Evaluation }) {
  const { m, fmt } = useI18n();
  const outside = useOutsideTab();
  const entries = useMemo(() => buildTimeline(plan, ev).filter((e) => !e.node || inOpenTab(plan.nodes[e.node], outside)), [plan, ev, outside]);
  const todayRef = useRef<HTMLLIElement>(null);
  const now = ev.now;

  useEffect(() => {
    todayRef.current?.scrollIntoView({ block: 'center' });
  }, []);

  if (!entries.length) return <p className="muted p-4">{m.panels.noDates}</p>;

  const groups: Array<{ key: string; label: string; items: TimelineEntry[] }> = [];
  for (const e of entries) {
    const key = `${e.date.date.getFullYear()}-${e.date.date.getMonth()}`;
    const g = groups[groups.length - 1];
    if (g?.key === key) g.items.push(e);
    else groups.push({ key, label: monthName(e.date.date.getFullYear(), e.date.date.getMonth()), items: [e] });
  }
  let todayPlaced = false;

  return (
    <div className="pb-6">
      {groups.map((g) => (
        <section key={g.key} aria-label={g.label} className="date-group">
          <h3 className="date-group-title">{g.label}</h3>
          <ol>
            {g.items.map((e) => {
              const past = (e.until ?? e.date).date.getTime() < now.getTime();
              const node = e.node ? plan.nodes[e.node] : undefined;
              const ne = e.node ? ev.nodes[e.node] : undefined;
              const k = KIND[e.kind];
              const showToday = !todayPlaced && e.date.date.getTime() >= now.getTime();
              // The same category and highlight as the calendar and the board (core)
              const category = e.node ? classifyNode(plan, ev, e.node) : null;
              const highlighted = !!ne && isStepHighlighted(ne, now);
              if (showToday) todayPlaced = true;
              return (
                <li key={e.key} ref={showToday ? todayRef : undefined} style={node ? cssVars({ lc: laneVar(node.lane) }) : undefined}>
                  {showToday && (
                    <div className="today-rule">
                      <span />
                      <b>
                        {m.calendar.today} · {cap(fmt.day(now))}
                      </b>
                      <span />
                    </div>
                  )}
                  <button type="button" disabled={!e.node} className={`list-row date-row ${categoryClass(category)} ${past ? 'is-past' : ''} ${highlighted ? 'is-upcoming is-highlighted' : ''}`} onClick={() => e.node && showOnDiagram(e.node)}>
                    <span className="date-when">{short(e.date)}</span>
                    <Icon name={k.icon} className={k.tone} />
                    {node && <span className="lane-dot" aria-hidden="true" />}
                    <span className="min-w-0 flex-1">
                      <span className={`list-title ${ne?.done ? 'is-done' : ''}`}>{e.label}</span>
                      <span className="list-sub">
                        {m.calendar.kinds[e.kind]}
                        {e.until ? ` → ${short(e.until)}` : ''}
                        {category ? ` · ${m.areas.core.categories[category]}` : ''}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}
