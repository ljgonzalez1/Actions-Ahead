import { priorityLabel } from '../../i18n/v8.ts';
import { Menu } from '../ui/Menu.tsx';
import { advanceHead } from '../../app/sync.ts';
import { ATTACHMENT_KIND_ORDER, DIAGRAM_KEYS, DIAGRAM_PERF, DIAGRAM_TEXT as TX, DIAGRAM_UI, HOVER_TIP, LANE_BOX, LANE_HEAD as LH, MARKS, STEP_RULER, THUMBNAIL, UI_TIMING, ZOOM } from '@plan/config';
import { navigationMessages, v8Messages } from '@plan/i18n';
import { editableConnection } from '@plan/core/edit';
import { groupFrames, hiddenContainerUids, groupAggregates, doneUidsFromEvaluation, layoutDiagram, START_LANE, type CompiledPlan, type DiagramLayout, type EdgeStatus, type Evaluation, type LaneEval, type LaneFactor, type TabInfo, type ThumbSize } from '@plan/core';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_DIAGRAM_PREFERENCES, DIAGRAM_ORDERS, foldedDescendants, sortDiagramColumns } from '../../app/diagramPreferences.ts';
import { openTab } from '../../app/account.ts';
import { api } from '../../app/api.ts';
import { toggleCollapse } from '../../app/edits.ts';
import { toggleGroupClosed, useClosedGroups } from '../../app/groups.ts';
import { mergeRecords, useOutsideTab } from '../../app/plan.ts';
import { TEXT_SIZE_EVENT, textRemPx } from '../../app/prefs.ts';
import { exportDiagramPng, setDiagramSource } from '../../app/exporter.ts';
import { runIntent, toggle } from '../../app/progress.ts';
import { getState, update, useStore } from '../../app/store.ts';
import { clearSelection, errorText, openDialog, openEditor, openNode, showSnack, toggleSection } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { cssVars, laneVar } from '../../lib/colors.ts';
import { ariaFor } from '../../lib/describe.ts';
import type { IconName } from '../../lib/icons.ts';
import { createMeasurer, fitText, measureUi } from '../../lib/measure.ts';
import { reducedMotion } from '../../lib/platform.ts';
import { Icon, SvgIcon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { animateLayout, newRegistry, type Registry, type Viewport } from './animate.ts';
import { cullRect, visibleIn, type Visible } from './cull.ts';
import { browserFxEnvironment, buildScene, EMPTY_SCENE, fxModeOf, type FxMode } from './fx.ts';
import { LaneMenu } from './LaneMenu.tsx';
import { GroupOutlines, GroupControls } from './GroupFrames.tsx';
import { markdownPlain } from '../../lib/markdown.ts';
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
const NO_VISIBLE_NODES = new Set<string>();

/* ───────────── The user's text size and the fonts ───────────── */

/** The diagram is measured from the text rem (rem × --tx): it follows the text size, not the interface size */
function useRem(): number {
  const read = textRemPx;
  const [rem, setRem] = useState(read);
  useEffect(() => {
    const check = () => setRem(read());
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

/** `flows`: the SVG draws the moving marks of the routes (false: the canvas of effects does, see fx.ts) */
const Tracks = memo(function Tracks({ layout, ev, visible, reg }: { layout: DiagramLayout; ev: Evaluation; visible: Visible; reg: Registry }) {
  const statuses = ev.edges;
  const sorted = useMemo(
    () =>
      layout.edges
        .filter((edge) => !visible || visible.has(`e${edge.index}`))
        .map((e, i) => ({ e, i }))
        .sort((a, b) => STATUS_ORDER[statuses[a.e.index] ?? 'pending'] - STATUS_ORDER[statuses[b.e.index] ?? 'pending'] || a.i - b.i)
        .map((x) => x.e),
    [layout, statuses, visible],
  );
  return (
    <g aria-hidden="true">
      {sorted.map((e) => {
        const s = statuses[e.index] ?? 'pending';
        const mark = ev.edgeMarks[e.index];
        return (
          <g
            key={`${e.index}-${e.back ? 'b' : 'f'}`}
            ref={(g) => {
              if (g) reg.tracks.set(e.index, [...g.querySelectorAll('path')]);
              else reg.tracks.delete(e.index);
            }}
            className={`track k-${e.kind} s-${s}${e.back ? ' back' : ''}${mark ? ` m-${mark}` : ''}`}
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
 * of another tab carry the name of that tab, well visible; a tap opens it at the step (APP_CONEXIONES).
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

const PRIORITY_MARK: Record<string, string> = { high: '▲', secondary: '▽', optional: '○' };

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

export function Diagram({ plan, ev, insets, compact }: Props) {
  const { m, locale } = useI18n();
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
  const doc = useStore((s) => s.data?.document);
  const closedGroups = useClosedGroups(plan.uid);
  const closedContainers = useMemo(() => doc ? hiddenContainerUids(doc, closedGroups) : new Set<string>(), [doc, closedGroups]);
  const groupHiddenSteps = useMemo(() => {
    const hidden = new Set<string>();
    if (!doc || !closedContainers.size) return hidden;
    for (const line of doc.lines) for (const step of line.steps) if (step.group && closedContainers.has(step.group)) {
      const id = plan.uidToId[step.uid];
      if (id) hidden.add(id);
    }
    return hidden;
  }, [doc, plan, closedContainers]);
  const lines = useStore((s) => s.lines);
  const selected = useStore((s) => s.selected);
  const multiSelection = useStore((s) => s.multiSelection);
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
  // The hidden line of a shared link is never drawn (only its tracks, as from another tab)
  const outside = useMemo(() => {
    if (!hiddenLine) return outsideTab;
    const out = new Set(outsideTab ?? []);
    out.add(hiddenLine);
    return out;
  }, [outsideTab, hiddenLine]);
  const [focusedId, setFocusedId] = useState<string | null>(ev.suggested);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [menu, setMenu] = useState<{ uid: string; x: number; y: number } | null>(null);
  const [context, setContext] = useState<{ x: number; y: number; id: string | null; laneUid: string | null } | null>(null);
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

  const preferences = useStore((state) => state.device.diagram ?? DEFAULT_DIAGRAM_PREFERENCES);
  const foldedNodes = useMemo(() => foldedDescendants(plan, preferences.foldedGroups), [plan, preferences.foldedGroups]);
  const columns = useMemo(() => sortDiagramColumns(plan, preferences, fmt.tag), [plan, preferences, fmt.tag]);
  const diagramPlan = useMemo(() => columns === plan.columns ? plan : { ...plan, columns }, [plan, columns]);
  const factors = useMemo(() => factorsOf(plan, lines), [plan, lines]);
  const hiddenRaw = useMemo(() => hiddenOf(plan, outside), [plan, outside]);
  const hiddenRef = useRef(hiddenRaw);
  const hidden = sameSet(hiddenRef.current, hiddenRaw) ? hiddenRef.current : (hiddenRef.current = hiddenRaw);
  const build = useCallback(
    (h: ReadonlySet<string>, extra: Record<string, LaneFactor> = {}) => layoutDiagram(diagramPlan, { rem, measure, hiddenNodes: foldedNodes, lanes: { ...factors, ...extra }, hidden: h, thumbs, thumbMax: NODE_THUMB, startLabel: m.diagram.start }),
    [diagramPlan, foldedNodes, rem, measure, factors, thumbs, m],
  );
  const target = useMemo(() => build(hidden), [build, hidden]);
  const [shown, setShown] = useState<DiagramLayout>(target);
  const layout = shown;
  const allFrames = useMemo(() => doc ? groupFrames(doc, plan, layout) : [], [doc, plan, layout]);
  const frames = useMemo(() => allFrames.filter((g) => !g.parent || !closedContainers.has(g.parent)), [allFrames, closedContainers]);
  const aggregates = useMemo(() => doc ? groupAggregates(doc, doneUidsFromEvaluation(doc, ev)) : new Map(), [doc, ev]);
  const goals = useMemo(() => new Set(plan.lanes.map((l) => l.objective).filter((x): x is string => !!x)), [plan]);
  const laneCode = useMemo(() => new Map(plan.lanes.map((l) => [l.id, l.synthetic ? '' : l.id.slice(0, LH.codeMax)])), [plan]);

  /* Pan and zoom */
  const onTap = useCallback((target: Element | null, e: PointerEvent) => {
    const group = target?.closest('[data-group-toggle]');
    if (group) { toggleGroupClosed(plan.uid, group.getAttribute('data-group-toggle') ?? ''); return; }
    const t = target?.closest('[data-lane-toggle]');
    if (t) {
      void toggleCollapse(t.getAttribute('data-lane-toggle') ?? '');
      return;
    }
    const mm = target?.closest('[data-lane-menu]');
    if (mm) {
      setMenu({ uid: mm.getAttribute('data-lane-menu') ?? '', x: e.clientX, y: e.clientY });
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
    if (id && !compact && !getState().share && e.ctrlKey) {
      update((s) => ({
        sheetOpen: false,
        multiSelection: s.multiSelection.includes(id) ? s.multiSelection.filter((key) => key !== id) : [...s.multiSelection, id],
      }));
      return;
    }
    if (id && !getState().share && target?.closest('[data-check-node]')) {
      void runIntent({ type: 'check', nodeId: id });
      return;
    }
    if (id) {
      update({ multiSelection: [] });
      setFocusedId(id);
      openNode(id, { sheet: true });
    } else clearSelection();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compact, plan.uid]);

  const layers = useMemo(
    () => ({
      root: rootRef,
      stages: [{ stage: underStage, camera: underCam }, { stage: fxStage }, { stage: overStage, camera: overCam }],
    }),
    [],
  );
  const api2 = usePanZoom(layers, { width: layout.width, height: layout.height, insets, onTap });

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

  /*
   * Culling: only what is on the screen (plus a margin) is drawn in big plans. Worked out from the
   * view the layers are drawn at (between two commits the stages only move what is drawn), and
   * rendered only when what is drawn changes (a view that holds the whole plan draws it all: null).
   */
  const big = Object.keys(layout.nodes).length >= DIAGRAM_PERF.cullMinNodes;
  const [culled, setCulled] = useState<{ layout: DiagramLayout; visible: Visible }>();
  const culledRef = useRef(culled);
  useEffect(() => {
    if (!big) return;
    const compute = (v: View) => {
      const r = rootRef.current?.getBoundingClientRect();
      if (!r?.width || !r.height) return;
      const visible = visibleIn(layout, cullRect(v, r.width, r.height));
      const previous = culledRef.current;
      if (previous?.layout === layout && (previous.visible === visible || (previous.visible && visible && sameSet(previous.visible, visible)))) return;
      culledRef.current = { layout, visible };
      setCulled(culledRef.current);
    };
    compute(api2.committed());
    return api2.subscribeCommit(compute);
  }, [big, api2, layout]);
  const staged = useDiagramStage(`${plan.uid}|${tab ?? ''}|${hiddenLine ?? ''}`, big);

  // Exporting the picture (APP_EXPORTAR): everything is drawn for a moment, not only what is on screen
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

  /* The effects that move (APP_RUTAS_RENDIMIENTO): on a canvas when it can be used, else in the SVG */
  const [fxMode, setFxMode] = useState<FxMode>(() => fxModeOf(browserFxEnvironment));
  const onFxUnavailable = useCallback(() => setFxMode('svg'), []);
  // The picture of the diagram has them in its SVG (a canvas is not part of it)
  const svgFx = fxMode === 'svg' || !!exporting;
  const scene = useMemo(() => (fxMode === 'canvas' ? buildScene(layout, plan, ev, false) : EMPTY_SCENE), [fxMode, layout, plan, ev]);
  useFxCanvas(fxRef, rootRef, api2, scene, fxMode === 'canvas' && closedGroups.size === 0, onFxUnavailable);

  const stage = exporting ? DIAGRAM_STAGES.length - 1 : staged;
  const visible: Visible = useMemo(() => {
    if (!groupHiddenSteps.size) return exporting || !big ? null : culled?.layout === layout ? culled.visible : NO_VISIBLE_NODES;
  const renderedIds = useMemo(() => visible
    ? [...visible].filter((id) => layout.nodes[id]).sort((a, b) => (plan.nodes[a]?.topo ?? 0) - (plan.nodes[b]?.topo ?? 0))
    : plan.topo, [layout, visible, plan]);
    const keep = new Set(culled ?? [...Object.keys(layout.nodes), ...layout.edges.map((edge) => `e${edge.index}`)]);
    for (const id of groupHiddenSteps) keep.delete(id);
    for (const edge of plan.edges) if (groupHiddenSteps.has(edge.from) || groupHiddenSteps.has(edge.to)) keep.delete(`e${edge.index}`);
    return keep;
  }, [exporting, culled, layout, plan.edges, groupHiddenSteps]);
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
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  /* Transitions between layouts */
  const prev = useRef({ plan, hidden, tab, rem, thumbs, layout: target });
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
    const p = prev.current;
    prev.current = { plan, hidden, tab, rem, thumbs, layout: target };
    if (p.layout === target) return;
    const animatable = p.plan === plan && p.rem === rem && p.thumbs === thumbs && p.tab === tab && !reducedMotion();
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
    if (initialized.current || !size.w) return;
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
  }, [size.w, layout, ev.suggested, ev.available, api2, plan.uid]);

  const lastFit = useRef(fitSeq);
  useEffect(() => {
    if (lastFit.current === fitSeq) return;
    lastFit.current = fitSeq;
    requestAnimationFrame(() => api2.fit(true));
  }, [fitSeq, api2]);

  // Another tab: everything of it in view
  const lastTab = useRef(tab);
  useEffect(() => {
    if (lastTab.current === tab) return;
    lastTab.current = tab;
    requestAnimationFrame(() => api2.fit(true));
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

  const appliedFocus = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!focus?.id || layout !== target || appliedFocus.current === focus.seq) return;
    const n = layout.nodes[focus.id];
    if (!n) return;
    appliedFocus.current = focus.seq;
    const k = Math.max(api2.get().k, focus.zoom ? ZOOM.focusClose : ZOOM.focus);
    api2.centerOn(n.x, n.y, k, true);
    setFocusedId(focus.id);
  }, [focus, layout, target, api2]);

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
      return lane ? { key: `l${lane.id}`, x, y, title: lane.name, text: lane.description ? markdownPlain(lane.description) : null, meta: priorityLabel(m, locale, lane.priority) } : null;
    }
    const nodeEl = t.closest('[data-node]');
    if (!nodeEl) return null;
    const node = plan.nodes[nodeEl.getAttribute('data-node') ?? ''];
    if (!node || node.kind === 'start') return null;
    return { key: `n${node.id}`, x, y, title: node.title, text: node.description ? markdownPlain(node.description) : null, meta: plan.lanes.find((l) => l.id === node.lane)?.name ?? null };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || rootRef.current?.classList.contains('is-panning')) {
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
    if (e.defaultPrevented) return;
    if (e.key === 'Escape' && !compact && multiSelection.length) {
      e.preventDefault();
      clearSelection();
      return;
    }
    const lane = (e.target as Element).closest?.('[data-lane-toggle],[data-lane-menu]');
    if (lane && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      const uid = lane.getAttribute('data-lane-toggle');
      if (uid) void toggleCollapse(uid);
      else {
        const r = lane.getBoundingClientRect();
        setMenu({ uid: lane.getAttribute('data-lane-menu') ?? '', x: r.left, y: r.bottom });
      }
      return;
    }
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
    if (p && !e.ctrlKey && !e.metaKey && !e.altKey) {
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
      if (plan.nodes[cur]?.checkable && !getState().share) void toggle(cur);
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

  const ins = insets();
  const now = ev.now;
  const hold = useRef<{ pointer: number; x: number; y: number; timer: number } | null>(null);
  const held = useRef(false);
  const cancelHold = () => {
    if (hold.current) window.clearTimeout(hold.current.timer);
    hold.current = null;
  };
  useEffect(() => cancelHold, []);
  const openContext = (target: Element, x: number, y: number) => {
    if (readOnly) return;
    const id = target.closest('[data-node]')?.getAttribute('data-node') ?? null;
    const edge = target.closest('[data-edge-menu]')?.getAttribute('data-edge-menu');
    const lane = target.closest<HTMLElement>('[data-lane-menu],[data-lane-toggle],[data-lane-space]')?.dataset;
    const uid = lane?.laneMenu ?? lane?.laneToggle ?? lane?.laneSpace;
    if (!id && edge === undefined && uid) setMenu({ uid, x, y });
    else setContext({ x, y, id, ...(edge != null && !id ? { edge: Number(edge) } : {}) });
  };

  return (
    <div className="diagram-wrap">
      <div
        ref={rootRef}
        className={`diagram ${tab ? 'in-tab' : ''} fx-${fxMode}`}
        role="group"
        aria-roledescription={m.diagram.label}
        data-diagram-stage={DIAGRAM_STAGES[stage]}
        aria-label={`${m.diagram.label}. ${m.diagram.keysHelp}`}
        onKeyDown={onKeyDown}
        onContextMenu={(event) => {
          if (getState().share || !(event.target instanceof Element)) return;
          event.preventDefault();
          const element = event.target.closest('[data-node]');
          const lane = event.target.closest('[data-lane-menu],[data-lane-toggle]');
          const laneUid = lane?.getAttribute('data-lane-menu') ?? lane?.getAttribute('data-lane-toggle') ?? null;
          if (laneUid) setMenu({ uid: laneUid, x: event.clientX, y: event.clientY });
          else setContext({ x: event.clientX, y: event.clientY, id: element?.getAttribute('data-node') ?? null, laneUid: null });
        }}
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
              {stage >= 1 && <GroupOutlines frames={frames} closed={closedGroups} />
              <Tracks layout={layout} ev={ev} visible={visible} reg={reg} />}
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
              {!readOnly && <g aria-hidden="true">
                {layout.lanes.map((lane) => {
                  const uid = plan.lanes.find((line) => line.id === lane.id && !line.synthetic)?.uid;
                  return uid ? <rect key={uid} data-lane-space={uid} x={lane.x} y={lane.y} width={lane.w} height={lane.h} fill="transparent" /> : null;
                })}
                {stage >= 1 && layout.edges.map((edge) => (!visible || visible.has(`e${edge.index}`)) && editableConnection(plan, plan.edges[edge.index]) ?
                  <path key={edge.index} data-edge-menu={edge.index} className="track-hit" d={edge.d} /> : null)}
              </g>}
              {stage >= 1 && <Stubs layout={layout} plan={plan} outside={outside} tabs={tabs} lineTabs={lineTabs} hiddenLine={hiddenLine} />}
              {stage >= 2 && <EdgeLabels layout={layout} statuses={ev.edges} visible={visible} />}
              <LaneHeads layout={layout} plan={plan} ev={ev} reg={reg} busy={busy} readOnly={readOnly} />
              <GroupControls frames={frames} planUid={plan.uid} closed={closedGroups} aggregates={aggregates} rem={layout.rem} />
              <g>
                {renderedIds.map((id) => {
                  const geo = layout.nodes[id];
                  const node = plan.nodes[id];
                  const ne = ev.nodes[id];
                  if (!geo || !node || !ne || (visible && !visible.has(id))) return null;
                  return (
                    <Station
                      key={node.uid}
                      plan={plan}
                      geo={geo}
                      node={node}
                      ne={ne}
                      layout={layout}
                      stage={stage}
                      focused={focusedId === id}
                      selected={selected === id || multiSelection.includes(id)}
                      directCheck={!hiddenLine && !getState().share && node.checkable && ne.status === 'available' && !busy[node.uid]}
                      suggested={ev.suggested === id}
                      goal={goals.has(id)}
                      busy={!!busy[node.uid]}
                      aria={ariaOf(id)}
                      laneCode={laneCode.get(node.lane) ?? ''}
                      now={now}
                      files={fileCount[id] ?? 0}
                      thumbUrl={stage >= 4 ? thumbUrls[id] ?? null : null}
                      svgHalo={svgFx}
                      onRef={onRef}
                    />
                  );
                })}
              </g>
            </g>
          </svg>
        </div>
        {!compact && (
          <svg className="diagram-screen" aria-hidden="true">
            <StepRuler api={api2} layout={layout} insetLeft={ins.left} />
          </svg>
        )}
      </div>
      {!compact && multiSelection.length > 0 && <button type="button" className="btn btn-filled selection-complete" onClick={async () => {
        try {
          const state = getState();
          const steps = multiSelection.map((id) => plan.nodes[id]).filter((node): node is NonNullable<typeof node> => !!node?.checkable).map((node) => ({ uid: node.uid, version: state.nodes[node.uid]?.version ?? 0 }));
          if (!steps.length || steps.length !== multiSelection.length) return;
          const result = await api.completeSelection(steps);
          mergeRecords(result.records);
          advanceHead(result);
          clearSelection();
        } catch (error) {
          showSnack(errorText(error), undefined, 'error');
        }
      }}>{m.sheet.check} ({multiSelection.length})</button>}
      <MapControls api={api2} onSuggested={goSuggested} compact={compact} bottom={ins.bottom} />
      {context && <Menu anchor={context} label={m.nav.menu} items={(() => {
        const node = context.id ? plan.nodes[context.id] : undefined;
        if (!node || node.kind === 'start') return [
          { icon: 'add', label: m.wizard.newStep, onSelect: () => openDialog({ kind: 'wizard', mode: 'step', line: null }) },
          { icon: 'layers', label: m.wizard.newLine, onSelect: () => openDialog({ kind: 'wizard', mode: 'line', line: null }) },
        ];
        const state = ev.nodes[node.id];
        return [
          { icon: 'info', label: m.common.open, onSelect: () => openNode(node.id, { sheet: true }) },
          { icon: 'editNote', label: m.common.edit, onSelect: () => openEditor({ kind: 'step', uid: node.uid }) },
          { icon: 'check', label: m.sheet.check, disabled: !node.checkable || state?.status !== 'available', onSelect: () => void runIntent({ type: 'check', nodeId: node.id }) },
          { icon: 'close', label: state?.record.phase === 'cancelled' ? m.panels.restore : m.common.cancel, disabled: !node.checkable || state?.done, onSelect: () => {
            const phase = state?.record.phase === 'cancelled' ? null : 'cancelled';
            if (phase === null || window.confirm(m.common.cancel + '?')) void runIntent({ type: 'phase', nodeId: node.id, phase });
          } },
        ];
      })()} onClose={() => setContext(null)} />}
      {menu && <LaneMenu uid={menu.uid} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
      {tip && <HoverTip tip={tip} />}
    </div>
  );
}

function MapControls({ api, onSuggested, compact, bottom, order }: { api: PanZoomApi; onSuggested: () => void; compact: boolean; bottom: number; order: (typeof DIAGRAM_ORDERS)[number] }) {
  const { m, locale } = useI18n();
  const navigation = navigationMessages(locale);
  const [orderMenu, setOrderMenu] = useState<{ x: number; y: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const exportPng = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await exportDiagramPng();
    } finally {
      setSaving(false);
    }
  };
  return (
    <div role="toolbar" aria-label={m.diagram.label} className={`map-controls glass-strong ${compact ? 'map-controls-compact' : ''}`} style={{ bottom: `calc(${bottom}px + 0.75rem + env(safe-area-inset-bottom))` }}>
      <IconButton icon="myLocation" label={`${m.panels.suggested} (N)`} onClick={onSuggested} />
      {!compact && <IconButton icon="zoomIn" label={`${m.topbar.zoomIn} (+)`} onClick={() => api.zoomBy(ZOOM.stepIn)} />}
      {!compact && <IconButton icon="zoomOut" label={`${m.topbar.zoomOut} (−)`} onClick={() => api.zoomBy(ZOOM.stepOut)} />}
      <IconButton icon="fitScreen" label={`${m.topbar.fit} (0)`} onClick={() => api.fit()} />
      <button type="button" className="icon-btn" aria-label={navigation.order} aria-expanded={!!orderMenu} title={navigation.order} onClick={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        setOrderMenu({ x: box.left, y: box.top });
      }}><Icon name="tune" /></button>
      {orderMenu && <Menu anchor={orderMenu} label={navigation.order} items={DIAGRAM_ORDERS.map((option) => ({
        label: navigation[option], checked: option === order, onSelect: () => changeDiagramPreferences((current) => ({ ...current, order: option })),
      }))} onClose={() => setOrderMenu(null)} />}
      <IconButton icon={saving ? 'hourglass' : 'image'} label={m.exportPng.button} onClick={() => void exportPng()} disabled={saving} />
    </div>
  );
}
