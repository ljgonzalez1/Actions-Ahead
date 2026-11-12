import { RENDER_PHASES } from '@plan/config';
import { evaluatePlan, layoutDiagram, type CompiledPlan } from '@plan/core';
import { loadPlanDocument, loadPlanText, readPlanText } from '@plan/core/file';
import { describe, expect, it } from 'vitest';
import { cullRect, visibleIn } from '../src/views/diagram/cull.ts';
import { neighboursOf } from '../src/views/diagram/neighbours.ts';
import { indexLayout, visibleWithIndex } from '../src/views/diagram/spatialIndex.ts';
import { syntheticPlanText } from './synthetic.ts';

/**
 * AP2_ESCALA_MEDIR_NODOS, AP2_ESCALA_CARGA_LOTES, AP2_ESCALA_RENDER, AP2_ESCALA_QA: measuring what
 * grows with the number of steps, stage by stage (read, parse, validate+compile, evaluate, layout,
 * index, culling while panning) for 1 000, 5 001 and 20 000 steps with the same density of
 * connections, and 5 001 again with heavy content; plus the step with 100 requirements and 50
 * successors. Node (no browser here): the drawing itself is not measured by this file.
 *
 * The suite checks correctness and coarse ceilings only (5 001 steps). `AP_BENCH=1 npx vitest run
 * test/scale.test.ts` prints the whole table (the numbers of docs/v0.8.1/reports/diagram.md); with
 * NODE_OPTIONS=--expose-gc it also gives the heap kept by each size.
 */

const measure = (t: string) => t.length * 7;
const NOW = new Date('2026-11-05T12:00:00Z');
/** Node's process (the app's types are the browser's) */
const nodeProcess = (globalThis as unknown as { process?: { env: Record<string, string | undefined>; memoryUsage: () => { heapUsed: number } } }).process;
const bench = nodeProcess?.env['AP_BENCH'] === '1';
const heapUsed = (): number => nodeProcess?.memoryUsage().heapUsed ?? 0;

const ms = (t0: number) => Math.round((performance.now() - t0) * 10) / 10;

function stages(n: number, heavy = false) {
  const text = syntheticPlanText(n, { crossEvery: 4, heavy });
  // Heap figures are only meaningful with NODE_OPTIONS=--expose-gc (a collection before each reading)
  const gc = (globalThis as { gc?: () => void }).gc;
  gc?.();
  const heap0 = heapUsed();
  let t = performance.now();
  const read = readPlanText(text);
  const tRead = ms(t);
  t = performance.now();
  const loaded = loadPlanText(text, { now: NOW, maxSteps: Number.POSITIVE_INFINITY });
  const tLoad = ms(t);
  const plan = loaded.plan as CompiledPlan;
  t = performance.now();
  const again = loadPlanDocument(loaded.document, { now: NOW, maxSteps: Number.POSITIVE_INFINITY });
  const tDoc = ms(t);
  t = performance.now();
  const ev = evaluatePlan(plan, {}, NOW);
  const tEval = ms(t);
  t = performance.now();
  const layout = layoutDiagram(plan, { rem: 16, measure });
  const tLayout = ms(t);
  t = performance.now();
  const index = indexLayout(layout);
  const tIndex = ms(t);
  // Panning across the plan at zoom 0.6 on a 1366 × 587 screen: 40 views
  const views = Array.from({ length: 40 }, (_, i) => ({ x: -((i * layout.width) / 40) * 0.6, y: -((i * layout.height) / 40) * 0.6, k: 0.6 }));
  t = performance.now();
  let drawn = 0;
  for (const v of views) drawn += visibleWithIndex(layout, index, cullRect(v, 1366, 587))?.size ?? 0;
  const tCullIdx = ms(t) / views.length;
  t = performance.now();
  let drawnScan = 0;
  for (const v of views) drawnScan += visibleIn(layout, cullRect(v, 1366, 587))?.size ?? 0;
  const tCullScan = ms(t) / views.length;
  gc?.();
  const heapMb = gc ? Math.round(((heapUsed() - heap0) / 1e6) * 10) / 10 : NaN;
  // Kept alive until here, so the reading counts them
  void [read, loaded, again, ev, layout, index].length;
  return {
    n,
    heavy,
    yamlKb: Math.round(text.length / 1000),
    read: tRead,
    loadTotal: tLoad,
    validateCompile: tDoc,
    evaluate: tEval,
    layout: tLayout,
    index: tIndex,
    cullIndexed: Math.round(tCullIdx * 100) / 100,
    cullScan: Math.round(tCullScan * 100) / 100,
    drawnPerView: Math.round(drawn / views.length),
    heapMb,
    ok: !!read.doc && !!again.plan && drawn === drawnScan && Object.keys(ev.nodes).length >= n,
    stations: Object.keys(layout.nodes).length,
    tracks: layout.edges.length,
  };
}

describe('AP2_ESCALA_QA · more than 5 000 steps', () => {
  it('5 001 steps: every stage completes, culling with the index matches the plain scan and draws a bounded part', () => {
    const r = stages(5001);
    expect(r.ok).toBe(true);
    expect(r.stations).toBeGreaterThanOrEqual(5001);
    // What is drawn while panning is a small part of the plan (the culling works at this size)
    expect(r.drawnPerView).toBeLessThan((r.stations + r.tracks) / 4);
    // Coarse ceilings (a slow CI machine): the index answers a view in far less than a frame
    expect(r.cullIndexed).toBeLessThan(16);
    expect(r.cullIndexed).toBeLessThanOrEqual(r.cullScan + 1);
    // The plan is drawn in stages from this size on
    expect(r.stations).toBeGreaterThan(RENDER_PHASES.minNodes);
  }, 120_000);

  it('a step with 100 requirements and 50 successors in a plan of 5 001: its neighbours at once', () => {
    const plan = loadPlanText(syntheticPlanText(5001, { hub: { requires: 100, successors: 50 } }), { now: NOW, maxSteps: Number.POSITIVE_INFINITY }).plan as CompiledPlan;
    const t = performance.now();
    const n = neighboursOf({ plan, ev: null, tabs: [], lineTabs: {}, outside: null }, 'HUB');
    const took = performance.now() - t;
    expect(n.requires).toHaveLength(100);
    expect(n.successors).toHaveLength(50);
    expect(took).toBeLessThan(250);
  }, 120_000);

  it.runIf(bench)(
    'prints the table of the stages (1 000, 5 001, 20 000; 5 001 heavy)',
    () => {
      const rows = [stages(1000), stages(5001), stages(5001, true), stages(20000)];
      console.table(rows.map(({ ok: _ok, ...r }) => r));
      expect(rows.every((r) => r.ok)).toBe(true);
    },
    600_000,
  );
});
