import { MERMAID_STYLE } from '@plan/config';
import type { CompiledPlan, NodeKind } from '../model.ts';

/** Exports the plan to Mermaid (to view or edit it in other diagram tools) */

const SHAPE: Record<NodeKind, [string, string]> = {
  start: ['(["', '"])'],
  task: ['["', '"]'],
  wait: ['[["', '"]]'],
  decision: ['{"', '"}'],
  junction: ['(("', '"))'],
  milestone: ['(["', '"])'],
  doc: ['["', '"]'],
  cloud: ['["', '"]'],
  note: ['["', '"]'],
};

const esc = (s: string) => s.replace(/"/g, '#quot;').replace(/\n/g, '<br/>');

export function planToMermaid(plan: CompiledPlan): string {
  const lines: string[] = ['flowchart TB'];
  const node = (id: string) => {
    const n = plan.nodes[id];
    if (!n) return id;
    const [a, b] = SHAPE[n.kind];
    if (n.kind === 'doc') return `${id}@{ shape: doc, label: "${esc(n.text)}" }`;
    if (n.kind === 'cloud') return `${id}@{ shape: cloud, label: "${esc(n.text)}" }`;
    if (n.kind === 'junction') return `${id}${a}●${b}`;
    return `${id}${a}${esc(n.text)}${b}`;
  };
  for (const lane of plan.lanes) {
    const ids = plan.topo.filter((id) => plan.nodes[id]?.lane === lane.id);
    if (!ids.length) continue;
    if (lane.synthetic) {
      for (const id of ids) lines.push(`    ${node(id)}`);
      continue;
    }
    lines.push(`    subgraph ${lane.id}["${esc(lane.name)}"]`, '        direction TB');
    for (const id of ids) lines.push(`        ${node(id)}`);
    lines.push('    end');
  }
  for (const e of plan.edges) {
    if (e.implicit) continue;
    const label = e.label ? `|${esc(e.label)}|` : '';
    const arrow = e.kind === 'link' ? '-.-' : e.kind === 'soft' ? '-.->' : e.kind === 'strong' ? '==>' : '-->';
    lines.push(`    ${e.from} ${arrow}${label} ${e.to}`);
  }
  const classes: Record<keyof typeof MERMAID_STYLE, string[]> = { decision: [], waiting: [], done: [], junction: [], deadline: [] };
  const goals = new Set(plan.lanes.map((l) => l.objective).filter((x): x is string => !!x));
  for (const id of plan.topo) {
    const n = plan.nodes[id];
    if (!n) continue;
    if (n.kind === 'decision') classes.decision.push(id);
    if (n.kind === 'wait') classes.waiting.push(id);
    if (n.kind === 'milestone' || n.kind === 'start') classes.done.push(id);
    if (n.kind === 'junction') classes.junction.push(id);
    if (n.timing.hard || goals.has(id)) classes.deadline.push(id);
  }
  for (const [cls, style] of Object.entries(MERMAID_STYLE)) lines.push(`    classDef ${cls} ${style}`);
  for (const [cls, ids] of Object.entries(classes)) if (ids.length) lines.push(`    class ${ids.join(',')} ${cls}`);
  return `${lines.join('\n')}\n`;
}
