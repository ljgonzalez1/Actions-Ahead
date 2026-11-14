import { describe, expect, it } from 'vitest';
import { evaluatePlan, isoOf, type NodeRecord } from '../src/index.ts';
import { loadPlanDocument, loadPlanText, localizeShareDates, shareDocument, SHARE_HIDDEN_TITLE } from '../src/file/index.ts';
import type { PlanDocument } from '../src/file/document.ts';
import { local } from './waits.helpers.ts';

/**
 * APP_COMPARTIR / APP_LECTURA: a shared link sends only the lines of the tabs chosen, and nothing
 * of the rest of the plan, not even through what those lines depend on.
 */

const NOW = local('2026-11-10 12:00');
const YAML = `format: 8
plan:
  title: Mudanza
lines:
  - id: SALUD
    name: Salud privada
    steps:
      - { id: EXAMEN_VIH, title: Resultado del examen secreto, date: 2026-11-05 }
      - { id: DECIDIR, type: decision, title: Clínica, options: [Norte, Sur] }
      - { id: SEGUIR, title: Control, requires: EXAMEN_VIH, date: 2026-11-20 }
  - id: CASA
    name: Casa
    steps:
      - { id: CAJAS, title: Comprar cajas, requires: EXAMEN_VIH }
      - { id: EMBALAR, title: Embalar, requires: CAJAS and DECIDIR=Sur, date: EXAMEN_VIH.done + 3 d }
      - { id: LISTO, type: milestone, title: Listo, requires: EMBALAR }
`;

const done = (iso: string): NodeRecord => ({ checked: true, choice: null, value: null, iteration: 0, doneAt: iso, failedAck: null, updatedAt: iso });

function owner() {
  const r = loadPlanText(YAML, { now: NOW });
  if (!r.plan || !r.document) throw new Error(r.issues.map((i) => i.code).join(','));
  const plan = r.plan;
  const uid = (id: string) => plan.nodes[id]?.uid ?? '';
  const records: Record<string, NodeRecord> = {
    [uid('EXAMEN_VIH')]: done(local('2026-11-06 10:00').toISOString()),
    [uid('DECIDIR')]: { checked: false, choice: 'Sur', value: null, iteration: 0, doneAt: local('2026-11-06 11:00').toISOString(), failedAck: null, updatedAt: null },
  };
  const byKey = Object.fromEntries(Object.entries(plan.nodes).map(([k, n]) => [k, records[n.uid]]));
  const ev = evaluatePlan(plan, byKey, NOW);
  return { doc: r.document, plan, records, ev };
}

describe('shared links', () => {
  it('send only the lines shared: nothing of the others, not even their keys or titles', () => {
    const o = owner();
    const out = shareDocument({ document: o.doc, plan: o.plan, ev: o.ev, records: o.records, lanes: new Set(['CASA']), seed: 'abcdefghij012345' });
    const text = JSON.stringify(out);
    // Match whole sensitive words/phrases, not random UID substrings (e.g. an opaque UID
    // containing 'Sur' is not evidence that the private decision choice leaked).
    const sensitive = ['EXAMEN_VIH', 'Resultado del examen', 'SALUD', 'Salud privada', 'DECIDIR', 'Clínica', 'Norte', 'Sur', 'SEGUIR', 'Control'];
    const hasPrivateTerm = (json: string, term: string) => {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'u').test(json);
    };
    for (const secret of sensitive) expect(hasPrivateTerm(text, secret), `Shared document leaked ${secret}`).toBe(false);
    expect(hasPrivateTerm('{"uid":"xxSurNgKd4cbmaWPe"}', 'Sur')).toBe(false);
    expect(hasPrivateTerm('{"choice":"Sur"}', 'Sur')).toBe(true);
    expect(out.document.lines.map((l) => l.id)).toEqual(['CASA', out.hiddenLine]);
    const hidden = out.document.lines[1];
    expect(hidden?.steps.every((s) => s.title === SHARE_HIDDEN_TITLE)).toBe(true);
    // Two different things outside: the exam, and «the clinic chosen is Sur»
    expect(hidden?.steps).toHaveLength(2);
  });

  it('keep what the shared steps depend on: done, chosen, and dates counted from outside', () => {
    const o = owner();
    const out = shareDocument({ document: o.doc, plan: o.plan, ev: o.ev, records: o.records, lanes: new Set(['CASA']), seed: 'abcdefghij012345' });
    const steps = out.document.lines[0]?.steps ?? [];
    // «EXAMEN_VIH.done + 3 d» stays counted, from the anonymous step that stands for the exam
    const mine = o.ev.dates.resolve(o.plan.nodes['EMBALAR']?.timing.date ?? null);
    expect(mine).not.toBeNull();
    expect(steps.find((s) => s.id === 'EMBALAR')?.date).toMatch(/^EXT_\d+\.done \+ 3 d$/);
    const view = loadPlanDocument(out.document, { now: NOW });
    expect(view.plan).not.toBeNull();
    const plan = view.plan;
    if (!plan) return;
    const byKey = Object.fromEntries(Object.entries(plan.nodes).map(([k, n]) => [k, out.records[n.uid]]));
    const ev = evaluatePlan(plan, byKey, NOW);
    // The same date as the owner's
    const theirs = ev.dates.resolve(plan.nodes['EMBALAR']?.timing.date ?? null);
    expect(theirs && isoOf(theirs)).toBe(mine && isoOf(mine));
    // As for the owner: boxes available (the exam is done); packing waits for the boxes
    expect(ev.nodes['CAJAS']?.status).toBe(o.ev.nodes['CAJAS']?.status);
    expect(ev.nodes['EMBALAR']?.status).toBe(o.ev.nodes['EMBALAR']?.status);
    expect(ev.nodes['CAJAS']?.status).toBe('available');
  });

  it('when the decision outside goes the other way, the step shared still waits', () => {
    const o = owner();
    const uid = o.plan.nodes['DECIDIR']?.uid ?? '';
    const records = { ...o.records, [uid]: { ...(o.records[uid] as NodeRecord), choice: 'Norte' } };
    const byKey = Object.fromEntries(Object.entries(o.plan.nodes).map(([k, n]) => [k, records[n.uid]]));
    const ev = evaluatePlan(o.plan, byKey, NOW);
    const out = shareDocument({ document: o.doc, plan: o.plan, ev, records, lanes: new Set(['CASA']), seed: 'abcdefghij012345' });
    const hiddenDone = Object.values(out.records).filter((r) => r.checked).length;
    // Only the exam stands in as done; «Sur was chosen» is not
    expect(hiddenDone).toBe(1);
  });

  it('a share of every line needs nothing hidden', () => {
    const o = owner();
    const out = shareDocument({ document: o.doc, plan: o.plan, ev: o.ev, records: o.records, lanes: new Set(['CASA', 'SALUD']), seed: 'abcdefghij012345' });
    expect(out.hiddenLine).toBeNull();
    expect(out.document.lines).toHaveLength(2);
  });
});

/**
 * APP_RELOJ: the server (TZ=UTC) builds what a link shows; the owner and the viewer are in Santiago.
 * Dates counted from when something outside was done must show as on the owner's device: no shift
 * of hours, and no day moved by an evening check-off.
 */
describe('shared links across time zones', () => {
  const ZONED = `format: 8
plan:
  title: Zonas
lines:
  - id: PRIV
    name: Privado
    steps:
      - { id: OCULTO, title: Algo privado }
      - { id: PLAZO_OCULTO, title: Plazo privado, requires: OCULTO, deadline: OCULTO.done + 2 h }
  - id: VIS
    name: Visible
    steps:
      - { id: DIA, title: Tres días después, requires: OCULTO, date: OCULTO.done + 3 d }
      - { id: HORA, title: Un día después, requires: OCULTO, date: OCULTO.done + 24 h }
      - { id: CADENA, title: Una hora después del plazo, requires: OCULTO, date: PLAZO_OCULTO.deadline + 1 h }
`;
  const DONE_AT = '2026-11-07T01:30:00.000Z'; // 22:30 of the 6th in Santiago, already the 7th in UTC
  const at = (zone: string, fn: () => void) => {
    const before = process.env['TZ'];
    process.env['TZ'] = zone;
    try {
      fn();
    } finally {
      if (before === undefined) delete process.env['TZ'];
      else process.env['TZ'] = before;
    }
  };
  type Rec = Record<string, NodeRecord | undefined>;
  const evaluate = (text: string | null, doc: Parameters<typeof loadPlanDocument>[0] | null, records: Rec | ((p: { nodes: Record<string, { uid: string } | undefined> }) => Rec)) => {
    const now = new Date('2026-11-08T15:00:00.000Z');
    const r = doc ? loadPlanDocument(doc, { now }) : loadPlanText(text ?? '', { now });
    if (!r.plan) throw new Error('no plan');
    const plan = r.plan;
    const byUid = typeof records === 'function' ? records(plan) : records;
    const byKey = Object.fromEntries(Object.entries(plan.nodes).map(([k, n]) => [k, byUid[n.uid]]));
    return { plan, doc: r.document, byUid, ev: evaluatePlan(plan, byKey, now) };
  };
  const doneHidden = (p: { nodes: Record<string, { uid: string } | undefined> }): Rec => ({ [p.nodes['OCULTO']?.uid ?? '']: done(DONE_AT) });
  const dates = (o: ReturnType<typeof evaluate>) => Object.fromEntries(['DIA', 'HORA', 'CADENA'].map((k) => [k, ((r) => (r ? (r.dateOnly ? isoOf(r) : r.date.toISOString()) : null))(o.ev.dates.resolve(o.plan.nodes[k]?.timing.date ?? null))]));

  it('show the dates the owner sees, wherever the server is', () => {
    let owner: Record<string, string | null> = {};
    let shared: ReturnType<typeof shareDocument> | null = null;
    // The owner, in Santiago
    at('America/Santiago', () => {
      owner = dates(evaluate(ZONED, null, doneHidden));
    });
    expect(owner['DIA']).toBe('2026-11-09');
    expect(owner['HORA']).toBe('2026-11-08T01:30:00.000Z');
    expect(owner['CADENA']).toBe('2026-11-07T04:30:00.000Z');
    // The server, in UTC
    at('UTC', () => {
      const o = evaluate(ZONED, null, doneHidden);
      if (!o.doc) throw new Error('no document');
      shared = shareDocument({ document: o.doc, plan: o.plan, ev: o.ev, records: o.byUid, lanes: new Set(['VIS']), seed: 'abcdefghij012345' });
    });
    const out = shared as ReturnType<typeof shareDocument> | null;
    if (!out) throw new Error('not shared');
    expect(JSON.stringify(out.document)).not.toContain('OCULTO');
    // The viewer, in Santiago: the same dates as the owner
    at('America/Santiago', () => {
      const view = evaluate(null, localizeShareDates(out.document), out.records);
      expect(dates(view)).toEqual(owner);
    });
    // A viewer elsewhere sees the same moments (its own local day for whole days)
    at('Asia/Kolkata', () => {
      const view = evaluate(null, localizeShareDates(out.document), out.records);
      const d = dates(view);
      expect(d['HORA']).toBe(owner['HORA']);
      expect(d['CADENA']).toBe(owner['CADENA']);
      expect(d['DIA']).toBe('2026-11-10');
    });
  });

  it('turn instants into local times of the viewer, once', () => {
    at('America/Santiago', () => {
      const doc = localizeShareDates({
        format: 8,
        plan: { uid: 'p0000000000000000000a', title: 'x' },
        lines: [{ uid: 'l0000000000000000000a', id: 'A', name: 'A', steps: [{ uid: 's0000000000000000000a', id: 'S', title: 'S', date: '2026-11-08T01:30:00.000Z', deadline: '2026-11-20' }] }],
      } as PlanDocument);
      const st = doc.lines[0]?.steps[0];
      expect(st?.date).toBe('2026-11-07 22:30');
      expect(st?.deadline).toBe('2026-11-20');
      // A second pass changes nothing (no conversion done twice)
      expect(localizeShareDates(doc)).toEqual(doc);
    });
  });
});
