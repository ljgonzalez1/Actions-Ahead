import { FIELD_KEYWORD, fold, mapDateRefs, refsOfDate } from '../expr/date.ts';
import { atomsOf, simplify } from '../expr/req.ts';
import { levenshtein, suggest } from '../issues.ts';
import { deriveUid } from '../uid.ts';
import { START_ID, type DateBase, type DateExpr, type DateField, type OptionDef, type PlanDefinition, type ReqAtom, type ReqExpr, type SourcePath, type TaskDef, type Timing } from '../model.ts';
import type { Ctx } from './ctx.ts';
import { stripQuotes } from './normalize.ts';

/**
 * Checks and fixes that need the whole plan:
 *  · repeated keys
 *  · goal of every line (when missing: the final step of the line) and goal of the plan
 *  · references written in another form (case, accents, dashes) → the real key (warning);
 *    references to steps that do not exist → error (with a «did you mean…?»)
 *  · options: «DEC=yes» → «DEC=Yes», decisions without options, steps used as decisions
 *  · dates asking for a field the step does not have (X.not_before without that field…)
 *  · dependency cycles and date cycles → error (the cycle is cut so the rest can be checked)
 *  · «restarts» that does not point backwards
 */

const sub = (path: SourcePath | null, ...more: Array<string | number>): SourcePath | undefined => (path ? [...path, ...more] : undefined);
const normId = (s: string) => fold(s.normalize('NFC')).replace(/[\s\-.]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
const normOpt = (s: string) => fold(stripQuotes(s)).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Longest cycle reported (keys joined with arrows) */
const MAX_CYCLE_SHOWN = 12;
/** Cycles cut before giving up (protects against pathological files) */
const MAX_CYCLE_ROUNDS = 100;

export const cycleText = (ids: readonly string[]): string => (ids.length > MAX_CYCLE_SHOWN ? [...ids.slice(0, MAX_CYCLE_SHOWN), '…'] : ids).join(' → ');

function mapAtoms(e: ReqExpr | null, fn: (a: ReqAtom) => ReqAtom | null): ReqExpr | null {
  if (!e) return null;
  if (e.op === 'atom') {
    const a = fn(e.atom);
    return a ? { op: 'atom', atom: a } : null;
  }
  if (e.op === 'not') {
    const item = mapAtoms(e.item, fn);
    return item ? simplify({ op: 'not', item }) : null;
  }
  const items = e.items.map((i) => mapAtoms(i, fn)).filter((i): i is ReqExpr => !!i);
  if (!items.length) return null;
  return simplify({ op: e.op, items });
}

type DateKey = Exclude<keyof Timing, 'validity' | 'duration'>;

/** Timing key → path of the YAML field and the name shown in messages */
export const TIMING_FIELDS: ReadonlyArray<readonly [DateKey, readonly string[]]> = [
  ['date', ['date']],
  ['dateEnd', ['date', 'to']],
  ['notBefore', ['not_before']],
  ['due', ['due']],
  ['hard', ['deadline']],
  ['auto', ['auto_complete']],
  ['expectFrom', ['expected', 'from']],
  ['expectTo', ['expected', 'to']],
];

/** When the step lacks the field asked for, the closest one it has */
const FALLBACK: Readonly<Record<DateField, DateField[]>> = {
  date: ['date', 'end', 'auto', 'done'],
  end: ['end', 'date', 'auto', 'done'],
  notBefore: ['notBefore', 'date', 'auto', 'done'],
  due: ['due', 'deadline', 'date', 'auto', 'done'],
  deadline: ['deadline', 'due', 'date', 'auto', 'done'],
  auto: ['auto', 'date', 'done'],
  value: ['value', 'done'],
  done: ['done'],
};

const spell = (id: string, f: DateField): string => (f === 'date' ? id : `${id}.${FIELD_KEYWORD[f]}`);

type Resolver = (ref: string, owner: string, path: SourcePath | undefined, field: string) => string | null;

export function repairDefinition(def: PlanDefinition, ctx: Ctx): void {
  /* ── Repeated keys ── */
  const allIds = new Set(def.tasks.map((t) => t.id));
  const byId = new Map<string, TaskDef>();
  const tasks: TaskDef[] = [];
  for (const t of def.tasks) {
    const prev = byId.get(t.id);
    if (!prev) {
      byId.set(t.id, t);
      tasks.push(t);
      continue;
    }
    if (JSON.stringify({ ...prev, src: null, uid: null }) === JSON.stringify({ ...t, src: null, uid: null })) {
      ctx.issue('warning', 'id-duplicate', { id: t.id, renamed: '' }, sub(t.src, 'id'), { nodeId: t.id });
      continue;
    }
    let n = 2;
    while (allIds.has(`${t.id}_${n}`)) n++;
    const nid = `${t.id}_${n}`;
    allIds.add(nid);
    ctx.issue('error', 'id-duplicate', { id: t.id, renamed: nid }, sub(t.src, 'id'), { nodeId: nid });
    const renamed = { ...t, id: nid };
    byId.set(nid, renamed);
    tasks.push(renamed);
  }
  def.tasks = tasks;
  const target = (id: string): TaskDef | undefined => byId.get(id);

  /* ── References ── */
  const byNorm = new Map<string, string[]>();
  for (const id of byId.keys()) byNorm.set(normId(id), [...(byNorm.get(normId(id)) ?? []), id]);
  const known = [...byId.keys()];
  const resolveCache = new Map<string, string | null>();
  const resolve: Resolver = (ref, owner, path, field) => {
    if (byId.has(ref) || ref === START_ID) return ref;
    let found = resolveCache.get(ref);
    if (found === undefined) {
      const cands = byNorm.get(normId(ref));
      found = cands?.length === 1 && cands[0] ? cands[0] : normId(ref) === normId(START_ID) ? START_ID : null;
      resolveCache.set(ref, found);
    }
    if (found) {
      ctx.once(`ref:${ref}`, 'warning', 'ref-fixed', { ref, to: found }, path, { nodeId: owner });
      return found;
    }
    const s = suggest(ref, known);
    ctx.issue('error', 'ref-unknown', s ? { owner, field, ref, suggestion: s } : { owner, field, ref }, path, { nodeId: owner === 'plan' || owner === 'timeline' ? undefined : owner });
    return null;
  };

  // A whole line as a requirement («requires: HEALTH») = its goal, or its final steps
  const laneSinks = new Map<string, string[]>();
  for (const l of def.lanes) {
    const own = tasks.filter((t) => t.lane === l.id && t.kind !== 'note' && t.series === null);
    const required = new Set(own.flatMap((t) => atomsOf(t.req).map((a) => a.id)));
    laneSinks.set(l.id, own.filter((t) => !required.has(t.id)).map((t) => t.id));
  }
  const laneByNorm = new Map<string, string>();
  for (const l of def.lanes) for (const k of [l.id, l.name]) if (!laneByNorm.has(normId(k))) laneByNorm.set(normId(k), l.id);

  /* ── Goal of every line (and of the plan) ── */
  for (const l of def.lanes) {
    if (l.objective) {
      const id = resolve(l.objective, l.id, sub(l.src, 'goal'), 'goal');
      const goal = id ? target(id) : undefined;
      if (goal && goal.lane !== l.id && !goal.shared.includes(l.id)) ctx.issue('warning', 'goal-other-line', { line: l.id, goal: goal.id, goalLine: goal.lane }, sub(l.src, 'goal'));
      if (goal?.kind === 'note') {
        ctx.issue('error', 'goal-invalid', { line: l.id, goal: goal.id }, sub(l.src, 'goal'));
        l.objective = null;
      } else l.objective = goal?.id ?? null;
    }
    if (l.objective) continue;
    const sinks = laneSinks.get(l.id) ?? [];
    if (!sinks.length) continue;
    const milestones = sinks.filter((id) => target(id)?.kind === 'milestone');
    const pick = sinks.length === 1 ? sinks[0] : milestones.length === 1 ? milestones[0] : undefined;
    if (pick) {
      l.objective = pick;
      ctx.issue('warning', 'goal-inferred', { line: l.id, goal: pick }, sub(l.src, 'goal') ?? sub(l.src));
    } else ctx.issue('warning', 'goal-ambiguous', { line: l.id, candidates: sinks.join(', ') }, sub(l.src));
  }
  if (def.objective) {
    const id = resolve(def.objective, 'plan', ['plan', 'goal'], 'goal');
    def.objective = id && id !== START_ID ? id : null;
  }

  const expandLanes = (e: ReqExpr | null, owner: TaskDef, field: string): ReqExpr | null => {
    if (!e) return null;
    if (e.op === 'not') {
      const item = expandLanes(e.item, owner, field);
      return item ? simplify({ op: 'not', item }) : null;
    }
    if (e.op !== 'atom') {
      const items = e.items.map((i) => expandLanes(i, owner, field)).filter((i): i is ReqExpr => !!i);
      return items.length ? simplify({ op: e.op, items }) : null;
    }
    const a = e.atom;
    if (byId.has(a.id) || a.option !== null || byNorm.get(normId(a.id))?.length === 1) return e;
    const lane = laneByNorm.get(normId(a.id));
    const goal = lane ? def.lanes.find((l) => l.id === lane)?.objective : null;
    const sinks = goal ? [goal] : lane ? (laneSinks.get(lane) ?? []).filter((id) => id !== owner.id) : [];
    if (!lane || !sinks.length || lane === owner.lane) return e;
    ctx.issue('warning', 'ref-line', { owner: owner.id, ref: a.id, target: sinks.join(', ') }, sub(owner.src, field), { nodeId: owner.id });
    return simplify({ op: 'all', items: sinks.map((id) => ({ op: 'atom', atom: { ...a, id } })) });
  };
  for (const t of tasks) {
    t.req = expandLanes(t.req, t, 'requires');
    t.blockIf = expandLanes(t.blockIf, t, 'blocked_if');
  }

  for (const t of tasks) {
    const fix = (e: ReqExpr | null, field: 'requires' | 'blocked_if'): ReqExpr | null =>
      mapAtoms(e, (a) => {
        const id = resolve(a.id, t.id, sub(t.src, field), field);
        if (!id) return null;
        if (id === START_ID) {
          ctx.once(`req-start:${t.id}`, 'info', 'requires-start', { owner: t.id }, sub(t.src, field), { nodeId: t.id });
          return null;
        }
        if (id === t.id) {
          ctx.issue('error', 'requires-self', { owner: t.id }, sub(t.src, field), { nodeId: t.id });
          return null;
        }
        if (field === 'requires' && target(id)?.kind === 'note') {
          ctx.issue('warning', 'requires-note', { owner: t.id, note: id }, sub(t.src, field), { nodeId: t.id });
          return null;
        }
        return { ...a, id };
      });
    t.req = fix(t.req, 'requires');
    t.blockIf = fix(t.blockIf, 'blocked_if');
    t.soft = t.soft.map((s, i) => resolve(s, t.id, sub(t.src, 'suggested', i), 'suggested')).filter((s): s is string => !!s && s !== t.id && s !== START_ID);
    if (t.restarts) {
      t.restarts = resolve(t.restarts, t.id, sub(t.src, 'restarts'), 'restarts');
      if (t.restarts === START_ID) {
        ctx.issue('error', 'restarts-invalid', { step: t.id, target: START_ID }, sub(t.src, 'restarts'), { nodeId: t.id });
        t.restarts = null;
      }
    }
    if (t.annotates) {
      t.annotates = resolve(t.annotates, t.id, sub(t.src, 'annotates'), 'annotates');
      if (t.annotates === START_ID) t.annotates = null;
      if (!t.annotates) ctx.issue('warning', 'note-orphan', { step: t.id }, sub(t.src, 'annotates'), { nodeId: t.id });
    }
  }
  for (const tl of def.timeline) {
    if (!tl.node) continue;
    const id = resolve(tl.node, 'timeline', sub(tl.src, 'step'), 'step');
    tl.node = id === START_ID ? null : id;
  }

  repairOptions(tasks, target, ctx);
  repairDates(def, tasks, target, resolve, ctx);
  breakCycles(tasks, target, ctx);
  checkRestarts(tasks, target, ctx);
  breakDateCycles(tasks, target, ctx);
}

/** Option label written in another form → the real label */
export function matchOption(label: string, options: readonly OptionDef[]): { label: string; how: 'form' | 'close' } | null {
  const labels = options.map((o) => o.label);
  const n = normOpt(label);
  const byForm = labels.filter((l) => normOpt(l) === n);
  if (byForm.length === 1 && byForm[0]) return { label: byForm[0], how: 'form' };
  const PREFIX_MIN = 3;
  const TYPO_MIN = 4;
  const TYPO_LONG = 9;
  if (n.length >= PREFIX_MIN) {
    const pre = labels.filter((l) => normOpt(l).startsWith(n) || n.startsWith(normOpt(l)));
    if (pre.length === 1 && pre[0]) return { label: pre[0], how: 'close' };
  }
  if (n.length >= TYPO_MIN) {
    const close = labels.filter((l) => levenshtein(n, normOpt(l)) <= (n.length >= TYPO_LONG ? 2 : 1));
    if (close.length === 1 && close[0]) return { label: close[0], how: 'close' };
  }
  return null;
}

function repairOptions(tasks: TaskDef[], target: (id: string) => TaskDef | undefined, ctx: Ctx): void {
  // Options used by the requirements of other steps
  const used = new Map<TaskDef, Map<string, TaskDef[]>>();
  for (const t of tasks)
    for (const a of [...atomsOf(t.req), ...atomsOf(t.blockIf)]) {
      if (a.option === null) continue;
      const d = target(a.id);
      if (!d) continue;
      const m = used.get(d) ?? new Map<string, TaskDef[]>();
      m.set(a.option, [...(m.get(a.option) ?? []), t]);
      used.set(d, m);
    }

  // Repeated options
  for (const t of tasks) {
    if (!t.options) continue;
    const seen = new Set<string>();
    t.options = t.options.filter((o, i) => {
      const k = normOpt(o.label);
      if (seen.has(k)) {
        ctx.issue('warning', 'option-duplicate', { step: t.id, option: o.label }, sub(t.src, 'options', i), { nodeId: t.id });
        return false;
      }
      seen.add(k);
      return true;
    });
  }

  // Steps that are not decisions but are used as such
  const degrade = new Set<TaskDef>();
  for (const [d, m] of used) {
    if (d.kind === 'decision') continue;
    const labels = [...m.keys()];
    if (d.options?.length || labels.length >= 2) {
      d.kind = 'decision';
      if (!d.options?.length) d.options = labels.map((label) => ({ uid: deriveUid(d.uid, `option:${label}`), label, note: null, hard: null, exception: null }));
      ctx.issue('warning', 'decision-inferred', { step: d.id, options: labels.join(', ') }, sub(d.src, 'type'), { nodeId: d.id });
    } else {
      degrade.add(d);
      const first = m.get(labels[0] ?? '')?.[0];
      ctx.issue('warning', 'option-not-decision', { step: d.id, option: labels[0] ?? '' }, sub(first?.src ?? null, 'requires'), { nodeId: first?.id });
    }
  }

  // Decisions without options
  for (const t of tasks) {
    if (t.kind !== 'decision' || t.options?.length) continue;
    const m = used.get(t);
    if (m?.size) {
      t.options = [...m.keys()].map((label) => ({ uid: deriveUid(t.uid, `option:${label}`), label, note: null, hard: null, exception: null }));
      ctx.issue('warning', 'decision-no-options', { step: t.id, options: [...m.keys()].join(', ') }, sub(t.src, 'options'), { nodeId: t.id });
    } else {
      t.kind = 'task';
      ctx.issue('warning', 'decision-no-options', { step: t.id, options: '' }, sub(t.src, 'options'), { nodeId: t.id });
    }
  }

  // Options written in another form in the requirements
  const rewrite = new Map<string, Map<string, string | null>>();
  for (const [d, m] of used) {
    const r = new Map<string, string | null>();
    if (degrade.has(d)) {
      for (const label of m.keys()) r.set(label, null);
      rewrite.set(d.id, r);
      continue;
    }
    const labels = (d.options ?? []).map((o) => o.label);
    for (const [label, users] of m) {
      if (labels.includes(label)) continue;
      const hit = matchOption(label, d.options ?? []);
      if (hit) {
        r.set(label, hit.label);
        ctx.once(`opt:${d.id}:${label}`, hit.how === 'form' ? 'info' : 'warning', 'option-fixed', { decision: d.id, from: label, to: hit.label }, sub(users[0]?.src ?? null, 'requires'), {
          nodeId: users[0]?.id,
        });
      } else {
        r.set(label, null);
        const s = suggest(label, labels);
        for (const u of users)
          ctx.issue(
            'error',
            'option-unknown',
            { step: u.id, decision: d.id, option: label, options: labels.join(', '), ...(s ? { suggestion: s } : {}) },
            sub(u.src, 'requires'),
            { nodeId: u.id },
          );
      }
    }
    if (r.size) rewrite.set(d.id, r);
  }
  if (rewrite.size)
    for (const t of tasks) {
      const fn = (a: ReqAtom): ReqAtom => {
        const d = target(a.id);
        const r = d ? rewrite.get(d.id) : undefined;
        if (!r || a.option === null || !r.has(a.option)) return a;
        return { ...a, option: r.get(a.option) ?? null };
      };
      t.req = mapAtoms(t.req, fn);
      t.blockIf = mapAtoms(t.blockIf, fn);
    }

  // Declared state of decisions: resolve every option independently and preserve stable identities.
  for (const t of tasks) {
    if (!t.declared || (!t.declared.choices && !t.declared.discarded)) continue;
    if (t.kind !== 'decision') {
      ctx.issue('error', 'state-invalid', { step: t.id, value: 'option state on non-decision' }, sub(t.src, 'state'), { nodeId: t.id });
      continue;
    }
    const options = t.options ?? [];
    for (const field of ['choices', 'discarded'] as const) {
      const list = t.declared[field];
      if (list === undefined) continue;
      for (const label of list) if (!options.some((o) => o.label === label)) ctx.issue('error', 'state-invalid', { step: t.id, value: `unknown ${field} option: ${label}` }, sub(t.src, 'state', field), { nodeId: t.id });
    }
    if (t.selection === 'single' && (t.declared.choices?.length ?? 0) > 1) ctx.issue('error', 'state-invalid', { step: t.id, value: 'single cardinality cannot select multiple options' }, sub(t.src, 'state', 'choices'), { nodeId: t.id });
    if (t.declared.choice && t.declared.discarded?.includes(t.declared.choice)) ctx.issue('error', 'state-invalid', { step: t.id, value: 'selected option cannot also be discarded' }, sub(t.src, 'state'), { nodeId: t.id });
  }
  // Declared state of decisions: the option must exist
  for (const t of tasks) {
    const c = t.declared?.choice;
    if (!t.declared || c === undefined || c === null) continue;
    if (t.kind !== 'decision') {
      ctx.issue('warning', 'state-invalid', { step: t.id, value: c }, sub(t.src, 'state'), { nodeId: t.id });
      delete t.declared.choice;
      continue;
    }
    if ((t.options ?? []).some((o) => o.label === c)) continue;
    const hit = matchOption(c, t.options ?? []);
    if (hit) t.declared.choice = hit.label;
    else {
      ctx.issue('warning', 'state-invalid', { step: t.id, value: c }, sub(t.src, 'state'), { nodeId: t.id });
      delete t.declared.choice;
    }
  }
}

function repairDates(def: PlanDefinition, tasks: TaskDef[], target: (id: string) => TaskDef | undefined, resolve: Resolver, ctx: Ctx): void {
  type Slot = { owner: string; path: SourcePath | undefined; field: string; get: () => DateExpr | null; set: (e: DateExpr | null) => void };
  const slots: Slot[] = [];
  for (const t of tasks) {
    for (const [key, at] of TIMING_FIELDS)
      slots.push({
        owner: t.id,
        path: sub(t.src, ...at),
        field: at.join('.'),
        get: () => t.timing[key],
        set: (e) => {
          t.timing[key] = e;
        },
      });
    if (t.input) {
      const input = t.input;
      slots.push({ owner: t.id, path: sub(t.src, 'input', 'min'), field: 'input.min', get: () => input.min, set: (e) => (input.min = e) });
      slots.push({ owner: t.id, path: sub(t.src, 'input', 'max'), field: 'input.max', get: () => input.max, set: (e) => (input.max = e) });
    }
    t.options?.forEach((o, i) => slots.push({ owner: t.id, path: sub(t.src, 'options', i, 'expires'), field: 'options.expires', get: () => o.hard, set: (e) => (o.hard = e) }));
  }
  for (const tl of def.timeline) {
    slots.push({ owner: 'timeline', path: sub(tl.src, 'date'), field: 'timeline.date', get: () => tl.date, set: (e) => e && (tl.date = e) });
    slots.push({ owner: 'timeline', path: sub(tl.src, 'end'), field: 'timeline.end', get: () => tl.until, set: (e) => (tl.until = e) });
  }

  // 1) Keys
  for (const s of slots) {
    const e = s.get();
    if (!e || !refsOfDate(e).length) continue;
    s.set(
      mapDateRefs(e, (id, field) => {
        const rid = resolve(id, s.owner, s.path, s.field);
        if (rid === START_ID) return { type: 'start' };
        return rid ? { type: 'ref', id: rid, field } : null;
      }),
    );
  }
  def.timeline = def.timeline.filter((tl) => tl.date !== null);

  // 2) Fields the referred step does not have
  const has = (t: TaskDef, f: DateField): boolean => {
    switch (f) {
      case 'date':
        return !!t.timing.date;
      case 'end':
        return !!t.timing.dateEnd || !!t.timing.date;
      case 'notBefore':
        return !!t.timing.notBefore;
      case 'due':
        return !!t.timing.due;
      case 'deadline':
        return !!t.timing.hard;
      case 'auto':
        return !!t.timing.auto;
      case 'value':
        return !!t.input;
      case 'done':
        return true;
    }
  };
  const withSrc = (e: DateExpr, fix: (id: string, field: DateField) => DateBase): DateExpr => {
    if (e.type === 'first') {
      const items = e.items.map((i) => withSrc(i, fix));
      return { ...e, items, src: items.map((i) => i.src).join(' | ') };
    }
    if (e.base.type !== 'ref') return e;
    const base = fix(e.base.id, e.base.field);
    if (base.type === 'ref' && base.field === e.base.field) return { ...e, base };
    const re = new RegExp(`^\\s*${e.base.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\.[\\p{L}_]+)?`, 'u');
    const now = base.type === 'ref' ? spell(base.id, base.field) : 'start';
    return { ...e, base, src: re.test(e.src) ? e.src.replace(re, now) : e.src };
  };
  for (const s of slots) {
    const e = s.get();
    if (!e || !refsOfDate(e).length) continue;
    s.set(
      withSrc(e, (id, field): DateBase => {
        const t = target(id);
        if (!t || has(t, field)) return { type: 'ref', id, field };
        const alt = FALLBACK[field].find((f) => has(t, f)) ?? 'done';
        ctx.once(`fb:${id}:${field}`, 'warning', 'date-field-missing', { owner: s.owner, ref: spell(id, field), used: spell(id, alt) }, s.path, { nodeId: s.owner === 'timeline' ? undefined : s.owner });
        return { type: 'ref', id, field: alt };
      }),
    );
  }
}

/** Forward edges: requirement → dependent (as in the compilation) */
function edgesOf(tasks: TaskDef[], target: (id: string) => TaskDef | undefined): Array<{ from: string; to: string; soft: boolean }> {
  const out: Array<{ from: string; to: string; soft: boolean }> = [];
  for (const t of tasks) {
    for (const a of atomsOf(t.req)) {
      const d = target(a.id);
      if (d) out.push({ from: d.id, to: t.id, soft: false });
    }
    for (const s of t.soft) {
      const d = target(s);
      if (d) out.push({ from: d.id, to: t.id, soft: true });
    }
  }
  return out;
}

/**
 * The first cycle of a directed graph, or null. Iterative depth-first search with an explicit stack
 * (AP2_ESCALA_DATOS: a chain of a million steps must not overflow the call stack).
 */
export function findCycle(ids: string[], edges: Array<{ from: string; to: string }>): string[] | null {
  const out = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of edges) out.get(e.from)?.push(e.to);
  const color = new Map<string, number>();
  for (const root of ids) {
    if (color.get(root)) continue;
    const path: string[] = [root];
    const iters: number[] = [0];
    color.set(root, 1);
    while (path.length) {
      const id = path[path.length - 1] as string;
      const next = out.get(id) ?? [];
      const k = iters[iters.length - 1] as number;
      if (k >= next.length) {
        color.set(id, 2);
        path.pop();
        iters.pop();
        continue;
      }
      iters[iters.length - 1] = k + 1;
      const nx = next[k] as string;
      const c = color.get(nx) ?? 0;
      if (c === 1) return [...path.slice(path.indexOf(nx)), nx];
      if (c === 0) {
        color.set(nx, 1);
        path.push(nx);
        iters.push(0);
      }
    }
  }
  return null;
}

function breakCycles(tasks: TaskDef[], target: (id: string) => TaskDef | undefined, ctx: Ctx): void {
  const order = new Map(tasks.map((t, i) => [t.id, i]));
  const byId = new Map(tasks.map((t) => [t.id, t]));
  for (let guard = 0; guard < MAX_CYCLE_ROUNDS; guard++) {
    const edges = edgesOf(tasks, target);
    const cyc = findCycle(
      tasks.map((t) => t.id),
      edges,
    );
    if (!cyc) return;
    const pairs = cyc.slice(0, -1).map((from, i) => ({ from, to: cyc[i + 1] ?? from }));
    const softEdge = pairs.find((p) => edges.some((e) => e.from === p.from && e.to === p.to && e.soft));
    // The edge pointing «forward» is cut (stable order by key)
    const pick =
      softEdge ??
      [...pairs].sort((a, b) => (order.get(b.from) ?? 0) - (order.get(b.to) ?? 0) - ((order.get(a.from) ?? 0) - (order.get(a.to) ?? 0)))[0] ??
      pairs[0];
    if (!pick) return;
    const dep = byId.get(pick.to);
    if (!dep) return;
    if (softEdge) dep.soft = dep.soft.filter((s) => target(s)?.id !== pick.from);
    else dep.req = mapAtoms(dep.req, (a) => (target(a.id)?.id === pick.from ? null : a));
    ctx.issue('error', 'cycle', { cycle: cycleText(cyc), step: dep.id, ref: pick.from }, sub(dep.src, softEdge ? 'suggested' : 'requires'), { nodeId: dep.id });
  }
}

function checkRestarts(tasks: TaskDef[], target: (id: string) => TaskDef | undefined, ctx: Ctx): void {
  const edges = edgesOf(tasks, target);
  const next = new Map<string, string[]>();
  for (const e of edges) {
    const list = next.get(e.from);
    if (list) list.push(e.to);
    else next.set(e.from, [e.to]);
  }
  for (const t of tasks) {
    if (!t.restarts) continue;
    const head = target(t.restarts)?.id ?? t.restarts;
    const seen = new Set<string>([head]);
    const q = [head];
    while (q.length) {
      const x = q.pop() as string;
      for (const y of next.get(x) ?? [])
        if (!seen.has(y)) {
          seen.add(y);
          q.push(y);
        }
    }
    if (!seen.has(t.id) || head === t.id) {
      ctx.issue('error', 'restarts-invalid', { step: t.id, target: head }, sub(t.src, 'restarts'), { nodeId: t.id });
      t.restarts = null;
    }
  }
}

function breakDateCycles(tasks: TaskDef[], target: (id: string) => TaskDef | undefined, ctx: Ctx): void {
  const FIELDS: ReadonlyArray<readonly [DateKey, DateField, readonly string[]]> = [
    ['date', 'date', ['date']],
    ['dateEnd', 'end', ['date', 'to']],
    ['notBefore', 'notBefore', ['not_before']],
    ['due', 'due', ['due']],
    ['hard', 'deadline', ['deadline']],
    ['auto', 'auto', ['auto_complete']],
  ];
  const order = new Map(tasks.map((t, i) => [t.id, i]));
  for (let guard = 0; guard < MAX_CYCLE_ROUNDS; guard++) {
    const graph = new Map<string, string[]>();
    for (const t of tasks) {
      for (const [key, f] of FIELDS)
        graph.set(
          `${t.id}.${f}`,
          refsOfDate(t.timing[key])
            .filter((r) => r.field !== 'value' && r.field !== 'done')
            .map((r) => `${target(r.id)?.id ?? r.id}.${r.field}`),
        );
      if (!t.timing.dateEnd) graph.set(`${t.id}.end`, [`${t.id}.date`]);
    }
    const ids = [...graph.keys()];
    const cyc = findCycle(
      ids,
      [...graph].flatMap(([from, tos]) => tos.map((to) => ({ from, to }))),
    );
    if (!cyc) return;
    // The date of the last step of the cycle is dropped (stable order by key)
    const members = cyc.slice(0, -1).filter((k) => {
      const [id, f] = k.split('.');
      const t = tasks.find((x) => x.id === id);
      const spec = FIELDS.find((x) => x[1] === f);
      return t && spec && t.timing[spec[0]];
    });
    const victim = members.sort((a, b) => (order.get(b.split('.')[0] ?? '') ?? 0) - (order.get(a.split('.')[0] ?? '') ?? 0))[0];
    if (!victim) return;
    const [vid, vf] = victim.split('.');
    const t = tasks.find((x) => x.id === vid);
    const spec = FIELDS.find((x) => x[1] === vf);
    if (!t || !spec) return;
    t.timing[spec[0]] = null;
    const shown = cyc.map((k) => {
      const [id, f] = k.split('.');
      return spell(id ?? '', (f ?? 'date') as DateField);
    });
    ctx.issue('error', 'date-cycle', { cycle: cycleText(shown), step: t.id, field: spec[2].join('.') }, sub(t.src, ...spec[2]), { nodeId: t.id });
  }
}

