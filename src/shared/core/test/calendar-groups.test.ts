import { CALENDAR_GROUPS } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { agendaDays, agendaEvents, buildTimeline, evaluatePlan, type NodeRecord, type StateMap } from '../src/index.ts';
import { fixtureFree, local } from './waits.helpers.ts';

/**
 * Visibility filters of the calendar: every event in exactly one group, from the real states of
 * the plan, with a clear priority; filtering never touches the plan.
 */

const NOW = local('2026-11-10 12:00');
const done = (iso: string): NodeRecord => ({ checked: true, choice: null, value: null, iteration: 0, doneAt: iso, failedAck: null, updatedAt: iso });
const chosen = (option: string): NodeRecord => ({ checked: false, choice: option, value: null, iteration: 0, doneAt: local('2026-11-01 10:00').toISOString(), failedAck: null, updatedAt: null });

const plan = fixtureFree(`  - id: A
    name: Trámites
    steps:
      - { id: HECHO, title: Hecho, date: 2026-11-05 }
      - { id: ATRASADO, title: Atrasado, date: 2026-11-08 }
      - { id: FALLIDO, title: Fallido, date: 2026-11-01, deadline: 2026-11-03 }
      - { id: CURSO, title: En curso, date: { from: 2026-11-09, to: 2026-11-12 } }
      - { id: PROXIMO, title: Próximo, date: 2026-11-20 }
      - { id: ESPERA, title: Espera, requires: ATRASADO, date: 2026-11-25 }
      - { id: BLOQ, title: Bloqueado a mano, date: 2026-11-21, blocked: Falta un papel }
      - { id: NOTA, type: note, title: Nota, date: 2026-11-22, annotates: PROXIMO }
  - id: B
    name: Decisión
    steps:
      - { id: ELEGIR, type: decision, title: Elegir, options: [Tren, Avión] }
      - { id: TREN, title: Tren, requires: ELEGIR=Tren, date: 2026-11-24 }
      - { id: AVION, title: Avión, requires: ELEGIR=Avión, date: 2026-11-24 }
  - id: C
    name: Cancelada
    cancelled: true
    steps:
      - { id: CANCELADO, title: Cancelado, date: 2026-11-26 }
`);

const state: StateMap = { HECHO: done(local('2026-11-05 10:00').toISOString()), ELEGIR: chosen('Avión') };

const groups = (s: StateMap = state) => {
  const ev = evaluatePlan(plan, s, NOW);
  const out: Record<string, string | null> = {};
  for (const e of agendaEvents(buildTimeline(plan, ev), plan, ev)) out[e.key] = e.group;
  return out;
};

describe('groups of the calendar', () => {
  it('come from the states of the plan, one per event', () => {
    const g = groups();
    expect(g['HECHO.date']).toBe('done');
    expect(g['ATRASADO.date']).toBe('overdue');
    expect(g['FALLIDO.date']).toBe('failed');
    expect(g['FALLIDO.deadline']).toBe('failed');
    expect(g['CURSO.date']).toBe('active');
    expect(g['PROXIMO.date']).toBe('pending');
    // Waiting for a requirement that may still be met, or blocked by hand: still pending
    expect(g['ESPERA.date']).toBe('pending');
    expect(g['BLOQ.date']).toBe('pending');
    // Another option was chosen: it will not be done
    expect(g['TREN.date']).toBe('blocked');
    expect(g['AVION.date']).toBe('pending');
    expect(g['CANCELADO.date']).toBe('cancelled');
    // Notes have no state of their own
    expect(g['NOTA.date']).toBeNull();
    for (const v of Object.values(g)) if (v !== null) expect(CALENDAR_GROUPS).toContain(v);
  });

  it('done wins over overdue; a whole day is not overdue until it ends', () => {
    const g = groups({ ...state, ATRASADO: done(local('2026-11-10 09:00').toISOString()) });
    expect(g['ATRASADO.date']).toBe('done');
    const today = fixtureFree(`  - id: A
    name: Hoy
    steps:
      - { id: HOY, title: Hoy, date: 2026-11-10 }
      - { id: HORA, title: A las diez, date: 2026-11-10 10:00 }
`);
    const ev = evaluatePlan(today, {}, NOW);
    const byKey = Object.fromEntries(agendaEvents(buildTimeline(today, ev), today, ev).map((e) => [e.key, e.group]));
    expect(byKey['HOY.date']).toBe('pending');
    expect(byKey['HORA.date']).toBe('overdue');
  });

  it('filter what is shown, without changing the evaluation', () => {
    const ev = evaluatePlan(plan, state, NOW);
    const entries = buildTimeline(plan, ev);
    const all = agendaDays(local('2026-11-01'), 30, entries, plan, ev).flatMap((d) => d.events.map((e) => e.key));
    const onlyDone = agendaDays(local('2026-11-01'), 30, entries, plan, ev, (e) => e.group === null || e.group === 'done').flatMap((d) => d.events.map((e) => e.key));
    expect(new Set(onlyDone)).toEqual(new Set(['HECHO.date', 'NOTA.date']));
    expect(all.length).toBeGreaterThan(onlyDone.length);
    expect(evaluatePlan(plan, state, NOW).nodes['ATRASADO']?.status).toBe(ev.nodes['ATRASADO']?.status);
  });
});
