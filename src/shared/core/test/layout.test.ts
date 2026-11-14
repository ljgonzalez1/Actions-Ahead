import { describe, expect, it } from 'vitest';
import { emptyLayout, layoutDiagram, layoutDiagramSliced, lerpPoints, START_ID, type CompiledPlan, type DiagramLayout } from '../src/index.ts';
import { loadPlanDocument, minimalDocument } from '../src/file/index.ts';
import { fixturePlan, loadYaml, planWith } from './helpers.ts';

/** Text measure without a browser: 0.55 em per character */
const measure = (t: string) => t.length * 7;
const REM = 16;

type Seg = [number, number, number, number];

function segmentsOf(pts: readonly number[]): Seg[] {
  const out: Seg[] = [];
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const s: Seg = [pts[i] ?? 0, pts[i + 1] ?? 0, pts[i + 2] ?? 0, pts[i + 3] ?? 0];
    if (Math.hypot(s[2] - s[0], s[3] - s[1]) > 0.5) out.push(s);
  }
  return out;
}

/** Length shared by two collinear segments (0 when they only touch or are not collinear) */
function shared(a: Seg, b: Seg): number {
  const E = 0.6;
  const dir = (s: Seg) => [s[2] - s[0], s[3] - s[1]] as const;
  const [ax, ay] = dir(a);
  const [bx, by] = dir(b);
  const la = Math.hypot(ax, ay);
  const lb = Math.hypot(bx, by);
  // parallel?
  if (Math.abs(ax * by - ay * bx) / (la * lb) > 0.01) return 0;
  // collinear? (distance of b's start to a's line)
  const dist = Math.abs((b[0] - a[0]) * ay - (b[1] - a[1]) * ax) / la;
  if (dist > E) return 0;
  const ux = ax / la;
  const uy = ay / la;
  const p = (x: number, y: number) => (x - a[0]) * ux + (y - a[1]) * uy;
  const b0 = p(b[0], b[1]);
  const b1 = p(b[2], b[3]);
  const lo = Math.max(0, Math.min(b0, b1));
  const hi = Math.min(la, Math.max(b0, b1));
  return Math.max(0, hi - lo);
}

function overlaps(l: DiagramLayout): string[] {
  const out: string[] = [];
  const edges = l.edges.filter((e) => e.kind !== 'link');
  const segs = edges.map((e) => segmentsOf(e.pts));
  for (let i = 0; i < edges.length; i++)
    for (let j = i + 1; j < edges.length; j++)
      for (const a of segs[i] ?? [])
        for (const b of segs[j] ?? []) {
          const s = shared(a, b);
          if (s > 1) out.push(`${edges[i]?.index}${edges[i]?.back ? 'b' : ''} × ${edges[j]?.index}${edges[j]?.back ? 'b' : ''}: ${s.toFixed(1)} px at ${a.map((v) => v.toFixed(0)).join(',')}`);
        }
  return out;
}

/** A deterministic random plan: `lanes` lines of `steps` steps with requirements across lines */
function randomPlan(lanes: number, steps: number, seed: number, cross = 0.35): CompiledPlan {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const ids: string[] = [];
  let text = '';
  for (let l = 0; l < lanes; l++) {
    const code = `L${String.fromCharCode(65 + l)}`;
    text += `  - id: ${code}\n    name: Line ${code}\n    goal: ${code}_${steps}\n    steps:\n`;
    for (let k = 1; k <= steps; k++) {
      const id = `${code}_${k}`;
      const req: string[] = [];
      if (k > 1) req.push(`${code}_${k - 1}`);
      if (ids.length && rnd() < cross) req.push(ids[Math.floor(rnd() * ids.length)] ?? '');
      if (ids.length && rnd() < cross / 2) req.push(ids[Math.floor(rnd() * ids.length)] ?? '');
      text += `      - { id: ${id}, title: Step ${id}${req.length ? `, requires: "${[...new Set(req)].join(' and ')}"` : ''} }\n`;
    }
    for (let k = 1; k <= steps; k++) ids.push(`${code}_${k}`);
  }
  const r = loadYaml(planWith(text));
  if (!r.plan) throw new Error(r.issues.map((i) => `${i.code} ${JSON.stringify(i.params)}`).join('\n'));
  return r.plan;
}

describe('diagram layout', () => {
  it('returns finite coordinates for a plan with only its implicit start', () => {
    const plan = loadPlanDocument(minimalDocument('Empty plan')).plan!;
    const layout = layoutDiagram(plan, { rem: REM, measure: () => 0 });
    expect(Object.keys(layout.nodes)).toEqual([START_ID]);
    expect(layout.edges).toEqual([]);
    expect([layout.width, layout.height, layout.nodes[START_ID]?.x, layout.nodes[START_ID]?.y].every(Number.isFinite)).toBe(true);
  });

  it('routes a larger cross-line graph deterministically with finite points', () => {
    const plan = randomPlan(12, 20, 37, 0.7);
    const first = layoutDiagram(plan, { rem: REM, measure });
    const next = layoutDiagram(plan, { rem: REM, measure });
    expect(Object.keys(first.nodes)).toHaveLength(241);
    expect(first.edges.length).toBeGreaterThan(240);
    expect(first.edges.every((edge) => edge.pts.length >= 4 && edge.pts.every(Number.isFinite))).toBe(true);
    expect(next.edges.map((edge) => edge.pts)).toEqual(first.edges.map((edge) => edge.pts));
  });
  it('puts the start at the top center', () => {
    const plan = fixturePlan('engine.yaml');
    const l = layoutDiagram(plan, { rem: REM, measure });
    const s = l.nodes[START_ID]!;
    expect(s.x).toBeCloseTo(l.width / 2, 0);
    expect(Math.min(...Object.values(l.nodes).map((n) => n.y))).toBe(s.y);
  });

  it('never overlaps two tracks (fixture and random plans)', () => {
    expect(overlaps(layoutDiagram(fixturePlan('engine.yaml'), { rem: REM, measure }))).toEqual([]);
    for (const seed of [1, 7, 42, 99, 2026]) {
      const plan = randomPlan(5, 7, seed);
      expect(overlaps(layoutDiagram(plan, { rem: REM, measure })), `seed ${seed}`).toEqual([]);
    }
  });

  it('tracks that arrive at a station enter side by side, each through its own port', () => {
    const plan = randomPlan(6, 5, 5, 0.6);
    const l = layoutDiagram(plan, { rem: REM, measure });
    const ends = new Map<string, number[]>();
    for (const e of l.edges) {
      if (e.kind === 'link' || e.back) continue;
      const to = plan.edges[e.index]?.to ?? '';
      ends.set(to, [...(ends.get(to) ?? []), e.to.x]);
    }
    for (const [id, xs] of ends) {
      const sorted = [...xs].sort((a, b) => a - b);
      for (let i = 1; i < sorted.length; i++) expect((sorted[i] ?? 0) - (sorted[i - 1] ?? 0), id).toBeGreaterThan(REM * 0.5);
    }
  });

  const manyInto = (many: number) => {
    let text = '';
    for (let i = 0; i < many; i++) text += `  - { id: S${i}, name: S${i}, goal: S${i}_1, steps: [{ id: S${i}_1, title: Source ${i} }] }\n`;
    text += `  - { id: T, name: Target, goal: T1, steps: [{ id: T1, title: Target, requires: "${Array.from({ length: many }, (_, i) => `S${i}_1`).join(' and ')}" }] }\n`;
    const plan = loadYaml(planWith(text)).plan!;
    const l = layoutDiagram(plan, { rem: REM, measure });
    const t = l.nodes['T1']!;
    const into = l.edges.filter((e) => plan.edges[e.index]?.to === 'T1');
    const onSides = into.filter((e) => Math.abs(e.to.x - (t.x - t.w / 2)) < 1 || Math.abs(e.to.x - (t.x + t.w / 2)) < 1);
    return { l, t, into, onSides };
  };

  it('a station grows to hold every track that arrives (each through its own port on top)', () => {
    const { l, t, into, onSides } = manyInto(22);
    expect(into.length).toBe(22);
    expect(onSides.length).toBe(0);
    expect(t.w).toBeGreaterThan(l.metrics.cardW * REM);
    expect(overlaps(l)).toEqual([]);
  });

  it('beyond its largest width, the rest of the tracks arrive by its sides', () => {
    const { l, into, onSides } = manyInto(64);
    expect(into.length).toBe(64);
    expect(onSides.length).toBeGreaterThan(0);
    expect(overlaps(l)).toEqual([]);
  });

  it('labels of options that arrive at the same station never overlap (the station grows for them)', () => {
    let text = '';
    const keys = ['A', 'B', 'C', 'E', 'F'];
    for (const k of keys) text += `  - { id: ${k}, name: Line ${k}, goal: ${k}1, steps: [{ id: ${k}1, type: decision, title: "Do ${k}?", options: [Hacer, Omitir] }] }\n`;
    text += `  - { id: M, name: Milestone, goal: M1, steps: [{ id: M1, type: milestone, title: "Everything decided", requires: "${keys.map((k) => `${k}1=«Omitir»`).join(' and ')}" }] }\n`;
    const plan = loadYaml(planWith(text)).plan!;
    const l = layoutDiagram(plan, { rem: REM, measure });
    const labels = l.edges.filter((e) => e.label && plan.edges[e.index]?.to === 'M1').map((e) => e.label!);
    expect(labels.length).toBe(keys.length);
    const pad = 0.9 * REM;
    const boxes = labels.map((b) => ({ x0: b.x - (measure(b.text) + pad) / 2, x1: b.x + (measure(b.text) + pad) / 2, y0: b.y - 9, y1: b.y + 9 }));
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const c = boxes[j]!;
        expect(a.x0 < c.x1 && a.x1 > c.x0 && a.y0 < c.y1 && a.y1 > c.y0, `labels ${i} and ${j} overlap`).toBe(false);
      }
    expect(l.nodes['M1']!.w).toBeGreaterThan(l.metrics.cardW * REM);
    expect(overlaps(l)).toEqual([]);
  });

  it('collapsed and expanded layouts have the same points per track (smooth animation)', () => {
    const plan = randomPlan(4, 6, 11);
    const open = layoutDiagram(plan, { rem: REM, measure });
    const closed = layoutDiagram(plan, { rem: REM, measure, lanes: { LB: { collapse: 1, vanish: 0 } } });
    const key = (e: { index: number; back: boolean }) => `${e.index}${e.back ? 'b' : ''}`;
    const closedBy = new Map(closed.edges.map((e) => [key(e), e]));
    for (const e of open.edges) {
      const c = closedBy.get(key(e));
      expect(c, key(e)).toBeDefined();
      expect(lerpPoints(e.pts, c!.pts, 0.5)).not.toBeNull();
    }
  });

  it('descriptions and thumbnails make stations taller, keeping the proportions of the picture', () => {
    const plan = loadYaml(planWith('  - { id: A, name: A, goal: A2, steps: [{ id: A1, title: One }, { id: A2, title: Two, requires: A1, description: "A long description that needs more than one line to be read in the diagram card" }] }\n')).plan!;
    const plain = layoutDiagram(plan, { rem: REM, measure });
    const withThumb = layoutDiagram(plan, { rem: REM, measure, thumbs: { A1: { w: 128, h: 64 } } });
    expect(plain.nodes['A2']!.desc.length).toBeGreaterThan(1);
    expect(plain.nodes['A2']!.h).toBeGreaterThan(plain.nodes['A1']!.h);
    const th = withThumb.nodes['A1']!.thumb!;
    expect(th.w / th.h).toBeCloseTo(2, 1);
    expect(withThumb.nodes['A1']!.h).toBeGreaterThan(plain.nodes['A1']!.h);
  });

  it('is fast enough for big plans', () => {
    const plan = randomPlan(12, 25, 3, 0.25);
    const t0 = performance.now();
    layoutDiagram(plan, { rem: REM, measure });
    expect(performance.now() - t0).toBeLessThan(1500);
  });

  /* AP2_CARGA_FLUIDA */
  it('in slices, gives the same layout and lets the browser in between', async () => {
    const plan = randomPlan(12, 25, 3, 0.25);
    const whole = layoutDiagram(plan, { rem: REM, measure });
    let pauses = 0;
    let longest = 0;
    let since = performance.now();
    const sliced = await layoutDiagramSliced(plan, { rem: REM, measure }, {
      sliceMs: 0,
      pause: async () => {
        longest = Math.max(longest, performance.now() - since);
        pauses++;
        await Promise.resolve();
        since = performance.now();
      },
    });
    expect(JSON.stringify(sliced)).toBe(JSON.stringify(whole));
    // Many pauses, and no piece of work between two of them long enough to freeze a page
    expect(pauses).toBeGreaterThan(Object.keys(whole.nodes).length);
    expect(longest).toBeLessThan(250);
  });

  it('in slices, stops when the inputs changed meanwhile', async () => {
    const plan = randomPlan(6, 10, 2, 0.25);
    const signal = { aborted: false };
    let pauses = 0;
    const out = await layoutDiagramSliced(plan, { rem: REM, measure }, {
      sliceMs: 0,
      signal,
      pause: async () => {
        if (++pauses === 3) signal.aborted = true;
      },
    });
    expect(out).toBeNull();
    expect(pauses).toBe(3);
  });

  it('in slices, pauses only once a slice has run for its time', async () => {
    const plan = randomPlan(6, 10, 2, 0.25);
    let t = 0;
    let pauses = 0;
    // A clock that only moves when read: a long slice never pauses, a zero one pauses at every step
    const long = await layoutDiagramSliced(plan, { rem: REM, measure }, { sliceMs: 1e9, now: () => t++, pause: async () => void pauses++ });
    expect(long).not.toBeNull();
    expect(pauses).toBe(0);
  });

  it('has an empty layout to show while a big plan is prepared', () => {
    const e = emptyLayout(REM);
    expect(e.rem).toBe(REM);
    expect(Object.keys(e.nodes)).toEqual([]);
    expect(e.edges).toEqual([]);
    expect(e.metrics.cardW).toBeGreaterThan(0);
  });
});
