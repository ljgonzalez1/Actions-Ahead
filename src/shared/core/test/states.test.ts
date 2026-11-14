import { describe, expect, it } from 'vitest';
import { renderYaml } from '../src/file/index.ts';
import {
  ALLOWED_STATES,
  applyOps,
  computeTimerDue,
  evaluatePlan,
  isStateAllowed,
  listDueTimers,
  planIntent,
  planTimerCompletion,
  previewTimerAction,
  previewTransition,
  validateTransitionCommit,
  type CompiledPlan,
  type Intent,
  type NodeRecord,
} from '../src/index.ts';
import { describeIssues, loadYaml, planWith } from './helpers.ts';

const NOW = new Date('2026-11-10T12:00:00');

function compile(lines: string, extra = ''): CompiledPlan {
  const r = loadYaml(planWith(lines, extra), NOW);
  if (!r.plan) throw new Error(describeIssues(r));
  return r.plan;
}

/** Applies intents one after the other, failing on a rejection */
function apply(plan: CompiledPlan, state: Record<string, NodeRecord>, intents: Intent[], now = NOW): Record<string, NodeRecord> {
  let s = state;
  for (const intent of intents) {
    const r = planIntent(plan, evaluatePlan(plan, s, now), intent);
    if (r.rejected) throw new Error(`${intent.type} ${intent.nodeId}: ${r.msg.code}`);
    s = applyOps(s, r.ops, now.toISOString());
  }
  return s;
}

const CHAIN = `  - id: L
    name: Línea
    goal: B
    steps:
      - { id: A, title: Redactar }
      - { id: B, title: Enviar, requires: A }
`;

describe('doing (AP2_HACIENDO_MODELO)', () => {
  it('start → doing (with started_at); a requirement that needs it done stays pending until it is done', () => {
    const plan = compile(CHAIN);
    let s = apply(plan, {}, [{ type: 'start', nodeId: 'A' }]);
    let ev = evaluatePlan(plan, s, NOW);
    expect(ev.nodes['A']).toMatchObject({ progress: 'doing', doing: true, done: false, status: 'available' });
    expect(ev.nodes['A']?.startedAt).toBe(NOW.toISOString());
    expect(ev.nodes['B']?.status).toBe('locked');
    // pause → pending again
    s = apply(plan, s, [{ type: 'pause', nodeId: 'A' }]);
    expect(evaluatePlan(plan, s, NOW).nodes['A']).toMatchObject({ progress: 'pending', doing: false });
    // start again and complete: B is enabled only now; the start is kept as history
    const later = new Date('2026-11-10T15:00:00');
    s = apply(plan, s, [{ type: 'start', nodeId: 'A' }], later);
    s = apply(plan, s, [{ type: 'check', nodeId: 'A' }], later);
    ev = evaluatePlan(plan, s, later);
    expect(ev.nodes['A']).toMatchObject({ progress: 'done', done: true, doing: false, startedAt: later.toISOString() });
    expect(ev.nodes['B']?.status).toBe('available');
  });

  it('pausing a step that is not doing, or starting one that is not available, is refused', () => {
    const plan = compile(CHAIN);
    expect(planIntent(plan, evaluatePlan(plan, {}, NOW), { type: 'pause', nodeId: 'A' })).toMatchObject({ rejected: true, msg: { code: 'not-doing' } });
    expect(planIntent(plan, evaluatePlan(plan, {}, NOW), { type: 'start', nodeId: 'B' })).toMatchObject({ rejected: true, msg: { code: 'requirements-pending' } });
  });

  it('is read from and written to the YAML (status doing, started_at), surviving an export → import cycle', () => {
    const r = loadYaml(planWith(`  - id: L\n    name: Línea\n    goal: A\n    steps:\n      - { id: A, title: Redactar, state: { status: doing, started_at: "2026-11-09 08:00" } }\n`), NOW);
    expect(r.ok, describeIssues(r)).toBe(true);
    expect(r.definition?.tasks[0]?.declared).toMatchObject({ phase: 'doing', checked: false });
    const uid = r.definition!.tasks[0]!.uid;
    const yaml = renderYaml(r.document!, { states: { [uid]: { checked: false, choice: null, value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: null, phase: 'doing', startedAt: new Date('2026-11-09T08:00:00').toISOString() } } });
    expect(yaml).toMatch(/status: doing/);
    expect(yaml).toMatch(/started_at: 2026-11-09 08:00/);
    const back = loadYaml(yaml, NOW);
    expect(back.definition?.tasks[0]?.declared).toMatchObject({ phase: 'doing' });
    expect(back.definition?.tasks[0]?.uid).toBe(uid);
  });
});

const ALTERNATIVES = `  - id: L
    name: Línea
    goal: FIN
    steps:
      - { id: A, title: Opción A }
      - { id: B, title: Opción B }
      - { id: SOLO_A, title: Necesita A, requires: A }
      - { id: FIN, title: Cualquiera, requires: A or B }
`;

describe('cancel (AP2_CANCELAR_NODO)', () => {
  it('cancelled is different from failed and from done; a mandatory successor is excluded, an alternative stays open', () => {
    const plan = compile(ALTERNATIVES);
    const s = apply(plan, {}, [{ type: 'cancel', nodeId: 'A' }]);
    const ev = evaluatePlan(plan, s, NOW);
    expect(ev.nodes['A']).toMatchObject({ status: 'cancelled', progress: 'cancelled', cancelledBy: 'user', done: false });
    expect(ev.nodes['A']?.failedBy).toBeNull();
    expect(ev.nodes['SOLO_A']).toMatchObject({ status: 'excluded', excludedBy: 'cancel' });
    // FIN still has B
    expect(ev.nodes['FIN']?.status).toBe('locked');
    expect(ev.nodes['FIN']?.waitingOn).toEqual(['B']);
  });

  it('the preview lists the successors that leave the route and the ones that keep an alternative; uncancel restores', () => {
    const plan = compile(ALTERNATIVES);
    const p = previewTransition(plan, {}, NOW, { nodeId: 'A', to: 'cancelled' });
    expect(p).toMatchObject({ allowed: true, normal: true, forbidden: [] });
    expect(p.effects.nowExcluded).toEqual(['SOLO_A']);
    expect(p.effects.stillOpen).toEqual(['FIN']);
    const s = apply(plan, apply(plan, {}, [{ type: 'cancel', nodeId: 'A' }]), [{ type: 'uncancel', nodeId: 'A' }]);
    expect(evaluatePlan(plan, s, NOW).nodes['A']).toMatchObject({ status: 'available', progress: 'pending' });
  });
});

describe('forcing a state with a review of the rules (AP2_FORZAR_ESTADO)', () => {
  const LATE = `  - id: L
    name: Línea
    goal: B
    steps:
      - { id: A, title: Trámite, deadline: "2026-11-05" }
      - { id: B, title: Después, requires: A }
`;

  it('marking an expired step as done is an exception: the rule, the effects and a digest; the commit re-checks it', () => {
    const plan = compile(LATE);
    expect(evaluatePlan(plan, {}, NOW).nodes['A']).toMatchObject({ status: 'failed', failedBy: 'deadline' });
    const p = previewTransition(plan, {}, NOW, { nodeId: 'A', to: 'done', reason: 'Se entregó por correo' });
    expect(p).toMatchObject({ allowed: true, normal: false, brokenRules: ['deadline'], exceptionsNeeded: ['deadline'], forbidden: [] });
    expect(p.effects.nowAvailable).toEqual(['B']);
    // Without confirming the rule, or with another digest: confirm again
    expect(validateTransitionCommit(plan, {}, NOW, { nodeId: 'A', to: 'done', confirmed: [], digest: p.digest })).toMatchObject({ ok: false, code: 'needs-reconfirm' });
    const ok = validateTransitionCommit(plan, {}, NOW, { nodeId: 'A', to: 'done', confirmed: ['deadline'], digest: p.digest, reason: 'Se entregó por correo' });
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    const s = applyOps({}, ok.ops, NOW.toISOString());
    expect(s['A']?.exception).toMatchObject({ rules: ['deadline'], reason: 'Se entregó por correo' });
    const ev = evaluatePlan(plan, s, NOW);
    expect(ev.nodes['A']).toMatchObject({ done: true, exception: ['deadline'] });
    expect(ev.nodes['B']?.status).toBe('available');
  });

  it('an impediment in an ancestor is never forced: it is resolved at its origin (with the plan of actions)', () => {
    const plan = compile(LATE);
    const p = previewTransition(plan, {}, NOW, { nodeId: 'B', to: 'done' });
    expect(p.forbidden).toContain('requirements');
    expect(p.ops).toEqual([]);
    expect(p.explanation?.stages.map((st) => st.steps.map((x) => `${x.node}:${x.action}`))).toEqual([['A:reschedule'], ['B:complete']]);
    expect(validateTransitionCommit(plan, {}, NOW, { nodeId: 'B', to: 'done', confirmed: ['requirements'], digest: p.digest })).toMatchObject({ ok: false, code: 'forbidden' });
  });

  it('a change between the preview and the commit asks to confirm the new situation', () => {
    const plan = compile(CHAIN);
    const p = previewTransition(plan, {}, NOW, { nodeId: 'A', to: 'cancelled' });
    // Another device completes A before the commit
    const s = apply(plan, {}, [{ type: 'check', nodeId: 'A' }]);
    expect(validateTransitionCommit(plan, s, NOW, { nodeId: 'A', to: 'cancelled', confirmed: [], digest: p.digest })).toMatchObject({ ok: false });
  });

  it('only the states each kind admits', () => {
    expect(ALLOWED_STATES.milestone).toEqual(['cancelled', 'failed']);
    expect(isStateAllowed('decision', 'doing')).toBe(false);
    expect(isStateAllowed('task', 'doing')).toBe(true);
    const plan = compile(CHAIN);
    expect(previewTransition(plan, {}, NOW, { nodeId: 'START', to: 'done' }).allowed).toBe(false);
    const bad = loadYaml(planWith(`  - id: L\n    name: L\n    goal: D\n    steps:\n      - { id: D, title: Decidir, type: decision, options: [Sí, No], state: doing }\n`), NOW);
    expect(bad.issues.find((i) => i.code === 'state-not-allowed')).toMatchObject({ severity: 'error', params: { step: 'D', status: 'doing', type: 'decision' } });
  });

  it('marking as failed is its own state, and cancelling the confirmation keeps the previous state', () => {
    const plan = compile(CHAIN);
    const s = apply(plan, {}, [{ type: 'fail', nodeId: 'A' }]);
    expect(evaluatePlan(plan, s, NOW).nodes['A']).toMatchObject({ status: 'failed', failedBy: 'forced', progress: 'failed' });
    const p = previewTransition(plan, {}, NOW, { nodeId: 'A', to: 'failed' });
    // Not committed: nothing changes
    expect(evaluatePlan(plan, {}, NOW).nodes['A']?.status).toBe('available');
    expect(p.ops).toHaveLength(1);
  });
});

describe('timers (AP2_TIMERS_AUTO, AP2_TIMERS_FORZAR)', () => {
  const WAIT = `  - id: L
    name: Línea
    goal: DESPUES
    steps:
      - { id: PEDIR, title: Pedir }
      - { id: ESPERA, type: wait, title: Esperar respuesta, requires: PEDIR, date: "2026-11-11 05:00" }
      - { id: DESPUES, title: Seguir, requires: ESPERA }
`;
  const done: NodeRecord = { checked: true, choice: null, value: null, iteration: 0, doneAt: '2026-11-10T09:00:00.000Z', failedAck: null, updatedAt: null };

  it('computes the due instant deterministically (05:00), with one job key per timer and iteration', () => {
    const plan = compile(WAIT);
    const ev = evaluatePlan(plan, { PEDIR: done }, NOW);
    const t = computeTimerDue(plan, ev, 'ESPERA');
    expect(t.dueAt?.getTime()).toBe(new Date('2026-11-11T05:00:00').getTime());
    expect(t.jobKey).toBe(`${plan.nodes['ESPERA']!.uid}:0`);
    expect(listDueTimers(plan, ev, NOW, new Date('2026-11-12T00:00:00')).map((x) => x.nodeId)).toEqual(['ESPERA']);
    // Before its time there is nothing to apply; at its time, exactly one completion with that instant
    expect(planTimerCompletion(plan, ev, 'ESPERA')).toBeNull();
    const at5 = new Date('2026-11-11T05:00:00');
    const op = planTimerCompletion(plan, evaluatePlan(plan, { PEDIR: done }, at5), 'ESPERA');
    expect(op?.patch).toMatchObject({ checked: true, doneAt: at5.toISOString() });
    const applied = applyOps({ PEDIR: done }, op ? [op] : [], at5.toISOString());
    // Applying it again finds nothing to do (idempotent)
    expect(planTimerCompletion(plan, evaluatePlan(plan, applied, at5), 'ESPERA')).toBeNull();
  });

  it('a requirement met after the time moves the due instant; unmet requirements have none', () => {
    const plan = compile(WAIT);
    expect(computeTimerDue(plan, evaluatePlan(plan, {}, NOW), 'ESPERA').dueAt).toBeNull();
  });

  it('complete early is an exception; a cancelled timer keeps its result when its time comes; undo returns to pending', () => {
    const plan = compile(WAIT);
    const early = previewTimerAction(plan, { PEDIR: done }, NOW, 'ESPERA', 'complete-early');
    expect(early.exceptionsNeeded).toEqual(['timer-early']);
    const cancel = previewTimerAction(plan, { PEDIR: done }, NOW, 'ESPERA', 'cancel');
    const s = applyOps({ PEDIR: done }, cancel.ops, NOW.toISOString());
    const at6 = new Date('2026-11-11T06:00:00');
    expect(evaluatePlan(plan, s, at6).nodes['ESPERA']).toMatchObject({ status: 'cancelled', done: false });
    expect(planTimerCompletion(plan, evaluatePlan(plan, s, at6), 'ESPERA')).toBeNull();
    const undo = previewTimerAction(plan, s, at6, 'ESPERA', 'undo');
    const back = applyOps(s, undo.ops, at6.toISOString());
    // Pending again: its time already came, so it completes by itself
    expect(evaluatePlan(plan, back, at6).nodes['ESPERA']?.done).toBe(true);
  });
});

describe('declared progress of a file → the record of the database (applyDeclaredState)', () => {
  it('keeps what the file does not declare and records the v0.8.3 fields', async () => {
    const { applyDeclaredState } = await import('../src/index.ts');
    const prev: NodeRecord = { checked: false, choice: null, value: '2026-11-01', iteration: 2, doneAt: null, failedAck: null, updatedAt: null, checklist: ['c1'] };
    const rec = applyDeclaredState(prev, { phase: 'doing', startedAt: '2026-11-09T11:00:00.000Z' }, NOW.toISOString());
    expect(rec).toMatchObject({ checked: false, value: '2026-11-01', iteration: 2, checklist: ['c1'], phase: 'doing', startedAt: '2026-11-09T11:00:00.000Z', doneAt: null });
    const decided = applyDeclaredState(undefined, { chosen: ['Bus'], discarded: ['Avión'], closed: true }, NOW.toISOString());
    expect(decided).toMatchObject({ chosen: ['Bus'], discarded: ['Avión'], closed: true, doneAt: NOW.toISOString() });
    const cancelled = applyDeclaredState(undefined, { checked: false, phase: 'cancelled', doneAt: '2026-11-08T10:00:00.000Z' }, NOW.toISOString());
    expect(cancelled).toMatchObject({ phase: 'cancelled', phaseAt: '2026-11-08T10:00:00.000Z', doneAt: null });
  });
});
