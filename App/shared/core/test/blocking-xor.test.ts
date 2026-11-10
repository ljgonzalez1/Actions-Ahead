import { describe, expect, it } from 'vitest';
import { applyOps, evaluatePlan, planIntent, type CompiledPlan, type StateMap } from '../src/index.ts';
import { loadPlanText, renderYaml } from '../src/file/index.ts';

const uid = (char: string): string => char.repeat(64);
const U = { p: uid('p'), a: uid('a'), b: uid('b'), c: uid('c'), d: uid('d'), one: uid('l'), two: uid('m') };
const local = (hour: number, minute = 0): Date => new Date(2026, 10, 10, hour, minute);
const planText = (aExtra = '', bExtra = '', cExtra = '') => `format: 8
plan:
  uid: ${U.p}
  title: Control de acceso
  start: '2026-11-01'
lines:
  - uid: ${U.one}
    id: AREA
    name: Controladores
    goal: A
    steps:
      - uid: ${U.a}
        id: A
        title: A
${aExtra}      - uid: ${U.b}
        id: B
        title: B
${bExtra}  - uid: ${U.two}
    id: DEST
    name: Destinos
    goal: D
    steps:
      - uid: ${U.c}
        id: C
        title: C
${cExtra}      - uid: ${U.d}
        id: D
        title: D
`;
const block = (targets: string, reason = 'Corredor ocupado', when = 'doing', dates = '') => `        blocks:
          targets:
${targets}          reason: ${reason}
          when: ${when}
${dates}`;
const xor = (group = 'shared-corridor', when = 'doing', dates = '') => `        xor:
          group: ${group}
          when: ${when}
${dates}`;
const targetStep = (uid: string) => `            - step: ${uid}\n`;
const targetLine = (uid: string) => `            - line: ${uid}\n`;
const window = "          from: '2026-11-10 10:00'\n          until: '2026-11-10 12:00'\n";

const read = (text: string): { plan: CompiledPlan; document: NonNullable<ReturnType<typeof loadPlanText>['document']> } => {
  const result = loadPlanText(text, { now: local(9) });
  expect(result.issues.filter((i) => i.severity === 'error' || i.severity === 'fatal')).toEqual([]);
  expect(result.plan).not.toBeNull();
  expect(result.document).not.toBeNull();
  return { plan: result.plan!, document: result.document! };
};
const apply = (plan: CompiledPlan, state: StateMap, id: string, phase: 'doing' | 'cancelled' | null, now = local(11)): StateMap => {
  const result = planIntent(plan, evaluatePlan(plan, state, now), { type: 'phase', nodeId: id, phase });
  expect(result.rejected).not.toBe(true);
  return applyOps(state, result.ops, now.toISOString());
};

describe('directed event blockers and mutually exclusive groups', () => {
  it('blocks by stable step UID without depending on topological order, and releases on completion', () => {
    const { plan, document } = read(planText(block(targetStep(U.c))));
    let state: StateMap = {};
    state = apply(plan, state, 'A', 'doing');
    expect(evaluatePlan(plan, state, local(11)).nodes['C']?.status).toBe('blocked');
    expect(evaluatePlan(plan, state, local(11)).nodes['C']?.blockedBy[0]).toMatchObject({ kind: 'event', controller: 'A', reason: 'Corredor ocupado' });
    const denied = planIntent(plan, evaluatePlan(plan, state, local(11)), { type: 'check', nodeId: 'C' });
    expect(denied.rejected).toBe(true);
    const completed = planIntent(plan, evaluatePlan(plan, state, local(11)), { type: 'check', nodeId: 'A' });
    state = applyOps(state, completed.ops, local(11).toISOString());
    expect(evaluatePlan(plan, state, local(11)).nodes['C']?.status).toBe('available');
    const rendered = renderYaml(document);
    expect(rendered).toContain('blocks:');
    expect(rendered).toContain(U.c);
    expect(read(rendered).plan.nodes['A']?.blocks?.targets).toEqual([{ kind: 'step', uid: U.c }]);
  });

  it('allows a controller to block its own line without blocking itself', () => {
    const { plan } = read(planText(block(targetLine(U.one))));
    const state = apply(plan, {}, 'A', 'doing');
    const ev = evaluatePlan(plan, state, local(11));
    expect(ev.nodes['A']?.status).toBe('available');
    expect(ev.nodes['B']?.status).toBe('blocked');
    expect(ev.nodes['C']?.status).toBe('available');
    const released = apply(plan, state, 'A', null);
    expect(evaluatePlan(plan, released, local(11)).nodes['B']?.status).toBe('available');
  });

  it('combines independent sources; cancelled or completed sources no longer block', () => {
    const { plan } = read(planText(block(targetStep(U.c)), block(targetStep(U.c))));
    let state = apply(plan, {}, 'A', 'doing');
    state = apply(plan, state, 'B', 'doing');
    expect(evaluatePlan(plan, state, local(11)).nodes['C']?.blockedBy).toHaveLength(2);
    state = apply(plan, state, 'A', null);
    expect(evaluatePlan(plan, state, local(11)).nodes['C']?.blockedBy).toHaveLength(1);
    state = apply(plan, state, 'B', 'cancelled');
    expect(evaluatePlan(plan, state, local(11)).nodes['C']?.status).toBe('available');
  });

  it('applies time windows only in [from, until), never before or at the end', () => {
    const { plan } = read(planText(block(targetStep(U.c), 'Programado', 'window', window)));
    expect(evaluatePlan(plan, {}, local(9, 59)).nodes['C']?.status).toBe('available');
    expect(evaluatePlan(plan, {}, local(10)).nodes['C']?.status).toBe('blocked');
    expect(evaluatePlan(plan, {}, local(11, 59)).nodes['C']?.status).toBe('blocked');
    expect(evaluatePlan(plan, {}, local(12)).nodes['C']?.status).toBe('available');
    expect(evaluatePlan(plan, { A: { checked: false, choice: null, phase: 'cancelled', value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: null } }, local(11)).nodes['C']?.status).toBe('available');
  });

  it('blocks a second XOR claimant until the first releases the resource', () => {
    const { plan } = read(planText(xor(), xor()));
    let state = apply(plan, {}, 'A', 'doing');
    const occupied = evaluatePlan(plan, state, local(11));
    expect(occupied.xorOccupants['shared-corridor']).toEqual(['A']);
    expect(occupied.nodes['B']?.blockReason).toMatchObject({ kind: 'xor', controller: 'A', group: 'shared-corridor' });
    expect(planIntent(plan, occupied, { type: 'phase', nodeId: 'B', phase: 'doing' }).rejected).toBe(true);
    state = apply(plan, state, 'A', null);
    state = apply(plan, state, 'B', 'doing');
    expect(evaluatePlan(plan, state, local(11)).xorOccupants['shared-corridor']).toEqual(['B']);
  });

  it('detects contradictory imported XOR occupancy rather than choosing a winner', () => {
    const { plan } = read(planText(xor(), xor()));
    const record = { checked: false, choice: null, phase: 'doing' as const, value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: null };
    const ev = evaluatePlan(plan, { A: record, B: record }, local(11));
    expect(ev.xorConflicts['shared-corridor']).toEqual(['A', 'B']);
    expect(ev.nodes['A']?.blockedBy.some((b) => b.kind === 'xor-conflict')).toBe(true);
    expect(ev.nodes['B']?.blockedBy.some((b) => b.kind === 'xor-conflict')).toBe(true);
  });

  it('does not retroactively undo a completed task when a new block starts', () => {
    const { plan } = read(planText(block(targetStep(U.c))));
    const checked = planIntent(plan, evaluatePlan(plan, {}, local(10)), { type: 'check', nodeId: 'C' });
    const state = applyOps({}, checked.ops, local(10).toISOString());
    const doing = apply(plan, state, 'A', 'doing');
    const ev = evaluatePlan(plan, doing, local(11));
    expect(ev.nodes['C']?.record.checked).toBe(true);
    expect(ev.nodes['C']?.done).toBe(true);
  });

  it('rejects unknown destination UIDs, block cycles, invalid windows and overlapping scheduled XOR leases', () => {
    const cases = [
      planText(block(targetStep(uid('z')))),
      planText(block(targetStep(U.b)), block(targetStep(U.a))),
      planText(block(targetStep(U.c), 'Tiempo', 'window', "          from: '2026-11-10 13:00'\n          until: '2026-11-10 12:00'\n")),
      planText(xor('g', 'window', window), xor('g', 'window', window)),
    ];
    for (const text of cases) {
      const result = loadPlanText(text, { now: local(9) });
      expect(result.ok).toBe(false);
      expect(result.issues.some((issue) => issue.severity === 'fatal' || issue.severity === 'error')).toBe(true);
    }
  });
});
