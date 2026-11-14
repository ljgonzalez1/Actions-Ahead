import { refsOfDate } from '../expr/date.ts';
import { decimalUnits } from '../metrics.ts';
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
  type PlanDefinition,
  type PlanEdge,
  type PlanLane,
  type PlanLoop,
  type PlanNode,
  type ReqExpr,
  type SourcePath,
  type TaskDef,
} from '../model.ts';
import { validateAmounts } from './quantities.ts';
import { graphCycles, stableTopology } from './topology.ts';
import { compileGroups } from './groups.ts';
import { gateEvaluationOrder, validateGates } from './gates.ts';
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

export function compileDefinition(def: PlanDefinition): CompileResult {
  const issues: Issue[] = [...validateGates(def), ...validateAmounts(def)];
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
    blocks: null,
    xor: null,
    restarts: null,
    annotates: null,
    options: null,
    selection: 'single',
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
  for (const t of defTasks) {
    for (const o of t.options ?? []) {
      const prev = uidOwner.get(o.uid);
      if (prev) fatal('uid-duplicate', { kind: 'option', id: o.label, other: prev }, sub(t.src, 'options'), t.id);
      else uidOwner.set(o.uid, `${t.id}=${o.label}`);
    }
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
    if (e.atom.atLeast && !byId.get(id)?.partial) { fatal('requires-invalid', { field, value: 'at_least requires a partial step' }, sub(t.src, field), t.id); return null; }
    if (e.atom.atLeast && byId.get(id)?.partial) {
      try { decimalUnits(e.atom.atLeast, byId.get(id)!.partial!.decimals); } catch { fatal('requires-invalid', { field, value: 'Invalid at_least exact decimal' }, sub(t.src, field), t.id); return null; }
    }
    if (e.atom.paidAtLeast && !byId.get(id)?.money) { fatal('requires-invalid', { field, value: 'paid_at_least requires a money step' }, sub(t.src, field), t.id); return null; }
    if (e.atom.paidAtLeast && byId.get(id)?.money) {
      const m = byId.get(id)!.money!;
      const fund = def.funds?.find((f) => f.id === m.fund);
      try { decimalUnits(e.atom.paidAtLeast, fund?.decimals ?? 2); } catch { fatal('requires-invalid', { field, value: 'Invalid paid_at_least exact decimal' }, sub(t.src, field), t.id); return null; }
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
    if (t.blocks) {
      if (!['task', 'doc', 'cloud', 'wait', 'decision'].includes(t.kind)) fatal('state-invalid', { step: t.id, value: 'automatic or informational controller cannot own blocks' }, sub(t.src, 'blocks'), t.id);
      for (const target of t.blocks.targets) {
        const found = target.kind === 'step' ? defTasks.some((node) => node.uid === target.uid) : def.lanes.some((lane) => lane.uid === target.uid);
        if (!found) fatal('ref-unknown', { owner: t.id, field: 'blocks.targets', ref: target.uid }, sub(t.src, 'blocks', 'targets'), t.id);
        if (target.kind === 'step' && target.uid === t.uid) fatal('requires-self', { owner: t.id }, sub(t.src, 'blocks', 'targets'), t.id);
      }
      checkDateRefs(t.blocks.from, t, sub(t.src, 'blocks', 'from'), t.id);
      checkDateRefs(t.blocks.until, t, sub(t.src, 'blocks', 'until'), t.id);
    }
    if (t.xor) {
      if (!['task', 'doc', 'cloud', 'wait', 'decision'].includes(t.kind)) fatal('state-invalid', { step: t.id, value: 'automatic or informational step cannot acquire XOR group' }, sub(t.src, 'xor'), t.id);
      checkDateRefs(t.xor.from, t, sub(t.src, 'xor', 'from'), t.id);
      checkDateRefs(t.xor.until, t, sub(t.src, 'xor', 'until'), t.id);
    }
    const soft = t.soft.map((s, i) => resolveId(s, sub(t.src, 'suggested', i), t.id, 'suggested')).filter((s): s is string => !!s);
    const restarts = t.restarts ? resolveId(t.restarts, sub(t.src, 'restarts'), t.id, 'restarts') : null;
    const annotates = t.annotates ? resolveId(t.annotates, sub(t.src, 'annotates'), t.id, 'annotates') : null;
    for (const [key, , label] of TIMING_FIELDS) checkDateRefs(t.timing[key] as DateExpr | null, t, sub(t.src, ...label.split('.')), t.id);
    if (t.successGoal) checkDateRefs(t.successGoal.closes, t, sub(t.src, 'repeat', 'closes'), t.id);
    if (t.input) {
      checkDateRefs(t.input.min, t, sub(t.src, 'input', 'min'), t.id);
      checkDateRefs(t.input.max, t, sub(t.src, 'input', 'max'), t.id);
    }
    t.options?.forEach((o, i) => checkDateRefs(o.hard, t, sub(t.src, 'options', i, 'expires'), t.id));
    if (t.kind === 'decision' && (!t.options || t.options.length === 0)) fatal('decision-no-options', { step: t.id, options: '' }, sub(t.src, 'options'), t.id);
    if (t.kind !== 'decision' && t.options?.length) warn('option-not-decision', { step: t.id, option: t.options[0]?.label ?? '' }, sub(t.src, 'options'), t.id);
    if (t.kind === 'note' && !annotates && (req || soft.length)) warn('value-dropped', { field: 'requires', value: t.id }, sub(t.src), t.id);
    return { ...t, req, blockIf, soft, restarts, annotates };
  });
  for (const tl of def.timeline) {
    checkDateRefs(tl.date, null, sub(tl.src, 'date'), 'timeline');
    checkDateRefs(tl.until, null, sub(tl.src, 'end'), 'timeline');
    if (tl.node && !byId.has(tl.node)) fatal('ref-unknown', { owner: 'timeline', field: 'step', ref: tl.node }, sub(tl.src, 'step'));
  }

  /* ── Directed blocking cycles ── */
  const byUid = new Map(tasks.map((t) => [t.uid, t.id]));
  const byLaneUid = new Map(def.lanes.map((l) => [l.uid, l.id]));
  const targets = new Map<string, string[]>();
  const tasksByLane = new Map<string, string[]>();
  for (const task of tasks) {
    const members = tasksByLane.get(task.lane) ?? [];
    members.push(task.id);
    tasksByLane.set(task.lane, members);
  }
  for (const task of tasks) {
    const connected: string[] = [];
    for (const target of task.blocks?.targets ?? []) {
      if (target.kind === 'step') {
        const key = byUid.get(target.uid);
        if (key) connected.push(key);
      } else {
        const lane = byLaneUid.get(target.uid);
        if (lane) for (const member of tasksByLane.get(lane) ?? []) if (member !== task.id) connected.push(member);
      }
    }
    if (connected.length) targets.set(task.id, [...new Set(connected)]);
  }
  const marks = new Map<string, number>();
  for (const origin of targets.keys()) {
    if (marks.has(origin)) continue;
    const stack: Array<{ id: string; next: number }> = [{ id: origin, next: 0 }];
    marks.set(origin, 1);
    while (stack.length) {
      const frame = stack[stack.length - 1]!;
      const linked = targets.get(frame.id) ?? [];
      if (frame.next >= linked.length) { marks.set(frame.id, 2); stack.pop(); continue; }
      const neighbor = linked[frame.next++]!;
      if (marks.get(neighbor) === 1) {
        const path = stack.slice(stack.findIndex((entry) => entry.id === neighbor)).map((entry) => entry.id);
        fatal('cycle', { cycle: [...path, neighbor].join(' → '), step: frame.id, ref: neighbor }, sub(byId.get(frame.id)?.src ?? null, 'blocks'), frame.id);
      } else if (!marks.has(neighbor)) { marks.set(neighbor, 1); stack.push({ id: neighbor, next: 0 }); }
    }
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
    for (const source of t.successGoal?.opportunities ?? []) addEdge(source, t.id, 'flow', { implicit: true });
    for (const s of t.soft) addEdge(s, t.id, 'soft');
  }
  for (const t of tasks) if (t.kind !== 'start' && t.kind !== 'note' && !t.req && !t.soft.length) addEdge(START_ID, t.id, 'flow', { implicit: true });
  for (const t of tasks) if (t.annotates) addEdge(t.annotates, t.id, 'link');

  /* ── Undeclared cycles ── */
  const ids = tasks.map((t) => t.id);
  const fwd = edges.filter((e) => e.kind !== 'link' && !e.back);
  const outF = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of fwd) outF.get(e.from)?.push(e.to);
  for (const cyc of graphCycles(outF, MAX_CYCLES_REPORTED)) {
    const first = byId.get(cyc[0] ?? '');
    fatal('cycle', { cycle: cyc.join(' → '), step: first?.id ?? '', ref: cyc[1] ?? '' }, sub(first?.src ?? null, 'requires'), first?.id);
  }

  /* ── Date cycles ── */
  const dateGraph = new Map<string, string[]>();
  for (const t of tasks)
    for (const [key, f] of TIMING_FIELDS) {
      if (!f || !t.timing[key]) continue;
      const links = refsOfDate(t.timing[key] as DateExpr | null)
        .filter((r) => r.field !== 'value' && r.field !== 'done')
        .map((r) => `${r.id}.${r.field}`);
      if (links.length) dateGraph.set(`${t.id}.${f}`, links);
    }
  // «end» without a range falls back to «date».
  for (const t of tasks) if (!t.timing.dateEnd && t.timing.date) dateGraph.set(`${t.id}.end`, [`${t.id}.date`]);
  for (const cyc of graphCycles(dateGraph, MAX_CYCLES_REPORTED)) {
    const id = cyc[0]?.split('.')[0] ?? '';
    fatal('date-cycle', { cycle: cyc.join(' → '), step: id, field: '' }, sub(byId.get(id)?.src ?? null), id);
  }

  const groups = compileGroups(tasks);
  issues.push(...groups.issues);
  if (issues.some((i) => i.severity === 'fatal')) return { plan: null, issues };

  /* ── Topological order and ranks ── */
  // The evaluation order also respects «blocked_if»: the condition must be evaluated before the
  // step it blocks (without drawing edges nor changing the rows of the diagram)
  const groupDeps = Object.entries(groups.index?.parents ?? {});
  const groupDates: Array<[string, string]> = [];
  if (groups.index) {
    for (const task of tasks) for (const [field] of TIMING_FIELDS) {
      for (const ref of refsOfDate(task.timing[field] as DateExpr | null)) {
        if (ref.field === 'done' && groups.index.children[ref.id]) groupDates.push([ref.id, task.id]);
      }
    }
  }
  const dateFields = new Map(TIMING_FIELDS.flatMap(([key, field]) => field ? [[field, key] as const] : []));
  const gateOrder = gateEvaluationOrder(tasks, def.lanes, (source) => {
    const anchors = new Set<string>();
    const visited = new Set<string>();
    const refs = [...refsOfDate(source.timing.date), ...refsOfDate(source.timing.dateEnd)];
    for (let i = 0; i < refs.length; i++) {
      const { id, field } = refs[i]!;
      const key = `${id}.${field}`;
      if (visited.has(key)) continue;
      visited.add(key);
      const target = byId.get(id);
      if (!target) continue;
      if (field === 'done') {
        if (groups.index?.children[id] || target.timing.auto || target.kind === 'wait' && target.timing.date) anchors.add(id);
      } else if (field !== 'value') {
        const slot = dateFields.get(field);
        if (slot && slot !== 'duration' && slot !== 'validity') for (const ref of refsOfDate(target.timing[slot])) refs.push(ref);
        if (field === 'end') for (const ref of refsOfDate(target.timing.date)) refs.push(ref);
      }
    }
    return anchors;
  });
  const sortTopo = (extra: Array<[string, string]>, includeGates = true): string[] => {
    const gateEdges = includeGates ? gateOrder.edges : [];
    if (!extra.length && !groupDeps.length && !groupDates.length && !gateEdges.length) return stableTopology(ids, outF);
    const vertices = gateEdges.length ? [...ids, ...gateOrder.vertices] : ids;
    const succ = new Map(vertices.map((id) => [id, [...(outF.get(id) ?? [])]]));
    for (const [from, to] of [...groupDeps, ...groupDates, ...extra, ...gateEdges]) succ.get(from)?.push(to);
    return stableTopology(vertices, succ).filter((id) => !id.startsWith('\u0000'));
  };
  const blockDeps: Array<[string, string]> = [];
  for (const t of tasks) for (const a of atomsOf(t.blockIf)) if (byId.has(a.id) && a.id !== t.id) blockDeps.push([a.id, t.id]);
  let topo = sortTopo(blockDeps);
  if (topo.length < ids.length) {
    topo = sortTopo([]);
    if (topo.length < ids.length) {
      const evaluated = new Set(topo);
      if (gateOrder.edges.length && sortTopo([], false).length === ids.length) {
        const gate = tasks.find((task) => task.gate?.mode === 'scheduled' && !evaluated.has(task.id));
        fatal('date-cycle', { cycle: 'gate.targets', step: gate?.id ?? '', field: 'gate' }, sub(gate?.src ?? null, 'gate'), gate?.id);
        return { plan: null, issues };
      }
      const group = groupDeps.find(([child, parent]) => !evaluated.has(child) && !evaluated.has(parent))?.[1]
        ?? groupDates.find(([source, target]) => !evaluated.has(source) && !evaluated.has(target))?.[0];
      const task = group ? byId.get(group) : undefined;
      fatal('group-dependency-cycle', { step: group ?? '' }, sub(task?.src ?? null, 'group'), group);
      return { plan: null, issues };
    }
    warn('block-cycle', {});
  }
  const rank = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const id of topo) {
    const r = rank.get(id) ?? 0;
    for (const nx of outF.get(id) ?? []) rank.set(nx, Math.max(rank.get(nx) ?? 0, r + 1));
  }
  for (const t of tasks) if (t.annotates) rank.set(t.id, rank.get(t.annotates) ?? 0);

  /* ── Declared loops (restarts) ── */
  const reach = (from: string, forward: boolean): Set<string> => {
    const seenR = new Set<string>([from]);
    const q = [from];
    while (q.length) {
      const x = q.pop();
      if (x === undefined) break;
      for (const e of fwd) {
        const [a, b] = forward ? [e.from, e.to] : [e.to, e.from];
        if (a === x && !seenR.has(b)) {
          seenR.add(b);
          q.push(b);
        }
      }
    }
    return seenR;
  };
  const loops: PlanLoop[] = [];
  for (const t of tasks) {
    if (!t.restarts) continue;
    const head = t.restarts;
    if (head === t.id) {
      if (!['task', 'wait', 'doc', 'cloud'].includes(t.kind) || t.timing.auto || (t.kind === 'wait' && t.timing.date)) fatal('restarts-invalid', { step: t.id, target: head }, sub(t.src, 'restarts'), t.id);
      // A same-node retry is explicit. Checking the step is its normal exit.
      continue;
    }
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
      if (t.options?.some((prior, j) => j < i && prior.uid === o.uid)) fatal('uid-duplicate', { kind: 'option', id: t.id, other: o.label }, sub(t.src, 'options', i), t.id);
    });
    const inLoops = loops.filter((l) => l.members.includes(t.id));
    decisions[t.id] = t.options.map((o, i) => {
      const followers = tasks.filter((x) => atomsOf(x.req).some((a) => a.id === t.id && a.option === o.label)).map((x) => x.id);
      if (!anyOption.has(t.id) && !usedOptions.get(t.id)?.has(o.label))
        warn('option-unused', { step: t.id, option: o.label }, sub(t.src, 'options', i), t.id);
      const auto = followers.some((f) => inLoops.some((l) => l.members.includes(f)));
      return { uid: o.uid, label: o.label, exception: o.exception ?? auto, hard: o.hard, note: o.note };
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

  let maxRank = 0;
  for (const value of rank.values()) maxRank = Math.max(maxRank, value);
  return {
    plan: {
      uid: def.uid,
      title: def.title,
      tabs: def.tabs,
      subtitle: def.subtitle,
      start: def.start,
      ...(def.timezone ? { timezone: def.timezone } : {}),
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
      gates: tasks.filter((task) => task.gate).map((task) => task.id),
      ...(groups.index ? { groups: groups.index } : {}),
      uidToId,
      timeline: def.timeline,
      maxRank,
      workdays: def.workdays,
      holidays: def.holidays,
      funds: def.funds ?? [],
    },
    issues,
  };
}
