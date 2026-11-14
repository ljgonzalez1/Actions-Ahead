import { describe, expect, it } from 'vitest';
import { evaluatePlan, isoOf, type NodeRecord } from '../src/index.ts';
import { loadPlanDocument, loadPlanText, localizeShareDates, shareDocument } from '../src/file/index.ts';
import type { PlanDocument } from '../src/file/document.ts';
import { describeIssues } from './helpers.ts';
import { local } from './waits.helpers.ts';

/** The texts of a shared document without its uids: a random uid may hold any short word («Sur») */
const withoutUids = (text: string): string => text.replace(/[A-Za-z0-9]{64}/g, '');

/**
 * APP_COMPARTIR, APP_CASOS_BORDE: every field of a shared step that can point outside the tabs
 * shared — requirements in all their forms, blocks, suggestions, dates of every kind, date inputs,
 * options that expire, the timeline and the plan's own goal and start — is rewritten so that nothing
 * outside travels, while the shared steps keep their dates and states.
 */

const NOW = local('2026-11-10 12:00');
const SEED = 'abcdefghij012345';

const YAML = `format: 0.8.3
plan:
  title: Campos
  goal: SECRETO
  start: 2026-11-01
lines:
  - id: OCULTA
    name: Línea privada
    steps:
      - { id: SECRETO, title: Paso secreto, date: 2026-11-05 }
      - { id: ELEGIR, type: decision, title: Elección secreta, options: [Norte, Sur] }
      - id: FECHA_OCULTA
        title: Fecha secreta
        input: { type: date, label: Cuándo }
  - id: VISIBLE
    name: Visible
    goal: FIN
    steps:
      - { id: CAJAS, title: Comprar cajas }
      - id: TODO
        title: Paso con todo
        requires: { all: [CAJAS, { any: [SECRETO, ELEGIR=Sur] }] }
        blocked_if: ELEGIR=Norte
        suggested: [SECRETO, CAJAS]
        not_before: SECRETO + 1 d
        due: SECRETO.done + 4 d
        deadline: FECHA_OCULTA.value + 30 d
        date: { from: SECRETO + 2 d, to: SECRETO + 3 d }
        expected: { from: SECRETO.done + 1 d, to: SECRETO.done + 2 d }
      - id: FECHA
        title: Fecha propia
        requires: CAJAS
        input: { type: date, label: Fecha, min: SECRETO, max: SECRETO + 60 d }
      - id: OPCION
        type: decision
        title: Opción con vencimiento
        requires: CAJAS
        options:
          - { name: Uno, expires: SECRETO + 40 d }
          - Dos
      - { id: FIN, type: milestone, title: Fin, requires: TODO and FECHA and OPCION }
timeline:
  - { date: SECRETO + 5 d, text: Hito visible, step: CAJAS }
  - { date: 2026-12-01, text: Hito secreto, step: SECRETO }
`;

const rec = (p: Partial<NodeRecord>): NodeRecord => ({ checked: false, choice: null, value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: null, ...p });

function owner() {
  const r = loadPlanText(YAML, { now: NOW });
  if (!r.ok || !r.plan || !r.document) throw new Error(describeIssues(r));
  const plan = r.plan;
  const uid = (id: string) => plan.nodes[id]?.uid ?? '';
  const records: Record<string, NodeRecord> = {
    [uid('SECRETO')]: rec({ checked: true, doneAt: local('2026-11-06 09:00').toISOString() }),
    [uid('ELEGIR')]: rec({ choice: 'Sur', doneAt: local('2026-11-06 10:00').toISOString() }),
    [uid('FECHA_OCULTA')]: rec({ checked: true, value: '2026-11-20', doneAt: local('2026-11-07 10:00').toISOString() }),
    [uid('CAJAS')]: rec({ checked: true, doneAt: local('2026-11-08 10:00').toISOString() }),
  };
  const byKey = Object.fromEntries(Object.entries(plan.nodes).map(([k, n]) => [k, records[n.uid]]));
  return { doc: r.document, plan, records, ev: evaluatePlan(plan, byKey, NOW) };
}

describe('every field of a shared step that points outside', () => {
  const o = owner();
  const out = shareDocument({ document: o.doc, plan: o.plan, ev: o.ev, records: o.records, lanes: new Set(['VISIBLE']), seed: SEED });
  const steps = Object.fromEntries((out.document.lines[0]?.steps ?? []).map((s) => [s.id, s]));
  const text = JSON.stringify(out);

  it('leaks no key, title, option or line of the rest of the plan', () => {
    for (const secret of ['SECRETO', 'Paso secreto', 'ELEGIR', 'Elección secreta', 'Norte', 'FECHA_OCULTA', 'Fecha secreta', 'OCULTA', 'Línea privada', 'Hito secreto']) expect(withoutUids(text)).not.toContain(secret);
  });

  it('rewrites requirements (all its forms) and blocks with anonymous steps, and drops suggestions outside', () => {
    const t = steps['TODO'];
    expect(JSON.stringify(t?.requires)).toMatch(/CAJAS/);
    expect(JSON.stringify(t?.requires)).toMatch(/EXT_\d+/);
    expect(String(t?.blocked_if)).toMatch(/^EXT_\d+$/);
    expect(t?.suggested).toEqual(['CAJAS']);
  });

  it('keeps dates counted from when something outside was done, and works out the others', () => {
    const t = steps['TODO'];
    expect(t?.due).toMatch(/^EXT_\d+\.done \+ 4 d$/);
    expect(t?.expected).toEqual({ from: expect.stringMatching(/^EXT_\d+\.done \+ 1 d$/), to: expect.stringMatching(/^EXT_\d+\.done \+ 2 d$/) });
    // Counted from a date or a value outside: the dates themselves
    expect(t?.not_before).toBe('2026-11-06');
    expect(t?.deadline).toBe('2026-12-20');
    expect(t?.date).toEqual({ from: '2026-11-07', to: '2026-11-08' });
    expect(steps['FECHA']?.input).toMatchObject({ min: '2026-11-05', max: '2027-01-04' });
    expect(steps['OPCION']?.options).toEqual([{ name: 'Uno', expires: '2026-12-15' }, 'Dos']);
  });

  it('keeps the timeline of the shared steps only, and drops the plan’s goal that points outside', () => {
    expect(out.document.timeline).toEqual([{ date: '2026-11-10', text: 'Hito visible', step: 'CAJAS' }]);
    expect(out.document.plan.goal).toBeUndefined();
    expect(out.document.plan.start).toBe('2026-11-01');
    expect(out.document.lines[0]?.goal).toBe('FIN');
  });

  it('loads cleanly for the viewer, with the same dates and states as for the owner', () => {
    const view = loadPlanDocument(out.document, { now: NOW });
    expect(view.issues.filter((i) => i.severity === 'error')).toEqual([]);
    const plan = view.plan;
    if (!plan) throw new Error('no plan');
    const byKey = Object.fromEntries(Object.entries(plan.nodes).map(([k, n]) => [k, out.records[n.uid]]));
    const ev = evaluatePlan(plan, byKey, NOW);
    for (const id of ['CAJAS', 'TODO', 'FECHA', 'OPCION', 'FIN']) expect(ev.nodes[id]?.status).toBe(o.ev.nodes[id]?.status);
    for (const field of ['date', 'notBefore', 'due', 'hard'] as const) {
      const mine = o.ev.dates.resolve(o.plan.nodes['TODO']?.timing[field] ?? null);
      const theirs = ev.dates.resolve(plan.nodes['TODO']?.timing[field] ?? null);
      expect(theirs && isoOf(theirs)).toBe(mine && isoOf(mine));
    }
  });
});

/* v0.8.3 fields: blocking events, retry loops and groups (boxes) */
const YAML_FIELDS = `format: 0.8.3
plan:
  title: Bloques
groups:
  - { id: G_CASA, name: Casa visible }
  - { id: G_PIEZA, name: Pieza visible, parent: G_CASA }
  - { id: G_PRIVADO, name: Grupo privado }
lines:
  - id: OCULTA
    name: Línea privada
    steps:
      - { id: REUNION, title: Reunión secreta, date: 2026-11-10 09:00, duration: 8 h, blocks: { targets: [PINTAR], when: window } }
      - { id: SALIDA, title: Salida secreta, requires: PROBAR }
      - { id: AVISO, title: Aviso secreto, group: G_PRIVADO }
  - id: VISIBLE
    name: Visible
    steps:
      - { id: PINTAR, title: Pintar, group: G_PIEZA }
      - { id: OBRA, title: Obra, date: 2026-11-20 08:00, duration: 4 h, blocks: { targets: [PINTAR, REUNION, OCULTA], when: window } }
      - id: PROBAR
        title: Probar
        retry: { exit: [SALIDA, LISTO], until: AVISO }
      - { id: LISTO, title: Listo, requires: PROBAR }
      - { id: SOLO_FUERA, title: Bloquea solo fuera, date: 2026-11-21 08:00, duration: 1 h, blocks: { targets: [OCULTA], when: window } }
`;

describe('v0.8.3 fields of a shared step that point outside', () => {
  const r = loadPlanText(YAML_FIELDS, { now: NOW });
  if (!r.ok || !r.plan || !r.document) throw new Error(describeIssues(r));
  const plan = r.plan;
  const ev = evaluatePlan(plan, {}, NOW);
  const out = shareDocument({ document: r.document, plan, ev, records: {}, lanes: new Set(['VISIBLE']), seed: SEED });
  const steps = Object.fromEntries((out.document.lines[0]?.steps ?? []).map((s) => [s.id, s]));
  const text = JSON.stringify(out);

  it('name nothing outside: blocked steps and lines, retry exits and conditions, groups of other steps', () => {
    for (const secret of ['REUNION', 'Reunión secreta', 'SALIDA', 'Salida secreta', 'AVISO', 'Aviso secreto', 'OCULTA', 'Línea privada', 'G_PRIVADO', 'Grupo privado']) expect(withoutUids(text)).not.toContain(secret);
    expect(steps['OBRA']?.blocks).toMatchObject({ targets: ['PINTAR'], when: 'window' });
    expect(steps['SOLO_FUERA']?.blocks).toBeUndefined();
    expect(steps['PROBAR']?.retry?.exit).toEqual(['LISTO']);
    expect(String(steps['PROBAR']?.retry?.until)).toMatch(/^EXT_\d+$/);
  });

  it('a line whose goal is a step outside keeps no goal (its key never travels)', () => {
    const r2 = loadPlanText(YAML_FIELDS.replace('    name: Visible\n', '    name: Visible\n    goal: SALIDA\n'), { now: NOW });
    if (!r2.ok || !r2.plan || !r2.document) throw new Error(describeIssues(r2));
    const o2 = shareDocument({ document: r2.document, plan: r2.plan, ev: evaluatePlan(r2.plan, {}, NOW), records: {}, lanes: new Set(['VISIBLE']), seed: SEED });
    expect(o2.document.lines[0]?.goal).toBeUndefined();
    expect(JSON.stringify(o2)).not.toContain('SALIDA');
    expect(loadPlanDocument(o2.document, { now: NOW }).issues.filter((i) => i.severity === 'error' || i.severity === 'fatal')).toEqual([]);
  });

  it('keep the groups that hold shared steps, with their parents', () => {
    expect(out.document.groups?.map((g) => g.id)).toEqual(['G_CASA', 'G_PIEZA']);
    expect(steps['PINTAR']?.group).toBe('G_PIEZA');
  });

  it('a step held now by a blocking event outside stays blocked for the viewer, and the copy loads', () => {
    expect(ev.nodes['PINTAR']?.blockedBy.map((b) => b.controller)).toEqual(['REUNION']);
    expect(steps['PINTAR']?.blocked).toBe(true);
    expect(steps['OBRA']?.blocked).toBeUndefined();
    const view = loadPlanDocument(out.document, { now: NOW });
    expect(view.issues.filter((i) => i.severity === 'error' || i.severity === 'fatal')).toEqual([]);
    const vplan = view.plan;
    if (!vplan) throw new Error('no plan');
    const vev = evaluatePlan(vplan, {}, NOW);
    expect(vev.nodes['PINTAR']?.status).toBe(ev.nodes['PINTAR']?.status);
  });
});

/* Stand-ins: done exactly when the atom they replace is met for the owner */
const YAML_ATOMS = `format: 0.8.3
plan:
  title: Umbrales
lines:
  - id: OCULTA
    name: Línea privada
    steps:
      - { id: RUTAS, type: decision, title: Rutas secretas, selection: multiple, options: [Norte, Sur, Este] }
      - { id: AVANCE, title: Avance secreto, quantity: { unit: km, required: 100 } }
  - id: VISIBLE
    name: Visible
    steps:
      - { id: POR_SUR, title: Por el sur, requires: RUTAS=Sur }
      - { id: POR_ESTE, title: Por el este, requires: RUTAS=Este }
      - { id: MEDIO, title: A medio camino, requires: "AVANCE>=40%" }
      - { id: TODO_A, title: Con todo, requires: AVANCE }
`;

describe('anonymous steps stand for the condition, not only for the step', () => {
  const r = loadPlanText(YAML_ATOMS, { now: NOW });
  if (!r.ok || !r.plan || !r.document) throw new Error(describeIssues(r));
  const plan = r.plan;
  const uid = (id: string) => plan.nodes[id]?.uid ?? '';
  const records: Record<string, NodeRecord> = {
    [uid('RUTAS')]: rec({ choice: 'Norte', chosen: ['Norte', 'Sur'], doneAt: local('2026-11-06 10:00').toISOString() }),
    [uid('AVANCE')]: rec({ contributions: [{ id: 'c1', amount: 50, at: null }] }),
  };
  const byKey = Object.fromEntries(Object.entries(plan.nodes).map(([k, n]) => [k, records[n.uid]]));
  const ev = evaluatePlan(plan, byKey, NOW);
  const out = shareDocument({ document: r.document, plan, ev, records, lanes: new Set(['VISIBLE']), seed: SEED });

  it('a second option chosen, a partial threshold and the whole step get the owner’s answer each', () => {
    expect(ev.nodes['POR_SUR']?.status).toBe('available');
    expect(ev.nodes['MEDIO']?.status).toBe('available');
    expect(ev.nodes['TODO_A']?.status).toBe('locked');
    const view = loadPlanDocument(out.document, { now: NOW });
    const vplan = view.plan;
    if (!vplan) throw new Error(JSON.stringify(view.issues));
    const vByKey = Object.fromEntries(Object.entries(vplan.nodes).map(([k, n]) => [k, out.records[n.uid]]));
    const vev = evaluatePlan(vplan, vByKey, NOW);
    for (const id of ['POR_SUR', 'POR_ESTE', 'MEDIO', 'TODO_A']) expect(vev.nodes[id]?.status, id).toBe(ev.nodes[id]?.status);
    // The threshold and the whole step are different conditions: two anonymous steps
    const steps = Object.fromEntries((out.document.lines[0]?.steps ?? []).map((s) => [s.id, s]));
    expect(steps['MEDIO']?.requires).not.toEqual(steps['TODO_A']?.requires);
    expect(JSON.stringify(out)).not.toContain('AVANCE');
  });
});

describe('the viewer’s copy of the dates', () => {
  it('turns every instant into this device’s wall-clock time, and leaves plain dates and expressions alone', () => {
    const instant = '2026-11-07T01:30:00.000Z';
    const localIso = isoOf({ date: new Date(instant), dateOnly: false });
    const doc = {
      format: '0.8.3',
      plan: { title: 'X' },
      lines: [
        {
          uid: 'u'.repeat(64),
          id: 'L',
          name: 'L',
          steps: [
            {
              uid: 'v'.repeat(64),
              id: 'A',
              title: 'A',
              date: { from: instant, to: '2026-11-09' },
              expected: instant,
              not_before: instant,
              due: 'EXT_1.done + 2 d',
              deadline: instant,
              auto_complete: instant,
              input: { type: 'date', min: instant, max: '2026-12-01' },
              options: [{ name: 'X', expires: instant }, 'Y', { name: 'Z' }],
            },
          ],
        },
      ],
      timeline: [
        { date: instant, end: instant, text: 'T' },
        { date: '2026-11-10', text: 'U' },
      ],
    } as unknown as PlanDocument;
    const out = localizeShareDates(doc);
    const s = out.lines[0]?.steps[0];
    expect(s?.date).toEqual({ from: localIso, to: '2026-11-09' });
    expect(s?.expected).toBe(localIso);
    expect(s?.not_before).toBe(localIso);
    expect(s?.due).toBe('EXT_1.done + 2 d');
    expect(s?.deadline).toBe(localIso);
    expect(s?.auto_complete).toBe(localIso);
    expect(s?.input).toMatchObject({ min: localIso, max: '2026-12-01' });
    expect(s?.options).toEqual([{ name: 'X', expires: localIso }, 'Y', { name: 'Z' }]);
    expect(out.timeline).toEqual([
      { date: localIso, end: localIso, text: 'T' },
      { date: '2026-11-10', text: 'U' },
    ]);
    // The input is never changed
    expect(doc.lines[0]?.steps[0]?.not_before).toBe(instant);
  });
});
