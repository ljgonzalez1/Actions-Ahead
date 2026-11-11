import { describe, expect, it } from 'vitest';
import { applyEdits, checkEditOps, planEdit, suggestLineKey, suggestStepKey, type EditOp } from '../src/edit/index.ts';
import { minimalDocument, type PlanDocument } from '../src/file/index.ts';
import { isUid } from '../src/index.ts';
import { loadYaml, planWith } from './helpers.ts';

const NOW = new Date('2026-11-04T10:00');
const UID_A = 'a'.repeat(64);
const UID_B = 'b'.repeat(64);
const UID_X = 'x'.repeat(64);

function current(): PlanDocument {
  const r = loadYaml(
    planWith(
      `  - id: A\n    uid: "${UID_A}"\n    name: Find a flat\n    goal: A3\n    steps:\n` +
        `      - { id: A1, title: Search }\n      - { id: A2, title: Visit, requires: A1 }\n      - { id: A3, type: milestone, title: Signed, requires: 'A2 and B1' }\n` +
        `  - id: B\n    uid: "${UID_B}"\n    name: Bank\n    goal: B1\n    steps:\n      - { id: B1, title: Loan, date: "2026-12-01" }\n`,
    ),
    NOW,
  );
  if (!r.document) throw new Error('fixture');
  return r.document;
}
const uidOf = (doc: PlanDocument, key: string) => doc.lines.flatMap((l) => l.steps).find((s) => s.id === key)!.uid;
const stepOf = (doc: PlanDocument, key: string) => doc.lines.flatMap((l) => l.steps).find((s) => s.id === key);

describe('edit operations: building a plan from the editor', () => {
  it('a new user starts with an empty plan and builds lines and steps', () => {
    const doc = minimalDocument('My plan', NOW);
    const ops: EditOp[] = [
      { op: 'line.create', uid: UID_X, line: { name: 'Move house' } },
      { op: 'step.create', line: UID_X, step: { title: 'Pack the boxes' } },
      { op: 'step.create', line: UID_X, step: { title: 'Moving day', type: 'milestone', requires: 'PACK_THE_BOXES', date: '2026-12-15' } },
      { op: 'line.update', uid: UID_X, set: { goal: 'MOVING_DAY' } },
    ];
    const r = planEdit(doc, ops, { now: NOW });
    expect(r.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(r.ok).toBe(true);
    const line = r.load!.document!.lines[0]!;
    expect(line.id).toBe('MH');
    expect(line.steps.map((s) => s.id)).toEqual(['PACK_THE_BOXES', 'MOVING_DAY']);
    expect(line.steps.every((s) => isUid(s.uid))).toBe(true);
    expect(r.load!.plan!.nodes['MOVING_DAY']!.req).not.toBeNull();
  });

  it('texts sent by an app are cleaned like the ones of a file (controls, invisible characters, direction overrides)', () => {
    const doc = minimalDocument('My plan', NOW);
    const ch = (...codes: number[]) => String.fromCodePoint(...codes);
    const r = planEdit(
      doc,
      [
        { op: 'line.create', uid: UID_X, line: { name: `Ho${ch(0x200b)}me` } },
        { op: 'step.create', line: UID_X, step: { title: `Pay${ch(0x202e)} rent${ch(7)}`, description: `Line 1\r\nLine 2${ch(0x2066)}`, tags: [`ca${ch(0xfeff)}sa`] } },
      ],
      { now: NOW },
    );
    expect(r.ok).toBe(true);
    const line = r.load!.document!.lines[0]!;
    expect(line.name).toBe('Home');
    expect(line.steps[0]).toMatchObject({ title: 'Pay rent', description: 'Line 1\nLine 2', tags: ['casa'] });
  });

  it('a proposed uid that is taken is replaced, and later operations follow it', () => {
    const doc = current();
    const r = applyEdits(doc, [
      { op: 'step.create', uid: UID_A, line: UID_B, step: { title: 'Sign' } },
      { op: 'step.update', uid: UID_A, set: { description: 'At the notary' } },
    ]);
    expect(r.issues).toEqual([]);
    const created = stepOf(r.document, 'SIGN')!;
    expect(created.uid).not.toBe(UID_A);
    expect(r.uidMap[UID_A]).toBe(created.uid);
    expect(created.description).toBe('At the notary');
  });

  it('renaming a key renames every reference to it', () => {
    const doc = current();
    const r = planEdit(doc, [{ op: 'step.update', uid: uidOf(doc, 'B1'), set: { id: 'LOAN' } }], { now: NOW });
    expect(r.ok).toBe(true);
    const out = r.load!.document!;
    expect(stepOf(out, 'A3')!.requires).toBe('A2 and LOAN');
    expect(out.lines[1]!.goal).toBe('LOAN');
  });

  it('a key already in use is rejected', () => {
    const doc = current();
    const r = planEdit(doc, [{ op: 'step.update', uid: uidOf(doc, 'B1'), set: { id: 'A1' } }]);
    expect(r.ok).toBe(false);
    expect(r.issues[0]).toMatchObject({ code: 'edit-key-taken', params: { key: 'A1', op: 1 } });
  });

  it('moving a step to another line and sharing it with a third', () => {
    const doc = current();
    const r = planEdit(
      doc,
      [
        { op: 'line.create', uid: UID_X, line: { id: 'LEGAL', name: 'Paperwork' } },
        { op: 'step.move', uid: uidOf(doc, 'A1'), line: UID_B },
        { op: 'step.update', uid: uidOf(doc, 'A1'), set: { shared_with: ['A', 'LEGAL'] } },
      ],
      { now: NOW },
    );
    expect(r.ok).toBe(true);
    const out = r.load!.document!;
    expect(out.lines.find((l) => l.id === 'B')!.steps.map((s) => s.id)).toContain('A1');
    expect(r.load!.plan!.nodes['A1']!.shared).toEqual(['A', 'LEGAL']);
  });
});

describe('edit operations: the backend refuses edits that break the plan', () => {
  it('A depends on B and B depends on A: rejected, naming the cycle', () => {
    const doc = current();
    const r = planEdit(doc, [{ op: 'step.update', uid: uidOf(doc, 'A1'), set: { requires: 'A2' } }], { now: NOW });
    expect(r.ok).toBe(false);
    const c = r.issues.find((i) => i.code === 'cycle')!;
    expect(c.severity).toBe('error');
    expect(String(c.params['cycle'])).toContain('A1');
    expect(String(c.params['cycle'])).toContain('A2');
  });

  it('contradictory dates are rejected; a deadline that may be missed is accepted with a warning', () => {
    const doc = current();
    const bad = planEdit(doc, [{ op: 'step.update', uid: uidOf(doc, 'B1'), set: { deadline: '2026-11-20' } }], { now: NOW });
    expect(bad.ok).toBe(false);
    expect(bad.issues.find((i) => i.code === 'date-after-deadline')).toMatchObject({ severity: 'error', nodeId: 'B1' });
    const risky = planEdit(doc, [{ op: 'step.update', uid: uidOf(doc, 'A3'), set: { deadline: '2026-11-25' } }], { now: NOW });
    expect(risky.ok).toBe(true);
    expect(risky.issues.find((i) => i.code === 'deadline-unreachable')?.severity).toBe('warning');
  });

  it('deleting a step others need: refused unless the links are removed too', () => {
    const doc = current();
    const refused = planEdit(doc, [{ op: 'step.delete', uid: uidOf(doc, 'A2') }]);
    expect(refused.ok).toBe(false);
    expect(refused.issues[0]).toMatchObject({ code: 'edit-referenced', params: { name: 'Visit', by: 'A3' } });
    const detached = planEdit(doc, [{ op: 'step.delete', uid: uidOf(doc, 'A2'), detach: true }], { now: NOW });
    expect(detached.ok).toBe(true);
    expect(stepOf(detached.load!.document!, 'A3')!.requires).toBe('B1');
    expect(detached.edit.deletedSteps).toEqual([uidOf(doc, 'A2')]);
  });

  it('deleting a line: its steps can move to another line first', () => {
    const doc = current();
    const r = planEdit(doc, [{ op: 'line.delete', uid: UID_B, steps: 'move', target: UID_A }], { now: NOW });
    expect(r.ok).toBe(true);
    const out = r.load!.document!;
    expect(out.lines.map((l) => l.id)).toEqual(['A']);
    expect(out.lines[0]!.steps.map((s) => s.id)).toContain('B1');
    const refused = planEdit(doc, [{ op: 'line.delete', uid: UID_B, steps: 'delete' }]);
    expect(refused.issues[0]?.code).toBe('edit-referenced');
  });

  it('identity, progress and unknown fields cannot be changed; prototype tricks are ignored', () => {
    const doc = current();
    const r = applyEdits(doc, [{ op: 'step.update', uid: uidOf(doc, 'A1'), set: { state: 'done' } as never }]);
    expect(r.issues[0]?.code).toBe('edit-field-unknown');
    const evil = JSON.parse('{"description": "x", "links": [{"url": "https://example.com", "__proto__": {"polluted": 1}}]}') as Record<string, unknown>;
    const ok = applyEdits(doc, [{ op: 'step.update', uid: uidOf(doc, 'A1'), set: evil }]);
    expect(ok.issues).toEqual([]);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    const required = applyEdits(doc, [{ op: 'step.update', uid: uidOf(doc, 'A1'), set: { title: null } }]);
    expect(required.issues[0]?.code).toBe('edit-required');
  });

  it('reordering needs every line exactly once', () => {
    const doc = current();
    expect(applyEdits(doc, [{ op: 'line.reorder', order: [UID_B, UID_A] }]).document.lines.map((l) => [l.id, l.order])).toEqual([
      ['A', 2],
      ['B', 1],
    ]);
    expect(applyEdits(doc, [{ op: 'line.reorder', order: [UID_B] }]).issues[0]?.code).toBe('edit-invalid');
  });
});

describe('edit operations: network checks and keys', () => {
  it('rejects malformed batches', () => {
    expect(checkEditOps([]).ok).toBe(false);
    expect(checkEditOps([{ op: 'step.delete', uid: 'nope' }])).toEqual({ ok: false, params: { op: 1, field: 'uid' } });
    expect(checkEditOps([{ op: 'drop.table' }]).ok).toBe(false);
    expect(checkEditOps([{ op: 'step.update', uid: UID_A, set: { title: 'x' } }]).ok).toBe(true);
  });

  it('suggests free keys', () => {
    const doc = current();
    expect(suggestStepKey(doc, 'Search')).toBe('SEARCH');
    expect(suggestStepKey(doc, 'None')).toBe('NONE_STEP');
    expect(suggestLineKey(doc, 'Apply for a visa')).toBe('AFAV');
    expect(suggestLineKey(doc, 'Bank')).toBe('BAN');
    expect(suggestLineKey(doc, 'A')).toBe('AL');
  });
});
