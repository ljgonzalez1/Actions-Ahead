import { describe, expect, it } from 'vitest';
import { checkEditOps, planEdit } from '../src/edit/index.ts';
import { renderYaml } from '../src/file/index.ts';
import { applyOps, buildOccurrenceEntries, canMoveGroup, evaluateGroups, evaluatePlan, listGroupSteps, planIntent, previewGroupDelete, type CompiledPlan, type Intent, type NodeRecord } from '../src/index.ts';
import { describeIssues, loadYaml, planWith } from './helpers.ts';

const NOW = new Date('2026-11-12T20:00:00Z');

function load(lines: string, extra = '', now = NOW) {
  return loadYaml(planWith(lines, extra), now);
}
function compile(lines: string, extra = ''): CompiledPlan {
  const r = load(lines, extra);
  if (!r.plan) throw new Error(describeIssues(r));
  return r.plan;
}
function apply(plan: CompiledPlan, state: Record<string, NodeRecord>, intents: Intent[], now = NOW): Record<string, NodeRecord> {
  let s = state;
  for (const intent of intents) {
    const r = planIntent(plan, evaluatePlan(plan, s, now), intent);
    if (r.rejected) throw new Error(`${intent.type} ${intent.nodeId}: ${r.msg.code}`);
    s = applyOps(s, r.ops, now.toISOString());
  }
  return s;
}

const WALK = `  - id: SAL
    name: Salud
    goal: CAMINAR
    steps:
      - id: CAMINAR
        title: Caminar 30 minutos
        recurrence:
          every: 1 d
          from: "2026-11-09 07:00"
          zone: America/Santiago
          goal: { successes: 5, period: 1 w }
          exceptions:
            - { original: "2026-11-11 07:00", moved_to: "2026-11-11 19:00" }
      - { id: DESPUES, title: Después, requires: CAMINAR }
`;

describe('a recurring step: one node, its occurrences and its goal (AP2_REC_MODELO, AP2_REC_CUMPLIMIENTO, AP2_MATH_CUENTAS)', () => {
  it('is one node; each occurrence has its own result by its original key; the goal 5 of 7 is evaluated per week', () => {
    const plan = compile(WALK);
    expect(Object.keys(plan.nodes).filter((k) => k.startsWith('CAMINAR'))).toEqual(['CAMINAR']);
    const s = apply(plan, {}, [
      { type: 'occurrence', nodeId: 'CAMINAR', key: '2026-11-09T07:00', status: 'done' },
      { type: 'occurrence', nodeId: 'CAMINAR', key: '2026-11-10T07:00', status: 'done' },
      { type: 'occurrence', nodeId: 'CAMINAR', key: '2026-11-11T07:00', status: 'done' },
    ]);
    const ev = evaluatePlan(plan, s, NOW);
    expect(ev.nodes['CAMINAR']?.series?.goal).toMatchObject({ n: 5, m: 7, successes: 3, status: 'viable' });
    // A routine with a goal per period stays active: what requires it waits
    expect(ev.nodes['CAMINAR']?.done).toBe(false);
    // The same occurrence marked twice is one record (a retry or a correction updates it)
    const again = apply(plan, s, [{ type: 'occurrence', nodeId: 'CAMINAR', key: '2026-11-09T07:00', status: 'failed' }]);
    expect(Object.keys(again['CAMINAR']?.occurrences ?? {})).toHaveLength(3);
    expect(evaluatePlan(plan, again, NOW).nodes['CAMINAR']?.series?.goal?.successes).toBe(2);
  });

  it('checking it marks the occurrence of today (in the zone of the series); an unknown key is refused', () => {
    const plan = compile(WALK);
    // 20:00 UTC = 17:00 in Santiago (UTC-3 in November): today's occurrence is 2026-11-12 07:00
    const s = apply(plan, {}, [{ type: 'check', nodeId: 'CAMINAR' }]);
    expect(Object.keys(s['CAMINAR']?.occurrences ?? {})).toEqual(['2026-11-12T07:00']);
    expect(planIntent(plan, evaluatePlan(plan, {}, NOW), { type: 'occurrence', nodeId: 'CAMINAR', key: '2026-11-12T08:00', status: 'done' })).toMatchObject({ rejected: true, msg: { code: 'occurrence-unknown' } });
  });

  it('the calendar gets one entry per occurrence of [from, to), the moved one only on its new time (AP2_REC_CALENDARIO)', () => {
    const plan = compile(WALK);
    const ev = evaluatePlan(plan, {}, NOW);
    const week = buildOccurrenceEntries(plan, ev, new Date('2026-11-09T00:00:00-03:00'), new Date('2026-11-16T00:00:00-03:00'));
    expect(week).toHaveLength(7);
    const moved = week.find((e) => e.occurrence === '2026-11-11T07:00');
    expect(moved?.date.date.toISOString()).toBe('2026-11-11T22:00:00.000Z');
    // Far in the future and across the year boundary
    const jan = buildOccurrenceEntries(plan, ev, new Date('2027-12-31T00:00:00-03:00'), new Date('2028-01-02T00:00:00-03:00'));
    expect(jan.map((e) => e.occurrence)).toEqual(['2027-12-31T07:00', '2028-01-01T07:00']);
  });

  it('results survive an export → import cycle; a recurrence with «repeat» or on a decision is refused', () => {
    const r = load(WALK);
    const plan = r.plan!;
    const s = apply(plan, {}, [{ type: 'occurrence', nodeId: 'CAMINAR', key: '2026-11-10T07:00', status: 'done', at: '2026-11-10T10:40:00.000Z' }]);
    const yaml = renderYaml(r.document!, { states: { [plan.nodes['CAMINAR']!.uid]: s['CAMINAR'] } });
    expect(yaml).toMatch(/key: 2026-11-10 07:00/);
    const back = loadYaml(yaml, NOW);
    expect(back.ok, describeIssues(back)).toBe(true);
    expect(back.definition?.tasks.find((t) => t.id === 'CAMINAR')?.declared?.occurrences?.['2026-11-10T07:00']?.status).toBe('done');
    const withRepeat = load(WALK.replace('        title: Caminar 30 minutos\n', '        title: Caminar 30 minutos\n        repeat: 3\n'));
    expect(withRepeat.issues.find((i) => i.code === 'recurrence-invalid')?.params['reason']).toBe('with-repeat');
    const badZone = load(WALK.replace('zone: America/Santiago', 'zone: Marte/Olympus'));
    expect(badZone.issues.find((i) => i.code === 'recurrence-invalid')?.params['reason']).toBe('recurrence-zone-invalid');
    const badGoal = load(WALK.replace('goal: { successes: 5, period: 1 w }', 'goal: { successes: 8, of: 7, period: 1 w }'));
    expect(badGoal.issues.map((i) => i.code)).toContain('count-goal-invalid');
  });

  it('a finite series without goal is done when every occurrence is settled; with a goal over the series it fails when impossible', () => {
    const finite = compile(`  - id: L\n    name: L\n    goal: R\n    steps:\n      - { id: R, title: Tres veces, recurrence: { every: 1 d, from: "2026-11-09", count: 3, zone: UTC } }\n`);
    const s = apply(
      finite,
      {},
      ['2026-11-09', '2026-11-10', '2026-11-11'].map((key) => ({ type: 'occurrence' as const, nodeId: 'R', key, status: 'done' as const })),
    );
    expect(evaluatePlan(finite, s, NOW).nodes['R']?.done).toBe(true);
    const goal = compile(`  - id: L\n    name: L\n    goal: R\n    steps:\n      - { id: R, title: Dos de tres, recurrence: { every: 1 d, from: "2026-11-09", count: 3, zone: UTC, goal: { successes: 2 } } }\n`);
    const lost = apply(goal, {}, [
      { type: 'occurrence', nodeId: 'R', key: '2026-11-09', status: 'failed' },
      { type: 'occurrence', nodeId: 'R', key: '2026-11-10', status: 'failed' },
    ]);
    expect(evaluatePlan(goal, lost, NOW).nodes['R']).toMatchObject({ status: 'failed', failedBy: 'goal' });
    const won = apply(goal, {}, [
      { type: 'occurrence', nodeId: 'R', key: '2026-11-09', status: 'done' },
      { type: 'occurrence', nodeId: 'R', key: '2026-11-11', status: 'done' },
    ]);
    expect(evaluatePlan(goal, won, NOW).nodes['R']?.done).toBe(true);
  });
});

const RETRY = `  - id: L
    name: Línea
    goal: SIGUE
    steps:
      - { id: EXAMEN, title: Rendir el examen, retry: { exit: [SIGUE], max_attempts: 3 } }
      - { id: SIGUE, title: Matricularse, requires: EXAMEN }
`;

describe('retry loops on the same step with an exit (AP2_BUCLE_SALIDA, AP2_BUCLE_RECURRENTE)', () => {
  it('a failed attempt keeps the step pending with its history; success continues to the exit', () => {
    const plan = compile(RETRY);
    let s = apply(plan, {}, [{ type: 'attempt-failed', nodeId: 'EXAMEN' }]);
    let ev = evaluatePlan(plan, s, NOW);
    expect(ev.nodes['EXAMEN']).toMatchObject({ status: 'available', retry: { attempt: 2, failures: 1, max: 3, exhausted: false } });
    s = apply(plan, s, [{ type: 'check', nodeId: 'EXAMEN' }]);
    ev = evaluatePlan(plan, s, NOW);
    expect(ev.nodes['SIGUE']?.status).toBe('available');
    expect(s['EXAMEN']?.attempts?.map((a) => `${a.n}:${a.outcome}`)).toEqual(['1:failed', '2:done']);
  });

  it('the attempts are bounded: past the last one the step fails', () => {
    const plan = compile(RETRY);
    const s = apply(
      plan,
      {},
      [1, 2, 3].map(() => ({ type: 'attempt-failed' as const, nodeId: 'EXAMEN' })),
    );
    expect(evaluatePlan(plan, s, NOW).nodes['EXAMEN']).toMatchObject({ status: 'failed', failedBy: 'attempts' });
  });

  it('a loop without a valid exit is refused: no exit, an exit that does not require it, a condition that depends on the loop', () => {
    expect(load(RETRY.replace('retry: { exit: [SIGUE], max_attempts: 3 }', 'retry: { max_attempts: 3 }')).issues.map((i) => i.code)).toContain('retry-exit-missing');
    const notSuccessor = load(RETRY.replace('{ id: SIGUE, title: Matricularse, requires: EXAMEN }', '{ id: SIGUE, title: Matricularse }'));
    expect(notSuccessor.issues.find((i) => i.code === 'retry-exit-unreachable')?.params['reason']).toBe('not-successor');
    const loop = load(RETRY.replace('retry: { exit: [SIGUE], max_attempts: 3 }', 'retry: { until: SIGUE }'));
    expect(loop.issues.find((i) => i.code === 'retry-exit-unreachable')?.params['reason']).toBe('depends-on-loop');
    // An accidental cycle of requirements is still a cycle
    const cycle = load(`  - id: L\n    name: L\n    goal: A\n    steps:\n      - { id: A, title: A, requires: B }\n      - { id: B, title: B, requires: A }\n`);
    expect(cycle.issues.map((i) => i.code)).toContain('cycle');
  });

  it('exit by condition: the step completes by itself when its condition holds', () => {
    const plan = compile(`  - id: L\n    name: L\n    goal: B\n    steps:\n      - { id: OK, title: Aprobado }\n      - { id: A, title: Intentar, retry: { until: OK } }\n      - { id: B, title: Seguir, requires: A }\n`);
    const s = apply(plan, {}, [
      { type: 'attempt-failed', nodeId: 'A' },
      { type: 'check', nodeId: 'OK' },
    ]);
    expect(evaluatePlan(plan, s, NOW).nodes['A']?.done).toBe(true);
  });
});

const GROUPS = `  - id: L
    name: Línea
    goal: C
    steps:
      - { id: A, title: Uno, group: CAJA }
      - { id: B, title: Dos, group: SUB }
      - { id: C, title: Tres, group: SUBSUB, requires: A }
      - { id: D, title: Cuatro }
`;
const GROUP_DEFS = `groups:
  - { id: CAJA, name: Caja }
  - { id: SUB, name: Subcaja, parent: CAJA }
  - { id: SUBSUB, name: Sub-subcaja, parent: SUB }
  - { id: VACIA, name: Vacía }
`;

describe('groups inside groups (AP2_SUBOBJ_MODELO)', () => {
  it('containment is a tree apart from requirements; progress aggregates every level; an empty box is empty', () => {
    const plan = compile(GROUPS, GROUP_DEFS);
    expect(listGroupSteps(plan, 'CAJA').sort()).toEqual(['A', 'B', 'C']);
    // C requires A (a requirement) and is inside SUBSUB (containment): independent
    expect(plan.nodes['C']?.group).toBe('SUBSUB');
    const s = applyOps(
      {},
      [
        { nodeId: 'A', patch: { checked: true } },
        { nodeId: 'B', patch: { checked: true } },
      ],
      NOW.toISOString(),
    );
    const g = evaluateGroups(plan, evaluatePlan(plan, s, NOW));
    expect(g['CAJA']).toMatchObject({ status: 'active', progress: { done: 2, total: 3 } });
    expect(g['SUB']).toMatchObject({ status: 'active', progress: { done: 1, total: 2 } });
    expect(g['VACIA']?.status).toBe('empty');
    const all = applyOps(s, [{ nodeId: 'C', patch: { checked: true } }], NOW.toISOString());
    expect(evaluateGroups(plan, evaluatePlan(plan, all, NOW))['CAJA']?.status).toBe('done');
  });

  it('refuses containment cycles, unknown groups and too deep trees', () => {
    const cycle = load(GROUPS, GROUP_DEFS.replace('{ id: CAJA, name: Caja }', '{ id: CAJA, name: Caja, parent: SUBSUB }'));
    expect(cycle.issues.find((i) => i.code === 'group-cycle')).toMatchObject({ severity: 'error' });
    const unknown = load(GROUPS.replace('group: CAJA', 'group: NOPE'), GROUP_DEFS);
    expect(unknown.issues.find((i) => i.code === 'group-unknown')).toMatchObject({ params: { owner: 'A', group: 'NOPE', field: 'group' }, nodeId: 'A' });
    const deep = Array.from({ length: 18 }, (_, i) => `  - { id: G${i}, name: G${i}${i ? `, parent: G${i - 1}` : ''} }`).join('\n');
    expect(load(GROUPS.replace(/, group: [A-Z]+/g, ''), `groups:\n${deep}\n`).issues.map((i) => i.code)).toContain('group-depth');
  });

  it('edit operations: create, move (keeping uid, refusing cycles), reorder and delete (content moves to the parent)', () => {
    const r = load(GROUPS, GROUP_DEFS);
    const doc = r.document!;
    const uidOf = (id: string) => doc.groups!.find((g) => g.id === id)!.uid;
    expect(canMoveGroup(r.plan!.groups!, 'CAJA', 'SUBSUB')).toBe(false);
    expect(checkEditOps([{ op: 'group.update', uid: uidOf('CAJA'), set: { parent: 'SUBSUB' } }])).toMatchObject({ ok: true });
    const cyc = planEdit(doc, [{ op: 'group.update', uid: uidOf('CAJA'), set: { parent: 'SUBSUB' } }], { now: NOW });
    expect(cyc.issues.map((i) => i.code)).toContain('group-cycle');
    const moved = planEdit(doc, [{ op: 'group.update', uid: uidOf('SUBSUB'), set: { parent: 'CAJA' } }], { now: NOW });
    expect(moved.ok, moved.issues.map((i) => i.code).join()).toBe(true);
    expect(moved.load?.document?.groups?.find((g) => g.id === 'SUBSUB')).toMatchObject({ uid: uidOf('SUBSUB'), parent: 'CAJA' });
    const preview = previewGroupDelete(r.plan!, 'SUB');
    expect(preview).toEqual({ group: 'SUB', target: 'CAJA', steps: ['B'], subgroups: ['SUBSUB'] });
    const deleted = planEdit(doc, [{ op: 'group.delete', uid: uidOf('SUB') }], { now: NOW });
    expect(deleted.ok).toBe(true);
    const after = deleted.load!.document!;
    expect(after.groups?.map((g) => g.id)).toEqual(['CAJA', 'SUBSUB', 'VACIA']);
    expect(after.lines[0]!.steps.find((s) => s.id === 'B')?.group).toBe('CAJA');
    const created = planEdit(doc, [{ op: 'group.create', group: { name: 'Nueva caja', parent: 'CAJA' } }], { now: NOW });
    expect(created.ok).toBe(true);
    expect(created.load?.document?.groups?.find((g) => g.name === 'Nueva caja')).toMatchObject({ id: 'NUEVA_CAJA', parent: 'CAJA' });
    const reorder = planEdit(doc, [{ op: 'group.reorder', parent: null, order: [uidOf('VACIA'), uidOf('CAJA')] }], { now: NOW });
    expect(reorder.load?.document?.groups?.find((g) => g.id === 'VACIA')?.order).toBe(1);
    // A step moved into a group with step.update (same validation as the importer)
    const into = planEdit(doc, [{ op: 'step.update', uid: doc.lines[0]!.steps.find((s) => s.id === 'D')!.uid, set: { group: 'VACIA' } }], { now: NOW });
    expect(into.ok).toBe(true);
    const bad = planEdit(doc, [{ op: 'step.update', uid: doc.lines[0]!.steps.find((s) => s.id === 'D')!.uid, set: { group: 'NOPE' } }], { now: NOW });
    expect(bad.issues.map((i) => i.code)).toContain('group-unknown');
  });
});

describe('every new field is edited through the one pipeline checkEdit → applyEdit → loader (AP2_EDITOR_BASE)', () => {
  const r = load(`  - id: L\n    name: L\n    goal: B\n    steps:\n      - { id: A, title: Uno }\n      - { id: B, title: Dos, requires: A }\n`);
  const doc = r.document!;
  const a = doc.lines[0]!.steps[0]!.uid;
  const edit = (set: Record<string, unknown>) => planEdit(doc, [{ op: 'step.update', uid: a, set }], { now: NOW });
  it('priority, quantity, money, recurrence, retry, blocks and exclusive, with the same errors as an upload', () => {
    expect(edit({ priority: 'very_high' }).ok).toBe(true);
    expect(edit({ priority: null }).ok).toBe(true);
    expect(edit({ priority: 'urgentísima' }).issues.map((i) => i.code)).toContain('value-not-allowed');
    expect(edit({ quantity: { unit: 'km', required: 10 } }).ok).toBe(true);
    expect(edit({ money: { currency: 'CLP', amount: '1000.5' } }).issues.map((i) => i.code)).toContain('money-invalid');
    expect(edit({ recurrence: { every: '1 w', from: '2026-11-09 07:00', zone: 'Europe/Madrid' } }).ok).toBe(true);
    expect(edit({ retry: { exit: ['B'] } }).ok).toBe(true);
    expect(edit({ blocks: { targets: ['L'], when: 'doing' } }).ok).toBe(true);
    expect(edit({ exclusive: 'SALA' }).ok).toBe(true);
    // «selection» only means something on a decision: on a task it is dropped with a warning
    expect(edit({ selection: 'multiple' }).issues.find((i) => i.code === 'value-dropped')?.params['field']).toBe('selection');
  });
});
