import {
  ATTACHMENT_KIND_ORDER,
  CONTEXT_MENU,
  DIAGRAM_KEYS,
  DIAGRAM_PERF,
  DIAGRAM_TEXT as TX,
  DIAGRAM_UI,
  HOVER_TIP,
  LANE_BOX,
  LANE_HEAD as LH,
  LONG_PRESS,
  MARKS,
  NAVIGATION,
  RENDER_PHASES,
  STEP_RULER,
  THUMBNAIL,
  UI_TIMING,
  ZOOM,
  type LaneOrder,
} from '@plan/config';
import { classifyNode, emptyLayout, evaluateGroups, layoutDiagram, layoutDiagramSliced, layoutGroupBoxes, START_LANE, type CompiledPlan, type DiagramLayout, type EdgeStatus, type Evaluation, type LaneEval, type LaneFactor, type TabInfo, type ThumbSize } from '@plan/core';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { openTab } from '../../app/account.ts';
import { api } from '../../app/api.ts';
import { registerEscapeHandler } from '../../app/commands.ts';
import { toggleCollapse } from '../../app/edits.ts';
import { navigateBack, registerCamera, takeFocusRequest, useNavigationBack } from '../../app/navigate.ts';
import { evaluationOf, planOf, useOutsideTab } from '../../app/plan.ts';
import { TEXT_SIZE_EVENT, textRemPx } from '../../app/prefs.ts';
import { exportDiagramPng, setDiagramSource } from '../../app/exporter.ts';
import { clearMultiSelection, multiSelection, pruneSelection, toggleInSelection, useMultiSelection } from '../../app/selection.ts';
import { isApplePlatform, registerContextMenuProvider } from '../../app/shortcuts.ts';
import { getState, useStore } from '../../app/store.ts';
import { clearSelection, openNode, showSnack, toggleSection } from '../../app/ui.ts';
import { t as messagesNow, useI18n } from '../../i18n/index.ts';
import { announce } from '../../lib/announce.ts';
import { cssVars, laneVar } from '../../lib/colors.ts';
import { ariaFor } from '../../lib/describe.ts';
import type { IconName } from '../../lib/icons.ts';
import { createMeasurer, fitText, measureUi } from '../../lib/measure.ts';
import { reducedMotion } from '../../lib/platform.ts';
import { yieldToBrowser } from '../../lib/yieldToBrowser.ts';
import { isCompactNow } from '../shell/useCompact.ts';
import { Icon, SvgIcon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { animateLayout, newRegistry, type Registry, type Viewport } from './animate.ts';
import { circleOutcome } from './circle.ts';
import { BackgroundMenu, EdgeMenu, edgeRef, NodeMenu, OrderMenu, type DiagramMenuState } from './ContextMenus.tsx';
import { cullRect, type Visible } from './cull.ts';
import { browserFxEnvironment, buildScene, EMPTY_SCENE, fxModeOf, type FxMode } from './fx.ts';
import { highlighted, setHighlight, useHighlight } from './highlight.ts';
import { contextTargetAt, laneAtColumn, stationAbove, type ContextTarget } from './hitTest.ts';
import { canMoveLane, DEFAULT_LANE_ORDER, loadLaneOrder, moveLane, nameCollator, orderLanes, saveLaneOrder, type LaneOrderPref } from './laneOrder.ts';
import { LaneMenu, type LaneMoves } from './LaneMenu.tsx';
import { LongPress } from './longPress.ts';
import { markdownPlain } from '../../lib/markdown.ts';
import { toggleWithUndo } from './nodeActions.ts';
import { recordMeasure, timed } from './perf.ts';
import { QuickCreate, quickCreateFor, type QuickCreateTarget } from './QuickCreate.tsx';
import { browserPhaseHost, drawsEdges, LAST_PHASE, PhaseRunner, phaseIndex, stationDetail } from './renderPhases.ts';
import { GroupCovers, GroupFrames, GroupLabels, stationsInCollapsed } from './GroupBoxes.tsx';
import { setGroupCollapsed, useCollapsedGroups } from './groupFolds.ts';
import { SelectionBar } from './SelectionBar.tsx';
import { indexLayout, visibleWithIndex } from './spatialIndex.ts';
import { Station } from './Station.tsx';
import { HoverTip, type TipContent } from './Tooltip.tsx';
import { useFxCanvas } from './useFxCanvas.ts';
import { usePanZoom, type Insets, type PanZoomApi, type View } from './usePanZoom.ts';

/** Thumbnails are squares: the box they take inside a station (rem) */
const NODE_THUMB = { w: THUMBNAIL.nodeSize, h: THUMBNAIL.nodeSize } as const;

interface Props {
  plan: CompiledPlan;
  ev: Evaluation;
  insets: () => Insets;
  compact: boolean;
}

/** View kept when the diagram is mounted again (another view, a new revision) */
let savedView: { plan: string; view: View } | null = null;

/** Drawing order of the tracks: the most important ones on top */
const STATUS_ORDER: Record<EdgeStatus, number> = { link: 0, excluded: 1, pending: 2, suspended: 2, failed: 3, taken: 4, active: 5 };
const EDGE_LABEL_H = 1.3;

/* ───────────── The user's text size and the fonts ───────────── */

/** The diagram is measured from the text rem (rem × --tx): it follows the text size, not the interface size */
function useRem(): number {
  const [rem, setRem] = useState(textRemPx);
  useEffect(() => {
    const check = () => setRem(textRemPx());
    window.addEventListener('resize', check);
    window.addEventListener(TEXT_SIZE_EVENT, check);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.removeEventListener('resize', check);
      window.removeEventListener(TEXT_SIZE_EVENT, check);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  return rem;
}

function useFontsVersion(): number {
  const [v, setV] = useState(0);
  useEffect(() => {
    let alive = true;
    void document.fonts?.ready.then(() => {
      if (alive) setV((x) => x + 1);
    });
    return () => {
      alive = false;
    };
  }, []);
  return v;
}

/* ───────────── Layers ───────────── */

const Lanes = memo(function Lanes({ layout, lanes, reg }: { layout: DiagramLayout; lanes: Record<string, LaneEval>; reg: Registry }) {
  const R = layout.rem;
  const G = LANE_BOX.glowOffset;
  return (
    <g aria-hidden="true">
      {layout.rows.map((row) => (row.rank % 2 === 1 ? <rect key={row.rank} className="band" x={0} y={row.top - MARKS.bandOverlap * R} width={layout.width} height={row.height + 2 * MARKS.bandOverlap * R} /> : null))}
      {layout.lanes.map((l) => {
        if (l.id === START_LANE) return null;
        const le = lanes[l.id];
        return (
          <g key={l.id} style={cssVars({ lc: laneVar(l.id) })}>
            <rect
              ref={(el) => {
                if (el) reg.lanes.set(l.id, el);
                else reg.lanes.delete(l.id);
              }}
              className={`lane-box ${le ? `ls-${le.status}` : ''}`}
              x={l.x}
              y={l.y}
              width={l.w}
              height={l.h}
              rx={LANE_BOX.radius * R}
            />
            {le?.status === 'completed' && <rect className="lane-glow" x={l.x - G} y={l.y - G} width={l.w + 2 * G} height={l.h + 2 * G} rx={LANE_BOX.glowRadius * R} style={{ animationIterationCount: LANE_BOX.glowRepeat }} />}
          </g>
        );
      })}
    </g>
  );
});

/** The tracks: static lines (owner's request: no moving marks along the routes), their status in their colour, width and dashes */
const Tracks = memo(function Tracks({ layout, ev, visible, reg, highlight }: { layout: DiagramLayout; ev: Evaluation; visible: Visible; reg: Registry; highlight: ReadonlySet<number> | null }) {
  const statuses = ev.edges;
  const sorted = useMemo(
    () =>
      layout.edges
        .map((e, i) => ({ e, i }))
        .sort((a, b) => STATUS_ORDER[statuses[a.e.index] ?? 'pending'] - STATUS_ORDER[statuses[b.e.index] ?? 'pending'] || a.i - b.i)
        .map((x) => x.e),
    [layout, statuses],
  );
  return (
    <g aria-hidden="true">
      {sorted.map((e) => {
        if (visible && !visible.has(`e${e.index}`)) return null;
        const s = statuses[e.index] ?? 'pending';
        const mark = ev.edgeMarks[e.index];
        return (
          <g
            key={`${e.index}-${e.back ? 'b' : 'f'}`}
            ref={(g) => {
              if (g) reg.tracks.set(e.index, [...g.querySelectorAll('path')]);
              else reg.tracks.delete(e.index);
            }}
            className={`track k-${e.kind} s-${s}${e.back ? ' back' : ''}${mark ? ` m-${mark}` : ''}${highlight ? (highlight.has(e.index) ? ' hl-on' : ' hl-off') : ''}`}
            style={cssVars({ lc: laneVar(e.colorLane) })}
          >
            <path className="track-casing" d={e.d} />
            {mark && <path className="track-mark" d={e.d} />}
            <path className="track-line" d={e.d} />
          </g>
        );
      })}
    </g>
  );
});

/** Width of the name of the tab on a stub (rem) */
const STUB_LABEL_MAX = 7;

/** The first tab (in their order) that shows a line; null: only the main tab does */
export function tabOfLine(lineUid: string, tabs: readonly TabInfo[], lineTabs: Readonly<Record<string, readonly string[]>>): TabInfo | null {
  const own = lineTabs[lineUid] ?? [];
  return tabs.find((t) => own.includes(t.uid)) ?? null;
}

/**
 * Tracks that come from lines outside the open tab (or archived): a short stub with a cap. Those
 * of another tab carry the name of that tab, well visible; a tap opens it at the step (REQ_CONNECTIONS).
 */
const Stubs = memo(function Stubs({
  layout,
  plan,
  outside,
  tabs,
  lineTabs,
  hiddenLine,
}: {
  layout: DiagramLayout;
  plan: CompiledPlan;
  outside: ReadonlySet<string> | null;
  tabs: readonly TabInfo[];
  lineTabs: Readonly<Record<string, readonly string[]>>;
  hiddenLine: string | null;
}) {
  const { m } = useI18n();
  const R = layout.rem;
  return (
    <g>
      {layout.stubs.map((s) => {
        const edge = plan.edges[s.index];
        const from = edge ? plan.nodes[edge.from] : undefined;
        const lane = from ? plan.lanes.find((l) => l.id === from.lane) : undefined;
        // A shared link: what its lines need from outside it (nothing of it is shown)
        const fromHidden = !!lane && lane.id === hiddenLine;
        const otherTab = !!lane && !lane.archived && (fromHidden || !!outside?.has(lane.id));
        const tab = otherTab && lane && !fromHidden ? tabOfLine(lane.uid, tabs, lineTabs) : null;
        const tabName = fromHidden ? m.share.outsideShort : (tab?.name ?? m.tabs.main);
        const label = fromHidden ? m.share.outside : lane ? (otherTab ? m.tabs.fromOtherTab({ line: lane.name, step: from?.title ?? '', tab: tabName }) : m.diagram.fromArchived) : '';
        let pill: React.ReactNode = null;
        if (otherTab) {
          const text = fitText(tabName, STUB_LABEL_MAX * R, TX.edgeLabel.size, TX.edgeLabel.weight, R);
          const iconSize = TX.edgeLabel.size * R * 1.15;
          const pad = MARKS.edgeLabelPad * R * 0.6;
          const h = EDGE_LABEL_H * R * 1.2;
          const w = pad * 2 + iconSize + pad * 0.6 + measureUi(text, TX.edgeLabel.size, TX.edgeLabel.weight, R);
          // Not under the head of a line (the first step of a line has its head right above)
          let top = s.y1 - h * 0.8;
          const head = layout.lanes.find((l) => s.x >= l.x && s.x <= l.x + l.w && top < l.y + LH.height * R && top + h > l.y);
          if (head) top = head.y - h - 0.25 * R;
          pill = (
            <g className="stub-pill" transform={`translate(${s.x - w / 2} ${top})`}>
              <rect width={w} height={h} rx={h / 2} />
              <SvgIcon className="stub-icon" name="openInNew" x={pad} y={(h - iconSize) / 2} size={iconSize} />
              <text x={pad + iconSize + pad * 0.6} y={h / 2} dy="0.35em">
                {text}
              </text>
            </g>
          );
        }
        return (
          <g key={`stub${s.index}`} className={`stub-group ${otherTab ? 'stub-tab' : ''}`} style={cssVars({ lc: laneVar(s.colorLane) })} data-stub={s.index} role="button" tabIndex={-1} aria-label={label}>
            <title>{label}</title>
            <line className="stub" x1={s.x} y1={s.y1} x2={s.x} y2={s.y2} />
            {pill ?? <circle className="stub-cap" cx={s.x} cy={s.y1} r={MARKS.stubCap * R} />}
          </g>
        );
      })}
    </g>
  );
});

const EdgeLabels = memo(function EdgeLabels({ layout, statuses, visible }: { layout: DiagramLayout; statuses: EdgeStatus[]; visible: Visible }) {
  const R = layout.rem;
  return (
    <g aria-hidden="true">
      {layout.edges.map((e) => {
        if (!e.label || (visible && !visible.has(`e${e.index}`))) return null;
        const s = statuses[e.index] ?? 'pending';
        const text = fitText(e.label.text, MARKS.edgeLabelMaxRem * R, TX.edgeLabel.size, TX.edgeLabel.weight, R);
        const w = measureUi(text, TX.edgeLabel.size, TX.edgeLabel.weight, R) + MARKS.edgeLabelPad * R;
        const h = EDGE_LABEL_H * R;
        const chosen = e.label.branch && (s === 'taken' || s === 'active');
        return (
          <g key={`l${e.index}${e.back ? 'b' : ''}`} className={`edge-label s-${s}${chosen ? ' chosen' : ''}`} transform={`translate(${e.label.x - w / 2} ${e.label.y - h / 2})`} style={cssVars({ lc: laneVar(e.colorLane) })}>
            <rect width={w} height={h} rx={h / 2} />
            <text x={w / 2} y={h / 2} dy="0.35em" textAnchor="middle">
              {text}
            </text>
          </g>
        );
      })}
    </g>
  );
});

function laneStatusIcon(status: LaneEval['status']): IconName | null {
  switch (status) {
    case 'completed':
      return 'checkCircle';
    case 'failed':
      return 'dangerous';
    case 'cancelled':
      return 'cancel';
    case 'blocked':
      return 'block';
    default:
      return null;
  }
}

const PRIORITY_MARK: Record<string, string> = { very_high: '▲▲', high: '▲', low: '▽' };

const LaneHeads = memo(function LaneHeads({ layout, plan, ev, reg, busy, readOnly }: { layout: DiagramLayout; plan: CompiledPlan; ev: Evaluation; reg: Registry; busy: Record<string, string>; readOnly: boolean }) {
  const { m } = useI18n();
  const R = layout.rem;
  const btn = LH.button * R;
  const icon = (size: number) => ({ x: (size * (1 - LH.iconShare)) / 2, y: (size * (1 - LH.iconShare)) / 2, size: size * LH.iconShare });
  return (
    <g>
      {layout.lanes.map((l) => {
        const lane = plan.lanes.find((x) => x.id === l.id);
        const le = ev.lanes[l.id];
        if (!lane || lane.synthetic) return null;
        const status = le?.status ?? 'active';
        const style = cssVars({ lc: laneVar(l.id) });
        const h = LH.height * R;
        const holder = (el: SVGGElement | null) => {
          if (el) reg.heads.set(l.id, el);
          else reg.heads.delete(l.id);
        };
        const working = !!busy[lane.uid];
        if (l.collapse > DIAGRAM_UI.laneHeaderCollapsed || l.w < DIAGRAM_UI.laneHeaderMinRem * R) {
          const size = Math.min(btn, l.w - LH.collapsedInset * R);
          return (
            <g key={l.id} ref={holder} className="head-holder">
              <g
                className={`lane-head ls-${status}${working ? ' is-busy' : ''}`}
                style={style}
                transform={`translate(${l.x + l.w / 2 - size / 2} ${l.y + LH.collapsedTop * R})`}
                data-lane-toggle={lane.uid}
                data-lane-tip={lane.id}
                role="button"
                tabIndex={0}
                aria-label={`${m.diagram.expand}: ${lane.name}`}
              >
                <rect className="head-bg" width={size} height={size} rx={size / 2} />
                <SvgIcon className="head-icon" name="expandMore" {...icon(size)} />
              </g>
            </g>
          );
        }
        const code = lane.id.slice(0, LH.codeMax);
        const codeW = Math.max(LH.codeMinW * R, measureUi(code, TX.laneCode.size, TX.laneCode.weight, R) + LH.codePad * R);
        const count = le ? m.diagram.lineProgress(le.progress) : '';
        const countW = measureUi(count, TX.laneCount.size, TX.laneCount.weight, R);
        const w = l.w - 2 * LH.insetX * R;
        const showButtons = w > codeW + 2 * btn + LH.buttonsRoom * R;
        const right = showButtons ? 2 * btn + LH.codeInset * R : LH.gap * R;
        const sIcon = laneStatusIcon(status);
        const iconW = sIcon ? LH.statusIcon * R : 0;
        const prio = PRIORITY_MARK[lane.priority] ?? '';
        const nameMax = w - LH.codeInset * R - codeW - LH.gap * R - right - countW - iconW - LH.gap * 2 * R;
        const fullName = `${prio ? `${prio} ` : ''}${lane.name}`;
        const name = nameMax > LH.nameMinW * R ? fitText(fullName, nameMax, TX.laneName.size, TX.laneName.weight, R) : '';
        return (
          <g key={l.id} ref={holder} className="head-holder">
            <g className={`lane-head ls-${status} prio-${lane.priority}${working ? ' is-busy' : ''}`} style={style} transform={`translate(${l.x + LH.insetX * R} ${l.y + LH.insetY * R})`}>
              <rect className="head-bg" width={w} height={h} rx={h / 2} />
              <g data-lane-tip={lane.id} className="lane-title-hit">
                <rect className="lane-title-zone" x={0} y={0} width={Math.max(0, w - right)} height={h} rx={h / 2} />
                <rect className="lane-code" x={LH.codeInset * R} y={LH.codeInset * R} width={codeW} height={h - 2 * LH.codeInset * R} rx={(h - 2 * LH.codeInset * R) / 2} />
                <text className="lane-code-text" x={LH.codeInset * R + codeW / 2} y={h / 2} dy="0.35em" textAnchor="middle">
                  {code}
                </text>
                {name && (
                  <text className="lane-name" x={LH.codeInset * R + codeW + LH.gap * R} y={h / 2} dy="0.35em">
                    {name}
                  </text>
                )}
              </g>
              {sIcon && <SvgIcon className="head-icon" name={sIcon} x={w - right - countW - iconW - LH.gap * R} y={h / 2 - iconW / 2} size={iconW} />}
              <text className="lane-count" x={w - right - LH.codeInset * R} y={h / 2} dy="0.35em" textAnchor="end">
                {count}
              </text>
              {le?.attention && status === 'active' && <circle className="lane-attention" cx={codeW} cy={LH.codeInset * R + LH.attentionR * R} r={LH.attentionR * R} />}
              {showButtons && (
                <>
                  <g transform={`translate(${w - 2 * btn} ${(h - btn) / 2})`} data-lane-toggle={lane.uid} role="button" tabIndex={0} aria-label={`${m.diagram.collapse}: ${lane.name}`}>
                    <title>{m.diagram.collapse}</title>
                    <rect className="head-btn" width={btn} height={btn} rx={btn / 2} />
                    <SvgIcon className="head-icon" name="expandLess" {...icon(btn)} />
                  </g>
                  {!readOnly && (
                    <g transform={`translate(${w - btn} ${(h - btn) / 2})`} data-lane-menu={lane.uid} role="button" tabIndex={0} aria-label={m.diagram.lineMenu({ name: lane.name })} aria-haspopup="menu">
                      <title>{m.diagram.lineMenu({ name: lane.name })}</title>
                      <rect className="head-btn" width={btn} height={btn} rx={btn / 2} />
                      <SvgIcon className="head-icon" name="moreVert" {...icon(btn)} />
                    </g>
                  )}
                </>
              )}
            </g>
          </g>
        );
      })}
    </g>
  );
});

/**
 * Step numbers (fixed at the left, they follow the vertical pan and zoom). Only the rows near the
 * view are in the DOM (the list follows the drawn view); on every frame they are moved straight in
 * the DOM, without rendering React.
 */
function StepRuler({ api, layout, insetLeft }: { api: PanZoomApi; layout: DiagramLayout; insetLeft: number }) {
  const gRef = useRef<SVGGElement>(null);
  const R = layout.rem;
  const size = STEP_RULER.size * R;
  const x = insetLeft + STEP_RULER.inset * R;
  const [range, setRange] = useState<[number, number]>([0, 0]);
  useEffect(() => {
    const pick = (v: View) => {
      const h = gRef.current?.ownerSVGElement?.getBoundingClientRect().height || window.innerHeight;
      // One screen above and one below the view
      const top = (-v.y - h) / v.k;
      const bottom = (-v.y + 2 * h) / v.k;
      let a = layout.rows.findIndex((r) => r.top + r.height >= top);
      if (a < 0) a = layout.rows.length;
      let b = a;
      while (b < layout.rows.length && (layout.rows[b]?.top ?? Infinity) <= bottom) b++;
      setRange((r) => (r[0] === a && r[1] === b ? r : [a, b]));
    };
    pick(api.committed());
    return api.subscribeCommit(pick);
  }, [api, layout]);
  useLayoutEffect(() => {
    const place = (v: View) => {
      const g = gRef.current;
      if (!g) return;
      const hide = v.k < ZOOM.rowNumbersMin;
      g.style.display = hide ? 'none' : '';
      if (hide) return;
      for (const el of g.children) el.setAttribute('transform', `translate(${x.toFixed(1)} ${(v.y + Number(el.getAttribute('data-c')) * v.k - size / 2).toFixed(1)})`);
    };
    place(api.get());
    return api.subscribe(place);
  }, [api, range, x, size]);
  return (
    <g ref={gRef} aria-hidden="true">
      {layout.rows.slice(range[0], range[1]).map((row, j) => {
        const i = range[0] + j;
        if (i === 0) return null;
        return (
          <g key={row.rank} data-c={(row.top + row.height / 2).toFixed(1)}>
            <rect className="ruler-bg" width={size} height={size} rx={size / 2} />
            <text x={size / 2} y={size / 2} dy="0.35em" textAnchor="middle" className="step-label">
              {i}
            </text>
          </g>
        );
      })}
    </g>
  );
}

type Dir = 'up' | 'down' | 'left' | 'right';

function nearest(layout: DiagramLayout, from: string, dir: Dir): string | null {
  const a = layout.nodes[from];
  if (!a) return null;
  let best: string | null = null;
  let bestScore = Infinity;
  for (const n of Object.values(layout.nodes)) {
    if (n.id === from) continue;
    const dx = n.x - a.x;
    const dy = n.y - a.y;
    const main = dir === 'up' ? -dy : dir === 'down' ? dy : dir === 'left' ? -dx : dx;
    const cross = dir === 'up' || dir === 'down' ? Math.abs(dx) : Math.abs(dy);
    if (main <= 1) continue;
    const score = main + cross * DIAGRAM_KEYS.crossWeight;
    if (score < bestScore) {
      bestScore = score;
      best = n.id;
    }
  }
  return best;
}

/* ───────────── Inputs of the layout ───────────── */

function factorsOf(plan: CompiledPlan, lines: Record<string, { collapsed: boolean } | undefined>): Record<string, LaneFactor> {
  const out: Record<string, LaneFactor> = {};
  for (const l of plan.lanes) if (!l.synthetic) out[l.id] = { collapse: lines[l.uid]?.collapsed ? 1 : 0, vanish: 0 };
  return out;
}

function hiddenOf(plan: CompiledPlan, outside: ReadonlySet<string> | null): Set<string> {
  const out = new Set<string>();
  for (const l of plan.lanes) if (!l.synthetic && (l.archived || outside?.has(l.id))) out.add(l.id);
  return out;
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((x) => b.has(x));

/* ───────────── Diagram ───────────── */

/** The connections of a step (its tracks, its neighbours) for the highlight (REQ_TOOLS) */
function connectionsOf(plan: CompiledPlan, id: string): { edges: Set<number>; nodes: Set<string> } {
  const edges = new Set<number>();
  const nodes = new Set<string>();
  for (const e of plan.edges) {
    if (e.implicit || e.kind === 'link') continue;
    if (e.from === id) {
      edges.add(e.index);
      nodes.add(e.to);
    } else if (e.to === id) {
      edges.add(e.index);
      nodes.add(e.from);
    }
  }
  return { edges, nodes };
}

export function Diagram({ plan, ev, insets, compact }: Props) {
  const { m, fmt } = useI18n();
  // The screen of the diagram (gestures, keys, size), and its layers: tracks below, the canvas of
  // effects, stations and labels above (each SVG in a stage the compositor moves, see usePanZoom)
  const rootRef = useRef<HTMLDivElement>(null);
  const underStage = useRef<HTMLDivElement>(null);
  const overStage = useRef<HTMLDivElement>(null);
  const underSvg = useRef<SVGSVGElement>(null);
  const overSvg = useRef<SVGSVGElement>(null);
  const underCam = useRef<SVGGElement>(null);
  const overCam = useRef<SVGGElement>(null);
  const fxStage = useRef<HTMLDivElement>(null);
  const fxRef = useRef<HTMLCanvasElement>(null);
  const reg = useRef<Registry>(newRegistry()).current;
  const lines = useStore((s) => s.lines);
  const selected = useStore((s) => s.selected);
  const focus = useStore((s) => s.focus);
  const fitSeq = useStore((s) => s.fitSeq);
  const busy = useStore((s) => s.busy);
  const attachments = useStore((s) => s.attachments);
  const tab = useStore((s) => s.prefs.tab);
  const tabs = useStore((s) => s.tabs);
  const lineTabs = useStore((s) => s.lineTabs);
  const readOnly = useStore((s) => s.share !== null);
  const hiddenLine = useStore((s) => s.share?.hiddenLine ?? null);
  const outsideTab = useOutsideTab();
  const multi = useMultiSelection();
  // The hidden line of a shared link is never drawn (only its tracks, as from another tab)
  const outside = useMemo(() => {
    if (!hiddenLine) return outsideTab;
    const out = new Set(outsideTab ?? []);
    out.add(hiddenLine);
    return out;
  }, [outsideTab, hiddenLine]);
  const [focusedId, setFocusedId] = useState<string | null>(ev.suggested);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [menu, setMenu] = useState<DiagramMenuState | null>(null);
  const [quick, setQuick] = useState<QuickCreateTarget | null>(null);
  // The highlighted step, by uid (its key here; null when it is not a step of this plan)
  const highlightUid = useHighlight();
  const highlightOf = highlightUid ? (plan.uidToId[highlightUid] ?? null) : null;
  const [tip, setTip] = useState<TipContent | null>(null);
  // Whether a tip is shown, for the handlers (hiding none must not render the whole diagram again)
  const tipShown = useRef(false);
  tipShown.current = tip !== null;
  const rem = useRem();
  const fonts = useFontsVersion();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const measure = useMemo(() => createMeasurer(rem), [rem, fonts]);

  // Files: the thumbnail of each step (first picture, else first PDF, Markdown, text) and the count
  const { thumbs, thumbUrls, fileCount } = useMemo(() => {
    const byNode = new Map<string, typeof attachments>();
    for (const a of attachments) if (a.ownerKind === 'step') byNode.set(a.owner, [...(byNode.get(a.owner) ?? []), a]);
    const t: Record<string, ThumbSize> = {};
    const urls: Record<string, string> = {};
    const count: Record<string, number> = {};
    for (const [uid, list] of byNode) {
      const key = plan.uidToId[uid];
      if (!key) continue;
      count[key] = list.length;
      const first = [...list].filter((a) => a.thumb).sort((a, b) => ATTACHMENT_KIND_ORDER.indexOf(a.kind) - ATTACHMENT_KIND_ORDER.indexOf(b.kind) || a.position - b.position)[0];
      if (first?.thumb) {
        t[key] = { w: first.thumb.w, h: first.thumb.h };
        urls[key] = api.thumbUrl(first.uid);
      }
    }
    return { thumbs: t, thumbUrls: urls, fileCount: count };
  }, [attachments, plan]);

  /* REQ_ORDER_CRITERIA, REQ_ORDER_ARROWS: the order of the lines on this device */
  const [laneOrder, setLaneOrder] = useState<LaneOrderPref>(() => loadLaneOrder(plan.uid));
  const changeLaneOrder = useCallback(
    (next: LaneOrderPref) => {
      setLaneOrder(next);
      saveLaneOrder(plan.uid, next);
    },
    [plan.uid],
  );
  const collator = useMemo(() => nameCollator(fmt.tag), [fmt.tag]);
  const orderUids = useMemo(() => orderLanes(plan.lanes, laneOrder, collator), [plan.lanes, laneOrder, collator]);
  const columnOrder = useMemo(() => (laneOrder.criterion === 'plan' ? undefined : orderUids.map((u) => plan.lanes.find((l) => l.uid === u)?.id ?? '')), [laneOrder.criterion, orderUids, plan.lanes]);

  const factors = useMemo(() => factorsOf(plan, lines), [plan, lines]);
  const hiddenRaw = useMemo(() => hiddenOf(plan, outside), [plan, outside]);
  const hiddenRef = useRef(hiddenRaw);
  const hidden = sameSet(hiddenRef.current, hiddenRaw) ? hiddenRef.current : (hiddenRef.current = hiddenRaw);
  const build = useCallback(
    (h: ReadonlySet<string>, extra: Record<string, LaneFactor> = {}) =>
      timed('ap:diagram:layout', () => layoutDiagram(plan, { rem, measure, lanes: { ...factors, ...extra }, hidden: h, thumbs, thumbMax: NODE_THUMB, startLabel: m.diagram.start, columnOrder }), plan.topo.length),
    [plan, rem, measure, factors, thumbs, m, columnOrder],
  );
  /*
   * REQ_LOAD_SMOOTH: a plan with many visible steps is laid out in slices, the browser getting a turn
   * between them (the page keeps answering). Until the layout of the current inputs is ready, the
   * diagram keeps the one it shows (or says that it is being prepared, the first time).
   */
  const visibleSteps = useMemo(() => plan.topo.reduce((n, id) => (hidden.has(plan.nodes[id]?.lane ?? '') ? n : n + 1), 0), [plan, hidden]);
  const sliced = visibleSteps >= DIAGRAM_PERF.sliceLayoutNodes;
  const syncTarget = useMemo(() => (sliced ? null : build(hidden)), [sliced, build, hidden]);
  /** Identity of the inputs of a sliced layout: a result for older inputs is never a target */
  const sliceInputs = useMemo(() => ({ plan, hidden, rem, measure, factors, thumbs, m, columnOrder }), [plan, hidden, rem, measure, factors, thumbs, m, columnOrder]);
  const [sliceResult, setSliceResult] = useState<{ inputs: typeof sliceInputs; layout: DiagramLayout } | null>(null);
  useEffect(() => {
    if (!sliced) return;
    const signal = { aborted: false };
    const i = sliceInputs;
    const t0 = performance.now();
    void layoutDiagramSliced(
      i.plan,
      { rem: i.rem, measure: i.measure, lanes: i.factors, hidden: i.hidden, thumbs: i.thumbs, thumbMax: NODE_THUMB, startLabel: i.m.diagram.start, columnOrder: i.columnOrder },
      { sliceMs: DIAGRAM_PERF.sliceLayoutMs, pause: yieldToBrowser, signal },
    ).then(
      (l) => {
        if (!l || signal.aborted) return;
        recordMeasure({ name: 'ap:diagram:layout-sliced', ms: performance.now() - t0, items: i.plan.topo.length });
        setSliceResult({ inputs: i, layout: l });
      },
      // A failed layout leaves the diagram as it is (the next change tries again)
      (err: unknown) => console.error(err),
    );
    return () => {
      signal.aborted = true;
    };
  }, [sliced, sliceInputs]);
  const target: DiagramLayout | null = sliced ? (sliceResult?.inputs === sliceInputs ? sliceResult.layout : null) : syncTarget;
  const [shown, setShown] = useState<DiagramLayout>(() => target ?? emptyLayout(rem));
  const layout = shown;
  /** The first layout of a big plan is not ready yet (nothing is drawn) */
  const preparing = !target && !Object.keys(layout.nodes).length;
  /** A new layout is being computed: the one shown is the previous one */
  const updating = !target && !preparing;
  const goals = useMemo(() => new Set(plan.lanes.map((l) => l.objective).filter((x): x is string => !!x)), [plan]);
  const laneCode = useMemo(() => new Map(plan.lanes.map((l) => [l.id, l.synthetic ? '' : l.id.slice(0, LH.codeMax)])), [plan]);
  // REQ_SCALE_RENDER: stations and tracks found by place (culling, the hit test of the menus)
  const index = useMemo(() => timed('ap:diagram:index', () => indexLayout(layout), Object.keys(layout.nodes).length + layout.edges.length), [layout]);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const indexRef = useRef(index);
  indexRef.current = index;

  // REQ_SUBGOAL_VIEW: the boxes of the groups (and sub-boxes), collapsed ones per device
  const groupBoxes = useMemo(() => layoutGroupBoxes(plan, layout), [plan, layout]);
  const collapsedGroups = useCollapsedGroups(plan);
  const groupEvals = useMemo(() => (groupBoxes.length ? evaluateGroups(plan, ev) : {}), [groupBoxes, plan, ev]);
  const inCollapsed = useMemo(() => stationsInCollapsed(groupBoxes, collapsedGroups), [groupBoxes, collapsedGroups]);
  // For the hit test of the menus: a station folded away in a group is not under the pointer
  const inCollapsedRef = useRef(inCollapsed);
  inCollapsedRef.current = inCollapsed;

  // A new revision may remove selected steps
  useEffect(() => pruneSelection(plan), [plan]);
  const highlight = useMemo(() => (highlightOf && plan.nodes[highlightOf] ? connectionsOf(plan, highlightOf) : null), [highlightOf, plan]);
  useEffect(
    () =>
      registerEscapeHandler(() => {
        const h = highlighted();
        if (!h) return false;
        setHighlight(null);
        // One of another plan (nothing was lit here): Escape goes on to the next handler
        return !!planOf(getState())?.uidToId[h];
      }),
    [],
  );

  /* Long press (touch): the menu of the place the finger rests on (REQ_MENU_LONG_PRESS) */
  const longPress = useRef<LongPress | null>(null);

  /** The diagram point (px of the layout) under a screen point */
  const toDiagram = useCallback((clientX: number, clientY: number): { x: number; y: number; k: number } => {
    const r = rootRef.current?.getBoundingClientRect();
    const v = apiRef.current?.get() ?? { x: 0, y: 0, k: 1 };
    return { x: (clientX - (r?.left ?? 0) - v.x) / v.k, y: (clientY - (r?.top ?? 0) - v.y) / v.k, k: v.k };
  }, []);

  /** Opens the menu of what is at a screen point (REQ_MENU_NODE, _LINEA, _FONDO and the connections) */
  const openMenuAt = useCallback(
    (clientX: number, clientY: number, el: Element | null) => {
      const lay = layoutRef.current;
      const laneEl = el?.closest('[data-lane-menu],[data-lane-toggle],[data-lane-tip]');
      const p = toDiagram(clientX, clientY);
      const domNode = el?.closest('[data-node]')?.getAttribute('data-node') ?? null;
      let hit: ContextTarget = laneEl ? { kind: 'lane', id: '' } : contextTargetAt(lay, indexRef.current, p.x, p.y, p.k, CONTEXT_MENU.edgeTolerancePx, domNode, inCollapsedRef.current);
      if (laneEl) {
        const uid = laneEl.getAttribute('data-lane-menu') ?? laneEl.getAttribute('data-lane-toggle');
        const byTip = laneEl.getAttribute('data-lane-tip');
        const lane = plan.lanes.find((l) => (uid ? l.uid === uid : l.id === byTip));
        hit = lane ? { kind: 'lane', id: lane.id } : { kind: 'background' };
      }
      const returnFocus = (el instanceof HTMLElement || el instanceof SVGElement ? (el.closest('[tabindex]') as HTMLElement | null) : null) ?? rootRef.current;
      if (hit.kind === 'node') setMenu({ kind: 'node', uid: plan.nodes[hit.id]?.uid ?? '', x: clientX, y: clientY, returnFocus });
      else if (hit.kind === 'edge') {
        const e = plan.edges[hit.index];
        if (e) setMenu({ kind: 'edge', edge: edgeRef(e), x: clientX, y: clientY, returnFocus });
      } else if (hit.kind === 'lane') {
        const lane = plan.lanes.find((l) => l.id === hit.id);
        if (lane && !lane.synthetic) setMenu({ kind: 'lane', uid: lane.uid, x: clientX, y: clientY, after: stationAbove(lay, lane.id, p.y, inCollapsedRef.current), returnFocus });
        else setMenu({ kind: 'background', x: clientX, y: clientY, lane: null, after: null, returnFocus });
      } else {
        const lane = laneAtColumn(lay, p.x);
        setMenu({ kind: 'background', x: clientX, y: clientY, lane, after: lane ? stationAbove(lay, lane, p.y, inCollapsedRef.current) : null, returnFocus });
      }
      setTip(null);
    },
    [plan, toDiagram],
  );

  /* Pan and zoom */
  const onTap = useCallback((target: Element | null, e: PointerEvent) => {
    // The release of a long press that opened a menu is not also a tap
    if (longPress.current?.swallows()) {
      longPress.current.consume();
      return;
    }
    const t = target?.closest('[data-lane-toggle]');
    if (t) {
      void toggleCollapse(t.getAttribute('data-lane-toggle') ?? '');
      return;
    }
    const gt = target?.closest('[data-group-toggle]');
    const gp = planOf(getState());
    if (gt && gp) {
      const uid = gt.getAttribute('data-group-toggle') ?? '';
      setGroupCollapsed(gp, uid, gt.getAttribute('aria-expanded') === 'true');
      return;
    }
    const mm = target?.closest('[data-lane-menu]');
    if (mm) {
      const uid = mm.getAttribute('data-lane-menu') ?? '';
      setMenu({ kind: 'lane', uid, x: e.clientX, y: e.clientY, after: null, returnFocus: mm as HTMLElement });
      return;
    }
    const stub = target?.closest('[data-stub]');
    if (stub) {
      jumpToSource(Number(stub.getAttribute('data-stub')));
      return;
    }
    const el = target?.closest('[data-node]');
    const id = el?.getAttribute('data-node');
    setMenu(null);
    // Ctrl-click (⌘-click) selects several steps, on the desktop and with a mouse or a pen
    const additive = (isApplePlatform() ? e.metaKey : e.ctrlKey) && e.pointerType !== 'touch' && !isCompactNow();
    if (id && additive) {
      toggleInSelection(id, getState().selected);
      return;
    }
    // The circle of a step completes it (same rules and permissions as the sheet; a refusal says why)
    const check = target?.closest('[data-check]')?.getAttribute('data-check');
    const st = getState();
    const p = planOf(st);
    const evNow = evaluationOf(st);
    if (check && p && evNow) {
      setFocusedId(check);
      const o = circleOutcome(p, evNow, check, st.share !== null);
      if (o.action === 'explain') {
        const msg = messagesNow();
        showSnack(o.code === 'read-only' ? msg.areas.diagram.commands.readOnly : o.code === 'not-checkable' ? msg.intents['auto-step'](o.params) : msg.intents[o.code](o.params), {
          label: msg.areas.diagram.node.open,
          run: () => openNode(check, { sheet: true }),
        });
      } else void toggleWithUndo(check);
      return;
    }
    if (id) {
      setFocusedId(id);
      if (multiSelection().size && !additive) clearMultiSelection();
      openNode(id, { sheet: true });
    } else {
      // A tap on the background: nothing selected any more (the steps selected with Ctrl-click too)
      clearMultiSelection();
      if (getState().sheetOpen || getState().selected) clearSelection();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const layers = useMemo(
    () => ({
      root: rootRef,
      stages: [{ stage: underStage, camera: underCam }, { stage: fxStage }, { stage: overStage, camera: overCam }],
    }),
    [],
  );
  const api2 = usePanZoom(layers, { width: layout.width, height: layout.height, insets, onTap });
  const apiRef = useRef<PanZoomApi | null>(null);
  apiRef.current = api2;

  // The view the navigation controller comes back to (REQ_NAVIGATE_ON_CREATE)
  useEffect(() => {
    registerCamera({ get: () => api2.get(), set: (v) => api2.set(v, true) });
    return () => registerCamera(null);
  }, [api2]);

  /** A track from another tab (or archived): go to where it comes from */
  const jumpToSource = (edgeIndex: number) => {
    const edge = plan.edges[edgeIndex];
    const from = edge ? plan.nodes[edge.from] : undefined;
    if (!from) return;
    const lane = plan.lanes.find((l) => l.id === from.lane);
    if (lane && lane.id === getState().share?.hiddenLine) return;
    if (lane?.archived) {
      toggleSection('archive');
      return;
    }
    // The tab that shows that line (the main tab when no other does), at the connected step
    const st = getState();
    openTab(lane ? (tabOfLine(lane.uid, st.tabs, st.lineTabs)?.uid ?? null) : null);
    window.setTimeout(() => openNode(from.id, { sheet: false, zoom: true }), UI_TIMING.focusDelayMs);
  };

  /* REQ_MENU_LONG_PRESS: the long press and the right click; REQ_MENU_ACCESSIBLE: Shift+F10 and the Menu key */
  // The menu of a step looks it up in the plan of the last render (not the one of the first one)
  const planRef = useRef(plan);
  planRef.current = plan;
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const lp = new LongPress({
      delayMs: LONG_PRESS.delayMs,
      tolerancePx: LONG_PRESS.tolerancePx,
      swallowMs: LONG_PRESS.swallowMs,
      onPress: (x, y) => {
        // Where the finger first touched
        if (navigator.vibrate) {
          try {
            navigator.vibrate(10);
          } catch {
            /* no vibration */
          }
        }
        openMenuAt(x, y, document.elementFromPoint(x, y));
      },
    });
    longPress.current = lp;
    const down = (e: PointerEvent) => lp.down(e);
    const move = (e: PointerEvent) => lp.move(e);
    const up = (e: PointerEvent) => lp.up(e);
    const contextmenu = (e: MouseEvent) => {
      e.preventDefault();
      // The browser's own long-press menu after ours: the same gesture, never a second menu
      if (lp.swallows()) return;
      openMenuAt(e.clientX, e.clientY, e.target instanceof Element ? e.target : null);
    };
    root.addEventListener('pointerdown', down, { passive: true });
    root.addEventListener('pointermove', move, { passive: true });
    root.addEventListener('pointerup', up, { passive: true });
    root.addEventListener('pointercancel', up, { passive: true });
    root.addEventListener('contextmenu', contextmenu);
    const offMenu = registerContextMenuProvider((target) => {
      if (!target || !root.contains(target)) return false;
      const lay = layoutRef.current;
      const r = root.getBoundingClientRect();
      const station = target.closest('[data-node]');
      if (station) {
        const b = station.getBoundingClientRect();
        const uid = planRef.current.nodes[station.getAttribute('data-node') ?? '']?.uid;
        if (!uid) return false;
        setMenu({ kind: 'node', uid, x: b.left + Math.min(b.width, 24), y: b.bottom, returnFocus: station as HTMLElement });
        return true;
      }
      const laneEl = target.closest('[data-lane-menu],[data-lane-toggle]');
      if (laneEl) {
        const b = laneEl.getBoundingClientRect();
        const uid = laneEl.getAttribute('data-lane-menu') ?? laneEl.getAttribute('data-lane-toggle') ?? '';
        setMenu({ kind: 'lane', uid, x: b.left, y: b.bottom, after: null, returnFocus: laneEl as HTMLElement });
        return true;
      }
      // The diagram itself: the menu of its background, at the middle of the view
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const p = toDiagram(cx, cy);
      const lane = laneAtColumn(lay, p.x);
      setMenu({ kind: 'background', x: cx, y: cy, lane, after: lane ? stationAbove(lay, lane, p.y, inCollapsedRef.current) : null, returnFocus: root });
      return true;
    });
    return () => {
      lp.dispose();
      longPress.current = null;
      root.removeEventListener('pointerdown', down);
      root.removeEventListener('pointermove', move);
      root.removeEventListener('pointerup', up);
      root.removeEventListener('pointercancel', up);
      root.removeEventListener('contextmenu', contextmenu);
      offMenu();
    };
  }, [openMenuAt, toDiagram]);

  /*
   * Culling: only what is on the screen (plus a margin) is drawn in big plans. Worked out from the
   * view the layers are drawn at (between two commits the stages only move what is drawn), with the
   * spatial index (REQ_SCALE_RENDER), and rendered only when what is drawn changes (a view that
   * holds the whole plan draws it all: null).
   */
  const big = Object.keys(layout.nodes).length >= DIAGRAM_PERF.cullMinNodes;
  const [culled, setCulled] = useState<Visible>(null);
  const culledRef = useRef<Visible>(null);
  useEffect(() => {
    const show = (next: Visible) => {
      const prevSet = culledRef.current;
      if (prevSet === next || (prevSet && next && sameSet(prevSet, next))) return;
      culledRef.current = next;
      setCulled(next);
    };
    if (!big) {
      show(null);
      return;
    }
    const compute = (v: View) => {
      const r = rootRef.current?.getBoundingClientRect();
      if (!r || !r.width) return;
      show(timed('ap:diagram:cull', () => visibleWithIndex(layout, index, cullRect(v, r.width, r.height))));
    };
    compute(api2.committed());
    return api2.subscribeCommit(compute);
  }, [big, api2, layout, index]);

  /* REQ_RENDER_PHASES: a big diagram is drawn in stages; a new tab or plan starts again (stale work cancelled) */
  const [phase, setPhase] = useState(LAST_PHASE);
  const runner = useRef<PhaseRunner | null>(null);
  runner.current ??= new PhaseRunner(browserPhaseHost, setPhase);
  const staged = plan.topo.length >= RENDER_PHASES.minNodes;
  useEffect(() => {
    runner.current?.start(`${plan.uid}|${tab ?? ''}`, staged);
  }, [plan.uid, tab, staged]);
  useEffect(() => () => runner.current?.dispose(), []);

  // Exporting the picture (REQ_EXPORT): everything is drawn for a moment, not only what is on screen
  const [exporting, setExporting] = useState<((layers: SVGSVGElement[], lay: DiagramLayout) => void) | null>(null);
  useEffect(() => {
    setDiagramSource(() => new Promise((resolve) => setExporting(() => (layers: SVGSVGElement[], lay: DiagramLayout) => resolve({ layers, width: lay.width, height: lay.height }))));
    return () => setDiagramSource(null);
  }, []);
  useEffect(() => {
    if (!exporting || !underSvg.current || !overSvg.current) return;
    const done = exporting;
    setExporting(null);
    done([underSvg.current, overSvg.current], layoutRef.current);
  }, [exporting]);

  /* The halos (REQ_ROUTES_PERFORMANCE): on a canvas when it can be used, else in the SVG */
  const [fxMode, setFxMode] = useState<FxMode>(() => fxModeOf(browserFxEnvironment));
  const onFxUnavailable = useCallback(() => setFxMode('svg'), []);
  // The picture of the diagram has them in its SVG (a canvas is not part of it)
  const svgFx = fxMode === 'svg' || !!exporting;
  const scene = useMemo(() => (fxMode === 'canvas' ? buildScene(layout, plan, ev) : EMPTY_SCENE), [fxMode, layout, plan, ev]);
  useFxCanvas(fxRef, rootRef, api2, scene, fxMode === 'canvas', onFxUnavailable);

  const visible: Visible = exporting ? null : culled;
  const drawPhase = exporting ? LAST_PHASE : phase;
  const detail = stationDetail(drawPhase);
  // (views): core's category of each step (class «cat-<category>», the same tokens as every view)
  const categoryOf = useMemo(() => {
    const cache = new Map<string, string | null>();
    return (id: string): string | null => {
      if (!cache.has(id)) cache.set(id, classifyNode(plan, ev, id));
      return cache.get(id) ?? null;
    };
  }, [plan, ev]);
  // What a screen reader says of each step, worked out once per plan and evaluation (not on every render)
  const ariaOf = useMemo(() => {
    const cache = new Map<string, string>();
    return (id: string): string => {
      let a = cache.get(id);
      if (a === undefined) {
        const node = plan.nodes[id];
        const ne = ev.nodes[id];
        a = node && ne ? ariaFor(plan, node, ne, ev) : '';
        cache.set(id, a);
      }
      return a;
    };
  }, [plan, ev]);

  /* Transitions between layouts */
  const prev = useRef({ plan, hidden, tab, rem, thumbs, layout: shown });
  const pending = useRef<{ from: DiagramLayout; to: DiagramLayout } | null>(null);
  const stopAnim = useRef<(() => void) | null>(null);

  const viewport = useCallback((): Viewport => {
    const v = api2.get();
    const r = rootRef.current?.getBoundingClientRect();
    const w = r?.width ?? window.innerWidth;
    const h = r?.height ?? window.innerHeight;
    return { x0: -v.x / v.k, y0: -v.y / v.k, x1: (-v.x + w) / v.k, y1: (-v.y + h) / v.k };
  }, [api2]);

  const run = useCallback(
    (from: DiagramLayout, to: DiagramLayout, then: DiagramLayout) => {
      const root = rootRef.current;
      if (!root) {
        setShown(then);
        return;
      }
      stopAnim.current?.();
      stopAnim.current = animateLayout(reg, root, from, to, viewport(), UI_TIMING.laneAnimationMs, () => {
        stopAnim.current = null;
        setShown(then);
      });
    },
    [reg, viewport],
  );

  useEffect(() => {
    // A big plan whose new layout is not ready yet keeps the one it shows
    if (!target) return;
    const p = prev.current;
    prev.current = { plan, hidden, tab, rem, thumbs, layout: target };
    if (p.layout === target) return;
    // A big plan shows its new layout at once: the animation needs extra layouts of the whole plan
    // (and the first layout of a plan prepared in slices just appears)
    const animatable =
      p.plan === plan &&
      p.rem === rem &&
      p.thumbs === thumbs &&
      p.tab === tab &&
      !reducedMotion() &&
      Object.keys(target.nodes).length < DIAGRAM_PERF.animateLayoutMaxNodes &&
      Object.keys(p.layout.nodes).length > 0;
    if (!animatable) {
      stopAnim.current?.();
      setShown(target);
      return;
    }
    const vanished = [...hidden].filter((id) => !p.hidden.has(id));
    const appeared = [...p.hidden].filter((id) => !hidden.has(id));
    if (!vanished.length && !appeared.length) {
      run(shown, target, target);
      return;
    }
    if (vanished.length && !appeared.length) {
      // Archived: shrink to nothing, then leave
      const keep = new Set([...hidden].filter((id) => !vanished.includes(id)));
      const mid = build(keep, Object.fromEntries(vanished.map((id) => [id, { collapse: factors[id]?.collapse ?? 0, vanish: 1 }])));
      run(shown, mid, target);
      return;
    }
    if (appeared.length && !vanished.length) {
      // Back from the archive: drawn at size zero, then grows (after this render)
      const start = build(hidden, Object.fromEntries(appeared.map((id) => [id, { collapse: factors[id]?.collapse ?? 0, vanish: 1 }])));
      pending.current = { from: start, to: target };
      setShown(start);
      return;
    }
    setShown(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  useLayoutEffect(() => {
    const p = pending.current;
    if (!p || shown !== p.from) return;
    pending.current = null;
    run(p.from, p.to, p.to);
  }, [shown, run]);

  useEffect(() => () => stopAnim.current?.(), []);

  /* Size, first view, fit requests, focus requests */
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry) setSize({ w: entry.contentRect.width, h: entry.contentRect.height });
    });
    ro.observe(root);
    return () => ro.disconnect();
  }, []);

  const initialized = useRef(false);
  const prevSize = useRef(size);
  useEffect(() => {
    const p = prevSize.current;
    prevSize.current = size;
    if (!initialized.current || !p.w || !size.w) return;
    const v = api2.get();
    api2.set({ ...v, x: v.x + (size.w - p.w) / 2, y: v.y + (size.h - p.h) / 2 });
  }, [size, api2]);

  // The view is kept for the next time the diagram opens, only once it had a real one (a diagram
  // closed before its first measure would otherwise leave the default view, scale 1 at 0,0)
  useEffect(
    () => () => {
      if (initialized.current) savedView = { plan: plan.uid, view: api2.get() };
    },
    [api2, plan.uid],
  );

  useEffect(() => {
    // The first view waits for the first layout (a big plan is prepared in slices)
    if (initialized.current || !size.w || preparing) return;
    initialized.current = true;
    if (savedView && savedView.plan === plan.uid) {
      api2.set(savedView.view, false);
      savedView = null;
      return;
    }
    const startNode = Object.values(layout.nodes).find((n) => n.shape === 'start');
    // The suggested step or, when the open tab does not show it, the first available step of the tab
    // (a whole plan fitted on screen is too small to read)
    const firstId = [ev.suggested, ...ev.available].find((id): id is string => !!id && !!layout.nodes[id]);
    const targetNode = (firstId ? layout.nodes[firstId] : undefined) ?? startNode;
    const k = Math.min(1, Math.max(DIAGRAM_UI.startCardMinScale, size.w / (layout.metrics.cardW * layout.rem * DIAGRAM_UI.startCardScreens)));
    if (targetNode) api2.centerOn(targetNode.x, targetNode.y, k, false);
    else api2.fit(false);
  }, [size.w, layout, preparing, ev.suggested, ev.available, api2, plan.uid]);

  const lastFit = useRef(fitSeq);
  useEffect(() => {
    if (lastFit.current === fitSeq) return;
    lastFit.current = fitSeq;
    requestAnimationFrame(() => api2.fit(true));
  }, [fitSeq, api2]);

  // Another tab: everything of it in view (unless a step of it was asked for: the focus wins)
  const lastTab = useRef(tab);
  useEffect(() => {
    if (lastTab.current === tab) return;
    lastTab.current = tab;
    requestAnimationFrame(() => {
      if (!follow.current) api2.fit(true);
    });
  }, [tab, api2]);

  const prevRem = useRef(rem);
  useEffect(() => {
    if (prevRem.current === rem) return;
    const v = api2.get();
    const ratio = rem / prevRem.current;
    prevRem.current = rem;
    const r = rootRef.current?.getBoundingClientRect();
    const cx = (r?.width ?? 0) / 2;
    const cy = (r?.height ?? 0) / 2;
    api2.set({ k: v.k, x: cx - (cx - v.x) * ratio, y: cy - (cy - v.y) * ratio });
  }, [rem, api2]);

  /*
   * A step asked for (a list, the search, the calendar, a menu, a new node: REQ_NAVIGATE_ON_CREATE):
   * centred at the right zoom. While its line expands or its tab's layout arrives, the view follows
   * it for a moment; the navigation controller can ask for the keyboard focus too.
   */
  const follow = useRef<{ id: string; zoom: boolean; until: number; x: number; y: number } | null>(null);
  const centre = useCallback(
    (id: string, zoom: boolean, animate: boolean): boolean => {
      const n = layoutRef.current.nodes[id];
      if (!n) return false;
      const k = Math.max(api2.get().k, zoom ? ZOOM.focusClose : ZOOM.focus);
      api2.centerOn(n.x, n.y, k, animate);
      setFocusedId(id);
      if (takeFocusRequest(id)) requestAnimationFrame(() => rootRef.current?.querySelector<SVGGElement>(`[data-node="${CSS.escape(id)}"]`)?.focus({ preventScroll: true }));
      return true;
    },
    [api2],
  );
  const focusAtMount = useRef(focus?.seq);
  useEffect(() => {
    if (!focus?.id) return;
    // A step asked for while a big plan is still drawn in stages: everything is drawn now
    if (focus.seq !== focusAtMount.current) runner.current?.finish();
    const found = centre(focus.id, focus.zoom, true);
    const n = layoutRef.current.nodes[focus.id];
    follow.current = { id: focus.id, zoom: focus.zoom, until: performance.now() + NAVIGATION.followMs, x: n?.x ?? NaN, y: n?.y ?? NaN };
    if (!found) return;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.seq]);
  useEffect(() => {
    const f = follow.current;
    if (!f) return;
    if (performance.now() > f.until) {
      follow.current = null;
      return;
    }
    const n = layout.nodes[f.id];
    if (!n || (n.x === f.x && n.y === f.y)) return;
    follow.current = { ...f, x: n.x, y: n.y };
    centre(f.id, f.zoom, true);
  }, [layout, centre]);

  /* Hover: the whole title (and description) of a line or a step, once the mouse rests on it */
  const tipWait = useRef<{ key: string; x: number; y: number; timer: number } | null>(null);
  const stopTipWait = useCallback(() => {
    if (tipWait.current) clearTimeout(tipWait.current.timer);
    tipWait.current = null;
  }, []);
  useEffect(() => stopTipWait, [stopTipWait]);
  const hideTip = useCallback(() => {
    stopTipWait();
    if (tipShown.current) setTip(null);
  }, [stopTipWait]);
  const tipFor = (t: Element, x: number, y: number): TipContent | null => {
    const laneEl = t.closest('[data-lane-tip]');
    if (laneEl) {
      const lane = plan.lanes.find((l) => l.id === laneEl.getAttribute('data-lane-tip'));
      return lane ? { key: `l${lane.id}`, x, y, title: lane.name, text: lane.description ? markdownPlain(lane.description) : null, meta: m.priority.names[lane.priority] } : null;
    }
    const nodeEl = t.closest('[data-node]');
    if (!nodeEl) return null;
    const node = plan.nodes[nodeEl.getAttribute('data-node') ?? ''];
    if (!node || node.kind === 'start') return null;
    return { key: `n${node.id}`, x, y, title: node.title, text: node.description ? markdownPlain(node.description) : null, meta: plan.lanes.find((l) => l.id === node.lane)?.name ?? null };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || rootRef.current?.classList.contains('is-panning') || menu) {
      if (tip || tipWait.current) hideTip();
      return;
    }
    const next = tipFor(e.target as Element, e.clientX, e.clientY);
    if (!next) {
      if (tip || tipWait.current) hideTip();
      return;
    }
    // Already shown for this thing: it stays where it is
    if (tip && tip.key === next.key) return;
    // Waiting for this thing and the mouse is (almost) still: keep waiting
    const w = tipWait.current;
    if (w && w.key === next.key && Math.hypot(e.clientX - w.x, e.clientY - w.y) <= HOVER_TIP.stillPx) return;
    // Another thing, or the mouse moved: the wait starts again
    stopTipWait();
    if (tip) setTip(null);
    const timer = window.setTimeout(() => {
      tipWait.current = null;
      setTip(next);
    }, HOVER_TIP.delayMs);
    tipWait.current = { key: next.key, x: e.clientX, y: e.clientY, timer };
  };

  const goSuggested = useCallback(() => {
    const id = ev.suggested ?? ev.available[0];
    if (id) openNode(id, { sheet: false, zoom: true });
  }, [ev.suggested, ev.available]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const groupToggle = (e.target as Element).closest?.('[data-group-toggle]');
    if (groupToggle && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      setGroupCollapsed(plan, groupToggle.getAttribute('data-group-toggle') ?? '', groupToggle.getAttribute('aria-expanded') === 'true');
      return;
    }
    const lane = (e.target as Element).closest?.('[data-lane-toggle],[data-lane-menu]');
    if (lane && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      const uid = lane.getAttribute('data-lane-toggle');
      if (uid) void toggleCollapse(uid);
      else {
        const r = lane.getBoundingClientRect();
        setMenu({ kind: 'lane', uid: lane.getAttribute('data-lane-menu') ?? '', x: r.left, y: r.bottom, after: null, returnFocus: lane as HTMLElement });
      }
      return;
    }
    // Shortcuts of the app (Ctrl/⌘/Alt combinations) are the registry's, not the diagram's
    if (e.ctrlKey || e.metaKey) return;
    const step = DIAGRAM_KEYS.panStep;
    const pan: Record<string, [number, number]> = { w: [0, step], a: [step, 0], s: [0, -step], d: [-step, 0] };
    const dirs: Record<string, Dir> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
    const dir = dirs[e.key];
    if (dir && e.shiftKey) {
      e.preventDefault();
      const d: Record<Dir, [number, number]> = { up: [0, step], down: [0, -step], left: [step, 0], right: [-step, 0] };
      api2.panBy(d[dir][0], d[dir][1]);
      return;
    }
    const k = e.key.toLowerCase();
    const p = pan[k];
    if (p && !e.altKey) {
      e.preventDefault();
      api2.panBy(p[0], p[1]);
      return;
    }
    const cur = focusedId ?? ev.suggested;
    if (dir && cur) {
      e.preventDefault();
      const next = nearest(layout, cur, dir);
      if (next) {
        setFocusedId(next);
        const n = layout.nodes[next];
        if (n) api2.ensureVisible(n.x, n.y, n.w, n.h);
        requestAnimationFrame(() => rootRef.current?.querySelector<SVGGElement>(`[data-node="${CSS.escape(next)}"]`)?.focus({ preventScroll: true }));
      }
      return;
    }
    if (e.key === 'Enter' && cur) {
      e.preventDefault();
      openNode(cur, { sheet: true });
    } else if (e.key === ' ' && cur) {
      e.preventDefault();
      if (plan.nodes[cur]?.checkable && !getState().share) void toggleWithUndo(cur);
      else openNode(cur, { sheet: true });
    } else if (e.key === '+' || e.key === '=') api2.zoomBy(ZOOM.stepIn);
    else if (e.key === '-' || e.key === '_') api2.zoomBy(ZOOM.stepOut);
    else if (e.key === '0') api2.fit();
    else if (e.key === 'Home' || k === 'n') goSuggested();
    else if (k === 'c' && cur) {
      const l = plan.lanes.find((x) => x.id === plan.nodes[cur]?.lane);
      if (l && !l.synthetic) void toggleCollapse(l.uid);
    }
  };

  const onRef = useCallback(
    (id: string, g: SVGGElement | null, body: SVGPathElement | null) => {
      if (g) {
        reg.stations.set(id, g);
        if (body) reg.bodies.set(id, body);
      } else {
        reg.stations.delete(id);
        reg.bodies.delete(id);
      }
    },
    [reg],
  );

  /* REQ_ORDER_ARROWS: moving a line among the ones shown (the manual order of this device) */
  const shownLanes = useMemo(() => orderUids.filter((u) => !hidden.has(plan.lanes.find((l) => l.uid === u)?.id ?? '')), [orderUids, hidden, plan.lanes]);
  const movesOf = (uid: string): LaneMoves => {
    const can = canMoveLane(shownLanes, uid);
    return {
      ...can,
      move: (dir) => {
        const next = moveLane(orderUids, shownLanes, uid, dir);
        if (!next) return;
        changeLaneOrder({ criterion: 'manual', manual: next });
        const name = plan.lanes.find((l) => l.uid === uid)?.name ?? '';
        const pos = next.filter((u) => shownLanes.includes(u)).indexOf(uid) + 1;
        announce(m.areas.diagram.lane.moved({ line: name, position: pos, total: shownLanes.length }));
      },
    };
  };
  const chooseOrder = (criterion: LaneOrder) => changeLaneOrder({ criterion, manual: criterion === 'manual' ? orderUids : laneOrder.manual });

  const ins = insets();
  const now = ev.now;
  const closeMenu = () => setMenu(null);

  return (
    <div className="diagram-wrap">
      <div
        ref={rootRef}
        className={`diagram ${tab ? 'in-tab' : ''} fx-${fxMode}${highlight ? ' has-highlight' : ''}`}
        role="group"
        aria-roledescription={m.diagram.label}
        aria-label={`${m.diagram.label}. ${m.diagram.keysHelp} ${m.areas.diagram.keysExtra}`}
        onKeyDown={onKeyDown}
        onPointerMove={onPointerMove}
        onPointerLeave={hideTip}
        onPointerDown={hideTip}
        tabIndex={-1}
      >
        <div ref={underStage} className="diagram-stage" aria-hidden="true">
          <svg ref={underSvg} className="diagram-layer">
            <defs>
              <marker id="arrow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse">
                <path d="M0,0 L10,5 L0,10 Z" className="arrow-head" />
              </marker>
              <pattern id="hatch" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <rect width="10" height="10" className="hatch-bg" />
                <line x1="0" y1="0" x2="0" y2="10" className="hatch-line" />
              </pattern>
            </defs>
            <g ref={underCam} className="diagram-content">
              <Lanes layout={layout} lanes={ev.lanes} reg={reg} />
              {drawPhase >= phaseIndex('groups') && groupBoxes.length > 0 && <GroupFrames boxes={groupBoxes} collapsed={collapsedGroups} layout={layout} />}
              {drawsEdges(drawPhase) && <Tracks layout={layout} ev={ev} visible={visible} reg={reg} highlight={highlight?.edges ?? null} />}
              {drawPhase >= phaseIndex('groups') && groupBoxes.length > 0 && <GroupCovers boxes={groupBoxes} collapsed={collapsedGroups} layout={layout} />}
            </g>
          </svg>
        </div>
        {fxMode === 'canvas' && (
          <div ref={fxStage} className="diagram-stage" aria-hidden="true">
            <canvas ref={fxRef} className="diagram-fx" />
          </div>
        )}
        <div ref={overStage} className="diagram-stage diagram-stage-over">
          <svg ref={overSvg} className="diagram-layer">
            <g ref={overCam} className="diagram-content">
              {drawsEdges(drawPhase) && <Stubs layout={layout} plan={plan} outside={outside} tabs={tabs} lineTabs={lineTabs} hiddenLine={hiddenLine} />}
              {drawsEdges(drawPhase) && <EdgeLabels layout={layout} statuses={ev.edges} visible={visible} />}
              <LaneHeads layout={layout} plan={plan} ev={ev} reg={reg} busy={busy} readOnly={readOnly} />
              {drawPhase >= phaseIndex('groups') && groupBoxes.length > 0 && <GroupLabels boxes={groupBoxes} collapsed={collapsedGroups} evals={groupEvals} layout={layout} />}
              {detail && (
                <g>
                  {plan.topo.map((id) => {
                    const geo = layout.nodes[id];
                    const node = plan.nodes[id];
                    const ne = ev.nodes[id];
                    if (!geo || !node || !ne || (visible && !visible.has(id)) || inCollapsed.has(id)) return null;
                    return (
                      <Station
                        key={node.uid}
                        plan={plan}
                        geo={geo}
                        node={node}
                        ne={ne}
                        layout={layout}
                        focused={focusedId === id}
                        selected={selected === id}
                        suggested={ev.suggested === id}
                        goal={goals.has(id)}
                        busy={!!busy[node.uid]}
                        aria={ariaOf(id)}
                        laneCode={laneCode.get(node.lane) ?? ''}
                        now={now}
                        files={fileCount[id] ?? 0}
                        thumbUrl={thumbUrls[id] ?? null}
                        svgHalo={svgFx}
                        onRef={onRef}
                        detail={detail}
                        multi={multi.has(id)}
                        canCheck={!readOnly && node.checkable}
                        hl={highlight ? (highlightOf === id ? 'self' : highlight.nodes.has(id) ? 'near' : 'dim') : null}
                        category={categoryOf(id)}
                      />
                    );
                  })}
                </g>
              )}
            </g>
          </svg>
        </div>
        {!compact && (
          <svg className="diagram-screen" aria-hidden="true">
            <StepRuler api={api2} layout={layout} insetLeft={ins.left} />
          </svg>
        )}
      </div>
      <MapControls
        api={api2}
        onSuggested={goSuggested}
        compact={compact}
        bottom={ins.bottom}
        order={laneOrder.criterion}
        onOrder={(el) => setMenu({ kind: 'order', x: 0, y: 0, anchor: el, returnFocus: el })}
        onMore={(el) => {
          const r = el.getBoundingClientRect();
          setMenu({ kind: 'background', x: r.left, y: r.top, lane: null, after: null, returnFocus: el });
        }}
      />
      <SelectionBar plan={plan} compact={compact} />
      {(preparing || updating) && (
        <div className={`diagram-layout-status glass-strong ${preparing ? 'is-preparing' : 'is-updating'}${highlight && highlightOf ? ' below-chip' : ''}`} role="status">
          <Busy />
          <span>{preparing ? m.areas.diagram.layout.preparing : m.areas.diagram.layout.updating}</span>
        </div>
      )}
      {highlight && highlightOf && (
        <div className="highlight-chip glass-strong" role="status">
          <Icon name="highlight" />
          <span>{m.areas.diagram.node.highlighting({ title: plan.nodes[highlightOf]?.title ?? '' })}</span>
          <button type="button" className="btn btn-text btn-sm" onClick={() => setHighlight(null)}>
            {m.areas.diagram.node.unhighlight}
          </button>
        </div>
      )}
      {menu?.kind === 'lane' && (
        <LaneMenu
          uid={menu.uid}
          x={menu.x}
          y={menu.y}
          onClose={closeMenu}
          returnFocus={menu.returnFocus}
          moves={movesOf(menu.uid)}
          onCreate={readOnly ? undefined : () => setQuick({ mode: 'create', lane: plan.lanes.find((l) => l.uid === menu.uid)?.id ?? null, after: menu.after })}
        />
      )}
      {menu?.kind === 'node' && <NodeMenu plan={plan} ev={ev} uid={menu.uid} x={menu.x} y={menu.y} readOnly={readOnly} returnFocus={menu.returnFocus} onClose={closeMenu} />}
      {menu?.kind === 'edge' && <EdgeMenu plan={plan} edge={menu.edge} x={menu.x} y={menu.y} readOnly={readOnly} onInsert={(e) => setQuick(quickCreateFor(e))} returnFocus={menu.returnFocus} onClose={closeMenu} />}
      {menu?.kind === 'background' && (
        <BackgroundMenu
          plan={plan}
          x={menu.x}
          y={menu.y}
          lane={menu.lane}
          readOnly={readOnly}
          onCreate={() => setQuick({ mode: 'create', lane: menu.lane, after: menu.after })}
          onFit={() => api2.fit()}
          onOrder={() => setMenu({ kind: 'order', x: menu.x, y: menu.y, returnFocus: menu.returnFocus })}
          returnFocus={menu.returnFocus}
          onClose={closeMenu}
        />
      )}
      {menu?.kind === 'order' && (
        <OrderMenu anchor={menu.anchor ?? { x: menu.x, y: menu.y }} current={laneOrder.criterion} onChoose={chooseOrder} onRestore={() => changeLaneOrder(DEFAULT_LANE_ORDER)} returnFocus={menu.returnFocus} onClose={closeMenu} />
      )}
      {quick && <QuickCreate target={quick} onClose={() => setQuick(null)} />}
      {tip && <HoverTip tip={tip} />}
    </div>
  );
}

function MapControls({
  api,
  onSuggested,
  compact,
  bottom,
  order,
  onOrder,
  onMore,
}: {
  api: PanZoomApi;
  onSuggested: () => void;
  compact: boolean;
  bottom: number;
  order: LaneOrder;
  onOrder: (el: HTMLElement) => void;
  onMore: (el: HTMLElement) => void;
}) {
  const { m } = useI18n();
  const [saving, setSaving] = useState(false);
  const back = useNavigationBack();
  const exportPng = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await exportDiagramPng();
    } finally {
      setSaving(false);
    }
  };
  const o = m.areas.diagram.order;
  return (
    <div role="toolbar" aria-label={m.diagram.label} className={`map-controls glass-strong ${compact ? 'map-controls-compact' : ''}`} style={{ bottom: `calc(${bottom}px + 0.75rem + env(safe-area-inset-bottom))` }}>
      {back.depth > 0 && <IconButton icon="arrowBack" label={back.label ? m.areas.diagram.navigate.backTo({ place: back.label }) : m.areas.diagram.navigate.back} onClick={() => navigateBack()} />}
      <IconButton icon="myLocation" label={`${m.panels.suggested} (N)`} onClick={onSuggested} />
      {!compact && <IconButton icon="zoomIn" label={`${m.topbar.zoomIn} (+)`} onClick={() => api.zoomBy(ZOOM.stepIn)} />}
      {!compact && <IconButton icon="zoomOut" label={`${m.topbar.zoomOut} (−)`} onClick={() => api.zoomBy(ZOOM.stepOut)} />}
      <IconButton icon="fitScreen" label={`${m.topbar.fit} (0)`} onClick={() => api.fit()} />
      <IconButton icon="sort" label={o.button({ criterion: o.criteria[order] })} className={order !== 'plan' ? 'is-active' : ''} aria-haspopup="menu" onClick={(e) => onOrder(e.currentTarget)} />
      <IconButton icon={saving ? 'hourglass' : 'image'} label={m.exportPng.button} onClick={() => void exportPng()} disabled={saving} />
      <IconButton icon="moreVert" label={m.areas.diagram.background.more} aria-haspopup="menu" onClick={(e) => onMore(e.currentTarget)} />
    </div>
  );
}
