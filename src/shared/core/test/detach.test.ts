import { describe, expect, it } from 'vitest';
import { detachChanges, planEdit } from '../src/edit/index.ts';
import { referencesTo, type PlanDocument } from '../src/file/index.ts';
import { loadYaml, planWith } from './helpers.ts';

/** APP_BORRAR_CONEXIONES: deleting a step offers and applies every change that keeps the plan valid */

const NOW = new Date('2026-11-04T10:00');

function doc(): PlanDocument {
  const r = loadYaml(
    planWith(
      `  - id: A
    name: Casa
    goal: A1
    steps:
      - { id: A1, title: Visitar }
      - { id: A2, title: Firmar, requires: A1 and A3, due: A1.done + 3 d, suggested: [A1] }
      - { id: A3, title: Pagar, date: [A1.end + 1 d, 2026-12-01] }
      - { id: A4, type: note, title: Ojo, annotates: A1 }
      - { id: A5, title: Repetir, requires: A2, restarts: A1 }
      - { id: A6, type: wait, title: Esperar, requires: A3, expected: { from: A1.done + 2 d, to: A1.done + 5 d } }
`,
      'timeline:\n  - { date: "2026-12-24", text: Navidad }\n',
    ),
    NOW,
  );
  if (!r.document) throw new Error(r.issues.map((i) => i.code).join(', '));
  return r.document;
}

describe('deleting a step with its connections', () => {
  it('lists every change: requirements, suggestions, loops, notes, goals and dates counted from it', () => {
    const changes = detachChanges(doc(), 'A1');
    const as = changes.map((c) => `${c.owner}:${c.what}${c.field ? `:${c.field}` : ''}`).sort();
    expect(as).toEqual(['A:goal', 'A2:date:due', 'A2:requires', 'A2:suggested', 'A3:date:date', 'A4:annotates', 'A5:restarts', 'A6:date:expected'].sort());
  });

  it('applies them: the plan stays valid and nothing refers to the deleted step', () => {
    const d = doc();
    const uid = d.lines[0]?.steps[0]?.uid as string;
    const r = planEdit(d, [{ op: 'step.delete', uid, detach: true }], { now: NOW });
    expect(r.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(r.ok).toBe(true);
    const out = r.load?.document as PlanDocument;
    expect(referencesTo(out, 'A1')).toEqual([]);
    const a3 = out.lines[0]?.steps.find((s) => s.id === 'A3');
    // A list «the first of» keeps the dates that do not count from it
    expect(a3?.date).toBe('2026-12-01');
    expect(out.lines[0]?.steps.find((s) => s.id === 'A2')?.requires).toBe('A3');
  });

  it('without detaching, a step something depends on is not deleted', () => {
    const d = doc();
    const uid = d.lines[0]?.steps[0]?.uid as string;
    const r = planEdit(d, [{ op: 'step.delete', uid }], { now: NOW });
    expect(r.ok).toBe(false);
    expect(r.issues[0]?.code).toBe('edit-referenced');
  });
});
