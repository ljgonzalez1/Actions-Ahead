import { formatReq } from '../expr/req.ts';
import type { RequirementDoc } from '../file/document.ts';
import type { CompiledPlan, PlanEdge, ReqAtom, ReqExpr } from '../model.ts';

export interface ConnectionRef {
  from: string;
  to: string;
  option: string | null;
  label: string | null;
  kind: 'flow' | 'strong';
}

export function editableConnection(plan: CompiledPlan, edge: PlanEdge | undefined): ConnectionRef | null {
  if (!edge || edge.back || edge.implicit || (edge.kind !== 'flow' && edge.kind !== 'strong')) return null;
  const from = plan.nodes[edge.from];
  const to = plan.nodes[edge.to];
  if (!from || !to || from.kind === 'start' || to.series) return null;
  return { from: from.uid, to: to.uid, option: edge.option, label: edge.label, kind: edge.kind };
}

function atomDoc(atom: ReqAtom): RequirementDoc {
  const step = formatReq({ op: 'atom', atom });
  return atom.label || atom.strong ? { step, ...(atom.label ? { label: atom.label } : {}), ...(atom.strong ? { style: 'critical' } : {}) } : step;
}

export function insertRequirement(plan: CompiledPlan, ref: ConnectionRef, newKey: string): { incoming: RequirementDoc; target: string; outgoing: RequirementDoc } | null {
  const from = plan.uidToId[ref.from];
  const to = plan.uidToId[ref.to];
  const req = to ? plan.nodes[to]?.req : null;
  if (!from || !to || !req || plan.nodes[newKey]) return null;
  let incoming: RequirementDoc | null = null;
  const rewrite = (expr: ReqExpr): RequirementDoc => {
    switch (expr.op) {
      case 'all': return { all: expr.items.map(rewrite) };
      case 'any': return { any: expr.items.map(rewrite) };
      case 'not': return formatReq(expr);
      case 'atom': {
        const atom = expr.atom;
        if (incoming === null && atom.id === from && atom.option === ref.option && (atom.label ?? atom.option) === ref.label && atom.strong === (ref.kind === 'strong')) {
          incoming = atomDoc(atom);
          return newKey;
        }
        return atomDoc(atom);
      }
    }
  };
  const outgoing = rewrite(req);
  return incoming === null ? null : { incoming, target: ref.to, outgoing };
}
