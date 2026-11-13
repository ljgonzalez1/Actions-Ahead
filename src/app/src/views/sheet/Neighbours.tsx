import { NEIGHBOURS } from '@plan/config';
import type { CompiledPlan, Evaluation, PlanNode } from '@plan/core';
import { useMemo, useState } from 'react';
import { navigateToUid } from '../../app/navigate.ts';
import { useOutsideTab } from '../../app/plan.ts';
import { useStore } from '../../app/store.ts';
import { useI18n } from '../../i18n/index.ts';
import { cssVars, laneVar } from '../../lib/colors.ts';
import { filterNeighbours, neighboursOf, type Neighbour } from '../diagram/neighbours.ts';
import { Icon } from '../ui/Icon.tsx';
import type { IconName } from '../../lib/icons.ts';

/**
 * REQ_GRAPH_NEIGHBORS: the direct requirements and successors of a step in its sheet, each with its
 * title and where it is (line, and the tab that shows it when the open one does not), a filter
 * when there are many, and a bounded height (the sheet never overflows: 100 requirements and 50
 * successors scroll inside their lists). One click takes the person to the neighbour: its tab, its
 * collapsed line or group opened, centred and zoomed, its sheet open, with a way back. A neighbour
 * that can no longer be shown (its line archived, or gone meanwhile) says so instead of failing.
 */

const STATUS_ICON: Partial<Record<NonNullable<Neighbour['status']>, IconName>> = { done: 'checkCircle', failed: 'dangerous', blocked: 'error', cancelled: 'cancel', excluded: 'block', locked: 'lock', available: 'radio' };

function List({ title, items, empty, id }: { title: string; items: Neighbour[]; empty: string; id: string }) {
  const { m } = useI18n();
  const g = m.areas.diagram.neighbours;
  const plan = useStore((s) => s.data?.plan ?? null);
  return (
    <div className="neighbour-group">
      <h4 className="section-label" id={id}>
        {title} <span className="muted">({items.length})</span>
      </h4>
      {items.length === 0 ? (
        <p className="muted small">{empty}</p>
      ) : (
        <ul className="neighbour-list scroll-area" aria-labelledby={id}>
          {items.map((n) => {
            // The plan may have changed since the list was made: a neighbour that is gone is said, not opened
            const gone = !plan?.uidToId[n.uid];
            const where = [n.lineName, n.tab ? g.inTab({ tab: n.tab }) : n.outside ? g.mainTab : null, n.archived ? g.archived : null].filter(Boolean).join(' · ');
            return (
              <li key={`${n.uid}-${n.option ?? ''}-${n.kind}`} style={cssVars({ lc: laneVar(n.lineId) })}>
                <button type="button" className="neighbour-row" disabled={gone} onClick={() => navigateToUid(n.uid, { sheet: true, zoom: true })}>
                  <Icon name={gone ? 'warning' : (STATUS_ICON[n.status ?? 'available'] ?? 'radio')} className="text-muted" />
                  <span className="min-w-0 flex-1">
                    <span className="neighbour-title">
                      {n.title}
                      {n.option ? ` = “${n.option}”` : ''}
                    </span>
                    <span className="neighbour-where">
                      <span className="line-badge">{n.lineId.slice(0, 6)}</span>
                      {gone ? g.gone : where}
                      {n.kind === 'strong' ? ` · ${g.critical}` : n.kind === 'soft' ? ` · ${g.suggested}` : n.kind === 'back' ? ` · ${g.loop}` : ''}
                    </span>
                  </span>
                  {!gone && <Icon name={n.outside || n.tab ? 'openInNew' : 'myLocation'} className="text-muted" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function Neighbours({ plan, ev, node }: { plan: CompiledPlan; ev: Evaluation; node: PlanNode }) {
  const { m } = useI18n();
  const g = m.areas.diagram.neighbours;
  const tabs = useStore((s) => s.tabs);
  const lineTabs = useStore((s) => s.lineTabs);
  const outside = useOutsideTab();
  const [query, setQuery] = useState('');
  const all = useMemo(() => neighboursOf({ plan, ev, tabs, lineTabs, outside }, node.id), [plan, ev, tabs, lineTabs, outside, node.id]);
  const total = all.requires.length + all.successors.length;
  if (!total) return null;
  const requires = filterNeighbours(all.requires, query);
  const successors = filterNeighbours(all.successors, query);
  return (
    <section className="sheet-section neighbours" aria-label={g.title}>
      <h3 className="sheet-section-title">
        <Icon name="connections" /> {g.title}
      </h3>
      {total >= NEIGHBOURS.filterFrom && (
        <label className="field-box neighbour-filter">
          <Icon name="search" className="field-icon" />
          <span className="sr-only">{g.filter}</span>
          <input type="search" value={query} placeholder={g.filter} onChange={(e) => setQuery(e.target.value.slice(0, 200))} />
        </label>
      )}
      {query && !requires.length && !successors.length && (
        <p className="muted small" role="status">
          {g.noMatch}
        </p>
      )}
      <List id={`nb-req-${node.uid}`} title={g.requires} items={requires} empty={query ? g.noMatch : g.noRequires} />
      <List id={`nb-next-${node.uid}`} title={g.successors} items={successors} empty={query ? g.noMatch : g.noSuccessors} />
      <p className="field-hint">{m.areas.diagram.neighbours.hint}</p>
    </section>
  );
}
