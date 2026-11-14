import { refsOfDate } from '../expr/date.ts';
import { atomsOf } from '../expr/req.ts';
import { autoHue } from '../file/color.ts';
import { LINE_CHROMA, LINE_CHROMA_GRAY, START_LINE_HUE } from '@plan/config';
import { suggest, type Issue, type IssueCode, type IssueParams } from '../issues.ts';
import {
  EMPTY_TIMING,
  START_ID,
  START_LANE,
  type CompiledPlan,
  type DateExpr,
  type DateField,
  type DecisionOption,
  type EdgeKind,
  type GroupDef,
  type PlanDefinition,
  type PlanEdge,
  type PlanLane,
  type PlanLoop,
  type PlanNode,
  type ReqExpr,
  type SourcePath,
  type TaskDef,
} from '../model.ts';
import { deriveUid } from '../uid.ts';

/**
 * Definition → compiled plan (edges, time order, loops, decisions, columns).
 * Adds the implicit start (START): steps without requirements come out of it.
 * Returns structural problems: when one is «fatal», the plan is null.
 * The result does not depend on the order of the document (the definition is already sorted).
 */
export interface CompileResult {
  plan: CompiledPlan | null;
  issues: Issue[];
}

const TIMING_FIELDS: ReadonlyArray<readonly [keyof TaskDef['timing'], DateField | null, string]> = [
  ['date', 'date', 'date'],
  ['dateEnd', 'end', 'date.to'],
  ['notBefore', 'notBefore', 'not_before'],
  ['due', 'due', 'due'],
  ['hard', 'deadline', 'deadline'],
  ['auto', 'auto', 'auto_complete'],
  ['expectFrom', null, 'expected.from'],
  ['expectTo', null, 'expected.to'],
];

/** Cycles reported per kind (the rest are the same problem seen again) */
const MAX_CYCLES_REPORTED = 5;

function sub(path: SourcePath | null, ...more: Array<string | number>): SourcePath | undefined {
  return path ? [...path, ...more] : undefined;
}

/**
 * Cycles of a directed graph (each back edge found gives one): iterative depth-first search with
 * an explicit stack, linear in the edges (AP2_ESCALA_DATOS: very long chains neither overflow the
 * call stack nor copy the path at every step).
 */
function findCycles(ids: readonly string[], out: ReadonlyMap<string, readonly string[]>, max = MAX_CYCLES_REPORTED): string[][] {
  const color = new Map<string, number>();
  const cycles: string[][] = [];
  for (const root of ids) {
    if (color.get(root)) continue;
    const path: string[] = [root];
    const pos = new Map<string, number>([[root, 0]]);
    const iters: number[] = [0];
    color.set(root, 1);
    while (path.length) {
      const id = path[path.length - 1] as string;
      const next = out.get(id) ?? [];
      const k = iters[iters.length - 1] as number;
      if (k >= next.length) {
        color.set(id, 2);
        pos.delete(id);
        path.pop();
        iters.pop();
        continue;
      }
      iters[iters.length - 1] = k + 1;
      const nx = next[k] as string;
      const c = color.get(nx) ?? 0;
      if (c === 1) {
        if (cycles.length < max) cycles.push([...path.slice(pos.get(nx) ?? 0), nx]);
      } else if (c === 0) {
        color.set(nx, 1);
        pos.set(nx, path.length);
        path.push(nx);
        iters.push(0);
      }
    }
  }
  return cycles;
}

export function compileDefinition(def: PlanDefinition): CompileResult {
  const issues: Issue[] = [];
  const fatal = (code: IssueCode, params: IssueParams, path?: SourcePath, nodeId?: string) => issues.push({ severity: 'fatal', code, params, path, nodeId });
  const warn = (code: IssueCode, params: IssueParams, path?: SourcePath, nodeId?: string) => issues.push({ severity: 'warning', code, params, path, nodeId });

  /* ── Indexes (with the implicit start) ── */
  const startTask: TaskDef = {
    uid: deriveUid(def.uid, 'start'),
    id: START_ID,
    lane: START_LANE,
    shared: [],
    title: 'Start',
    text: 'Start',
    kind: 'start',
    description: null,
    tags: [],
    address: null,
    links: [],
    contacts: [],
    req: null,
    soft: [],
    block: null,
    blockIf: null,
    restarts: null,
    annotates: null,
    options: null,
    timing: { ...EMPTY_TIMING },
    input: null,
    checklist: null,
    declared: null,
    series: null,
    src: null,
  };
  const defTasks = [startTask, ...def.tasks];
  const byId = new Map<string, TaskDef>();
  for (const t of defTasks) {
    if (byId.has(t.id)) {
      fatal('id-duplicate', { id: t.id, renamed: '' }, sub(t.src, 'id'), t.id);
      continue;
    }
    byId.set(t.id, t);
  }
  const lanes = new Map(def.lanes.map((l) => [l.id, l]));
  const uidOwner = new Map<string, string>();
  for (const t of defTasks) {
    const prev = uidOwner.get(t.uid);
    if (prev) fatal('uid-duplicate', { kind: 'step', id: t.id, other: prev }, sub(t.src, 'uid'), t.id);
    else uidOwner.set(t.uid, t.id);
  }
  for (const l of def.lanes) {
    const prev = uidOwner.get(l.uid);
    if (prev) fatal('uid-duplicate', { kind: 'line', id: l.id, other: prev }, sub(l.src, 'uid'));
    else uidOwner.set(l.uid, l.id);
  }

  const known = [...byId.keys()];
  const resolveId = (id: string, path: SourcePath | undefined, owner: string, field: string): string | null => {
    if (byId.has(id)) return id;
    const s = suggest(id, known);
    fatal('ref-unknown', s ? { owner, field, ref: id, suggestion: s } : { owner, field, ref: id }, path, owner);
    return null;
  };

  /* ── References inside expressions ── */
  const fixReq = (e: ReqExpr | null, t: TaskDef, field: string): ReqExpr | null => {
    if (!e) return null;
    if (e.op === 'not') {
      const item = fixReq(e.item, t, field);
      return item ? { op: 'not', item } : null;
    }
    if (e.op !== 'atom') {
      const items = e.items.map((i) => fixReq(i, t, field)).filter((i): i is ReqExpr => !!i);
      return items.length ? { op: e.op, items } : null;
    }
    const id = resolveId(e.atom.id, sub(t.src, field), t.id, field);
    if (!id) return null;
    if (id === t.id) {
      fatal('requires-self', { owner: t.id }, sub(t.src, field), t.id);
      return null;
    }
    // v0.8.3 partial requirement or money measure: only on a step with a quantity or money (AP2_PARCIAL_MODELO)
    if (e.atom.min || e.atom.measure) {
      const target = byId.get(id);
      const ok = e.atom.measure ? !!target?.money : !!(target?.quantity || target?.money);
      if (!ok) {
        fatal('requires-threshold-invalid', { owner: t.id, ref: id, measure: e.atom.measure ? 'available' : 'threshold' }, sub(t.src, field), t.id);
        return null;
      }
    }
    if (e.atom.option !== null) {
      const target = byId.get(id);
      if (target?.kind !== 'decision') {
        fatal('option-not-decision', { step: id, option: e.atom.option }, sub(t.src, field), t.id);
        return null;
      }
      const labels = (target.options ?? []).map((o) => o.label);
      if (!labels.includes(e.atom.option)) {
        const s = suggest(e.atom.option, labels);
        fatal('option-unknown', { step: t.id, decision: id, option: e.atom.option, options: labels.join(', '), ...(s ? { suggestion: s } : {}) }, sub(t.src, field), t.id);
        return null;
      }
    }
    return { op: 'atom', atom: { ...e.atom, id } };
  };

  const checkDateRefs = (e: DateExpr | null, t: TaskDef | null, path: SourcePath | undefined, owner: string): void => {
    for (const r of refsOfDate(e)) {
      if (!byId.has(r.id)) {
        const s = suggest(r.id, known);
        fatal('ref-unknown', s ? { owner, field: 'date', ref: r.id, suggestion: s } : { owner, field: 'date', ref: r.id }, path, t?.id);
        continue;
      }
      const target = byId.get(r.id);
      if (r.field === 'value' && target && !target.input) warn('date-field-missing', { owner, ref: `${r.id}.value`, used: `${r.id}.done` }, path, t?.id);
    }
  };

  const tasks: TaskDef[] = defTasks.map((t) => {
    if (t.kind === 'start') return t;
    if (!lanes.has(t.lane)) fatal('ref-unknown', { owner: t.id, field: 'line', ref: t.lane }, sub(t.src), t.id);
    const req = fixReq(t.req, t, 'requires');
    const blockIf = fixReq(t.blockIf, t, 'blocked_if');
    const soft = t.soft.map((s, i) => resolveId(s, sub(t.src, 'suggested', i), t.id, 'suggested')).filter((s): s is string => !!s);
    const restarts = t.restarts ? resolveId(t.restarts, sub(t.src, 'restarts'), t.id, 'restarts') : null;
    const annotates = t.annotates ? resolveId(t.annotates, sub(t.src, 'annotates'), t.id, 'annotates') : null;
    for (const [key, , label] of TIMING_FIELDS) checkDateRefs(t.timing[key] as DateExpr | null, t, sub(t.src, ...label.split('.')), t.id);
    if (t.input) {
      checkDateRefs(t.input.min, t, sub(t.src, 'input', 'min'), t.id);
      checkDateRefs(t.input.max, t, sub(t.src, 'input', 'max'), t.id);
    }
    t.options?.forEach((o, i) => checkDateRefs(o.hard, t, sub(t.src, 'options', i, 'expires'), t.id));
    if (t.kind === 'decision' && (!t.options || t.options.length === 0)) fatal('decision-no-options', { step: t.id, options: '' }, sub(t.src, 'options'), t.id);
    if (t.kind !== 'decision' && t.options?.length) warn('option-not-decision', { step: t.id, option: t.options[0]?.label ?? '' }, sub(t.src, 'options'), t.id);
    if (t.kind === 'note' && !annotates && (req || soft.length)) warn('value-dropped', { field: 'requires', value: t.id }, sub(t.src), t.id);
    // v0.8.3: retry loop (AP2_BUCLE_SALIDA): exits that exist, an exit condition that can be met
    let retry = t.retry ?? null;
    if (retry) {
      const exits = retry.exits.map((x, i) => resolveId(x, sub(t.src, 'retry', 'exit', i), t.id, 'retry.exit')).filter((x): x is string => !!x);
      const until = fixReq(retry.until, t, 'retry');
      retry = { ...retry, exits, until };
    }
    // v0.8.3: blocking event (AP2_BLOQUEO_MODELO): targets that exist
    let blocks = t.blocks ?? null;
    if (blocks) {
      const targets = blocks.targets.filter((x, i) => {
        if (x.kind === 'line') return lanes.has(x.id);
        return !!resolveId(x.id, sub(t.src, 'blocks', 'targets', i), t.id, 'blocks.targets');
      });
      blocks = { ...blocks, targets };
    }
    return { ...t, req, blockIf, soft, restarts, annotates, retry, blocks };
  });
  for (const tl of def.timeline) {
    checkDateRefs(tl.date, null, sub(tl.src, 'date'), 'timeline');
    checkDateRefs(tl.until, null, sub(tl.src, 'end'), 'timeline');
    if (tl.node && !byId.has(tl.node)) fatal('ref-unknown', { owner: 'timeline', field: 'step', ref: tl.node }, sub(tl.src, 'step'));
  }

  /* ── Edges ── */
  const edges: PlanEdge[] = [];
  const seen = new Set<string>();
  const addEdge = (from: string, to: string, kind: EdgeKind, extra: Partial<PlanEdge> = {}) => {
    const key = `${from}>${to}>${kind}>${extra.option ?? ''}>${extra.back ? 'b' : ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ index: edges.length, from, to, label: extra.label ?? null, kind, back: !!extra.back, option: extra.option ?? null, implicit: !!extra.implicit });
  };
  for (const t of tasks) {
    for (const a of atomsOf(t.req))
      addEdge(a.id, t.id, a.strong ? 'strong' : 'flow', { label: a.label ?? a.option, option: a.option });
    for (const s of t.soft) addEdge(s, t.id, 'soft');
  }
  for (const t of tasks) if (t.kind !== 'start' && t.kind !== 'note' && !t.req && !t.soft.length) addEdge(START_ID, t.id, 'flow', { implicit: true });
  for (const t of tasks) if (t.annotates) addEdge(t.annotates, t.id, 'link');

  /* ── Undeclared cycles ── */
  const ids = tasks.map((t) => t.id);
  const fwd = edges.filter((e) => e.kind !== 'link' && !e.back);
  const outF = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of fwd) outF.get(e.from)?.push(e.to);
  const cycles = findCycles(ids, outF);
  for (const cyc of cycles.slice(0, MAX_CYCLES_REPORTED)) {
    const first = byId.get(cyc[0] ?? '');
    fatal('cycle', { cycle: cyc.join(' → '), step: first?.id ?? '', ref: cyc[1] ?? '' }, sub(first?.src ?? null, 'requires'), first?.id);
  }

  /* ── Date cycles ── */
  const dateGraph = new Map<string, string[]>();
  for (const t of tasks)
    for (const [key, f] of TIMING_FIELDS) {
      if (!f) continue;
      dateGraph.set(
        `${t.id}.${f}`,
        refsOfDate(t.timing[key] as DateExpr | null)
          .filter((r) => r.field !== 'value' && r.field !== 'done')
          .map((r) => `${r.id}.${r.field}`),
      );
    }
  // «end» without a range falls back to «date»
  for (const t of tasks) if (!t.timing.dateEnd) dateGraph.set(`${t.id}.end`, [`${t.id}.date`]);
  const dateCycles = findCycles([...dateGraph.keys()], dateGraph);
  for (const cyc of dateCycles.slice(0, MAX_CYCLES_REPORTED)) {
    const id = cyc[0]?.split('.')[0] ?? '';
    fatal('date-cycle', { cycle: cyc.join(' → '), step: id, field: '' }, sub(byId.get(id)?.src ?? null), id);
  }

  /* ── v0.8.3: retry exits reachable (AP2_BUCLE_SALIDA) ── */
  const downstream = (from: string): Set<string> => {
    const seenD = new Set<string>();
    const q = [from];
    while (q.length) {
      const x = q.pop() as string;
      for (const nx of outF.get(x) ?? []) if (!seenD.has(nx)) {
        seenD.add(nx);
        q.push(nx);
      }
    }
    return seenD;
  };
  for (const t of tasks) {
    const r = t.retry;
    if (!r) continue;
    const after = downstream(t.id);
    for (const x of r.exits) {
      const target = byId.get(x);
      if (x === t.id) fatal('retry-exit-unreachable', { step: t.id, exit: x, reason: 'self' }, sub(t.src, 'retry', 'exit'), t.id);
      else if (!atomsOf(target?.req ?? null).some((a) => a.id === t.id)) fatal('retry-exit-unreachable', { step: t.id, exit: x, reason: 'not-successor' }, sub(t.src, 'retry', 'exit'), t.id);
    }
    // The exit condition cannot depend on the step itself nor on what comes after it
    const bad = atomsOf(r.until).find((a) => a.id === t.id || after.has(a.id));
    if (bad) fatal('retry-exit-unreachable', { step: t.id, exit: bad.id, reason: 'depends-on-loop' }, sub(t.src, 'retry', 'until'), t.id);
  }

  /* ── v0.8.3: blocking rules without cycles between controller and target (AP2_BLOQUEO_MODELO) ── */
  {
    const stepsOfLine = new Map<string, string[]>();
    for (const t of tasks) for (const l of [t.lane, ...t.shared]) stepsOfLine.set(l, [...(stepsOfLine.get(l) ?? []), t.id]);
    const blocksOut = new Map<string, Set<string>>();
    for (const t of tasks) {
      if (!t.blocks) continue;
      const set = new Set<string>();
      for (const x of t.blocks.targets) for (const s2 of x.kind === 'line' ? (stepsOfLine.get(x.id) ?? []) : [x.id]) if (s2 !== t.id) set.add(s2);
      blocksOut.set(t.id, set);
    }
    const graph = new Map<string, string[]>([...blocksOut].map(([k, v]) => [k, [...v].filter((x) => blocksOut.has(x))]));
    const found = findCycles([...graph.keys()], graph);
    for (const cyc of found.slice(0, MAX_CYCLES_REPORTED)) {
      const first = byId.get(cyc[0] ?? '');
      fatal('block-rule-cycle', { cycle: cyc.join(' → '), step: first?.id ?? '' }, sub(first?.src ?? null, 'blocks'), first?.id);
    }
  }

  if (issues.some((i) => i.severity === 'fatal')) return { plan: null, issues };

  /* ── Topological order and ranks ── */
  // The evaluation order also respects «blocked_if»: the condition must be evaluated before the
  // step it blocks (without drawing edges nor changing the rows of the diagram)
  const order = new Map(tasks.map((t, i) => [t.id, i]));
  const sortTopo = (extra: Array<[string, string]>): string[] => {
    const succ = new Map<string, string[]>(ids.map((id) => [id, [...(outF.get(id) ?? [])]]));
    for (const [a, b] of extra) succ.get(a)?.push(b);
    const indeg = new Map<string, number>(ids.map((id) => [id, 0]));
    for (const list of succ.values()) for (const b of list) indeg.set(b, (indeg.get(b) ?? 0) + 1);
    const ready = ids.filter((id) => (indeg.get(id) ?? 0) === 0);
    const out: string[] = [];
    while (ready.length) {
      ready.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
      const id = ready.shift();
      if (id === undefined) break;
      out.push(id);
      for (const nx of succ.get(id) ?? []) {
        const d = (indeg.get(nx) ?? 0) - 1;
        indeg.set(nx, d);
        if (d === 0) ready.push(nx);
      }
    }
    return out;
  };
  const blockDeps: Array<[string, string]> = [];
  for (const t of tasks) for (const a of atomsOf(t.blockIf)) if (byId.has(a.id) && a.id !== t.id) blockDeps.push([a.id, t.id]);
  // v0.8.3: the exit condition of a retry loop is evaluated before its step
  for (const t of tasks) for (const a of atomsOf(t.retry?.until ?? null)) if (byId.has(a.id) && a.id !== t.id) blockDeps.push([a.id, t.id]);
  let topo = sortTopo(blockDeps);
  if (topo.length < ids.length) {
    topo = sortTopo([]);
    warn('block-cycle', {});
  }
  const rank = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const id of topo) {
    const r = rank.get(id) ?? 0;
    for (const nx of outF.get(id) ?? []) rank.set(nx, Math.max(rank.get(nx) ?? 0, r + 1));
  }
  for (const t of tasks) if (t.annotates) rank.set(t.id, rank.get(t.annotates) ?? 0);

  /* ── Declared loops (restarts) ── */
  const inF = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of fwd) inF.get(e.to)?.push(e.from);
  const reach = (from: string, forward: boolean): Set<string> => {
    const seenR = new Set<string>([from]);
    const q = [from];
    const adj = forward ? outF : inF;
    while (q.length) {
      const x = q.pop();
      if (x === undefined) break;
      for (const b of adj.get(x) ?? [])
        if (!seenR.has(b)) {
          seenR.add(b);
          q.push(b);
        }
    }
    return seenR;
  };
  const loops: PlanLoop[] = [];
  for (const t of tasks) {
    if (!t.restarts) continue;
    const head = t.restarts;
    const down = reach(head, true);
    if (!down.has(t.id)) {
      fatal('restarts-invalid', { step: t.id, target: head }, sub(t.src, 'restarts'), t.id);
      continue;
    }
    const up = reach(t.id, false);
    const members = topo.filter((id) => down.has(id) && up.has(id));
    const edge: PlanEdge = { index: edges.length, from: t.id, to: head, label: null, kind: 'flow', back: true, option: null, implicit: false };
    edges.push(edge);
    loops.push({ edge: edge.index, head, tail: t.id, members });
  }
  if (issues.some((i) => i.severity === 'fatal')) return { plan: null, issues };
  const loopByTail: Record<string, PlanLoop> = {};
  for (const l of loops) loopByTail[l.tail] = l;

  /* ── Decisions ── */
  const decisions: Record<string, DecisionOption[]> = {};
  const usedOptions = new Map<string, Set<string>>();
  /** Decisions some step requires without an option («requires: DEC»): any option leads to that step */
  const anyOption = new Set<string>();
  for (const t of tasks) {
    for (const a of [...atomsOf(t.req), ...atomsOf(t.blockIf)])
      if (a.option !== null) {
        const s = usedOptions.get(a.id) ?? new Set<string>();
        s.add(a.option);
        usedOptions.set(a.id, s);
      }
    for (const a of atomsOf(t.req)) if (a.option === null) anyOption.add(a.id);
  }
  for (const t of tasks) {
    if (t.kind !== 'decision' || !t.options) continue;
    const labels = new Set<string>();
    t.options.forEach((o, i) => {
      if (labels.has(o.label)) fatal('option-duplicate', { step: t.id, option: o.label }, sub(t.src, 'options', i), t.id);
      labels.add(o.label);
    });
    const inLoops = loops.filter((l) => l.members.includes(t.id));
    decisions[t.id] = t.options.map((o, i) => {
      const followers = tasks.filter((x) => atomsOf(x.req).some((a) => a.id === t.id && a.option === o.label)).map((x) => x.id);
      if (!anyOption.has(t.id) && !usedOptions.get(t.id)?.has(o.label))
        warn('option-unused', { step: t.id, option: o.label }, sub(t.src, 'options', i), t.id);
      const auto = followers.some((f) => inLoops.some((l) => l.members.includes(f)));
      return { label: o.label, exception: o.exception ?? auto, hard: o.hard, note: o.note };
    });
  }
  if (issues.some((i) => i.severity === 'fatal')) return { plan: null, issues };

  /* ── Lines and columns ── */
  const usedLanes = new Set(tasks.map((t) => t.lane));
  const planLanes: PlanLane[] = [
    {
      uid: startTask.uid,
      id: START_LANE,
      name: 'Start',
      description: null,
      objective: null,
      hue: START_LINE_HUE,
      chroma: LINE_CHROMA_GRAY,
      autoHue: START_LINE_HUE,
      order: 0,
      priority: 'normal',
      tabs: [],
      archived: false,
      cancelled: false,
      synthetic: true,
    },
  ];
  def.lanes.forEach((l, i) => {
    const hue = autoHue(l.uid);
    planLanes.push({
      uid: l.uid,
      id: l.id,
      name: l.name,
      description: l.description,
      objective: l.objective,
      hue: l.color?.hue ?? hue,
      chroma: l.color?.chroma ?? LINE_CHROMA,
      autoHue: hue,
      order: i + 1,
      priority: l.priority,
      tabs: [...l.tabs],
      archived: l.archived,
      cancelled: l.cancelled,
      synthetic: false,
    });
  });
  const sharedLanes = new Set(tasks.flatMap((t) => t.shared));
  for (const l of def.lanes) if (!usedLanes.has(l.id) && !sharedLanes.has(l.id)) warn('line-empty', { line: l.id }, sub(l.src));
  // One column per line, in the order of the definition (order, then key); the first one is the start's
  const columns: string[][] = [[START_LANE], ...def.lanes.filter((l) => usedLanes.has(l.id)).map((l) => [l.id])];

  /* ── Nodes ── */
  const topoIndex = new Map(topo.map((id, i) => [id, i]));
  const nodes: Record<string, PlanNode> = {};
  tasks.forEach((t, i) => {
    const auto = t.kind === 'start' || t.kind === 'junction' || t.kind === 'milestone';
    const checkable = t.kind === 'task' || t.kind === 'wait' || t.kind === 'doc' || t.kind === 'cloud';
    nodes[t.id] = {
      ...t,
      label: t.text,
      auto: auto && !checkable,
      checkable,
      rank: rank.get(t.id) ?? 0,
      topo: topoIndex.get(t.id) ?? 0,
      order: i,
    };
  });

  const inEdges: Record<string, number[]> = {};
  const out: Record<string, number[]> = {};
  for (const id of ids) {
    inEdges[id] = [];
    out[id] = [];
  }
  for (const e of edges) {
    if (e.kind === 'link') continue;
    out[e.from]?.push(e.index);
    if (!e.back) inEdges[e.to]?.push(e.index);
  }

  const uidToId: Record<string, string> = {};
  for (const n of Object.values(nodes)) uidToId[n.uid] = n.id;

  // v0.8.3: groups (boxes) by key, XOR groups by key
  const groups: Record<string, GroupDef> = {};
  for (const g of def.groups ?? []) groups[g.id] = g;
  const exclusives: Record<string, string[]> = {};
  for (const id of topo) {
    const key = nodes[id]?.exclusive;
    if (key) (exclusives[key] ??= []).push(id);
  }

  return {
    plan: {
      uid: def.uid,
      title: def.title,
      tabs: def.tabs,
      subtitle: def.subtitle,
      start: def.start,
      objective: def.objective,
      nodes,
      topo,
      edges,
      lanes: planLanes,
      columns,
      inEdges,
      out,
      decisions,
      loops,
      loopByTail,
      uidToId,
      timeline: def.timeline,
      maxRank: Math.max(0, ...[...rank.values()]),
      workdays: def.workdays,
      holidays: def.holidays,
      zone: def.zone ?? null,
      groups,
      exclusives,
    },
    issues,
  };
}
