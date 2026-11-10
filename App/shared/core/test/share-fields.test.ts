import { describe, expect, it } from 'vitest';
import { evaluatePlan, isoOf, type NodeRecord } from '../src/index.ts';
import { loadPlanDocument, loadPlanText, localizeShareDates, shareDocument } from '../src/file/index.ts';
import type { PlanDocument } from '../src/file/document.ts';
import { describeIssues } from './helpers.ts';
import { local } from './waits.helpers.ts';

/**
 * APP_COMPARTIR, APP_CASOS_BORDE: every field of a shared step that can point outside the tabs
 * shared — requirements in all their forms, blocks, suggestions, dates of every kind, date inputs,
 * options that expire, the timeline and the plan's own goal and start — is rewritten so that nothing
 * outside travels, while the shared steps keep their dates and states.
 */

const NOW = local('2026-11-10 12:00');
const SEED = 'abcdefghij012345';

const YAML = `format: 8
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
    for (const secret of ['SECRETO', 'Paso secreto', 'ELEGIR', 'Elección secreta', 'Norte', 'FECHA_OCULTA', 'Fecha secreta', 'OCULTA', 'Línea privada', 'Hito secreto']) expect(text).not.toContain(secret);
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

describe('the viewer’s copy of the dates', () => {
  it('turns every instant into this device’s wall-clock time, and leaves plain dates and expressions alone', () => {
    const instant = '2026-11-07T01:30:00.000Z';
    const localIso = isoOf({ date: new Date(instant), dateOnly: false });
    const doc = {
      format: 8,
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

describe('hidden amount rules on repeated steps', () => {
  it.each([
    ['all', '19.999999', 'blocked'],
    ['all', '20', 'available'],
    ['any', '19.999999', 'available'],
  ] as const)('keeps a redacted series safe in %s mode with %s paid', (mode, paid, status) => {
    const hidden = 'hidden'.padEnd(64, 'x');
    const visible = 'visible'.padEnd(64, 'x');
    const source = loadPlanDocument({
      format: 8, plan: { title: 'Financial privacy' }, lines: [
        { id: 'PRIVATE', name: 'Hidden funding', steps: [
          { id: 'FUND', uid: hidden, title: 'Private fund', funds: { currency: 'CLP', total: '30', paid } },
        ] },
        { id: 'PUBLIC', name: 'Shared', steps: [
          { id: 'PUBLIC_FUND', uid: visible, title: 'Public fund', funds: { currency: 'CLP', total: '30', paid: '20' } },
          { id: 'VISIT', title: 'Two visits', repeat: { times: 2, chained: false },
            amounts: { mode, items: [
              { source: hidden, metric: 'paid', unit: 'CLP', minimum: '20' },
              { source: visible, metric: 'paid', unit: 'CLP', minimum: '20' },
            ] } },
        ] },
      ],
    }, { now: NOW });
    expect(source.ok).toBe(true);
    const plan = source.plan!;
    const ev = evaluatePlan(plan, {}, NOW);
    const shared = shareDocument({ document: source.document!, plan, ev, records: {}, lanes: new Set(['PUBLIC']), seed: SEED });
    expect(JSON.stringify(shared)).not.toContain(hidden);
    const series = shared.document.lines.flatMap(({ steps }) => steps).find(({ id }) => id === 'VISIT');
    expect(series?.amounts).toBeUndefined();
    const view = loadPlanDocument(shared.document, { now: NOW });
    expect(view.ok).toBe(true);
    const viewer = evaluatePlan(view.plan!, {}, NOW);
    expect(viewer.nodes.VISIT_1?.status).toBe(status);
    expect(viewer.nodes.VISIT_2?.status).toBe(status);
  });
});
