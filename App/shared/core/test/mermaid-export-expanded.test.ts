import { describe, expect, it } from 'vitest';
import { planToMermaid } from '../src/export/mermaid.ts';
import type { CompiledPlan } from '../src/model.ts';

/** A minimal compiled graph: export should depend on the graph, not YAML formatting. */
function graph(): CompiledPlan {
  const items = [
    ['S', 'start', 'Start'], ['T', 'task', 'Task "quoted"'],
    ['D', 'decision', 'Choose'], ['W', 'wait', 'Wait'],
    ['J', 'junction', 'Join'], ['M', 'milestone', 'Milestone'],
    ['P', 'doc', 'Read\nPDF'], ['C', 'cloud', 'Cloud'], ['N', 'note', 'Note'],
  ] as const;
  return {
    nodes: Object.fromEntries(items.map(([id, kind, text]) => [id, {
      id, kind, text, lane: id === 'N' ? 'OUT' : 'MAIN', timing: { hard: id === 'W' ? { date: new Date('2026-11-01') } : null },
    }])),
    topo: items.map(([id]) => id),
    lanes: [
      { id: 'MAIN', name: 'Primary "plan"', objective: 'T', synthetic: false },
      { id: 'OUT', name: 'Automatic', objective: null, synthetic: true },
      { id: 'EMPTY', name: 'Empty', objective: null, synthetic: false },
    ],
    edges: [
      { from: 'S', to: 'T', kind: 'flow', label: null },
      { from: 'T', to: 'D', kind: 'strong', label: 'critical' },
      { from: 'D', to: 'W', kind: 'soft', label: 'soft "note"' },
      { from: 'N', to: 'J', kind: 'link', label: null },
      { from: 'J', to: 'M', kind: 'flow', label: 'internal', implicit: true },
    ],
  } as unknown as CompiledPlan;
}

describe('Mermaid graph export', () => {
  it('escapes user titles and produces each supported node shape, including documentation nodes', () => {
    const out = planToMermaid(graph());
    expect(out.startsWith('flowchart TB\n')).toBe(true);
    expect(out).toContain('subgraph MAIN["Primary #quot;plan#quot;"]');
    expect(out).toContain('T["Task #quot;quoted#quot;"]');
    expect(out).toContain('D{"Choose"}');
    expect(out).toContain('W[["Wait"]]');
    expect(out).toContain('J(("●"))');
    expect(out).toContain('P@{ shape: doc, label: "Read<br/>PDF" }');
    expect(out).toContain('C@{ shape: cloud, label: "Cloud" }');
    expect(out).toContain('N["Note"]');
    expect(out).not.toContain('subgraph EMPTY');
    expect(out).not.toContain('subgraph OUT');
  });

  it('keeps explicit link semantics and suppresses implicit structural edges', () => {
    const out = planToMermaid(graph());
    expect(out).toContain('S --> T');
    expect(out).toContain('T ==>|critical| D');
    expect(out).toContain('D -.->|soft #quot;note#quot;| W');
    expect(out).toContain('N -.- J');
    expect(out).not.toContain('J -->|internal| M');
  });

  it('emits meaningful CSS classes for decision, wait, completed-kind, junction and deadlines', () => {
    const out = planToMermaid(graph());
    expect(out).toMatch(/class D decision/);
    expect(out).toMatch(/class W waiting/);
    expect(out).toMatch(/class (?:S,M|M,S) done/);
    expect(out).toMatch(/class J junction/);
    expect(out).toMatch(/class (?:W,T|T,W) deadline/);
    for (const name of ['decision', 'waiting', 'done', 'junction', 'deadline']) expect(out).toContain(`classDef ${name} `);
    expect(out.endsWith('\n')).toBe(true);
  });

  it('returns a valid empty graph without requiring lanes or nodes', () => {
    const plan = { nodes: {}, topo: [], lanes: [], edges: [] } as unknown as CompiledPlan;
    const out = planToMermaid(plan);
    expect(out.startsWith('flowchart TB\n')).toBe(true);
    expect(out).not.toContain('subgraph');
    expect(out).not.toMatch(/\n\s*class [A-Z]/);
  });
});
