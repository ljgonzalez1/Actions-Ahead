import { DEFAULT_METRICS, LAYOUT_TUNING as T, MARKS, type LayoutMetrics, type TextRole } from '@plan/config';
import { START_ID, START_LANE, type CompiledPlan, type NodeKind, type PlanEdge } from '../model.ts';

export { DEFAULT_METRICS, type LayoutMetrics, type TextRole };

/**
 * Diagram of the plan (metro-map style).
 *  · Vertical axis = time: every row is a «step» (rank); simultaneous things share a height.
 *  · The start is a station at the top center; every line of tasks is a column with its color.
 *  · Tracks never overlap: every track has its own port on the stations it joins (side by side
 *    on the top edge for the ones that arrive, on the bottom edge for the ones that leave; when a
 *    station has more tracks than its edge holds, the rest use its sides), its own channel when it
 *    runs horizontally between two rows, and its own lane when it goes down through rows (routing
 *    dummies). Tracks may cross and run in parallel, close to each other.
 *  · Channels are ordered so that parallel tracks nest instead of crossing whenever possible.
 *  · A collapsed line is drawn narrow (its stations as dots) and its rows are compacted; the
 *    collapse factor is continuous (0 → 1) to animate the change.
 *  · An archived line is not drawn: tracks coming from it arrive as a short stub.
 *  · Every track is also returned as a polyline with a fixed number of points for its chain, so
 *    two layouts of the same plan (collapsed / expanded) can be interpolated point by point.
 * Every input measure is in rem; the output is in px (according to `rem`).
 */

/** Factors by line (to animate): collapse 0 → 1 and vanish (archive) 0 → 1 */
export interface LaneFactor {
  collapse: number;
  vanish: number;
}

/** Natural size (px) of the thumbnail shown in a station */
export interface ThumbSize {
  w: number;
  h: number;
}

export interface LayoutOptions {
  /** px per rem (the user's root font size) */
  rem: number;
  /** Width in px of a text in the given role (with the real font) */
  measure: (text: string, role: TextRole) => number;
  metrics?: Partial<LayoutMetrics>;
  /** Collapse/vanish by line (default: expanded and visible) */
  lanes?: Readonly<Record<string, LaneFactor | undefined>>;
  /** Lines that are not drawn (archived, or outside the current tab) */
  hidden?: ReadonlySet<string>;
  /** Thumbnail by step key (natural size), shown under the texts */
  thumbs?: Readonly<Record<string, ThumbSize | undefined>>;
  /** Largest box of a thumbnail inside a station (rem) */
  thumbMax?: { w: number; h: number };
  /** Text of the start station in the interface language (default: the plan's label) */
  startLabel?: string;
  /**
   * AP2_ORDEN_CRITERIO: order of the columns, by line key (a preference of the device: priority,
   * name, manual…). Lines not listed keep the plan's order after the listed ones. It only moves
   * columns: keys, uids, progress and connections are the same.
   */
  columnOrder?: readonly string[];
}

export type StationShape = 'card' | 'decision' | 'pill' | 'junction' | 'note' | 'start' | 'doc' | 'cloud' | 'wait';

export interface LayoutNode {
  id: string;
  lane: string;
  column: number;
  rank: number;
  /** Center */
  x: number;
  y: number;
  w: number;
  h: number;
  shape: StationShape;
  /** Title lines */
  lines: string[];
  /** Description lines (the last one ends with «…» when the text is longer) */
  desc: string[];
  /** Thumbnail box, relative to the top-left corner of the station */
  thumb: { x: number; y: number; w: number; h: number } | null;
  hasChips: boolean;
  /** Tops of the blocks of text (relative to the top of the station) */
  titleTop: number;
  descTop: number;
  chipTop: number;
  /** Collapse of its line (0 = normal, 1 = dot) */
  collapse: number;
}

export interface LayoutEdgeLabel {
  x: number;
  y: number;
  text: string;
  /** Decision branch (drawn as a pill on the track) */
  branch: boolean;
}

export interface LayoutEdge {
  index: number;
  /** Polyline [x0, y0, x1, y1, …]: same number of points for the same chain in any layout */
  pts: number[];
  /** SVG path of the polyline (repeated points skipped) */
  d: string;
  /** Bounding box [minX, minY, maxX, maxY] (for culling) */
  box: [number, number, number, number];
  label: LayoutEdgeLabel | null;
  /** Line it visually belongs to (color) */
  colorLane: string;
  back: boolean;
  kind: PlanEdge['kind'];
  from: { x: number; y: number };
  to: { x: number; y: number };
  /** Length of the path (px) */
  length: number;
}

/** Track coming from an archived (or hidden) line: drawn as a short stub above the target */
export interface LayoutStub {
  index: number;
  x: number;
  y1: number;
  y2: number;
  colorLane: string;
}

export interface LayoutLane {
  id: string;
  column: number;
  x: number;
  y: number;
  w: number;
  h: number;
  headerY: number;
  collapse: number;
}

export interface LayoutRow {
  rank: number;
  top: number;
  height: number;
}

export interface DiagramLayout {
  width: number;
  height: number;
  rem: number;
  metrics: LayoutMetrics;
  nodes: Record<string, LayoutNode>;
  edges: LayoutEdge[];
  stubs: LayoutStub[];
  lanes: LayoutLane[];
  rows: LayoutRow[];
  columns: Array<{ x: number; w: number; lanes: string[] }>;
}

/* ───────────────────────── utilities ───────────────────────── */

/** Columns in the order given (by the key of their first line); the others after them, as they were */
export function orderColumns(columns: string[][], order: readonly string[]): string[][] {
  const rank = new Map(order.map((k, i) => [k, i]));
  return columns
    .map((col, i) => ({ col, i, r: rank.get(col[0] ?? '') ?? order.length + i }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.col);
}

function shapeOf(kind: NodeKind): StationShape {
  switch (kind) {
    case 'decision':
      return 'decision';
    case 'junction':
      return 'junction';
    case 'note':
      return 'note';
    case 'start':
      return 'start';
    case 'milestone':
      return 'pill';
    case 'doc':
      return 'doc';
    case 'cloud':
      return 'cloud';
    case 'wait':
      return 'wait';
    default:
      return 'card';
  }
}

const WRAP_CACHE = new Map<string, string[]>();

/** Splits a text into lines that fit `maxWidth` (memoized: the diagram is recomputed while animating) */
export function wrapText(text: string, maxWidth: number, measure: (t: string) => number, cacheKey?: string): string[] {
  const key = cacheKey ? `${cacheKey}|${Math.round(maxWidth)}|${text}` : null;
  if (key) {
    const hit = WRAP_CACHE.get(key);
    if (hit) return hit;
  }
  const out = wrapUncached(text, maxWidth, measure);
  if (key) {
    if (WRAP_CACHE.size > T.wrapCacheMax) WRAP_CACHE.clear();
    WRAP_CACHE.set(key, out);
  }
  return out;
}

function wrapUncached(text: string, maxWidth: number, measure: (t: string) => number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    let line = '';
    for (const w of words) {
      const candidate = line ? `${line} ${w}` : w;
      if (!line || measure(candidate) <= maxWidth) line = candidate;
      else {
        out.push(line);
        line = w;
      }
      // A word longer than the width is cut (e.g. long e-mail addresses)
      while (measure(line) > maxWidth && line.length > T.wrapMinChars) {
        let cut = line.length - 1;
        while (cut > 1 && measure(line.slice(0, cut)) > maxWidth) cut--;
        out.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    if (line) out.push(line);
  }
  return out.length ? out : [''];
}

/** At most `max` lines; the last one is shortened with «…» when there was more text */
function clampLines(lines: string[], max: number, maxWidth: number, measure: (t: string) => number): string[] {
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  let last = `${kept[max - 1] ?? ''}…`;
  while (last.length > 1 && measure(last) > maxWidth) last = `${last.slice(0, -2).trimEnd()}…`;
  kept[max - 1] = last;
  return kept;
}

/** Isotonic regression (PAV): x_i as close as possible to target_i with x_{i+1} − x_i ≥ sep_i */
function placeWithSeparation(targets: number[], seps: number[]): number[] {
  const n = targets.length;
  const offs: number[] = [0];
  for (let i = 1; i < n; i++) offs.push((offs[i - 1] ?? 0) + (seps[i - 1] ?? 0));
  const t = targets.map((v, i) => v - (offs[i] ?? 0));
  const blocks: Array<{ sum: number; count: number }> = [];
  for (const v of t) {
    blocks.push({ sum: v, count: 1 });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1];
      const a = blocks[blocks.length - 2];
      if (!a || !b || a.sum / a.count <= b.sum / b.count) break;
      blocks.pop();
      a.sum += b.sum;
      a.count += b.count;
    }
  }
  const out: number[] = [];
  let i = 0;
  for (const b of blocks) {
    const mean = b.sum / b.count;
    for (let k = 0; k < b.count; k++, i++) out.push(mean + (offs[i] ?? 0));
  }
  return out;
}

/** Points as close as possible to their targets, `sep` apart, inside [lo, hi] (sorted input) */
function placeInRange(targets: number[], sep: number | number[], lo: number, hi: number): number[] {
  if (!targets.length) return [];
  const clamped = targets.map((t) => Math.min(hi, Math.max(lo, t)));
  const xs = placeWithSeparation(
    clamped,
    clamped.slice(1).map((_, i) => (typeof sep === 'number' ? sep : (sep[i] ?? 0))),
  );
  const first = xs[0] ?? lo;
  const last = xs[xs.length - 1] ?? hi;
  const shift = first < lo ? lo - first : last > hi ? hi - last : 0;
  return xs.map((x) => x + shift);
}

const avg = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

/** The point lies on a vertical part of the polyline (x, y pairs) */
function onTrack(pts: readonly number[], x: number, y: number): boolean {
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const x1 = pts[i] ?? 0;
    const y1 = pts[i + 1] ?? 0;
    const x2 = pts[i + 2] ?? 0;
    const y2 = pts[i + 3] ?? 0;
    if (Math.abs(x1 - x2) < 0.5 && Math.abs(x - x1) < 0.5 && y >= Math.min(y1, y2) && y <= Math.max(y1, y2)) return true;
  }
  return false;
}
/** Tolerance (px) when checking that a moved track keeps its distance */
const EPS_X = 0.01;
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/* ───────────────────────── layout ───────────────────────── */

interface Item {
  key: string;
  node: string | null;
  edge: number | null;
  col: number;
  rank: number;
  /** Width of the station (or the routing track) */
  w: number;
  /** Width reserved around it (tracks running by its sides) */
  env: number;
  h: number;
  x: number;
  order: number;
  preds: string[];
  succs: string[];
  /** Side preference of crossing tracks (−1 left, 1 right) */
  side: number;
}

type PortSide = 'top' | 'bottom' | 'left' | 'right';

interface Port {
  /** Where the track touches the station */
  x: number;
  side: PortSide;
  /** Side ports: their height (relative to the station top) and the x of the track beside it */
  dy: number;
  trackX: number;
}

/** A track crossing the gap between two rows */
interface Net {
  key: string;
  edge: number;
  /** x where the track leaves the row above and where it enters the row below */
  x1: number;
  x2: number;
  /** x of the vertical parts above and below its horizontal run */
  tops: number[];
  bottoms: number[];
  lo: number;
  hi: number;
  channel: number;
}

/**
 * The layout of a plan (synchronous: tests, the server, small plans). The same computation as
 * layoutDiagramSliced, which gives the browser a turn now and then (AP2_CARGA_FLUIDA).
 */
export function layoutDiagram(plan: CompiledPlan, options: LayoutOptions): DiagramLayout {
  const steps = layoutSteps(plan, options);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/**
 * AP2_CARGA_FLUIDA: the layout of a big plan in slices of about `sliceMs`, with `pause` (the browser
 * paints and answers the person) between them, so a plan with thousands of steps never freezes the
 * page. null when `signal.aborted` became true during a pause (the inputs changed). Same result as
 * layoutDiagram.
 */
export async function layoutDiagramSliced(
  plan: CompiledPlan,
  options: LayoutOptions,
  slicing: { sliceMs: number; pause: () => Promise<void>; signal?: { readonly aborted: boolean }; now?: () => number },
): Promise<DiagramLayout | null> {
  const now = slicing.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const steps = layoutSteps(plan, options);
  let since = now();
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    if (now() - since < slicing.sliceMs) continue;
    await slicing.pause();
    if (slicing.signal?.aborted) return null;
    since = now();
  }
}

/** A layout with nothing in it (what a diagram shows while the layout of a big plan is being prepared) */
export function emptyLayout(rem: number, metrics?: Partial<LayoutMetrics>): DiagramLayout {
  return { width: 0, height: 0, rem, metrics: { ...DEFAULT_METRICS, ...metrics }, nodes: {}, edges: [], stubs: [], lanes: [], rows: [], columns: [] };
}

/** The layout as steps: it yields between pieces of work (a station, an edge, a column of a sweep, a gap…) */
function* layoutSteps(plan: CompiledPlan, options: LayoutOptions): Generator<void, DiagramLayout, undefined> {
  const M: LayoutMetrics = { ...DEFAULT_METRICS, ...options.metrics };
  const R = options.rem;
  const px = (v: number): number => v * R;
  const TG = px(M.trackGap);
  const PM = px(M.portMargin);
  const hidden = new Set(options.hidden ?? []);
  const factorOf = (lane: string): LaneFactor => {
    const f = options.lanes?.[lane];
    return { collapse: clamp01(f?.collapse ?? 0), vanish: clamp01(f?.vanish ?? 0) };
  };
  for (const l of plan.lanes) if (factorOf(l.id).vanish >= 1) hidden.add(l.id);
  hidden.delete(START_LANE);
  const visibleNode = (id: string): boolean => {
    const n = plan.nodes[id];
    return !!n && !hidden.has(n.lane);
  };
  const startNode = plan.nodes[START_ID];

  /* Columns: one per visible line (the start is not a column: it sits above them) */
  const planColumns = plan.columns
    .filter((col) => !col.includes(START_LANE))
    .map((col) => col.filter((l) => !hidden.has(l)))
    .filter((col) => col.length > 0);
  const visibleColumns = options.columnOrder ? orderColumns(planColumns, options.columnOrder) : planColumns;
  const colOfLane = new Map<string, number>();
  visibleColumns.forEach((col, i) => col.forEach((l) => colOfLane.set(l, i)));
  const colOf = (nodeId: string): number => colOfLane.get(plan.nodes[nodeId]?.lane ?? '') ?? 0;
  const nCols = visibleColumns.length;
  const colFactor = visibleColumns.map((col) => factorOf(col[0] ?? ''));

  /* Dense rows: without the ones left empty by hidden lines (the start is always row 0) */
  const usedRanks = [...new Set(plan.topo.filter(visibleNode).map((id) => plan.nodes[id]?.rank ?? 0))].sort((a, b) => a - b);
  const denseRank = new Map(usedRanks.map((r, i) => [r, i]));
  const rankOf = (id: string): number => (id === START_ID ? 0 : (denseRank.get(plan.nodes[id]?.rank ?? 0) ?? 0));

  /* Tracks by station (to size the edges that hold their ports) */
  const realEdges = plan.edges.filter((e) => e.kind !== 'link' && !e.back && visibleNode(e.from) && visibleNode(e.to));
  const loops = plan.loops.filter((l) => visibleNode(l.tail) && visibleNode(l.head));
  const stubEdges = plan.edges.filter((e) => e.kind !== 'link' && !e.back && !visibleNode(e.from) && visibleNode(e.to));
  const inDeg = new Map<string, number>();
  const outDeg = new Map<string, number>();
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const e of realEdges) {
    bump(outDeg, e.from);
    bump(inDeg, e.to);
  }
  for (const l of loops) {
    bump(outDeg, l.tail);
    bump(inDeg, l.head);
  }
  for (const e of stubEdges) bump(inDeg, e.to);

  /** Ports that fit on an edge of width w */
  const margin = (w: number): number => Math.min(PM, w / 4);
  const capacity = (w: number): number => Math.max(1, Math.floor((w - 2 * margin(w)) / TG) + 1);

  /*
   * Room of every port: a plain track needs TG; an option of a decision that arrives carries its
   * label just above the station, so its port needs the width of the label. Stations grow to hold
   * them (the labels of two neighbouring arrivals then never overlap).
   */
  const labelW = (text: string): number => Math.min(options.measure(text, 'edge'), px(MARKS.edgeLabelMaxRem)) + px(MARKS.edgeLabelPad);
  const isBranchEdge = (e: PlanEdge): boolean => !!e.label && plan.nodes[e.from]?.kind === 'decision';
  /** Width a port needs, by its key (only arrivals with a label need more than TG) */
  const slotOf = new Map<string, number>();
  const arrivalSlots = new Map<string, number[]>();
  for (const e of realEdges) {
    const slot = isBranchEdge(e) ? Math.max(TG, labelW(e.label ?? '') + px(T.labelGap)) : TG;
    if (slot > TG) slotOf.set(`e${e.index}`, slot);
    const arr = arrivalSlots.get(e.to);
    if (arr) arr.push(slot);
    else arrivalSlots.set(e.to, [slot]);
  }
  /** Width of an edge that holds ports of these widths (with the margins of the corners) */
  const spanOf = (slots: number[]): number => {
    if (slots.length < 2) return 2 * PM;
    const sum = slots.reduce((a, b) => a + b, 0);
    return sum - ((slots[0] ?? 0) + (slots[slots.length - 1] ?? 0)) / 2 + 2 * PM;
  };
  /** Separation between two neighbouring ports */
  const pairSep = (a: string, b: string): number => Math.max(TG, ((slotOf.get(a) ?? TG) + (slotOf.get(b) ?? TG)) / 2);

  /* Stations */
  const items = new Map<string, Item>();
  interface Geo {
    shape: StationShape;
    lines: string[];
    desc: string[];
    thumb: LayoutNode['thumb'];
    hasChips: boolean;
    collapse: number;
    titleTop: number;
    descTop: number;
    chipTop: number;
    sideL: number;
    sideR: number;
  }
  const geo = new Map<string, Geo>();
  let order = 0;
  /*
   * AP2_CARGA_FLUIDA: the layout pauses between pieces of work. Loops over every item (a long track is
   * one item per row it crosses: a plan with thousands of steps may have a million) pause once every
   * 256 turns, loops over cells, rows or tracks once every 16, the heavier ones every turn.
   */
  let beat = 0;
  const thumbMax = options.thumbMax ?? { w: 7, h: 4.5 };
  for (const id of plan.topo) {
    yield;
    const n = plan.nodes[id];
    if (!n || !visibleNode(id)) continue;
    const f = factorOf(n.lane);
    const shape = shapeOf(n.kind);
    const ports = Math.max(inDeg.get(id) ?? 0, outDeg.get(id) ?? 0);
    // Every track that leaves and every track (and label) that arrives fits on its edge
    const arriving = [...(arrivalSlots.get(id) ?? [])];
    for (let i = arriving.length; i < (inDeg.get(id) ?? 0); i++) arriving.push(TG);
    const portsW = Math.max((ports - 1) * TG + 2 * PM, spanOf(arriving));
    let w: number;
    let h: number;
    let lines: string[] = [];
    let desc: string[] = [];
    let thumb: LayoutNode['thumb'] = null;
    let titleTop = 0;
    let descTop = 0;
    let chipTop = 0;
    const hasChips =
      shape !== 'junction' &&
      shape !== 'note' &&
      shape !== 'start' &&
      (n.kind === 'decision' ||
        !!n.input ||
        Object.values(n.timing).some((v) => v !== null) ||
        n.block !== null ||
        n.blockIf !== null ||
        plan.loops.some((l) => l.head === id));
    if (shape === 'junction') {
      // Junctions grow to hold every track that meets there
      w = Math.max(px(M.junctionW), portsW);
      h = px(M.junctionH);
    } else if (shape === 'start') {
      w = Math.max(px(M.startW), portsW);
      h = px(M.startH);
      lines = wrapText(options.startLabel || n.label, px(M.startW) - px(M.padX) * 2, (t) => options.measure(t, 'start'), 'start');
      titleTop = px(M.padTop + M.headerH + M.headerGap);
    } else if (shape === 'note') {
      w = px(M.noteW);
      lines = wrapText(n.label, w - px(M.padX) * 2, (t) => options.measure(t, 'note'), 'note');
      titleTop = px(M.padTop);
      h = px(M.padTop * 2) + lines.length * px(M.noteLineH);
    } else {
      // Cards grow (up to growMaxCards) when their tracks do not fit; the text keeps its width
      w = Math.max(px(M.cardW), Math.min(portsW, px(M.cardW) * T.growMaxCards));
      if (shape === 'pill') w = Math.max(w, portsW);
      const inner = Math.min(w, px(M.cardW)) - px(M.padX) * 2;
      lines = wrapText(n.label, inner, (t) => options.measure(t, 'label'), 'label');
      const text = (n.description ?? '').trim();
      if (text) {
        const all = wrapText(text.replace(/\s*\n\s*/g, ' '), inner, (t) => options.measure(t, 'desc'), 'desc');
        desc = clampLines(all, M.descMaxLines, inner, (t) => options.measure(t, 'desc'));
      }
      titleTop = px(M.padTop + M.headerH + M.headerGap);
      let y = titleTop + lines.length * px(M.lineH);
      if (desc.length) {
        descTop = y + px(M.descGap);
        y = descTop + desc.length * px(M.descLineH);
      }
      const ts = options.thumbs?.[id];
      if (ts && ts.w > 0 && ts.h > 0) {
        const k = Math.min(Math.min(inner, px(thumbMax.w)) / ts.w, px(thumbMax.h) / ts.h);
        const tw = ts.w * k;
        const th = ts.h * k;
        thumb = { x: (w - tw) / 2, y: y + px(M.thumbGap), w: tw, h: th };
        y = thumb.y + th;
      }
      if (hasChips) {
        chipTop = y + px(M.chipGap);
        y = chipTop + px(M.chipH);
      }
      h = y + px(M.padBottom);
    }
    // Ports that do not fit on the edges go to the sides: room for their tracks
    const over = f.collapse < T.collapsedThreshold ? Math.max(0, (inDeg.get(id) ?? 0) - capacity(w), (outDeg.get(id) ?? 0) - capacity(w)) : 0;
    const sideL = Math.floor(over / 2);
    const sideR = over - sideL;
    // Collapsed: the station shrinks to a dot; vanishing, to nothing
    const dot = px(M.dot) * (shape === 'note' ? T.noteDotScale : 1);
    const k = 1 - f.vanish;
    w = lerp(w, dot, f.collapse) * k;
    h = lerp(h, dot, f.collapse) * k;
    const sideRoom = (count: number) => (count ? px(M.sideClear) + (count - 1) * TG + TG : 0);
    const env = w + (sideRoom(sideL) + sideRoom(sideR)) * k;
    geo.set(id, { shape, lines, desc, thumb, hasChips, collapse: f.collapse, titleTop, descTop, chipTop, sideL, sideR });
    items.set(id, { key: id, node: id, edge: null, col: id === START_ID ? -1 : colOf(id), rank: rankOf(id), w, env, h, x: 0, order: order++, preds: [], succs: [], side: 0 });
  }

  /* Edges → chains with routing dummies */
  const chains = new Map<number, string[]>();
  const occupancy = new Map<string, number>();
  for (const it of items.values()) if (it.node && it.col >= 0) occupancy.set(`${it.col}|${it.rank}`, (occupancy.get(`${it.col}|${it.rank}`) ?? 0) + 1);
  const occ = (col: number, r1: number, r2: number): number => {
    let c = 0;
    for (let r = r1; r <= r2; r++) c += occupancy.get(`${col}|${r}`) ?? 0;
    return c;
  };
  for (const e of realEdges) {
    yield;
    const a = items.get(e.from);
    const b = items.get(e.to);
    if (!a || !b) continue;
    const chain = [e.from];
    if (b.rank - a.rank > 1) {
      const r1 = a.rank + 1;
      const r2 = b.rank - 1;
      let col = b.col;
      let side = 0;
      if (a.col >= 0 && a.col !== b.col) {
        const useSource = occ(a.col, r1, r2) <= occ(b.col, r1, r2);
        col = useSource ? a.col : b.col;
        // The track runs along the side of the column facing the other end
        side = useSource ? Math.sign(b.col - a.col) : Math.sign(a.col - b.col);
      }
      const cf = colFactor[col] ?? { collapse: 0, vanish: 0 };
      for (let r = r1; r <= r2; r++) {
        const key = `~${e.index}:${r}`;
        const w = px(M.dummyW) * lerp(1, T.collapsedDummyScale, cf.collapse) * (1 - cf.vanish);
        items.set(key, { key, node: null, edge: e.index, col, rank: r, w, env: w, h: 0, x: 0, order: order++, preds: [], succs: [], side });
        chain.push(key);
      }
    }
    chain.push(e.to);
    chains.set(e.index, chain);
    for (let i = 0; i + 1 < chain.length; i++) {
      const p = chain[i];
      const s = chain[i + 1];
      if (p === undefined || s === undefined) continue;
      items.get(p)?.succs.push(s);
      items.get(s)?.preds.push(p);
    }
  }
  // Notes: placed next to the step they annotate
  const noteAnchor = new Map<string, string>();
  for (const e of plan.edges)
    if (e.kind === 'link' && visibleNode(e.from) && visibleNode(e.to)) {
      if (plan.nodes[e.to]?.kind === 'note') noteAnchor.set(e.to, e.from);
      else if (plan.nodes[e.from]?.kind === 'note') noteAnchor.set(e.from, e.to);
    }

  /* Horizontal placement inside every column: cells (column, row) */
  const cells = new Map<string, Item[]>();
  const cellKey = (c: number, r: number): string => `${c}|${r}`;
  for (const it of items.values()) {
    if ((++beat & 255) === 0) yield;
    if (it.col < 0) continue;
    const k = cellKey(it.col, it.rank);
    const arr = cells.get(k);
    if (arr) arr.push(it);
    else cells.set(k, [it]);
  }
  let maxRank = 0;
  for (const it of items.values()) {
    if ((++beat & 255) === 0) yield;
    maxRank = Math.max(maxRank, it.rank);
  }

  const sep = (a: Item, b: Item): number => {
    const g = !a.node && !b.node ? M.gapDummy : !a.node || !b.node ? M.gapMixed : M.gapCard;
    const cf = colFactor[a.col] ?? { collapse: 0, vanish: 0 };
    return (a.env + b.env) / 2 + px(g) * lerp(1, T.collapsedGapScale, cf.collapse) * (1 - cf.vanish);
  };
  const sideBias = px(M.cardW) * T.sideBiasCards;

  /*
   * AP2_CARGA_FLUIDA: the neighbours of an item in its column, found once (the items, their columns and
   * their links do not change while they are placed; only their x do)
   */
  const neighbourCache = { down: new Map<Item, Item[]>(), up: new Map<Item, Item[]>() };
  const neighbours = (it: Item, dir: 'down' | 'up'): Item[] => {
    const cache = neighbourCache[dir];
    let neigh = cache.get(it);
    if (!neigh) {
      neigh = [];
      for (const k of dir === 'down' ? it.preds : it.succs) {
        const n = items.get(k);
        if (n && n.col === it.col) neigh.push(n);
      }
      cache.set(it, neigh);
    }
    return neigh;
  };

  const desiredFrom = (it: Item, dir: 'down' | 'up', blend: boolean): number => {
    const anchor = it.node ? noteAnchor.get(it.node) : undefined;
    if (anchor) {
      const a = items.get(anchor);
      if (a) return a.x + 1;
    }
    const neigh = neighbours(it, dir);
    if (!neigh.length) {
      if (!blend) return it.side ? it.side * sideBias : 0;
      return it.x;
    }
    const m = avg(neigh.map((n) => n.x));
    return blend ? (m * T.medianWeight + it.x) / (T.medianWeight + 1) : m;
  };

  const placeCell = (cell: Item[], dir: 'down' | 'up', blend: boolean, reorder: boolean): void => {
    const desired = new Map(cell.map((it) => [it.key, desiredFrom(it, dir, blend)]));
    if (reorder) cell.sort((a, b) => (desired.get(a.key) ?? 0) - (desired.get(b.key) ?? 0) || a.order - b.order);
    else cell.sort((a, b) => a.x - b.x || a.order - b.order);
    const seps: number[] = [];
    for (let i = 0; i + 1 < cell.length; i++) {
      const a = cell[i];
      const b = cell[i + 1];
      seps.push(a && b ? sep(a, b) : 0);
    }
    const xs = placeWithSeparation(
      cell.map((it) => desired.get(it.key) ?? 0),
      seps,
    );
    cell.forEach((it, i) => {
      it.x = xs[i] ?? 0;
    });
  };

  // Sweeps down and up, column by column
  const SWEEPS: ReadonlyArray<readonly ['down' | 'up', boolean, boolean]> = [
    ['down', false, true],
    ['up', true, false],
    ['down', true, false],
    ['up', true, false],
    ['down', true, false],
  ];
  for (const [dir, blend, reorder] of SWEEPS) {
    for (let c = 0; c < nCols; c++) {
      for (let i = 0; i <= maxRank; i++) {
        if ((++beat & 15) === 0) yield;
        const r = dir === 'down' ? i : maxRank - i;
        const cell = cells.get(cellKey(c, r));
        if (cell?.length) placeCell(cell, dir, blend, reorder);
      }
    }
  }

  /* Long tracks go straight down their lane whenever their neighbours leave room */
  // AP2_CARGA_FLUIDA: the place of every item in its cell is kept (only the x change from here on)
  const slot = new Map<Item, { cell: Item[]; i: number }>();
  for (const cell of cells.values()) {
    if ((++beat & 15) === 0) yield;
    cell.sort((a, b) => a.x - b.x || a.order - b.order);
    cell.forEach((it, i) => slot.set(it, { cell, i }));
  }
  /** The neighbours of an item in its cell (none when it has no cell) */
  const besides = (d: Item): { l: Item | undefined; r: Item | undefined } | null => {
    const s = slot.get(d);
    const cell = s?.cell ?? cells.get(cellKey(d.col, d.rank));
    if (!cell) return null;
    const i = s ? s.i : cell.indexOf(d);
    return { l: cell[i - 1], r: cell[i + 1] };
  };
  const fits = (d: Item, x: number): boolean => {
    const b = besides(d);
    if (!b) return true;
    const { l, r } = b;
    return (!l || x - l.x >= sep(l, d) - EPS_X) && (!r || r.x - x >= sep(d, r) - EPS_X);
  };
  /** Far enough from the bounds that rounding cannot change the answer of «fits» */
  const SURE_X = 1e-6;
  for (let pass = 0; pass < T.straightenPasses; pass++)
    for (const chain of chains.values()) {
      yield;
      let i = 1;
      while (i < chain.length - 1) {
        const first = items.get(chain[i] ?? '');
        if (!first || first.node) {
          i++;
          continue;
        }
        let j = i;
        while (j + 1 < chain.length - 1) {
          const next = items.get(chain[j + 1] ?? '');
          if (!next || next.node || next.col !== first.col) break;
          j++;
        }
        const run = chain.slice(i, j + 1).flatMap((k) => items.get(k) ?? []);
        if (run.length > 1) {
          const xs = run.map((d) => d.x).sort((a, b) => a - b);
          const median = xs[Math.floor(xs.length / 2)] ?? first.x;
          // Where every item of the run fits: most candidates are decided by these bounds alone
          let lo = -Infinity;
          let hi = Infinity;
          for (const d of run) {
            const b = besides(d);
            if (b?.l) lo = Math.max(lo, b.l.x + sep(b.l, d) - EPS_X);
            if (b?.r) hi = Math.min(hi, b.r.x - sep(d, b.r) + EPS_X);
          }
          for (const x of [median, ...xs]) {
            if (x < lo - SURE_X || x > hi + SURE_X) continue;
            if ((x > lo + SURE_X && x < hi - SURE_X) || run.every((d) => fits(d, x))) {
              for (const d of run) d.x = x;
              break;
            }
          }
        }
        i = j + 1;
      }
    }

  /* Column extent and absolute position (loop returns get their own lanes on the right) */
  const loopsByCol = new Map<number, number>();
  for (const l of loops) {
    const c = colOf(l.tail);
    loopsByCol.set(c, (loopsByCol.get(c) ?? 0) + 1);
  }
  const byCol: Item[][] = Array.from({ length: nCols }, () => []);
  for (const it of items.values()) {
    if ((++beat & 255) === 0) yield;
    if (it.col >= 0) byCol[it.col]?.push(it);
  }
  const columns: DiagramLayout['columns'] = [];
  let cursor = px(M.colGap);
  for (let c = 0; c < nCols; c++) {
    yield;
    const cf = colFactor[c] ?? { collapse: 0, vanish: 0 };
    const its = byCol[c] ?? [];
    let minX = Infinity;
    let maxX = -Infinity;
    for (const i of its) {
      minX = Math.min(minX, i.x - i.env / 2);
      maxX = Math.max(maxX, i.x + i.env / 2);
    }
    const inner = Number.isFinite(maxX - minX) ? maxX - minX : px(M.dot);
    const pad = px(lerp(M.colPad, M.collapsedPad, cf.collapse)) * (1 - cf.vanish);
    const nLoops = loopsByCol.get(c) ?? 0;
    const loopRoom = nLoops ? (px(M.loopPad) + (nLoops - 1) * TG) * (1 - cf.collapse * T.collapsedLoopPadShrink) : 0;
    const w = inner + pad * 2 + loopRoom;
    for (const it of its) it.x = cursor + pad + (it.x - minX);
    columns.push({ x: cursor, w, lanes: visibleColumns[c] ?? [] });
    cursor += w + px(M.colGap) * (1 - cf.vanish);
  }
  let width = cursor;

  /* The start: centered above the columns (the columns are centered under it when it is wider) */
  const start = startNode ? items.get(START_ID) : undefined;
  if (start) {
    const need = start.w + 2 * px(M.colGap);
    if (need > width) {
      const shift = (need - width) / 2;
      for (const it of items.values()) {
        if ((++beat & 255) === 0) yield;
        if (it.col >= 0) it.x += shift;
      }
      for (const col of columns) col.x += shift;
      width = need;
    }
    start.x = width / 2;
  }

  /* Ports */
  const outPorts = new Map<string, Map<string, Port>>();
  const inPorts = new Map<string, Map<string, Port>>();
  const loopRx = new Map<number, number>();
  {
    const loopIndex = new Map<number, number>();
    for (const l of loops) {
      const c = colOf(l.tail);
      const k = loopIndex.get(c) ?? 0;
      loopIndex.set(c, k + 1);
      const col = columns[c];
      if (col) loopRx.set(l.edge, col.x + col.w - px(M.loopPad) * T.loopReturnInset - k * TG);
    }
  }
  const portKeyEdge = (i: number) => `e${i}`;
  const portKeyLoop = (i: number) => `b${i}`;
  const portKeyStub = (i: number) => `s${i}`;

  /** Assigns the ports of one edge (top or bottom) of a station */
  const assign = (it: Item, wants: Array<{ key: string; x: number }>, edge: 'top' | 'bottom'): Map<string, Port> => {
    const out = new Map<string, Port>();
    if (!wants.length) return out;
    const g = it.node ? geo.get(it.node) : undefined;
    const spread = 1 - (g?.collapse ?? 0);
    wants.sort((a, b) => a.x - b.x || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const m = margin(it.w);
    const lo = it.x - it.w / 2 + m;
    const hi = it.x + it.w / 2 - m;
    const sepsOf = (list: Array<{ key: string }>): number[] => list.slice(1).map((w, i) => pairSep(list[i]?.key ?? '', w.key));
    const total = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);
    let cap = spread < 1 - T.collapsedThreshold ? wants.length : capacity(it.w);
    // Ports with labels take more room: only as many as fit stay on the edge (the station grew for them)
    if (spread >= 1 - T.collapsedThreshold) {
      cap = Math.min(cap, wants.length);
      while (cap > 1) {
        const l = Math.floor((wants.length - cap) / 2);
        if (total(sepsOf(wants.slice(l, l + cap))) <= hi - lo + EPS_X) break;
        cap--;
      }
    }
    const left = Math.max(0, Math.floor((wants.length - cap) / 2));
    const right = Math.max(0, wants.length - cap - left);
    const topList = wants.slice(left, wants.length - right);
    const xs = placeInRange(
      topList.map((w) => w.x),
      sepsOf(topList),
      lo,
      Math.max(lo, hi),
    );
    topList.forEach((w, i) => out.set(w.key, { x: it.x + ((xs[i] ?? it.x) - it.x) * spread, side: edge, dy: 0, trackX: 0 }));
    // The rest go around the sides: the closest to the center gets the track next to the station
    const sideTrack = (j: number, dir: -1 | 1) => it.x + dir * (it.w / 2 + px(M.sideClear) + j * TG);
    const dyOf = (k: number) => (edge === 'top' ? px(M.portMargin) * 0.6 + k * TG : it.h - px(M.portMargin) * 0.6 - k * TG);
    for (let j = 0; j < left; j++) {
      const w = wants[left - 1 - j];
      if (w) out.set(w.key, { x: it.x - it.w / 2, side: 'left', dy: dyOf(j), trackX: sideTrack(j, -1) });
    }
    for (let j = 0; j < right; j++) {
      const w = wants[wants.length - right + j];
      if (w) out.set(w.key, { x: it.x + it.w / 2, side: 'right', dy: dyOf(j), trackX: sideTrack(j, 1) });
    }
    return out;
  };

  // Leaving ports point at where their tracks go; arriving ports at where they come from
  {
    const wantsOut = new Map<string, Array<{ key: string; x: number }>>();
    const push = (m: Map<string, Array<{ key: string; x: number }>>, id: string, v: { key: string; x: number }) => {
      const arr = m.get(id);
      if (arr) arr.push(v);
      else m.set(id, [v]);
    };
    for (const [ei, chain] of chains) {
      if ((++beat & 255) === 0) yield;
      const next = items.get(chain[1] ?? '');
      if (next) push(wantsOut, chain[0] ?? '', { key: portKeyEdge(ei), x: next.x });
    }
    for (const l of loops) push(wantsOut, l.tail, { key: portKeyLoop(l.edge), x: Number.POSITIVE_INFINITY });
    for (const [id, wants] of wantsOut) {
      if ((++beat & 15) === 0) yield;
      const it = items.get(id);
      if (it) outPorts.set(id, assign(it, wants, 'bottom'));
    }
    const outX = (id: string, key: string, fallback: number): number => {
      const p = outPorts.get(id)?.get(key);
      if (!p) return fallback;
      return p.side === 'bottom' ? p.x : p.trackX;
    };
    const wantsIn = new Map<string, Array<{ key: string; x: number }>>();
    for (const [ei, chain] of chains) {
      if ((++beat & 255) === 0) yield;
      const last = chain[chain.length - 1] ?? '';
      const prevKey = chain[chain.length - 2] ?? '';
      const prev = items.get(prevKey);
      if (!prev) continue;
      push(wantsIn, last, { key: portKeyEdge(ei), x: prev.node ? outX(prevKey, portKeyEdge(ei), prev.x) : prev.x });
    }
    for (const l of loops) push(wantsIn, l.head, { key: portKeyLoop(l.edge), x: Number.POSITIVE_INFINITY });
    for (const e of stubEdges) {
      const it = items.get(e.to);
      if (it) push(wantsIn, e.to, { key: portKeyStub(e.index), x: it.x });
    }
    for (const [id, wants] of wantsIn) {
      if ((++beat & 15) === 0) yield;
      const it = items.get(id);
      if (it) inPorts.set(id, assign(it, wants, 'top'));
    }
  }
  /** x of the track of an edge where it crosses the gap below / above a station or dummy */
  const exitX = (it: Item, key: string): number => {
    if (!it.node) return it.x;
    const p = outPorts.get(it.node)?.get(key);
    return !p ? it.x : p.side === 'bottom' ? p.x : p.trackX;
  };
  const entryX = (it: Item, key: string): number => {
    if (!it.node) return it.x;
    const p = inPorts.get(it.node)?.get(key);
    return !p ? it.x : p.side === 'top' ? p.x : p.trackX;
  };

  /* Nets of every gap, and their channels */
  const nets = new Map<number, Net[]>();
  const addNet = (gap: number, n: Omit<Net, 'lo' | 'hi' | 'channel'>) => {
    const net: Net = { ...n, lo: Math.min(n.x1, n.x2), hi: Math.max(n.x1, n.x2), channel: -1 };
    const arr = nets.get(gap);
    if (arr) arr.push(net);
    else nets.set(gap, [net]);
  };
  for (const [ei, chain] of chains) {
    yield;
    for (let i = 0; i + 1 < chain.length; i++) {
      const a = items.get(chain[i] ?? '');
      const b = items.get(chain[i + 1] ?? '');
      if (!a || !b) continue;
      const x1 = exitX(a, portKeyEdge(ei));
      const x2 = entryX(b, portKeyEdge(ei));
      addNet(a.rank, { key: `${ei}@${a.rank}`, edge: ei, x1, x2, tops: [x1], bottoms: [x2] });
    }
  }
  for (const l of loops) {
    const t = items.get(l.tail);
    const h = items.get(l.head);
    const rx = loopRx.get(l.edge);
    if (!t || !h || rx === undefined) continue;
    const x1 = exitX(t, portKeyLoop(l.edge));
    const x2 = entryX(h, portKeyLoop(l.edge));
    addNet(t.rank, { key: `b${l.edge}@t`, edge: l.edge, x1, x2: rx, tops: [x1, rx], bottoms: [] });
    addNet(h.rank - 1, { key: `b${l.edge}@h`, edge: l.edge, x1: rx, x2, tops: [], bottoms: [rx, x2] });
  }

  const EPS = 0.5;
  const SEP = Math.max(TG, px(T.channelSeparation));
  const channelCount = new Map<number, number>();
  const netByKey = new Map<string, Net>();
  for (const [gap, list] of nets) {
    yield;
    for (const n of list) netByKey.set(n.key, n);
    const routed = list.filter((n) => n.hi - n.lo > EPS);
    if (!routed.length) continue;
    const overlaps = (a: Net, b: Net) => a.lo < b.hi + SEP && b.lo < a.hi + SEP;
    const inside = (x: number, n: Net) => x > n.lo + EPS && x < n.hi - EPS;
    const same = (a: number, b: number) => Math.abs(a - b) < EPS;
    // a above b is required when a vertical of «a» above its run is where «b» goes down below its own
    const mustAbove = (a: Net, b: Net) => a.tops.some((x) => b.bottoms.some((y) => same(x, y)));
    // Crossings caused by putting «a» above «b»
    const cost = (a: Net, b: Net) => a.bottoms.filter((x) => inside(x, b)).length + b.tops.filter((x) => inside(x, a)).length;
    /*
     * Greedy order: the next track is the one that causes the fewest crossings with those still to
     * place (and that no other must go above). AP2_CARGA_FLUIDA: the score of every track against the
     * others is computed once and updated as tracks are placed, O(k²) instead of O(k³) for the k tracks
     * of a gap (a plan with thousands of steps was laid out in seconds, freezing the page); the order,
     * and so the drawing, is the same.
     */
    const k = routed.length;
    const score = new Array<number>(k).fill(0);
    const blockers = new Array<number>(k).fill(0);
    /** For each track, the overlapping ones: its score part from them, and who must go above whom */
    const near: Array<Array<{ j: number; d: number; blockedByJ: boolean; blocksJ: boolean }>> = Array.from({ length: k }, () => []);
    for (let a = 0; a < k; a++) {
      if ((++beat & 15) === 0) yield;
      const n = routed[a] as Net;
      for (let b = a + 1; b < k; b++) {
        const m = routed[b] as Net;
        if (!overlaps(n, m)) continue;
        const nAboveM = mustAbove(n, m);
        const mAboveN = mustAbove(m, n);
        // score(n) adds cost(m, n) − cost(n, m); score(m) adds the opposite
        const d = cost(m, n) - cost(n, m);
        const mBlocksN = mAboveN && !nAboveM;
        const nBlocksM = nAboveM && !mAboveN;
        near[a]?.push({ j: b, d, blockedByJ: mBlocksN, blocksJ: nBlocksM });
        near[b]?.push({ j: a, d: -d, blockedByJ: nBlocksM, blocksJ: mBlocksN });
        score[a] = (score[a] ?? 0) + d;
        score[b] = (score[b] ?? 0) - d;
        if (mBlocksN) blockers[a] = (blockers[a] ?? 0) + 1;
        if (nBlocksM) blockers[b] = (blockers[b] ?? 0) + 1;
      }
    }
    const alive = new Array<boolean>(k).fill(true);
    let left = k;
    const placed: Net[] = [];
    while (left > 0) {
      if ((++beat & 15) === 0) yield;
      let bi = -1;
      let bestScore = -Infinity;
      for (let a = 0; a < k; a++) {
        if (!alive[a] || (blockers[a] ?? 0) > 0) continue;
        const n = routed[a] as Net;
        const sc = score[a] ?? 0;
        const cur = bi >= 0 ? (routed[bi] as Net) : null;
        if (sc > bestScore || (sc === bestScore && cur && (n.hi - n.lo > cur.hi - cur.lo || (n.hi - n.lo === cur.hi - cur.lo && n.key < cur.key)))) {
          bi = a;
          bestScore = sc;
        }
      }
      // Two tracks that would overlap in any order: the arriving end of one moves half a track
      if (bi < 0) {
        for (let a = 0; a < k; a++) if (alive[a] && (bi < 0 || (routed[a] as Net).key < (routed[bi] as Net).key)) bi = a;
        if (bi < 0) break;
        const moved = routed[bi] as Net;
        moved.x2 += TG / 2;
        moved.bottoms = moved.bottoms.map((x) => x + TG / 2);
        moved.lo = Math.min(moved.x1, moved.x2);
        moved.hi = Math.max(moved.x1, moved.x2);
      }
      const best = routed[bi] as Net;
      alive[bi] = false;
      left--;
      // The others no longer count it
      for (const e of near[bi] ?? []) {
        if (!alive[e.j]) continue;
        score[e.j] = (score[e.j] ?? 0) + e.d;
        if (e.blocksJ) blockers[e.j] = (blockers[e.j] ?? 0) - 1;
      }
      let minCh = 0;
      for (const p of placed) if (overlaps(p, best) && (mustAbove(p, best) || cost(p, best) < cost(best, p))) minCh = Math.max(minCh, p.channel + 1);
      let ch = minCh;
      while (placed.some((p) => p.channel === ch && overlaps(p, best))) ch++;
      best.channel = ch;
      placed.push(best);
    }
    channelCount.set(gap, Math.max(...placed.map((p) => p.channel)) + 1);
  }

  /* Rows */
  const laneFirstRank = new Map<string, number>();
  const laneLastRank = new Map<string, number>();
  for (const it of items.values()) {
    if ((++beat & 255) === 0) yield;
    if (!it.node || it.col < 0) continue;
    const lane = plan.nodes[it.node]?.lane ?? '';
    laneFirstRank.set(lane, Math.min(laneFirstRank.get(lane) ?? Infinity, it.rank));
    laneLastRank.set(lane, Math.max(laneLastRank.get(lane) ?? -Infinity, it.rank));
  }
  const headerBandAt = (r: number): number => {
    let band = 0;
    for (const [lane, first] of laneFirstRank) {
      if (first !== r || lane === START_LANE) continue;
      const f = factorOf(lane);
      band = Math.max(band, px(M.headerBand) * lerp(1, T.collapsedHeaderScale, f.collapse) * (1 - f.vanish));
    }
    return band;
  };
  const byRank: Item[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (const it of items.values()) {
    if ((++beat & 255) === 0) yield;
    byRank[it.rank]?.push(it);
  }
  const rowCollapse = (r: number): number => {
    let min = 1;
    let any = false;
    for (const i of byRank[r] ?? []) {
      if (!i.node) continue;
      any = true;
      min = Math.min(min, geo.get(i.node)?.collapse ?? 0);
    }
    return any ? min : 1;
  };
  const labeledInto = new Set<number>();
  for (const e of realEdges)
    if (e.label && plan.nodes[e.from]?.kind === 'decision') {
      const t = items.get(e.to);
      if (t && (geo.get(e.to)?.collapse ?? 0) < T.collapsedThreshold) labeledInto.add(t.rank);
    }

  const rows: LayoutRow[] = [];
  const gapTop = new Map<number, number>();
  let y = px(M.topPad);
  for (let r = 0; r <= maxRank; r++) {
    if ((++beat & 15) === 0) yield;
    const its = byRank[r] ?? [];
    let hgt = px(M.dot);
    for (const i of its) hgt = Math.max(hgt, i.h);
    rows.push({ rank: r, top: y, height: hgt });
    y += hgt;
    gapTop.set(r, y);
    const ch = channelCount.get(r) ?? 0;
    const squeeze = lerp(1, T.collapsedRowScale, Math.min(rowCollapse(r), rowCollapse(r + 1)));
    if (r < maxRank) y += px(M.rowGap) * squeeze + ch * TG + (labeledInto.has(r + 1) ? px(M.labelBand) : 0) + headerBandAt(r + 1);
  }
  const height = y + px(M.bottomPad);
  const rowCenter = (r: number): number => {
    const row = rows[r];
    return row ? row.top + row.height / 2 : 0;
  };
  const channelY = (gap: number, ch: number): number =>
    (gapTop.get(gap) ?? 0) + px(M.rowGap) * T.channelOffset * lerp(1, T.collapsedRowScale, rowCollapse(gap)) + ch * TG;
  /** Middle of the gap below a row (for tracks that go straight down) */
  const gapMiddle = (gap: number): number => ((gapTop.get(gap) ?? 0) + (rows[gap + 1]?.top ?? (gapTop.get(gap) ?? 0))) / 2;

  /* Output nodes */
  const outNodes: Record<string, LayoutNode> = {};
  for (const it of items.values()) {
    if ((++beat & 255) === 0) yield;
    if (!it.node) continue;
    const g = geo.get(it.node);
    const n = plan.nodes[it.node];
    if (!g || !n) continue;
    const s = it.h && (g.collapse < T.collapsedThreshold) ? 1 : 0;
    outNodes[it.node] = {
      id: it.node,
      lane: n.lane,
      column: it.col,
      rank: it.rank,
      x: it.x,
      y: rowCenter(it.rank),
      w: it.w,
      h: it.h,
      shape: g.shape,
      lines: g.lines,
      desc: s ? g.desc : [],
      thumb: s ? g.thumb : null,
      hasChips: g.hasChips,
      titleTop: g.titleTop,
      descTop: g.descTop,
      chipTop: g.chipTop,
      collapse: g.collapse,
    };
  }
  const top = (it: Item): number => (it.node ? rowCenter(it.rank) - it.h / 2 : rowCenter(it.rank));
  const bottom = (it: Item): number => (it.node ? rowCenter(it.rank) + it.h / 2 : rowCenter(it.rank));

  /* Track polylines */
  const C = px(M.corner);
  const ROUND = 10 ** T.pathDecimals;
  const r1 = (v: number): number => Math.round(v * ROUND) / ROUND;
  const outEdges: LayoutEdge[] = [];
  const laneColorOf = (e: PlanEdge): string => {
    const from = plan.nodes[e.from];
    const to = plan.nodes[e.to];
    if (!from || !to) return plan.lanes[0]?.id ?? '';
    return from.lane === START_LANE ? to.lane : from.lane;
  };

  /** Three points where a track leaves a station (a side port turns down beside it) */
  const exitGroup = (it: Item, key: string, pts: number[]): void => {
    const p = it.node ? outPorts.get(it.node)?.get(key) : undefined;
    if (!p || p.side === 'bottom' || p.side === 'top') {
      const x = p ? p.x : it.x;
      const yb = bottom(it);
      pts.push(x, yb, x, yb, x, yb);
      return;
    }
    const yp = top(it) + p.dy;
    const dir = p.side === 'left' ? -1 : 1;
    const c = Math.min(C, Math.abs(p.trackX - p.x) / 2);
    pts.push(p.x, yp, p.trackX - dir * c, yp, p.trackX, yp + c);
  };
  /** Three points where a track enters a station */
  const entryGroup = (it: Item, key: string, pts: number[]): void => {
    const p = it.node ? inPorts.get(it.node)?.get(key) : undefined;
    if (!p || p.side === 'top' || p.side === 'bottom') {
      const x = p ? p.x : it.x;
      const yt = top(it);
      pts.push(x, yt, x, yt, x, yt);
      return;
    }
    const yp = top(it) + p.dy;
    const dir = p.side === 'left' ? -1 : 1;
    const c = Math.min(C, Math.abs(p.trackX - p.x) / 2);
    pts.push(p.trackX, yp - c, p.trackX - dir * c, yp, p.x, yp);
  };
  /** Four points of the run of a net in its gap (degenerate when it goes straight down) */
  const runGroup = (net: Net | undefined, gap: number, yFrom: number, yTo: number, pts: number[]): void => {
    if (!net) return;
    if (net.channel < 0) {
      const ym = Math.min(Math.max(gapMiddle(gap), yFrom), yTo);
      pts.push(net.x1, ym, net.x1, ym, net.x2, ym, net.x2, ym);
      return;
    }
    const yc = channelY(gap, net.channel);
    const dx = net.x2 - net.x1;
    const s = Math.sign(dx);
    const c = Math.max(0, Math.min(C, Math.abs(dx) / 2, yc - yFrom - 1, yTo - yc - 1));
    pts.push(net.x1, yc - c, net.x1 + s * c, yc, net.x2 - s * c, yc, net.x2, yc + c);
  };

  const labelSeen = new Set<string>();
  const finish = (pts: number[]): { d: string; length: number; box: [number, number, number, number] } => {
    let d = '';
    let length = 0;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let px0 = Number.NaN;
    let py0 = Number.NaN;
    for (let i = 0; i < pts.length; i += 2) {
      const x = r1(pts[i] ?? 0);
      const yy = r1(pts[i + 1] ?? 0);
      pts[i] = x;
      pts[i + 1] = yy;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, yy);
      maxY = Math.max(maxY, yy);
      if (i === 0) d = `M${x},${yy}`;
      else if (x !== px0 || yy !== py0) {
        d += ` L${x},${yy}`;
        length += Math.hypot(x - px0, yy - py0);
      }
      px0 = x;
      py0 = yy;
    }
    return { d, length, box: [minX, minY, maxX, maxY] };
  };

  for (const [ei, chain] of chains) {
    yield;
    const e = plan.edges[ei];
    if (!e) continue;
    const first = items.get(chain[0] ?? '');
    const last = items.get(chain[chain.length - 1] ?? '');
    if (!first || !last) continue;
    const key = portKeyEdge(ei);
    const pts: number[] = [];
    exitGroup(first, key, pts);
    let label: LayoutEdgeLabel | null = null;
    const isBranch = !!e.label && plan.nodes[e.from]?.kind === 'decision';
    const labelKey = `${e.from}|${e.label ?? ''}`;
    const collapsedEnd = (geo.get(e.to)?.collapse ?? 0) >= T.collapsedThreshold && (geo.get(e.from)?.collapse ?? 0) >= T.collapsedThreshold;
    const showLabel = !!e.label && !collapsedEnd && plan.nodes[e.from]?.kind !== 'junction' && (isBranch || !labelSeen.has(labelKey));
    if (showLabel) labelSeen.add(labelKey);
    for (let i = 0; i + 1 < chain.length; i++) {
      const a = items.get(chain[i] ?? '');
      const b = items.get(chain[i + 1] ?? '');
      if (!a || !b) continue;
      const net = netByKey.get(`${ei}@${a.rank}`);
      const yFrom = bottom(a);
      const yTo = top(b);
      runGroup(net, a.rank, yFrom, yTo, pts);
      if (i + 2 < chain.length) pts.push(b.x, rowCenter(b.rank));
      if (showLabel && !label && net) {
        if (isBranch && i + 2 === chain.length) {
          const yc = net.channel < 0 ? gapMiddle(a.rank) : channelY(a.rank, net.channel);
          label = { x: net.x2, y: Math.min(yc + C + px(M.labelBand) / 2, yTo - px(T.branchLabelInset)), text: e.label ?? '', branch: true };
        } else if (!isBranch)
          label = net.channel < 0 ? { x: net.x1, y: gapMiddle(a.rank), text: e.label ?? '', branch: false } : { x: (net.x1 + net.x2) / 2, y: channelY(a.rank, net.channel), text: e.label ?? '', branch: false };
      }
    }
    entryGroup(last, key, pts);
    const f = finish(pts);
    outEdges.push({
      index: ei,
      pts,
      d: f.d,
      box: f.box,
      label,
      colorLane: laneColorOf(e),
      back: false,
      kind: e.kind,
      from: { x: pts[0] ?? 0, y: pts[1] ?? 0 },
      to: { x: pts[pts.length - 2] ?? 0, y: pts[pts.length - 1] ?? 0 },
      length: f.length,
    });
  }

  for (const l of loops) {
    if ((++beat & 15) === 0) yield;
    const e = plan.edges[l.edge];
    const t = items.get(l.tail);
    const h = items.get(l.head);
    const rx = loopRx.get(l.edge);
    const nt = netByKey.get(`b${l.edge}@t`);
    const nh = netByKey.get(`b${l.edge}@h`);
    if (!e || !t || !h || rx === undefined || !nt || !nh) continue;
    const key = portKeyLoop(l.edge);
    const pts: number[] = [];
    exitGroup(t, key, pts);
    const x1 = nt.x1;
    const x2 = nh.x2;
    const yT = channelY(t.rank, Math.max(0, nt.channel));
    const yH = channelY(h.rank - 1, Math.max(0, nh.channel));
    const c = Math.max(0, Math.min(C, Math.abs(rx - x1) / 2, Math.abs(rx - x2) / 2));
    pts.push(x1, yT - c, x1 + c, yT, rx - c, yT, rx, yT - c, rx, yH + c, rx - c, yH, x2 + c, yH, x2, yH + c);
    entryGroup(h, key, pts);
    const f = finish(pts);
    outEdges.push({
      index: l.edge,
      pts,
      d: f.d,
      box: f.box,
      label: { x: rx, y: (yT + yH) / 2, text: '↺', branch: false },
      colorLane: plan.nodes[l.tail]?.lane ?? '',
      back: true,
      kind: e.kind,
      from: { x: pts[0] ?? 0, y: pts[1] ?? 0 },
      to: { x: pts[pts.length - 2] ?? 0, y: pts[pts.length - 1] ?? 0 },
      length: f.length,
    });
  }

  // Annotation edges (note ↔ step)
  for (const e of plan.edges) {
    if ((++beat & 255) === 0) yield;
    if (e.kind !== 'link') continue;
    const a = items.get(e.from);
    const b = items.get(e.to);
    if (!a || !b) continue;
    const [l, r] = a.x < b.x ? [a, b] : [b, a];
    const yA = rowCenter(l.rank);
    const pts = [l.x + l.w / 2, yA, r.x - r.w / 2, yA];
    const f = finish(pts);
    outEdges.push({
      index: e.index,
      pts,
      d: f.d,
      box: f.box,
      label: null,
      colorLane: plan.nodes[e.from]?.lane ?? '',
      back: false,
      kind: 'link',
      from: { x: pts[0] ?? 0, y: yA },
      to: { x: pts[2] ?? 0, y: yA },
      length: f.length,
    });
  }

  /*
   * Labels that would still overlap (labels of tracks that run side by side): each one that hits an
   * earlier one moves along its track, upwards for options (their track goes straight up from the
   * station) and downwards for the rest, at most a few label heights.
   */
  {
    const LH = px(T.labelH);
    const gap = px(T.labelGap);
    const placed: Array<{ x0: number; x1: number; y0: number; y1: number }> = [];
    const boxOf = (l: LayoutEdgeLabel) => {
      const w = labelW(l.text);
      return { x0: l.x - w / 2, x1: l.x + w / 2, y0: l.y - LH / 2, y1: l.y + LH / 2 };
    };
    const hits = (b: { x0: number; x1: number; y0: number; y1: number }) => placed.some((p) => b.x0 < p.x1 + gap && b.x1 > p.x0 - gap && b.y0 < p.y1 + gap && b.y1 > p.y0 - gap);
    const labeled = outEdges.filter((e) => e.label).sort((a, b) => (a.label?.y ?? 0) - (b.label?.y ?? 0) || (a.label?.x ?? 0) - (b.label?.x ?? 0));
    for (const e of labeled) {
      if ((++beat & 15) === 0) yield;
      const l = e.label;
      if (!l) continue;
      let b = boxOf(l);
      for (let step = 1; hits(b) && step <= T.labelMaxShift; step++) {
        const dy = (l.branch ? -1 : 1) * step * (LH + gap);
        const moved = { ...l, y: l.y + dy };
        const mb = boxOf(moved);
        // Only along the track: the moved label must still lie on it
        if (!onTrack(e.pts, moved.x, moved.y)) break;
        if (!hits(mb)) {
          e.label = moved;
          b = mb;
          break;
        }
      }
      placed.push(b);
    }
  }

  /* Tracks coming from archived (or hidden) lines */
  const stubs: LayoutStub[] = [];
  for (const e of stubEdges) {
    if ((++beat & 255) === 0) yield;
    const b = items.get(e.to);
    if (!b) continue;
    const p = inPorts.get(e.to)?.get(portKeyStub(e.index));
    const y2 = p && p.side !== 'top' ? top(b) + p.dy : top(b);
    const x = p ? (p.side === 'top' ? p.x : p.trackX) : b.x;
    stubs.push({ index: e.index, x, y1: y2 - px(T.stubLength), y2, colorLane: plan.nodes[e.from]?.lane ?? '' });
  }

  /* Lanes (boxes) */
  const lanes: LayoutLane[] = [];
  for (const lane of plan.lanes) {
    const c = colOfLane.get(lane.id);
    const first = laneFirstRank.get(lane.id);
    const lastR = laneLastRank.get(lane.id);
    if (c === undefined || first === undefined || lastR === undefined || !Number.isFinite(first)) continue;
    const col = columns[c];
    const r0 = rows[first];
    const rl = rows[lastR];
    if (!col || !r0 || !rl) continue;
    const fct = factorOf(lane.id);
    const band = px(M.headerBand) * lerp(1, T.collapsedHeaderScale, fct.collapse);
    const yTop = r0.top - band + px(T.laneBoxTopInset);
    const yBot = rl.top + rl.height + px(T.laneBoxBottomPad);
    lanes.push({ id: lane.id, column: c, x: col.x, y: yTop, w: col.w, h: yBot - yTop, headerY: yTop + px(T.laneHeaderOffset), collapse: fct.collapse });
  }

  // Drawing order: annotations first, then long tracks, so the short ones «jump» over them
  outEdges.sort((a, b) => (a.kind === 'link' ? -1 : 0) - (b.kind === 'link' ? -1 : 0) || b.length - a.length || a.index - b.index);

  return { width, height, rem: R, metrics: M, nodes: outNodes, edges: outEdges, stubs, lanes, rows, columns };
}

/* ───────────────────────── interpolation ───────────────────────── */

/** Path of a polyline (repeated points skipped) */
export function polylinePath(pts: ArrayLike<number>): string {
  let d = '';
  let x0 = Number.NaN;
  let y0 = Number.NaN;
  for (let i = 0; i + 1 < pts.length; i += 2) {
    const x = Math.round((pts[i] ?? 0) * 10) / 10;
    const y = Math.round((pts[i + 1] ?? 0) * 10) / 10;
    if (i === 0) d = `M${x},${y}`;
    else if (x !== x0 || y !== y0) d += ` L${x},${y}`;
    x0 = x;
    y0 = y;
  }
  return d;
}

/** Polyline between two layouts of the same track (null when their shapes differ) */
export function lerpPoints(a: readonly number[], b: readonly number[], t: number, out?: number[]): number[] | null {
  if (a.length !== b.length) return null;
  const res = out && out.length === a.length ? out : new Array<number>(a.length);
  for (let i = 0; i < a.length; i++) res[i] = (a[i] ?? 0) + ((b[i] ?? 0) - (a[i] ?? 0)) * t;
  return res;
}
