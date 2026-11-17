import { describe, expect, it } from 'vitest';
import { atomDoc, describeReqDoc, planEdit, planInsertOnEdge, substituteAtom, substituteInReqDoc, type AtomMatch, type InsertEdge } from '../src/edit/index.ts';
import { formatReq, parseReqString } from '../src/expr/req.ts';
import type { PlanDocument, RequirementDoc } from '../src/file/index.ts';
import type { CompiledPlan } from '../src/index.ts';
import { loadYaml, planWith } from './helpers.ts';

/**
 * REQ_INSERT_NODE: inserting a node N on a connection A → B moves the requirement (or the option)
 * of A that belongs to that connection to N and replaces only that reference of B by N, keeping the
 * other requirements, operators and branches; one batch, validated as a whole (a failure creates
 * nothing).
 */

const NOW = new Date('2026-11-04T10:00');
const LINE = 'L'.repeat(64);
const NEW_UID = 'n'.repeat(64);

const m = (id: string, option: string | null = null, strong = false): AtomMatch => ({ id, option, strong });

describe('REQ_INSERT_NODE · substituting one reference in an expression tree', () => {
  const cases: Array<[string, AtomMatch, string, number]> = [
    // expression, connection, expected, replaced
    ['A', m('A'), 'N', 1],
    ['A and B', m('A'), 'N and B', 1],
    ['A or B', m('B'), 'A or N', 1],
    ['DEC=«Yes» and (CALL or MAIL)', m('DEC', 'Yes'), 'N and (CALL or MAIL)', 1],
    ['(DEC=«Yes» or X) and DEC=«No»', m('DEC', 'Yes'), '(N or X) and DEC=«No»', 1],
    ['DEC=«No» or (DEC=«Yes» and Z)', m('DEC', 'Yes'), 'DEC=«No» or N and Z', 1],
    // The plain key and the option are different connections
    ['DEC and DEC=«Yes»', m('DEC'), 'N and DEC=«Yes»', 1],
    // The same connection written twice: both references are the same track
    ['A and (A or C)', m('A'), 'N and (N or C)', 2],
    // Not found: unchanged
    ['B and C', m('A'), 'B and C', 0],
    ['DEC=«No»', m('DEC', 'Yes'), 'DEC=«No»', 0],
  ];
  it.each(cases)('%s with %j → %s', (src, match, expected, count) => {
    const e = parseReqString(src);
    expect(e).not.toBeNull();
    const r = substituteAtom(e!, match, { id: 'N', option: null, label: null, strong: false });
    expect(r.count).toBe(count);
    expect(formatReq(r.expr)).toBe(expected);
  });

  it('atoms under «not» are conditions, never connections: they stay', () => {
    const e = parseReqString('A and not A')!;
    const r = substituteAtom(e, m('A'), { id: 'N', option: null, label: null, strong: false });
    expect(r.count).toBe(1);
    expect(formatReq(r.expr)).toBe('N and not A');
  });

  it('a critical connection only matches critical atoms', () => {
    const e = {
      op: 'all' as const,
      items: [
        { op: 'atom' as const, atom: { id: 'A', option: null, label: null, strong: true } },
        { op: 'atom' as const, atom: { id: 'A', option: null, label: null, strong: false } },
      ],
    };
    const strong = substituteAtom(e, m('A', null, true), { id: 'N', option: null, label: null, strong: true });
    expect(strong.count).toBe(1);
    expect(strong.expr).toMatchObject({ items: [{ atom: { id: 'N', strong: true } }, { atom: { id: 'A', strong: false } }] });
  });
});

describe('REQ_INSERT_NODE · substituting in a requirement as the document writes it', () => {
  const table: Array<[string, RequirementDoc, AtomMatch, RequirementDoc, number]> = [
    ['text', 'DEC=«Yes» and (CALL or MAIL)', m('DEC', 'Yes'), 'N and (CALL or MAIL)', 1],
    ['list = all', ['A', 'B', 'C'], m('B'), ['A', 'N', 'C'], 1],
    ['list with a text inside', ['A or B', 'C'], m('B'), ['A or N', 'C'], 1],
    ['any', { any: ['A', 'DEC=«Yes»'] }, m('DEC', 'Yes'), { any: ['A', 'N'] }, 1],
    ['all inside any', { any: [{ all: ['A', 'B'] }, 'C'] }, m('A'), { any: [{ all: ['N', 'B'] }, 'C'] }, 1],
    ['step with label: the label moves to the new node', { step: 'A', label: 'valid ID' }, m('A'), { step: 'N' }, 1],
    ['critical step keeps its style', { step: 'A', style: 'critical' }, m('A', null, true), { step: 'N', style: 'critical' }, 1],
    ['a critical step is not the plain connection', { step: 'A', style: 'critical' }, m('A'), { step: 'A', style: 'critical' }, 0],
    ['nothing to replace keeps the exact text', 'B  and   C', m('A'), 'B  and   C', 0],
  ];
  it.each(table)('%s', (_name, doc, match, expected, count) => {
    const r = substituteInReqDoc(doc, match, 'N');
    expect(r.count).toBe(count);
    expect(r.doc).toEqual(expected);
  });

  it('the first atom replaced (with its label and style) is what the new node requires', () => {
    const found: { atom: Parameters<typeof atomDoc>[0] | null } = { atom: null };
    substituteInReqDoc(['X', { step: 'A', label: 'valid ID', style: 'critical' }], m('A', null, true), 'N', found);
    expect(found.atom).toMatchObject({ id: 'A', label: 'valid ID', strong: true });
    expect(atomDoc(found.atom!)).toEqual({ step: 'A', label: 'valid ID', style: 'critical' });
    expect(atomDoc({ id: 'D', option: 'Yes', label: null, strong: false })).toBe('D=«Yes»');
    expect(atomDoc({ id: 'A', option: null, label: null, strong: false })).toBe('A');
  });

  it('describes a requirement with titles for the proposal', () => {
    expect(describeReqDoc(['A', { any: ['B', 'D=«Yes»'] }], (k) => k.toLowerCase())).toBe('a and (b or d=«Yes»)');
    expect(describeReqDoc(undefined)).toBeNull();
  });
});

/* ───────────── The whole batch, validated as the server does ───────────── */

function plan(text: string): { doc: PlanDocument; compiled: CompiledPlan } {
  const r = loadYaml(text, NOW);
  if (!r.document || !r.plan) throw new Error(r.issues.map((i) => `${i.code} ${JSON.stringify(i.params)}`).join('\n'));
  return { doc: r.document, compiled: r.plan };
}

const decisionPlan = () =>
  plan(
    planWith(
      `  - id: L\n    uid: "${LINE}"\n    name: Paperwork\n    steps:\n` +
        `      - { id: DEC, type: decision, title: Is there an appointment?, options: [Yes, No] }\n` +
        `      - { id: CALL, title: Call }\n      - { id: MAIL, title: Write }\n` +
        `      - { id: B, title: Go to the registry, requires: 'DEC=«Yes» and (CALL or MAIL)' }\n` +
        `      - { id: F, title: Another way, requires: 'DEC=«No»' }\n`,
    ),
  );

const edgeOf = (p: CompiledPlan, from: string, to: string, option: string | null = null): InsertEdge => {
  const e = p.edges.find((x) => x.from === from && x.to === to && x.option === option);
  if (!e) throw new Error(`no edge ${from} → ${to}`);
  return { from: e.from, to: e.to, kind: e.kind, option: e.option, back: e.back, implicit: e.implicit };
};

describe('REQ_INSERT_NODE · the batch', () => {
  it('A=«Yes» inside AND/OR: N requires DEC=«Yes»; B keeps (C or E); the other branch is untouched', () => {
    const { doc, compiled } = decisionPlan();
    const r = planInsertOnEdge(doc, { edge: edgeOf(compiled, 'DEC', 'B', 'Yes'), line: LINE, step: { title: 'Book an appointment' }, uid: NEW_UID });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.key).toBe('BOOK_AN_APPOINTMENT');
    expect(r.transferred).toBe('DEC=«Yes»');
    expect(r.before).toBe('DEC=«Yes» and (CALL or MAIL)');
    expect(r.after).toBe('BOOK_AN_APPOINTMENT and (CALL or MAIL)');
    const v = planEdit(doc, r.ops, { now: NOW });
    expect(v.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(v.ok).toBe(true);
    const p = v.load!.plan!;
    // DEC=«Yes» → N → B, CALL → B, MAIL → B, DEC=«No» → F
    const pairs = p.edges.filter((e) => !e.implicit).map((e) => `${e.from}>${e.to}${e.option ? `=${e.option}` : ''}`);
    expect(pairs).toEqual(expect.arrayContaining(['DEC>BOOK_AN_APPOINTMENT=Yes', 'BOOK_AN_APPOINTMENT>B', 'CALL>B', 'MAIL>B', 'DEC>F=No']));
    expect(pairs).not.toContain('DEC>B=Yes');
    expect(p.nodes['BOOK_AN_APPOINTMENT']!.uid).toBe(NEW_UID);
  });

  it('a partial threshold or the money measure moves with the connection (N requires «A>=40%», never «A done»)', () => {
    const r0 = loadYaml(
      planWith(`  - uid: "${LINE}"
    id: L
    name: Line
    steps:
      - { id: RUNNING, title: Run 100 km, quantity: { unit: km, required: 100 } }
      - { id: PAYMENT, title: Pay, money: { currency: CLP, amount: 1000, mode: funds } }
      - { id: HALF, title: Halfway, requires: "RUNNING>=40% and PAYMENT.available" }
`),
      NOW,
    );
    const doc = r0.document as PlanDocument;
    const compiled = r0.plan as CompiledPlan;
    const partial = planInsertOnEdge(doc, { edge: edgeOf(compiled, 'RUNNING', 'HALF'), line: LINE, step: { title: 'Check the trainers' }, uid: NEW_UID });
    if (!partial.ok) throw new Error(partial.code);
    expect(partial.transferred).toBe('RUNNING>=40%');
    expect(partial.after).toBe('CHECK_THE_TRAINERS and PAYMENT.available');
    const money = planInsertOnEdge(doc, { edge: edgeOf(compiled, 'PAYMENT', 'HALF'), line: LINE, step: { title: 'Confirm the funds' } });
    if (!money.ok) throw new Error(money.code);
    expect(money.transferred).toBe('PAYMENT.available');
    expect(atomDoc({ id: 'A', option: null, label: 'mitad', strong: true, min: { amount: 50, percent: true } })).toEqual({ step: 'A>=50%', label: 'mitad', style: 'critical' });
    const v = planEdit(doc, partial.ops, { now: NOW });
    expect(v.ok).toBe(true);
  });

  it('two operations, one batch: create the node, then change B', () => {
    const { doc, compiled } = decisionPlan();
    const r = planInsertOnEdge(doc, { edge: edgeOf(compiled, 'CALL', 'B'), line: LINE, step: { title: 'Confirm', type: 'decision', options: ['Yes', 'No'] }, uid: NEW_UID });
    if (!r.ok) throw new Error(r.code);
    expect(r.ops.map((o) => o.op)).toEqual(['step.create', 'step.update']);
    expect(r.ops[0]).toMatchObject({ op: 'step.create', uid: NEW_UID, line: LINE, step: { id: 'CONFIRM', type: 'decision', requires: 'CALL' } });
    expect(r.after).toBe('DEC=«Yes» and (CONFIRM or MAIL)');
    expect(planEdit(doc, r.ops, { now: NOW }).ok).toBe(true);
  });

  it('an event (a node with a date) can be inserted too', () => {
    const { doc, compiled } = decisionPlan();
    const r = planInsertOnEdge(doc, { edge: edgeOf(compiled, 'MAIL', 'B'), line: LINE, step: { title: 'Appointment', date: '2026-12-01 10:00' } });
    if (!r.ok) throw new Error(r.code);
    const v = planEdit(doc, r.ops, { now: NOW });
    expect(v.ok).toBe(true);
    expect(v.load!.plan!.nodes['APPOINTMENT']!.timing.date).not.toBeNull();
  });

  it('a validation failure rejects the whole batch: nothing is created and B keeps its connection', () => {
    const { doc, compiled } = decisionPlan();
    const r = planInsertOnEdge(doc, { edge: edgeOf(compiled, 'CALL', 'B'), line: LINE, step: { title: 'Loop', requires: 'B' } as never });
    if (!r.ok) throw new Error(r.code);
    // The requirements of the new node are always the transferred ones (the caller cannot slip one in)
    expect(r.ops[0]).toMatchObject({ step: { requires: 'CALL' } });
    // A cycle made on purpose: N also requires B → B requires N
    const cyclic = [{ ...r.ops[0]!, step: { ...(r.ops[0] as { step: object }).step, requires: ['CALL', 'B'] } } as (typeof r.ops)[number], r.ops[1]!];
    const v = planEdit(doc, cyclic, { now: NOW });
    expect(v.ok).toBe(false);
    expect(v.issues.some((i) => i.severity === 'error')).toBe(true);
    // The document given is never changed
    expect(doc.lines[0]!.steps.find((s) => s.id === 'B')!.requires).toBe('DEC=«Yes» and (CALL or MAIL)');
    expect(doc.lines[0]!.steps.some((s) => s.id === 'LOOP')).toBe(false);
  });

  it('a key already taken fails at once (the server would refuse it the same way)', () => {
    const { doc, compiled } = decisionPlan();
    const r = planInsertOnEdge(doc, { edge: edgeOf(compiled, 'CALL', 'B'), line: LINE, step: { title: 'X', id: 'MAIL' } });
    if (!r.ok) throw new Error(r.code);
    const v = planEdit(doc, r.ops, { now: NOW });
    expect(v.ok).toBe(false);
    expect(v.issues.map((i) => i.code)).toContain('edit-key-taken');
  });

  it('a connection from the start (no requirements): N starts the route and B requires N', () => {
    const { doc, compiled } = decisionPlan();
    const r = planInsertOnEdge(doc, { edge: edgeOf(compiled, 'START', 'CALL'), line: LINE, step: { title: 'Before' } });
    if (!r.ok) throw new Error(r.code);
    expect(r.after).toBe('BEFORE');
    expect(r.transferred).toBeUndefined();
    expect(planEdit(doc, r.ops, { now: NOW }).ok).toBe(true);
  });

  it('a suggested order (soft): N after A, B after N', () => {
    const { doc, compiled } = plan(planWith(`  - id: L\n    uid: "${LINE}"\n    name: L\n    steps:\n      - { id: A, title: A }\n      - { id: B, title: B, suggested: [A] }\n`));
    const e = compiled.edges.find((x) => x.kind === 'soft')!;
    const r = planInsertOnEdge(doc, { edge: { ...e }, line: LINE, step: { title: 'Middle' } });
    if (!r.ok) throw new Error(r.code);
    expect(r.field).toBe('suggested');
    expect(r.after).toEqual(['MIDDLE']);
    expect(r.transferred).toEqual(['A']);
    expect(planEdit(doc, r.ops, { now: NOW }).ok).toBe(true);
  });

  it('refuses what cannot be split, with a code the interface explains', () => {
    const { doc, compiled } = decisionPlan();
    const e = edgeOf(compiled, 'CALL', 'B');
    expect(planInsertOnEdge(doc, { edge: { ...e, kind: 'link' }, line: LINE, step: { title: 'x' } })).toEqual({ ok: false, code: 'edge-not-insertable' });
    expect(planInsertOnEdge(doc, { edge: { ...e, back: true }, line: LINE, step: { title: 'x' } })).toEqual({ ok: false, code: 'edge-not-insertable' });
    expect(planInsertOnEdge(doc, { edge: e, line: LINE, step: { title: '   ' } })).toEqual({ ok: false, code: 'title-empty' });
    expect(planInsertOnEdge(doc, { edge: { ...e, to: 'GONE' }, line: LINE, step: { title: 'x' } })).toEqual({ ok: false, code: 'step-missing' });
    // The plan changed meanwhile (another device removed the reference): stale connection
    expect(planInsertOnEdge(doc, { edge: { ...e, from: 'F' }, line: LINE, step: { title: 'x' } })).toEqual({ ok: false, code: 'reference-missing' });
  });
});
