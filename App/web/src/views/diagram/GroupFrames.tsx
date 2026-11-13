import type { GroupAggregate, GroupFrame } from '@plan/core';
import { toggleGroupClosed } from '../../app/groups.ts';
import { groupLabels } from '../../lib/groupLabels.ts';
import { useI18n } from '../../i18n/index.ts';
import { placeGroupBadges } from './groupBadgeLayout.ts';

export function GroupOutlines({ frames, closed }: { frames: readonly GroupFrame[]; closed: ReadonlySet<string> }) {
  return <g className="diagram-group-outlines" aria-hidden="true">{frames.map((f) => <rect key={f.uid}
    x={f.x} y={f.y} width={f.width} height={f.height} rx={7}
    className={`diagram-group-frame ${closed.has(f.uid) ? 'is-closed' : ''}`}
  />)}</g>;
}

/** Accessible tap targets above tracks and nodes. A collapsed group remains selectable.
 * Keyboard toggles do not pan the view; openNode reveals ancestors before focusing a step. */
export function GroupControls({ frames, planUid, closed, aggregates, rem }: {
  frames: readonly GroupFrame[];
  planUid: string;
  closed: ReadonlySet<string>;
  aggregates: ReadonlyMap<string, GroupAggregate>;
  rem: number;
}) {
  const { locale } = useI18n();
  const labels = groupLabels(locale);
  const placements = placeGroupBadges(frames, frames.map((f) => {
    const agg = aggregates.get(f.uid);
    return `${closed.has(f.uid) ? '▸' : '▾'} ${f.name} · ${agg?.done ?? 0}/${agg?.total ?? 0}`;
  }), rem);
  return <g className="diagram-group-controls">{frames.map((f, index) => {
    const folded = closed.has(f.uid);
    const agg = aggregates.get(f.uid);
    const badge = placements[index]!;
    return <g key={f.uid} data-group-toggle={f.uid} role="button" tabIndex={0} aria-expanded={!folded}
      aria-label={`${folded ? labels.expand : labels.collapse}: ${f.name}. ${labels.progress}: ${agg?.done ?? 0}/${agg?.total ?? 0}`}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); toggleGroupClosed(planUid, f.uid); } }}
      className="diagram-group-button">
      <title>{f.name} · {labels.progress}: {agg?.done ?? 0}/${agg?.total ?? 0}</title>
      <rect x={badge.x} y={badge.y - 2 * (rem / 16)} width={badge.width} height={badge.height + 4 * (rem / 16)} rx={badge.height / 2} fill="transparent" className="diagram-group-hit" />
      <rect x={badge.x} y={badge.y} width={badge.width} height={badge.height} rx={badge.height/2} className="diagram-group-pill" />
      <text x={badge.x + 7 * (rem / 16)} y={badge.y + badge.height * .68} fontSize={badge.fontSize} className="diagram-group-caption">{badge.caption}</text>
    </g>;
  })}</g>;
}
