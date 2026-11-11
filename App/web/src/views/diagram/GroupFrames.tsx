import type { GroupAggregate, GroupFrame } from '@plan/core';
import { toggleGroupClosed } from '../../app/groups.ts';
import { groupLabels } from '../../lib/groupLabels.ts';
import { useI18n } from '../../i18n/index.ts';

export function GroupOutlines({ frames, closed }: { frames: readonly GroupFrame[]; closed: ReadonlySet<string> }) {
  return <g className="diagram-group-outlines" aria-hidden="true">{frames.map((f) => <rect key={f.uid}
    x={f.x} y={f.y} width={f.width} height={f.height} rx={7}
    className={`diagram-group-frame ${closed.has(f.uid) ? 'is-closed' : ''}`}
  />)}</g>;
}

/** Accessible tap targets above tracks and nodes. A collapsed group remains selectable.
 * Keyboard toggles do not pan the view; openNode reveals ancestors before focusing a step. */
export function GroupControls({ frames, planUid, closed, aggregates }: {
  frames: readonly GroupFrame[];
  planUid: string;
  closed: ReadonlySet<string>;
  aggregates: ReadonlyMap<string, GroupAggregate>;
}) {
  const { locale } = useI18n();
  const labels = groupLabels(locale);
  return <g className="diagram-group-controls">{frames.map((f) => {
    const folded = closed.has(f.uid);
    const agg = aggregates.get(f.uid);
    const label = `${f.name} · ${agg?.done ?? 0}/${agg?.total ?? 0}`;
    const text = label.length > 46 ? `${label.slice(0,43)}…` : label;
    const w = Math.max(68, Math.min(320, 12 + 7.2 * text.length));
    const h = 24;
    return <g key={f.uid} data-group-toggle={f.uid} role="button" tabIndex={0} aria-expanded={!folded}
      aria-label={`${folded ? labels.expand : labels.collapse}: ${f.name}. ${labels.progress}: ${agg?.done ?? 0}/${agg?.total ?? 0}`}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); toggleGroupClosed(planUid, f.uid); } }}
      className="diagram-group-button">
      <title>{f.name} · {labels.progress}: {agg?.done ?? 0}/${agg?.total ?? 0}</title>
      <rect x={f.x + 6} y={f.y - 8} width={w} height={44} rx={12} fill="transparent" className="diagram-group-hit" />
      <rect x={f.x + 6} y={f.y + 2} width={w} height={h} rx={h/2} className="diagram-group-pill" />
      <text x={f.x + 13} y={f.y + 19} className="diagram-group-caption">{folded ? '▸' : '▾'} {text}</text>
    </g>;
  })}</g>;
}
