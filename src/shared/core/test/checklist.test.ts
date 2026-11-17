import { describe, expect, it } from 'vitest';
import { UID_LENGTH } from '@plan/config';
import { checklistLeaves, evaluatePlan, planIntent, applyOps, type NodeRecord } from '../src/index.ts';
import { loadPlanText, renderYaml, splitDocument, stripStates } from '../src/file/index.ts';
import { planWith } from './helpers.ts';

/** REQ_CHECKLIST: an optional checklist per step, with sub-items, that must be done to complete it */

const NOW = new Date(2026, 10, 7, 12, 0);

const YAML = planWith(`  - id: M
    name: Moving
    goal: M2
    steps:
      - id: M1
        uid: ${'U'.repeat(UID_LENGTH)}
        title: Embalar
        checklist:
          - Kitchen
          - text: Bedroom
            items:
              - Clothes
              - { text: Books, done: true }
          - { id: banio, text: Bathroom }
      - { id: M2, type: milestone, title: Ready, requires: M1 }
`);

const load = (text = YAML) => {
  const r = loadPlanText(text, { now: NOW });
  if (!r.plan || !r.document || !r.definition) throw new Error(r.issues.map((i) => i.code).join(', '));
  return { plan: r.plan, document: r.document, definition: r.definition, issues: r.issues };
};

describe('checklists', () => {
  it('are read with sub-items, stable ids (kept when written) and the progress the file declares', () => {
    const a = load();
    const b = load();
    const items = a.plan.nodes['M1']?.checklist ?? [];
    expect(items.map((i) => i.text)).toEqual(['Kitchen', 'Bedroom', 'Bathroom']);
    expect(items[1]?.items.map((i) => i.text)).toEqual(['Clothes', 'Books']);
    expect(items[2]?.id).toBe('banio');
    // The same file (with its uids, which the app writes) gives the same ids
    expect(checklistLeaves(items)).toEqual(checklistLeaves(b.plan.nodes['M1']?.checklist ?? []));
    // «done: true» is declared progress (like «state»), and the document keeps the canonical form
    const libros = items[1]?.items[1]?.id as string;
    expect(a.definition.tasks.find((t) => t.id === 'M1')?.declared?.checklist).toEqual([libros]);
    const split = splitDocument(a.document, a.definition);
    const doc = split.document.lines[0]?.steps[0]?.checklist;
    expect(JSON.stringify(doc)).not.toContain('done');
    expect(doc?.[0]).toMatchObject({ text: 'Kitchen' });
    expect(split.states[a.document.lines[0]?.steps[0]?.uid as string]?.checklist).toEqual([libros]);
  });

  it('block completing the step until every item is done; an item with sub-items ticks them all', () => {
    const { plan } = load();
    let state: Record<string, NodeRecord> = {};
    const ev = () => evaluatePlan(plan, state, NOW);
    expect(ev().nodes['M1']?.checklist).toEqual({ done: 0, total: 4 });
    const check = planIntent(plan, ev(), { type: 'check', nodeId: 'M1' });
    expect(check).toMatchObject({ rejected: true, msg: { code: 'checklist-pending', params: { n: 4 } } });
    const items = plan.nodes['M1']?.checklist ?? [];
    for (const item of [items[0], items[1], items[2]]) {
      const r = planIntent(plan, ev(), { type: 'checklist', nodeId: 'M1', item: item?.id as string, done: true });
      expect(r.rejected).toBeFalsy();
      state = applyOps(state, r.ops, NOW.toISOString());
    }
    expect(ev().nodes['M1']?.checklist).toEqual({ done: 4, total: 4 });
    // Unticking a sub-item leaves its parent unticked too
    const ropa = items[1]?.items[0]?.id as string;
    state = applyOps(state, planIntent(plan, ev(), { type: 'checklist', nodeId: 'M1', item: ropa, done: false }).ops, NOW.toISOString());
    expect(ev().nodes['M1']?.checklist).toEqual({ done: 3, total: 4 });
    state = applyOps(state, planIntent(plan, ev(), { type: 'checklist', nodeId: 'M1', item: ropa, done: true }).ops, NOW.toISOString());
    const done = planIntent(plan, ev(), { type: 'check', nodeId: 'M1' });
    expect(done.rejected).toBeFalsy();
    state = applyOps(state, done.ops, NOW.toISOString());
    expect(ev().nodes['M2']?.done).toBe(true);
    // A done step keeps its list: unticking needs unchecking the step first
    expect(planIntent(plan, ev(), { type: 'checklist', nodeId: 'M1', item: ropa, done: false })).toMatchObject({ rejected: true, msg: { code: 'checklist-locked' } });
    expect(planIntent(plan, ev(), { type: 'checklist', nodeId: 'M1', item: 'nope', done: true })).toMatchObject({ rejected: true, msg: { code: 'checklist-unknown' } });
  });

  it('are written back with their progress, and read again the same', () => {
    const a = load();
    const uid = a.document.lines[0]?.steps[0]?.uid as string;
    const items = a.plan.nodes['M1']?.checklist ?? [];
    const doc = structuredClone(a.document);
    stripStates(doc);
    const yaml = renderYaml(doc, { states: { [uid]: { checked: false, choice: null, value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: null, checklist: [items[0]?.id as string] } } });
    expect(yaml).toContain('done: true');
    const again = load(yaml);
    expect(again.definition.tasks.find((t) => t.id === 'M1')?.declared?.checklist).toEqual([items[0]?.id]);
    expect(checklistLeaves(again.plan.nodes['M1']?.checklist ?? [])).toEqual(checklistLeaves(items));
  });

  it('are refused where they make no sense, and limited in depth', () => {
    const r = loadPlanText(
      planWith(`  - id: M
    name: Moving
    steps:
      - { id: M1, type: milestone, title: Milestone, checklist: [One] }
      - id: M2
        title: Deep
        checklist:
          - text: a
            items:
              - text: b
                items:
                  - text: c
                    items:
                      - text: d
                        items: [e]
`),
      { now: NOW },
    );
    expect(r.issues.some((i) => i.code === 'checklist-ignored')).toBe(true);
    expect(r.plan?.nodes['M1']?.checklist ?? null).toBeNull();
    // A fifth level is not part of the format
    interface Level {
      items: readonly Level[];
    }
    const depth = (items: readonly Level[]): number => (items.length ? 1 + Math.max(...items.map((i) => depth(i.items))) : 0);
    expect(depth(r.plan?.nodes['M2']?.checklist ?? [])).toBe(4);
    expect(r.issues.some((i) => i.code === 'key-unknown')).toBe(true);
  });
});
