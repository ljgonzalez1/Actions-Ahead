import { GROUP_BOXES } from '@plan/config';
import type { DiagramLayout, GroupBox, GroupEval } from '@plan/core';
import { memo } from 'react';
import { useI18n } from '../../i18n/index.ts';

/**
 * REQ_SUBGOAL_VIEW: the boxes and sub-boxes of the diagram (layoutGroupBoxes of the core, drawn in the
 * «groups» stage of REQ_RENDER_PHASES). Frames go below the tracks; a collapsed box covers its steps
 * (they are not drawn) and the tracks inside it; the label of each box is a button (pointer, Enter or
 * Space) that collapses or opens it, with its state for screen readers (aria-expanded).
 */

const LABEL_CHARS = 42;

/** Outlines of the open boxes (under the tracks) */
export const GroupFrames = memo(function GroupFrames({ boxes, collapsed, layout }: { boxes: readonly GroupBox[]; collapsed: ReadonlySet<string>; layout: DiagramLayout }) {
  const r = GROUP_BOXES.radiusRem * layout.rem;
  return (
    <g className="group-frames" aria-hidden="true">
      {boxes.map((b) => (collapsed.has(b.uid) ? null : b.segments.map((s, i) => <rect key={`${b.uid}-${i}`} className={`group-frame depth-${Math.min(b.depth, 4)}`} x={s.x} y={s.y} width={s.w} height={s.h} rx={r} ry={r} />)))}
    </g>
  );
});

/** Collapsed boxes: closed covers above the tracks (their steps are not drawn) */
export const GroupCovers = memo(function GroupCovers({ boxes, collapsed, layout }: { boxes: readonly GroupBox[]; collapsed: ReadonlySet<string>; layout: DiagramLayout }) {
  const r = GROUP_BOXES.radiusRem * layout.rem;
  const shown = boxes.filter((b) => collapsed.has(b.uid) && !hiddenByOuter(b, boxes, collapsed));
  if (!shown.length) return null;
  return (
    <g className="group-covers" aria-hidden="true">
      {shown.map((b) => b.segments.map((s, i) => <rect key={`${b.uid}-${i}`} className={`group-cover depth-${Math.min(b.depth, 4)}`} x={s.x} y={s.y} width={s.w} height={s.h} rx={r} ry={r} />))}
    </g>
  );
});

/** A box inside a collapsed box is not drawn at all */
function hiddenByOuter(b: GroupBox, boxes: readonly GroupBox[], collapsed: ReadonlySet<string>): boolean {
  let parent = b.parent;
  const seen = new Set<string>();
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const p = boxes.find((x) => x.id === parent);
    if (!p) return false;
    if (collapsed.has(p.uid)) return true;
    parent = p.parent;
  }
  return false;
}

const clip = (s: string): string => (s.length > LABEL_CHARS ? `${s.slice(0, LABEL_CHARS - 1)}…` : s);

/** Labels: the name, the progress, and the button that collapses or opens the box */
export const GroupLabels = memo(function GroupLabels({ boxes, collapsed, evals, layout }: { boxes: readonly GroupBox[]; collapsed: ReadonlySet<string>; evals: Readonly<Record<string, GroupEval>>; layout: DiagramLayout }) {
  const { m } = useI18n();
  const g = m.areas.views.groups;
  const R = layout.rem;
  const h = GROUP_BOXES.labelRem * R;
  return (
    <g className="group-labels">
      {boxes.map((b) => {
        if (hiddenByOuter(b, boxes, collapsed)) return null;
        const seg = b.segments[0];
        if (!seg) return null;
        const closed = collapsed.has(b.uid);
        const ge = evals[b.id];
        const progress = ge ? g.progress({ done: ge.progress.done, total: ge.progress.total }) : '';
        const text = clip(b.name);
        const w = Math.min(seg.w, (text.length + (closed ? progress.length + 3 : 0)) * 0.56 * R * 0.78 + 2.2 * R);
        const label = closed ? g.open({ name: b.name, progress }) : g.collapse({ name: b.name, progress });
        return (
          <g
            key={b.uid}
            className={`group-label depth-${Math.min(b.depth, 4)} ${closed ? 'is-collapsed' : ''}`}
            transform={`translate(${seg.x + R * 0.5} ${seg.y - h / 2})`}
            data-group-toggle={b.uid}
            role="button"
            tabIndex={0}
            aria-expanded={!closed}
            aria-label={label}
          >
            <title>{label}</title>
            <rect className="group-label-bg" width={w} height={h} rx={h / 2} ry={h / 2} />
            <text className="group-label-text" x={h * 0.55} y={h / 2} dy="0.35em">
              {closed ? '▸' : '▾'} {text}
              {closed ? ` · ${progress}` : ''}
            </text>
          </g>
        );
      })}
    </g>
  );
});

/** Station keys not drawn because a box that contains them is collapsed */
export function stationsInCollapsed(boxes: readonly GroupBox[], collapsed: ReadonlySet<string>): ReadonlySet<string> {
  const out = new Set<string>();
  if (!collapsed.size) return out;
  for (const b of boxes) if (collapsed.has(b.uid)) for (const s of b.steps) out.add(s);
  return out;
}
