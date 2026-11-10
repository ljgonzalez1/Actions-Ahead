import type { Evaluation } from '../engine/evaluate.ts';
import type { CompiledPlan, ReqExpr } from '../model.ts';

type Alternatives = Map<string, ReadonlySet<string> | null>;

/** Pending nodes on the confirmed route, including joins common to every live option. */
export function summarizeAgenda(plan: CompiledPlan, ev: Evaluation, include: (id: string) => boolean): {
  visible: Set<string>; decisions: Map<string, string>;
} {
  const branches = new Map<string, Alternatives>();
  const visible = new Set<string>();
  const decisions = new Map<string, string>();
  const empty: Alternatives = new Map();
  const terminal = (id: string): boolean => {
    const status = ev.nodes[id]?.status;
    return status === 'failed' || status === 'cancelled' || status === 'excluded';
  };

  function routes(expr: ReqExpr | null, joins: Set<string>): Alternatives | null {
    if (!expr || expr.op === 'not') return empty;
    if (expr.op === 'atom') {
      const { id, option } = expr.atom;
      if (terminal(id)) return null;
      if (!option) return branches.get(id) ?? empty;
      const state = ev.options[id]?.find((candidate) => candidate.label === option);
      if (state?.discarded || state?.expired || (ev.nodes[id]?.done && !state?.selected)) return null;
      if (state?.selected) return empty;
      const required = new Map(branches.get(id) ?? empty);
      required.set(id, new Set([option]));
      return required;
    }
    const parts = expr.items.map((item) => routes(item, joins));
    const possible = parts.filter((part): part is Alternatives => part !== null);
    if (expr.op === 'all') {
      if (parts.length !== possible.length) return null;
      const required: Alternatives = new Map();
      for (const part of possible) for (const [id, options] of part) {
        if (!required.has(id)) required.set(id, options);
        else {
          const before = required.get(id);
          const common = before && options ? new Set([...before].filter((option) => options.has(option))) : null;
          required.set(id, common?.size ? common : null);
        }
      }
      return required;
    }
    if (!possible.length) return null;
    const required: Alternatives = new Map();
    for (const [id, first] of possible[0] ?? empty) {
      if (!possible.every((part) => part.has(id))) continue;
      const labels = new Set(first ?? []);
      const simple = possible.every((part) => {
        const options = part.get(id);
        if (!options) return false;
        for (const option of options) labels.add(option);
        return true;
      });
      const viable = ev.options[id]?.filter((option) => !option.discarded && !option.expired) ?? [];
      if (simple && viable.length && viable.every((option) => labels.has(option.label))) joins.add(id);
      else required.set(id, simple ? labels : null);
    }
    return required;
  }

  for (const id of plan.topo) {
    const node = plan.nodes[id];
    const state = ev.nodes[id];
    if (!node || !state || terminal(id)) continue;
    if (state.done) continue;
    const joins = new Set<string>();
    const conditions = routes(node.req, joins);
    if (conditions === null) continue;
    if (conditions.size) {
      branches.set(id, conditions);
      continue;
    }
    if (node.kind === 'start' || node.kind === 'note' || !include(id)) continue;
    visible.add(id);
    for (const decision of joins) if (!decisions.has(decision) && include(decision)) decisions.set(decision, id);
  }
  return { visible, decisions };
}
