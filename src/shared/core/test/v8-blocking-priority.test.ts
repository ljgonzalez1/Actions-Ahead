import { HOUR_MS, PRIORITY_HIGHLIGHT_HOURS, PRIORITY_LEVELS } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { applyOps, classifyNode, estimateEarliestAvailability, evaluatePlan, isBlockedBeyond, isEventHighlighted, isStepHighlighted, planIntent, resolveEffectivePriority, type CompiledPlan, type Intent, type NodeRecord } from '../src/index.ts';
import { describeIssues, loadYaml, planWith } from './helpers.ts';

const NOW = new Date('2026-11-10T12:00:00');

function load(lines: string, now = NOW) {
  return loadYaml(planWith(lines), now);
}
function compile(lines: string): CompiledPlan {
  const r = load(lines);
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

const MAINTENANCE = `  - id: SALA
    name: Sala
    goal: ENSAYO
    steps:
      - { id: MANT, title: Mantención de la sala, date: { from: "2026-11-10 09:00", to: "2026-11-10 13:00" }, blocks: { targets: [SALA, OBRA_LUZ], reason: Mantención } }
      - { id: ENSAYO, title: Ensayar en la sala }
  - id: OBRA
    name: Obra
    goal: OBRA_LUZ
    steps:
      - { id: OBRA_LUZ, title: Probar luces }
      - { id: OBRA_TELON, title: Probar telón }
`;

describe('blocking events (AP2_BLOQUEO_MODELO, AP2_BLOQUEO_EVAL)', () => {
  it('an active confirmed window [from, to) blocks its targets (a line, a step) and releases them at the exact end', () => {
    const plan = compile(MAINTENANCE);
    const during = evaluatePlan(plan, {}, NOW);
    expect(during.nodes['ENSAYO']).toMatchObject({ status: 'blocked', blockReason: { kind: 'event', sources: ['MANT'], reason: 'Mantención' } });
    expect((during.nodes['ENSAYO']?.blockReason as { until: Date }).until.getTime()).toBe(new Date('2026-11-10T13:00:00').getTime());
    expect(during.nodes['OBRA_LUZ']?.status).toBe('blocked');
    // not a target
    expect(during.nodes['OBRA_TELON']?.status).toBe('available');
    // The controller stays reachable to finish or cancel it, even though it blocks its own line
    expect(during.nodes['MANT']?.status).toBe('available');
    expect(planIntent(plan, during, { type: 'check', nodeId: 'ENSAYO' })).toMatchObject({ rejected: true, msg: { code: 'blocked-event' } });
    const atEnd = evaluatePlan(plan, {}, new Date('2026-11-10T13:00:00'));
    expect(atEnd.nodes['ENSAYO']?.status).toBe('available');
    const before = evaluatePlan(plan, {}, new Date('2026-11-10T08:59:59'));
    expect(before.nodes['ENSAYO']?.status).toBe('available');
    expect(evaluatePlan(plan, {}, new Date('2026-11-10T09:00:00')).nodes['ENSAYO']?.status).toBe('blocked');
  });

  it('a finished or cancelled event blocks nothing; a step already done keeps its state', () => {
    const plan = compile(MAINTENANCE);
    const finished = apply(plan, {}, [{ type: 'check', nodeId: 'MANT' }]);
    expect(evaluatePlan(plan, finished, NOW).nodes['ENSAYO']?.status).toBe('available');
    const cancelled = apply(plan, {}, [{ type: 'cancel', nodeId: 'MANT' }]);
    expect(evaluatePlan(plan, cancelled, NOW).nodes['ENSAYO']?.status).toBe('available');
    const doneBefore = applyOps({}, [{ nodeId: 'ENSAYO', patch: { checked: true } }], '2026-11-10T08:00:00.000Z');
    expect(evaluatePlan(plan, doneBefore, NOW).nodes['ENSAYO']).toMatchObject({ done: true, status: 'done' });
  });

  it('activated by progress (when: doing): from entering doing until leaving it; several sources keep the block until the last ends', () => {
    const plan = compile(`  - id: A
    name: A
    goal: OBJ
    steps:
      - { id: OBJ, title: Objetivo }
  - id: C
    name: C
    goal: C1
    steps:
      - { id: C1, title: Controlador uno, blocks: { targets: [OBJ], when: doing } }
      - { id: C2, title: Controlador dos, blocks: { targets: [OBJ], when: doing } }
`);
    let s = apply(plan, {}, [
      { type: 'start', nodeId: 'C1' },
      { type: 'start', nodeId: 'C2' },
    ]);
    expect(evaluatePlan(plan, s, NOW).nodes['OBJ']).toMatchObject({ status: 'blocked', blockReason: { kind: 'event', sources: ['C1', 'C2'], until: null } });
    s = apply(plan, s, [{ type: 'check', nodeId: 'C1' }]);
    expect(evaluatePlan(plan, s, NOW).nodes['OBJ']?.status).toBe('blocked');
    s = apply(plan, s, [{ type: 'pause', nodeId: 'C2' }]);
    expect(evaluatePlan(plan, s, NOW).nodes['OBJ']?.status).toBe('available');
  });

  it('cycles between controllers and targets, and a window rule without a date, are refused', () => {
    const cycle = load(`  - id: A
    name: A
    goal: A1
    steps:
      - { id: A1, title: Uno, blocks: { targets: [B1], when: doing } }
  - id: B
    name: B
    goal: B1
    steps:
      - { id: B1, title: Dos, blocks: { targets: [A], when: doing } }
`);
    expect(cycle.issues.find((i) => i.code === 'block-rule-cycle')).toMatchObject({ severity: 'fatal' });
    const noDate = load(`  - id: A\n    name: A\n    goal: A1\n    steps:\n      - { id: A1, title: Uno, blocks: { targets: [A2], when: window } }\n      - { id: A2, title: Dos }\n`);
    expect(noDate.issues.map((i) => i.code)).toContain('block-window-missing');
    const unknown = load(`  - id: A\n    name: A\n    goal: A1\n    steps:\n      - { id: A1, title: Uno, blocks: { targets: [NOPE], when: doing } }\n`);
    expect(unknown.issues.find((i) => i.code === 'ref-unknown')?.params['ref']).toBe('NOPE');
  });
});

const XOR = `  - id: L
    name: Línea
    goal: A
    steps:
      - { id: A, title: Usar la sala (A), exclusive: SALA }
      - { id: B, title: Usar la sala (B), exclusive: SALA }
`;

describe('XOR groups (AP2_BLOQUEO_EVAL)', () => {
  it('the first activation takes the group; the other waits until the release; with nobody active both are available', () => {
    const plan = compile(XOR);
    expect(evaluatePlan(plan, {}, NOW).nodes['B']?.status).toBe('available');
    let s = apply(plan, {}, [{ type: 'start', nodeId: 'A' }]);
    let ev = evaluatePlan(plan, s, NOW);
    expect(ev.exclusives['SALA']).toEqual({ group: 'SALA', occupant: 'A', conflict: [] });
    expect(ev.nodes['B']).toMatchObject({ status: 'blocked', blockReason: { kind: 'exclusive', group: 'SALA', occupant: 'A' } });
    expect(planIntent(plan, ev, { type: 'start', nodeId: 'B' })).toMatchObject({ rejected: true, msg: { code: 'blocked-exclusive' } });
    s = apply(plan, s, [{ type: 'check', nodeId: 'A' }]);
    ev = evaluatePlan(plan, s, NOW);
    expect(ev.exclusives['SALA']?.occupant).toBeNull();
    expect(ev.nodes['B']?.status).toBe('available');
  });

  it('two members in doing (two devices) keep only the earliest occupant and flag the conflict: never two occupants', () => {
    const plan = compile(XOR);
    const rec = (startedAt: string): NodeRecord => ({ checked: false, choice: null, value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: null, phase: 'doing', startedAt });
    const ev = evaluatePlan(plan, { A: rec('2026-11-10T10:00:01.000Z'), B: rec('2026-11-10T10:00:00.000Z') }, NOW);
    expect(ev.exclusives['SALA']).toEqual({ group: 'SALA', occupant: 'B', conflict: ['B', 'A'] });
    expect(ev.nodes['A']?.status).toBe('blocked');
    expect(classifyNode(plan, ev, 'A')).toBe('time_conflict');
  });

  it('imported windows that overlap without a legitimate occupant are a visible conflict and neither activates', () => {
    const lines = `  - id: L
    name: Línea
    goal: A
    steps:
      - { id: A, title: Turno A, exclusive: SALA, date: { from: "2026-11-10 10:00", to: "2026-11-10 14:00" } }
      - { id: B, title: Turno B, exclusive: SALA, date: { from: "2026-11-10 11:00", to: "2026-11-10 15:00" } }
`;
    const r = load(lines);
    expect(r.issues.find((i) => i.code === 'exclusive-overlap')).toMatchObject({ severity: 'warning', params: { group: 'SALA', steps: 'A, B' } });
    const ev = evaluatePlan(r.plan!, {}, NOW);
    expect(ev.exclusives['SALA']).toMatchObject({ occupant: null, conflict: ['A', 'B'] });
    expect(classifyNode(r.plan!, ev, 'A')).toBe('time_conflict');
    // Before 11:00 only A's window is active: A occupies, B waits
    const at1030 = evaluatePlan(r.plan!, {}, new Date('2026-11-10T10:30:00'));
    expect(at1030.exclusives['SALA']?.occupant).toBe('A');
    expect(at1030.nodes['B']?.status).toBe('blocked');
  });
});

describe('priorities (AP2_PRIORIDAD_EDITAR)', () => {
  const lines = `  - id: L
    name: Línea
    priority: high
    goal: B
    steps:
      - { id: A, title: Hereda }
      - { id: B, title: Propia, priority: low }
  - id: M
    name: Otra
    goal: C
    steps:
      - { id: C, title: Normal por defecto }
`;
  it('a step inherits the priority of its line unless it has its own; normal by default', () => {
    const plan = compile(lines);
    expect(resolveEffectivePriority(plan, 'A')).toEqual({ priority: 'high', inherited: true });
    expect(resolveEffectivePriority(plan, 'B')).toEqual({ priority: 'low', inherited: false });
    expect(resolveEffectivePriority(plan, 'C')).toEqual({ priority: 'normal', inherited: true });
    const ev = evaluatePlan(plan, {}, NOW);
    expect(ev.nodes['A']).toMatchObject({ priority: 'high', priorityInherited: true });
    // Changing the line changes the inherited ones only
    const changed = compile(lines.replace('priority: high', 'priority: very_high'));
    expect(evaluatePlan(changed, {}, NOW).nodes['A']?.priority).toBe('very_high');
    expect(evaluatePlan(changed, {}, NOW).nodes['B']?.priority).toBe('low');
  });
});

describe('highlight by effective priority (AP2_PRIORIDAD_DESTACAR)', () => {
  const start = new Date('2026-11-20T10:00:00');
  for (const priority of PRIORITY_LEVELS) {
    const windowMs = PRIORITY_HIGHLIGHT_HOURS[priority] * HOUR_MS;
    it(`${priority}: ${PRIORITY_HIGHLIGHT_HOURS[priority]} h before — just before (no), exactly at the start of the window (yes), after (yes)`, () => {
      const e = { start, end: null, priority, terminal: false };
      expect(isEventHighlighted(e, new Date(start.getTime() - windowMs - 1))).toBe(false);
      expect(isEventHighlighted(e, new Date(start.getTime() - windowMs))).toBe(true);
      expect(isEventHighlighted(e, new Date(start.getTime() - windowMs + 1))).toBe(true);
      expect(isEventHighlighted(e, start)).toBe(true);
      expect(isEventHighlighted(e, new Date(start.getTime() + 1))).toBe(false);
    });
  }
  it('terminal states are never highlighted; ranges stay highlighted until their end; the step predicate uses the effective priority', () => {
    expect(isEventHighlighted({ start, end: null, priority: 'very_high', terminal: true }, start)).toBe(false);
    expect(isEventHighlighted({ start, end: new Date(start.getTime() + 2 * HOUR_MS), priority: 'low', terminal: false }, new Date(start.getTime() + HOUR_MS))).toBe(true);
    const plan = compile(`  - id: L\n    name: L\n    priority: very_high\n    goal: A\n    steps:\n      - { id: A, title: Cita, date: "2026-11-15 10:00" }\n`);
    // 5 days before: inside the 168 h of very_high, outside the 24 h of normal
    expect(isStepHighlighted(evaluatePlan(plan, {}, NOW).nodes['A']!, NOW)).toBe(true);
    const normal = compile(`  - id: L\n    name: L\n    goal: A\n    steps:\n      - { id: A, title: Cita, date: "2026-11-15 10:00" }\n`);
    expect(isStepHighlighted(evaluatePlan(normal, {}, NOW).nodes['A']!, NOW)).toBe(false);
  });
});

describe('classification of every event (owner request «Eventos y diagrama»)', () => {
  const lines = `  - id: L
    name: Línea
    goal: FIN
    steps:
      - { id: HECHO, title: Hecho }
      - { id: FALLA, title: Vencido, deadline: "2026-11-01" }
      - { id: CANCELA, title: Cancelado }
      - { id: DEC, title: Decidir, type: decision, options: [Sí, No] }
      - { id: RUTA_NO, title: Rama no elegida, requires: "DEC=«No»" }
      - { id: HACIENDO, title: En curso }
      - { id: ESPERA, title: Bloqueado a mano, blocked: Falta firma }
      - { id: FUTURO, title: Más adelante, not_before: "2026-11-20" }
      - { id: LIBRE, title: Disponible }
      - { id: FIN, title: Fin, requires: HECHO and LIBRE }
      - { id: IMPOSIBLE, title: Fechas imposibles, not_before: "2026-11-15", deadline: "2026-11-12" }
`;
  it('puts each node in exactly one category with a fixed precedence', () => {
    const r = load(lines);
    const plan = r.plan!;
    const s = apply(plan, {}, [
      { type: 'check', nodeId: 'HECHO' },
      { type: 'cancel', nodeId: 'CANCELA' },
      { type: 'choose', nodeId: 'DEC', option: 'Sí' },
      { type: 'start', nodeId: 'HACIENDO' },
    ]);
    const ev = evaluatePlan(plan, s, NOW);
    const cat = (id: string) => classifyNode(plan, ev, id);
    expect(Object.fromEntries(['HECHO', 'FALLA', 'CANCELA', 'RUTA_NO', 'HACIENDO', 'ESPERA', 'FUTURO', 'LIBRE', 'FIN', 'DEC', 'START'].map((id) => [id, cat(id)]))).toEqual({
      HECHO: 'done',
      FALLA: 'failed',
      CANCELA: 'cancelled',
      RUTA_NO: 'off_route',
      HACIENDO: 'doing',
      ESPERA: 'waiting',
      FUTURO: 'waiting',
      LIBRE: 'todo',
      FIN: 'waiting',
      DEC: 'done',
      START: null,
    });
  });

  it('«blocked for more than three days»: provably not available within 72 h (exactly 72 h is not more)', () => {
    const plan = compile(`  - id: L
    name: L
    goal: C
    steps:
      - { id: LEJOS, title: En 5 días, not_before: "2026-11-15 12:00" }
      - { id: CERCA, title: En 2 días, not_before: "2026-11-12 12:00" }
      - { id: JUSTO, title: En 72 horas, not_before: "2026-11-13 12:00" }
      - { id: DESPUES, title: Después de lejos, requires: LEJOS }
      - { id: C, title: Libre }
`);
    const ev = evaluatePlan(plan, {}, NOW);
    expect(isBlockedBeyond(plan, ev, 'LEJOS')).toBe(true);
    expect(isBlockedBeyond(plan, ev, 'DESPUES')).toBe(true);
    expect(isBlockedBeyond(plan, ev, 'CERCA')).toBe(false);
    expect(isBlockedBeyond(plan, ev, 'JUSTO')).toBe(false);
    expect(estimateEarliestAvailability(plan, ev, 'JUSTO')).toBe(new Date('2026-11-13T12:00:00').getTime());
    expect(isBlockedBeyond(plan, ev, 'C')).toBe(false);
    // Once it is available, marking is enabled again
    const later = evaluatePlan(plan, {}, new Date('2026-11-15T12:00:00'));
    expect(isBlockedBeyond(plan, later, 'LEJOS')).toBe(false);
    expect(classifyNode(plan, later, 'LEJOS')).toBe('todo');
  });
});
