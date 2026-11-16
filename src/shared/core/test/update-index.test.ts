import { describe, expect, it } from 'vitest';
import { makeCtx } from '../src/file/ctx.ts';
import type { PlanDocument } from '../src/file/document.ts';
import { mergeUpdate } from '../src/file/update.ts';
import { legacyMergeUpdate } from './legacy/update.legacy.ts';

/**
 * REQ_UPDATE_NO_DELETE, REQ_SCALE_DATA: the indexed matching of an update gives exactly what the
 * former quadratic one gave (same document, same report, same source paths) on varied updates —
 * moves, renames, steps without uid matched by key in their line or anywhere, repeated entries,
 * new lines — and stays fast on a large plan.
 */

type Obj = Record<string, unknown>;

/** A deterministic pseudo-random generator (mulberry32) */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function currentPlan(lines: number, steps: number): PlanDocument {
  return {
    plan: { title: 'Current', uid: 'P'.repeat(16) },
    lines: Array.from({ length: lines }, (_, l) => ({
      id: `L${l}`,
      uid: `line${String(l).padStart(12, '0')}`,
      name: `Line ${l}`,
      steps: Array.from({ length: steps }, (_, s) => ({ id: `S${l}_${s}`, uid: `step${String(l * steps + s).padStart(12, '0')}`, title: `Step ${l}.${s}` })),
    })),
  } as unknown as PlanDocument;
}

/** An update file with every kind of match: by uid (moves, renames), by key in its line or anywhere, new steps and lines */
function randomUpload(doc: PlanDocument, rnd: () => number): Obj {
  const all = doc.lines.flatMap((l) => l.steps.map((s) => ({ line: l.id, step: s })));
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;
  const lineCount = doc.lines.length + 1;
  const out: Array<{ id: string; uid?: string; name: string; steps: Obj[] }> = [];
  for (let li = 0; li < lineCount; li++) {
    const known = doc.lines[li];
    const steps: Obj[] = [];
    const n = Math.floor(rnd() * 6);
    for (let k = 0; k < n; k++) {
      const target = pick(all);
      const r = rnd();
      if (r < 0.25) steps.push({ uid: target.step.uid, id: target.step.id, title: `Moved ${k}` });
      else if (r < 0.4) steps.push({ uid: target.step.uid, id: `R${li}_${k}`, title: 'Renamed' });
      else if (r < 0.55) steps.push({ id: target.step.id, title: 'By key (no uid)' });
      else if (r < 0.65) steps.push({ uid: `fresh${li}${k}`.padEnd(16, 'x'), id: target.step.id, title: 'Unknown uid, known key' });
      else if (r < 0.75) steps.push({ id: `S${li}_${k}`, title: 'Key of this line maybe' });
      else if (r < 0.85 && steps.length) steps.push({ ...(steps[steps.length - 1] as Obj), title: 'Repeated entry' });
      else steps.push({ id: `NEW${li}_${k}`, title: 'Brand new' });
    }
    out.push(known ? { id: known.id, ...(rnd() < 0.5 ? { uid: known.uid } : {}), name: `${known.name}*`, steps } : { id: `LNEW${li}`, name: 'New line', steps });
  }
  return { format: 1, mode: 'update', lines: out };
}

function sourcesOf(doc: Obj, source: (p: Array<string | number>) => unknown): unknown[] {
  const lines = (doc['lines'] as Array<{ steps: unknown[] }>) ?? [];
  return lines.flatMap((l, li) => [source(['lines', li, 'name']), ...l.steps.flatMap((_, si) => [source(['lines', li, 'steps', si]), source(['lines', li, 'steps', si, 'title'])])]);
}

describe('indexed update matching', () => {
  it('gives the same result as the former matching on many varied updates', () => {
    const rnd = random(20261113);
    for (let round = 0; round < 300; round++) {
      const doc = currentPlan(1 + Math.floor(rnd() * 4), 1 + Math.floor(rnd() * 6));
      const upload = randomUpload(doc, rnd);
      const a = mergeUpdate(doc, structuredClone(upload), makeCtx());
      const b = legacyMergeUpdate(doc, structuredClone(upload), makeCtx());
      expect(a.doc, `round ${round}`).toEqual(b.doc);
      expect(a.report, `round ${round}`).toEqual(b.report);
      expect([a.replaced, a.added, a.removed]).toEqual([b.replaced, b.added, b.removed]);
      expect(sourcesOf(a.doc, a.source)).toEqual(sourcesOf(b.doc, b.source));
    }
  });

  it('merges a large update (every step moved to the next line) in linear time', () => {
    const doc = currentPlan(20, 1000);
    const lines = doc.lines.map((l, li) => {
      const next = doc.lines[(li + 1) % doc.lines.length];
      return { id: l.id, name: l.name, steps: (next?.steps ?? []).map((s) => ({ uid: s.uid, id: s.id, title: `${s.title} (moved)` })) };
    });
    const started = performance.now();
    const r = mergeUpdate(doc, { format: 1, mode: 'update', lines }, makeCtx());
    const took = performance.now() - started;
    expect(r.report.moved).toHaveLength(20_000);
    const merged = r.doc['lines'] as Array<{ id: string; steps: Array<{ id: string }> }>;
    expect(merged[0]?.steps.map((s) => s.id).slice(0, 2)).toEqual(['S1_0', 'S1_1']);
    expect(merged.every((l) => l.steps.length === 1000)).toBe(true);
    // About 0.1 s; the former matching took about 4 s here (every step looked for across 20 000)
    expect(took).toBeLessThan(2000);
  });
});
