import { describe, expect, it } from 'vitest';
import { loadPlanText } from '../src/file/index.ts';
import { layoutDiagram, layoutGroupBoxes, listStepContainers } from '../src/index.ts';
import { FORMAT_VERSION } from '@plan/config';

/** REQ_SUBGOAL_VIEW: the boxes of the groups from a finished layout (the diagram draws them in its «groups» stage) */

const plan = (groups: string, steps: string) => {
  const r = loadPlanText(`format: ${FORMAT_VERSION}\nplan:\n  title: T\n  start: "2026-11-01"\n${groups}lines:\n  - id: L\n    name: L\n    steps:\n${steps}`);
  if (!r.plan) throw new Error(r.issues.map((i) => i.code).join(','));
  return r.plan;
};
const layout = (p: ReturnType<typeof plan>, hidden?: ReadonlySet<string>) => layoutDiagram(p, { rem: 16, measure: (t) => t.length * 7, hidden });

describe('layoutGroupBoxes', () => {
  it('a plan without groups has no boxes', () => {
    const p = plan('', '      - { id: A, title: One }\n');
    expect(layoutGroupBoxes(p, layout(p))).toEqual([]);
  });

  it('two consecutive members make one rectangle that holds both stations, padded by one level', () => {
    const p = plan('groups:\n  - { id: G, name: Box }\n', '      - { id: A, title: One, group: G }\n      - { id: B, title: Two, group: G, requires: A }\n');
    const l = layout(p);
    const [box] = layoutGroupBoxes(p, l);
    expect(box).toMatchObject({ id: 'G', name: 'Box', depth: 0, inner: 0, parent: null });
    expect(box!.segments).toHaveLength(1);
    const s = box!.segments[0]!;
    for (const id of ['A', 'B']) {
      const n = l.nodes[id]!;
      expect(s.x).toBeLessThan(n.x - n.w / 2);
      expect(s.y).toBeLessThan(n.y - n.h / 2);
      expect(s.x + s.w).toBeGreaterThan(n.x + n.w / 2);
      expect(s.y + s.h).toBeGreaterThan(n.y + n.h / 2);
    }
    expect(listStepContainers(p, 'B')).toEqual(['G']);
  });

  it('a group whose steps are all in lines not shown has no box', () => {
    const p = plan('groups:\n  - { id: G, name: Box }\n', '      - { id: A, title: One, group: G }\n');
    expect(layoutGroupBoxes(p, layout(p, new Set(['L'])))).toEqual([]);
  });
});
