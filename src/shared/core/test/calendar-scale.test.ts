import { describe, expect, it } from 'vitest';
import { loadPlanDocument, loadPlanText, readPlanText, renderYaml } from '../src/file/index.ts';
import {
  applyOps,
  buildIdentityIndex,
  buildPlanIndex,
  buildRealSummary,
  buildTimeline,
  evaluatePlan,
  listAffected,
  planIntent,
  removeIndexNode,
  renameIndexKey,
  updateIndexEdges,
  type CompiledPlan,
  type Intent,
  type NodeRecord,
} from '../src/index.ts';
import { describeIssues, loadYaml, planWith } from './helpers.ts';
import { FORMAT_VERSION } from '@plan/config';

const NOW = new Date('2026-11-10T12:00:00');

function compile(lines: string, extra = ''): CompiledPlan {
  const r = loadYaml(planWith(lines, extra), NOW);
  if (!r.plan) throw new Error(describeIssues(r));
  return r.plan;
}
function apply(plan: CompiledPlan, state: Record<string, NodeRecord>, intents: Intent[]): Record<string, NodeRecord> {
  let s = state;
  for (const intent of intents) {
    const r = planIntent(plan, evaluatePlan(plan, s, NOW), intent);
    if (r.rejected) throw new Error(`${intent.type} ${intent.nodeId}: ${r.msg.code}`);
    s = applyOps(s, r.ops, NOW.toISOString());
  }
  return s;
}

const CONVERGE = (decisionDate = '', selection = 'single') => `  - id: L
    name: Line
    goal: E
    steps:
      - { id: A, title: Prepare, date: "2026-11-12" }
      - { id: DEC, title: Choose a supplier, type: decision, selection: ${selection}, requires: A, options: [One, Two, Three]${decisionDate ? `, date: "${decisionDate}"` : ''} }
      - { id: B, title: Supplier one, requires: "DEC=«One»", date: "2026-11-14" }
      - { id: C, title: Supplier two, requires: "DEC=«Two»", date: "2026-11-15" }
      - { id: D, title: Supplier three, requires: "DEC=«Three»", date: "2026-11-16" }
      - { id: E, title: Hand in, requires: B or C or D, date: "2026-11-20" }
      - { id: ONLY_B, title: Only with one, requires: B, date: "2026-11-17" }
`;

describe('real summary of the calendar (REQ_CALENDAR_REAL, REQ_CALENDAR_CONVERGENCE)', () => {
  it('A → {B, C, D} → E: shows A, an undated «Decide for E» and E; hides the branches that are only possible', () => {
    const plan = compile(CONVERGE());
    const ev = evaluatePlan(plan, {}, NOW);
    const r = buildRealSummary(plan, ev, buildTimeline(plan, ev));
    expect(r.entries.map((e) => e.node)).toEqual(['A', 'E']);
    expect(r.decisions).toEqual([]);
    expect(r.undated).toEqual([expect.objectContaining({ key: `decide:${plan.nodes['DEC']!.uid}:${plan.nodes['E']!.uid}`, decision: 'DEC', destination: 'E', date: null, options: ['One', 'Two', 'Three'] })]);
    expect(r.commitment['B']?.level).toBe('possible');
    expect(r.commitment['E']).toEqual({ level: 'confirmed', awaits: 'DEC' });
  });

  it('uses the real date of the decision when it has one (never a fictitious time)', () => {
    const plan = compile(CONVERGE('2026-11-13'));
    const ev = evaluatePlan(plan, {}, NOW);
    const r = buildRealSummary(plan, ev, buildTimeline(plan, ev));
    expect(r.decisions.map((d) => [d.decision, d.date?.date.getDate()])).toEqual([['DEC', 13]]);
    // The decision is shown through its synthetic entry, once (deduplicated by decision + destination)
    expect(r.entries.filter((e) => e.node === 'DEC')).toEqual([]);
  });

  it('once decided, the chosen route is confirmed; done steps and other branches leave the summary', () => {
    const plan = compile(CONVERGE());
    const s = apply(plan, {}, [
      { type: 'check', nodeId: 'A' },
      { type: 'choose', nodeId: 'DEC', option: 'Two' },
    ]);
    const ev = evaluatePlan(plan, s, NOW);
    const r = buildRealSummary(plan, ev, buildTimeline(plan, ev));
    expect(r.entries.map((e) => e.node)).toEqual(['C', 'E']);
    expect(r.undated).toEqual([]);
  });

  it('multiple decisions: the chosen options are confirmed while the decision is open; a discarded branch is out', () => {
    const plan = compile(CONVERGE('', 'multiple'));
    const s = apply(plan, {}, [
      { type: 'check', nodeId: 'A' },
      { type: 'choose-many', nodeId: 'DEC', options: ['One'] },
      { type: 'discard', nodeId: 'DEC', option: 'Three' },
    ]);
    const ev = evaluatePlan(plan, s, NOW);
    const r = buildRealSummary(plan, ev, buildTimeline(plan, ev));
    expect(r.entries.map((e) => e.node)).toEqual(['B', 'ONLY_B', 'E']);
    expect(r.commitment['C']?.level).toBe('possible');
    expect(r.commitment['D']?.level).toBe('out');
  });

  it('a destination that needs every branch together (AND) keeps all its requirements; one that does not converge stays possible', () => {
    const plan = compile(`  - id: L
    name: L
    goal: E
    steps:
      - { id: B, title: B }
      - { id: C, title: C }
      - { id: E, title: All together, requires: B and C }
      - { id: DEC, title: Decide, type: decision, options: [Yes, No] }
      - { id: SI, title: Si, requires: "DEC=«Yes»" }
      - { id: ONLY_IF, title: Only if, requires: SI }
`);
    const ev = evaluatePlan(plan, {}, NOW);
    const r = buildRealSummary(plan, ev, []);
    expect(['B', 'C', 'E'].map((x) => r.commitment[x]?.level)).toEqual(['confirmed', 'confirmed', 'confirmed']);
    expect(r.commitment['ONLY_IF']).toEqual({ level: 'possible', awaits: null });
  });
});

describe('dates counted in business days from a completion (REQ_DATES_BUSINESS_DAYS)', () => {
  const lines = `  - id: L
    name: Line
    goal: TERM
    steps:
      - { id: PAPERWORK, title: Hand in the paperwork }
      - { id: OTHER, title: Another requirement }
      - { id: BOTH, type: milestone, title: Both ready, requires: PAPERWORK and OTHER }
      - { id: TERM, title: Answer, requires: PAPERWORK, date: "PAPERWORK.done + 5 bd" }
      - { id: GROUP_SET, title: From both, requires: BOTH, date: "BOTH.done + 1 bd" }
`;
  const holidays = 'plan:\n  title: Test\n  start: "2026-11-04"\n  holidays: ["2026-11-16"]\n';
  const plan = (() => {
    const r = loadPlanText(`format: ${FORMAT_VERSION}\n${holidays}lines:\n${lines}`, { now: NOW });
    if (!r.plan) throw new Error(describeIssues(r));
    return r.plan;
  })();
  const doneAt = (iso: string): NodeRecord => ({ checked: true, choice: null, value: null, iteration: 0, doneAt: iso, failedAck: null, updatedAt: null });

  it('stays pending while the requirement is not done; counts from the day after, skipping weekends and holidays', () => {
    expect(evaluatePlan(plan, {}, NOW).nodes['TERM']?.timing.scheduled).toBeNull();
    // Friday 13 → Mon 16 is a holiday → 17, 18, 19, 20, 23
    const ev = evaluatePlan(plan, { PAPERWORK: doneAt(new Date('2026-11-13T16:00:00').toISOString()) }, NOW);
    expect(ev.nodes['TERM']?.timing.scheduled?.date.toDateString()).toBe(new Date('2026-11-23T00:00:00').toDateString());
  });

  it('a correction of the completion recalculates the date', () => {
    const ev = evaluatePlan(plan, { PAPERWORK: doneAt(new Date('2026-11-12T16:00:00').toISOString()) }, NOW);
    // Thursday 12 → 13, (16 holiday), 17, 18, 19, 20
    expect(ev.nodes['TERM']?.timing.scheduled?.date.toDateString()).toBe(new Date('2026-11-20T00:00:00').toDateString());
  });

  it('a joint condition counts from the instant that completes all of it', () => {
    const ev = evaluatePlan(plan, { PAPERWORK: doneAt(new Date('2026-11-10T09:00:00').toISOString()), OTHER: doneAt(new Date('2026-11-12T09:00:00').toISOString()) }, NOW);
    expect(ev.nodes['BOTH']?.done).toBe(true);
    expect(ev.dates.field('BOTH', 'done')?.date.toISOString()).toBe(new Date('2026-11-12T09:00:00').toISOString());
    expect(ev.nodes['GROUP_SET']?.timing.scheduled?.date.toDateString()).toBe(new Date('2026-11-13T00:00:00').toDateString());
  });
});

describe('private sections of a full export (owner request «Shared links, notes, YAML and Word»)', () => {
  const uid = (c: string) => c.repeat(64);
  const PRIVATE = `private:
  shares:
    - { token: "abcd1234efgh5678", label: "For my sister", tabs: all, created_at: "2026-11-01T10:00:00Z", expires_at: null, revoked_at: "2026-11-05T10:00:00Z" }
  notes:
    - { uid: "${uid('N')}", body: "Call the bank", created_at: "2026-11-01T10:00:00Z", updated_at: "2026-11-02T10:00:00Z", archived_at: null }
`;
  it('are read apart from the plan (never stored in the plan document), sanitized, and written back on a full export', () => {
    const r = loadYaml(planWith(`  - { id: L, name: L, goal: A, steps: [{ id: A, title: One }] }\n`, '').replace('lines:', `${PRIVATE}lines:`), NOW);
    expect(r.ok, describeIssues(r)).toBe(true);
    expect(r.privateSections?.shares[0]).toMatchObject({ token: 'abcd1234efgh5678', revokedAt: '2026-11-05T10:00:00.000Z' });
    expect(r.privateSections?.notes[0]?.body).toBe('Call the bank');
    expect((r.document as unknown as Record<string, unknown>)['private']).toBeUndefined();
    const yaml = renderYaml(r.document!, { privateSections: r.privateSections });
    const back = loadYaml(yaml, NOW);
    expect(back.privateSections).toEqual(r.privateSections);
    // A plain download never includes them
    expect(renderYaml(r.document!)).not.toMatch(/private:/);
  });

  it('an invalid entry is left out with a warning; the plan is not affected', () => {
    const r = loadYaml(planWith(`  - { id: L, name: L, goal: A, steps: [{ id: A, title: One }] }\n`).replace('lines:', `private:\n  shares:\n    - { token: "../etc", tabs: all, created_at: "2026-11-01T10:00:00Z" }\nlines:`), NOW);
    expect(r.ok).toBe(true);
    expect(r.issues.find((i) => i.code === 'private-invalid')).toMatchObject({ severity: 'warning' });
    expect(r.privateSections?.shares).toEqual([]);
  });
});

/** A synthetic plan: `n` steps in lines of `perLine`, every step requiring the previous one (long chains) */
function synthetic(n: number, perLine = 128): string {
  const out: string[] = [];
  for (let l = 0; l * perLine < n; l++) {
    out.push(`  - id: L${l}\n    name: Line ${l}\n    steps:`);
    for (let i = 0; i < perLine && l * perLine + i < n; i++) {
      const k = l * perLine + i;
      out.push(`      - { id: S${k}, title: "Step ${k}"${i ? `, requires: S${k - 1}` : l ? `, requires: S${k - perLine}` : ''} }`);
    }
  }
  return planWith(`${out.join('\n')}\n`);
}

describe('large plans (REQ_SCALE_DATA)', () => {
  it('reads, validates, compiles, evaluates and indexes 16 384 nodes in one file within a generous budget (timings recorded)', () => {
    const text = synthetic(16_384);
    const t: Record<string, number> = {};
    let t0 = performance.now();
    const read = readPlanText(text);
    t['read'] = performance.now() - t0;
    t0 = performance.now();
    const loaded = loadPlanDocument(read.doc, { now: NOW });
    t['validate'] = performance.now() - t0;
    expect(loaded.ok, describeIssues(loaded).slice(0, 300)).toBe(true);
    t0 = performance.now();
    const ev = evaluatePlan(loaded.plan!, {}, NOW);
    t['evaluate'] = performance.now() - t0;
    t0 = performance.now();
    const index = buildPlanIndex(loaded.plan!);
    t['index'] = performance.now() - t0;
    expect(Object.keys(ev.nodes)).toHaveLength(16_385);
    expect(index.idByUid.size).toBe(16_385);
    console.info(
      `REQ_SCALE_DATA 16384 nodes: ${Object.entries(t)
        .map(([k, v]) => `${k} ${Math.round(v)} ms`)
        .join(', ')}`,
    );
    // Generous budget (shared CI machines): the whole pipeline under 60 s
    expect(Object.values(t).reduce((a, b) => a + b, 0)).toBeLessThan(60_000);
  }, 120_000);

  it('5 001 nodes: a small edit updates the indexes incrementally and lists only the affected steps', () => {
    const r = loadPlanText(synthetic(5_001, 100), { now: NOW });
    expect(r.ok).toBe(true);
    const plan = r.plan!;
    let t0 = performance.now();
    const index = buildPlanIndex(plan);
    const full = performance.now() - t0;
    t0 = performance.now();
    // S4999 now also requires S10: one edge, and the steps affected by a change of S4998
    updateIndexEdges(index, { add: [['S10', 'S4999']] });
    const affected = listAffected(index, ['S4998']);
    const incremental = performance.now() - t0;
    // (S5000 starts line 50: it requires S4900, not S4999)
    expect(affected.sort()).toEqual(['S4998', 'S4999']);
    expect(listAffected(index, ['S10']).length).toBeGreaterThan(80);
    expect(index.incoming.get('S4999')).toEqual(new Set(['S4998', 'S10']));
    renameIndexKey(index, 'S4999', 'LAST');
    expect(index.uidById.get('LAST')).toBe(plan.nodes['S4999']!.uid);
    expect(index.outgoing.get('S4998')?.has('LAST')).toBe(true);
    removeIndexNode(index, 'LAST');
    expect(index.outgoing.get('S4998')?.size).toBe(0);
    expect(index.outgoing.get('S10')?.has('LAST')).toBe(false);
    const ids = buildIdentityIndex(r.definition!);
    expect(ids.duplicates).toEqual([]);
    expect(ids.stepUid.get('S10')).toBe(plan.nodes['S10']!.uid);
    expect(ids.byUid.get(r.definition!.lanes[0]!.uid)).toEqual({ kind: 'line', id: 'L0' });
    console.info(`REQ_SCALE_DATA 5001 nodes: full index ${full.toFixed(1)} ms, incremental edit ${incremental.toFixed(2)} ms`);
  }, 120_000);
});
