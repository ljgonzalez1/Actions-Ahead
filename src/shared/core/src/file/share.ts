import type { CompiledPlan, DateExpr, DateField, NodeRecord, PlanNode, ReqAtom, ReqExpr, Timing } from '../model.ts';
import { atomMet, type Evaluation, type NodeEval } from '../engine/evaluate.ts';
import { isoOf } from '../engine/consistency.ts';
import { formatDateExpr } from '../expr/date.ts';
import { formatReq, parseReqString } from '../expr/req.ts';
import { deriveUid } from '../uid.ts';
import type { LineDoc, PlanDocument, RequirementDoc, StepDoc, TimelineDoc } from './document.ts';

/**
 * The plan seen through a shared link (REQ_SHARE, REQ_READ): only the lines of the tabs
 * chosen, and nothing of the rest of the plan — not even what those lines depend on.
 *
 * A requirement on a step outside becomes an anonymous step («…») of a hidden line, done or
 * Not as the original is (an option of a decision becomes «that option was chosen»; a failed
 * One keeps failing). Its key, title, options and dates are not sent.
 * A date counted from when a step outside was done stays counted, from an anonymous step that
 * Carries only that moment, so the viewer works it out in its own time zone, as the owner's
 * Device does (REQ_CLOCK). Any other date counted from a step outside is sent already worked out
 * (or not at all while unknown): a moment that comes from an instant travels as an instant
 * («…Z», which the viewer turns into its local time: localizeShareDates), a wall-clock date as it is.
 * «suggested», «restarts», «annotates» and «shared_with» pointing outside are left out, and so are
 * Archived lines, the context dates of the plan that belong to no shared step, and the progress
 * Of everything else.
 * Fields too: the steps and lines a blocking event («blocks») or a retry loop («retry»:
 * Its exits and its exit condition) name outside are left out or stand in anonymously, so the
 * Viewer's copy never names them and still loads; a shared step that a blocking event or the
 * Occupant of its XOR group outside holds now is sent as blocked (without saying by what), and a
 * Step already done keeps its state. Only the groups (boxes) that hold shared
 * Steps travel, with their parents.
 * The result is a normal plan document: the viewer compiles and evaluates it like any other.
 */

export interface ShareInput {
  document: PlanDocument;
  plan: CompiledPlan;
  /** Evaluation of the whole plan, now (the states of the owner) */
  ev: Evaluation;
  /** Progress of the owner, by uid */
  records: Readonly<Record<string, NodeRecord | undefined>>;
  /** Keys of the lines shared */
  lanes: ReadonlySet<string>;
  /** Makes the uids of the anonymous steps (stable for one link) */
  seed: string;
}

export interface ShareOutput {
  document: PlanDocument;
  /** Progress of the steps sent (by uid), anonymous ones included */
  records: Record<string, NodeRecord>;
  /** Key of the hidden line of the anonymous steps (null: nothing outside is needed) */
  hiddenLine: string | null;
}

/** Title of every anonymous step (the viewer shows them only as «from another tab») */
export const SHARE_HIDDEN_TITLE = '…';

const KEY_TOKEN = /[A-Z][A-Z0-9_]*/g;

const emptyRecord = (): NodeRecord => ({ checked: false, choice: null, value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: null });

/** The expressions a field of a step is worked out from (dates.ts: field) */
function fieldExprs(t: Timing | undefined, f: DateField): Array<DateExpr | null | undefined> {
  if (!t) return [];
  switch (f) {
    case 'date':
      return [t.date];
    case 'end':
      return [t.dateEnd, t.date];
    case 'notBefore':
      return [t.notBefore];
    case 'due':
      return [t.due];
    case 'deadline':
      return [t.hard];
    case 'auto':
      return [t.auto];
    default:
      return [];
  }
}

/** An instant as the server writes it («2026-11-07T23:30:00.000Z») */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z$/;

/**
 * The viewer's side: the instants of a shared document become local times of this device (the
 * plan's dates are wall-clock dates of whoever looks at them), so that they show where the owner's
 * device would show them in this time zone — no shift, no conversion done twice (REQ_CLOCK).
 */
export function localizeShareDates(doc: PlanDocument): PlanDocument {
  const local = (v: string): string => (INSTANT.test(v) ? isoOf({ date: new Date(v), dateOnly: false }) : v);
  const one = <T>(v: T): T => (typeof v === 'string' ? (local(v) as T) : v);
  const range = <T>(v: T): T => {
    if (typeof v === 'string') return local(v) as T;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const r = { ...(v as Record<string, unknown>) };
      if (typeof r['from'] === 'string') r['from'] = local(r['from']);
      if (typeof r['to'] === 'string') r['to'] = local(r['to']);
      return r as T;
    }
    return v;
  };
  const step = (st: StepDoc): StepDoc => {
    const out: StepDoc = { ...st };
    if (st.date !== undefined) out.date = range(st.date);
    if (st.expected !== undefined) out.expected = range(st.expected);
    if (st.not_before !== undefined) out.not_before = one(st.not_before);
    if (st.due !== undefined) out.due = one(st.due);
    if (st.deadline !== undefined) out.deadline = one(st.deadline);
    if (st.auto_complete !== undefined) out.auto_complete = one(st.auto_complete);
    if (st.input && typeof st.input === 'object') out.input = { ...st.input, ...(typeof st.input.min === 'string' ? { min: local(st.input.min) } : {}), ...(typeof st.input.max === 'string' ? { max: local(st.input.max) } : {}) };
    if (st.options) out.options = st.options.map((o) => (typeof o === 'string' || typeof o.expires !== 'string' ? o : { ...o, expires: local(o.expires) }));
    return out;
  };
  return {
    ...doc,
    lines: doc.lines.map((l) => ({ ...l, steps: l.steps.map(step) })),
    ...(doc.timeline ? { timeline: doc.timeline.map((e) => ({ ...e, ...(typeof e.date === 'string' ? { date: local(e.date) } : {}), ...(typeof e.end === 'string' ? { end: local(e.end) } : {}) })) } : {}),
  };
}

/** Rewrites the atoms of an expression */
function mapAtoms(e: ReqExpr, fn: (a: ReqAtom) => ReqAtom): ReqExpr {
  switch (e.op) {
    case 'atom':
      return { op: 'atom', atom: fn(e.atom) };
    case 'not':
      return { op: 'not', item: mapAtoms(e.item, fn) };
    default:
      return { op: e.op, items: e.items.map((i) => mapAtoms(i, fn)) };
  }
}

export function shareDocument(input: ShareInput): ShareOutput {
  const { document: doc, plan, ev, records, lanes } = input;
  const shownLines = doc.lines.filter((l) => lanes.has(l.id) && !l.archived);
  const shownLaneKeys = new Set(shownLines.map((l) => l.id));
  // Steps sent: every compiled step (series included) of the lines shown
  const inside = new Set<string>();
  for (const n of Object.values(plan.nodes)) if (shownLaneKeys.has(n.lane)) inside.add(n.id);
  const outside = new Set(Object.keys(plan.nodes).filter((id) => !inside.has(id) && plan.nodes[id]?.kind !== 'start'));
  const mentionsOutside = (text: unknown): boolean => typeof text === 'string' && (text.match(KEY_TOKEN) ?? []).some((k) => outside.has(k));
  /** Whether a date comes from an instant (when a step was done), through the dates it is counted from */
  const fromInstant = (e: DateExpr | null | undefined, seen: Set<string> = new Set()): boolean => {
    if (!e) return false;
    if (e.type === 'first') {
      const hit = e.items.find((i) => ev.dates.resolve(i));
      return hit ? fromInstant(hit, seen) : false;
    }
    const b = e.base;
    if (b.type !== 'ref') return false;
    if (b.field === 'done') return true;
    const key = `${b.id}.${b.field}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return fieldExprs(plan.nodes[b.id]?.timing, b.field).some((x) => fromInstant(x, seen));
  };
  /** A date worked out here: an instant as an instant (the viewer shows it in its own zone), else as written */
  const resolved = (e: DateExpr | null | undefined): string | null => {
    const r = e ? ev.dates.resolve(e) : null;
    if (!r) return null;
    return !r.dateOnly && fromInstant(e) ? r.date.toISOString() : isoOf(r);
  };

  // Keys taken (the anonymous steps and their line need keys of their own)
  const taken = new Set<string>([...inside, ...shownLaneKeys]);
  const freshKey = (base: string): string => {
    let k = base;
    for (let n = 2; taken.has(k); n++) k = `${base}${n}`;
    taken.add(k);
    return k;
  };
  const hiddenKey = freshKey('EXT');
  const hidden: Array<{ key: string; uid: string; done: boolean; failed: boolean; failedAck: string | null; doneAt: string | null }> = [];
  const hiddenOf = new Map<string, string>();
  /**
   * The anonymous step that stands for an atom outside (one per step and condition: an option, a
   * partial threshold, the money measure): done exactly when the engine holds the atom met for the
   * owner (an option among several chosen, «ID>=40%», «ID.available»…), so the viewer sees the same.
   */
  const standIn = (a: ReqAtom): string => {
    const sig = [a.id, a.option ?? '', a.min ? `${a.min.amount}${a.min.percent ? '%' : ''}` : '', a.measure ?? ''].join('\u0000');
    const known = hiddenOf.get(sig);
    if (known) return known;
    const key = freshKey(`EXT_${hidden.length + 1}`);
    const ne = ev.nodes[a.id];
    const done = atomMet(ev, a);
    hidden.push({
      key,
      uid: deriveUid(input.seed, key),
      done,
      // A requirement that failed keeps failing (its dependents fail as they do for the owner)
      failed: !done && ne?.status === 'failed',
      failedAck: ne?.record.failedAck ?? null,
      doneAt: done ? (ne?.record.doneAt ?? doneMoment(a.id)) : null,
    });
    hiddenOf.set(sig, key);
    return key;
  };
  /** When a step that completed by itself (a wait) was done, as the viewer can read it back */
  const doneMoment = (id: string): string | null => {
    const r = ev.dates.field(id, 'done');
    if (!r) return null;
    return !r.dateOnly && fromInstant(plan.nodes[id]?.timing.auto) ? r.date.toISOString() : isoOf(r);
  };
  /** A date of a shared step: counted from anonymous steps when it only needs when they were done */
  const remap = (e: DateExpr): DateExpr | null => {
    if (e.type === 'first') {
      const items = e.items.map(remap);
      return items.every((i): i is DateExpr => !!i) ? { ...e, items } : null;
    }
    const b = e.base;
    if (b.type !== 'ref' || !outside.has(b.id)) return e;
    if (b.field !== 'done') return null;
    return { ...e, base: { type: 'ref', id: standIn({ id: b.id, option: null, label: null, strong: false }), field: 'done' } };
  };
  const dateOut = (e: DateExpr | null | undefined): string | null => {
    if (!e) return null;
    const m = remap(e);
    return m ? formatDateExpr(m) : resolved(e);
  };
  const rewriteText = (text: string): string => {
    const e = parseReqString(text);
    if (!e) return text;
    return formatReq(mapAtoms(e, (a) => (outside.has(a.id) ? { id: standIn(a), option: null, label: a.label, strong: a.strong } : a)));
  };
  const rewriteReq = (r: RequirementDoc): RequirementDoc => {
    if (typeof r === 'string') return mentionsOutside(r) ? rewriteText(r) : r;
    if (Array.isArray(r)) return r.map(rewriteReq);
    const out: Exclude<RequirementDoc, string | RequirementDoc[]> = { ...r };
    if (r.all !== undefined) out.all = rewriteReq(r.all);
    if (r.any !== undefined) out.any = r.any.map(rewriteReq);
    if (r.step !== undefined && mentionsOutside(r.step)) out.step = rewriteText(r.step);
    return out;
  };

  const blockedFromOutside = (ne: NodeEval): boolean => {
    const occupant = ne.exclusive?.occupant ?? null;
    return ne.blockedBy.some((b) => outside.has(b.controller)) || (occupant !== null && occupant !== ne.id && outside.has(occupant));
  };

  const stepOut = (s: StepDoc, node: PlanNode | undefined): StepDoc => {
    const out: StepDoc = { ...s };
    delete out.state;
    if (s.requires !== undefined) out.requires = rewriteReq(s.requires);
    if (s.blocked_if !== undefined) out.blocked_if = rewriteReq(s.blocked_if);
    if (s.suggested) {
      const keep = s.suggested.filter((k) => !outside.has(k));
      if (keep.length) out.suggested = keep;
      else delete out.suggested;
    }
    if (s.shared_with) {
      const keep = s.shared_with.filter((k) => shownLaneKeys.has(k));
      if (keep.length) out.shared_with = keep;
      else delete out.shared_with;
    }
    if (s.restarts && outside.has(s.restarts)) delete out.restarts;
    if (s.annotates && outside.has(s.annotates)) delete out.annotates;
    // What a blocking event blocks, outside: left out (the viewer has nothing to block there)
    if (s.blocks) {
      const targets = (s.blocks.targets ?? []).filter((k) => shownLaneKeys.has(k) || inside.has(k));
      if (targets.length) out.blocks = { ...s.blocks, targets };
      else delete out.blocks;
    }
    // A block from outside that holds this step now (an active blocking event, or the occupant of its
    // XOR group): blocked for the viewer too, anonymously. A step that is not blocked now (done, failed,
    // excluded) keeps its state: a block never changes the history, and in the copy a manual block on a
    // checked step would undo it.
    const ne = node ? ev.nodes[node.id] : undefined;
    if (s.blocked === undefined && ne?.status === 'blocked' && blockedFromOutside(ne)) out.blocked = true;
    // A retry loop keeps its exits inside, and its exit condition counts on anonymous steps
    if (s.retry) {
      const r = s.retry;
      const exits = (Array.isArray(r.exit) ? r.exit : r.exit !== undefined && r.exit !== null ? [String(r.exit)] : []).filter((k) => !outside.has(k));
      const until = r.until !== undefined ? rewriteReq(r.until) : undefined;
      if (exits.length || until !== undefined) {
        const copy = { ...r };
        if (exits.length) copy.exit = exits;
        else delete copy.exit;
        if (until !== undefined) copy.until = until;
        out.retry = copy;
      } else delete out.retry;
    }
    if (s.group !== undefined && !groupsSent.has(s.group)) delete out.group;
    // Dates counted from steps outside: worked out here
    const t = node?.timing;
    const fix = <K extends 'not_before' | 'due' | 'deadline' | 'auto_complete'>(k: K, e: DateExpr | null | undefined) => {
      const v = s[k];
      if (v === undefined || !(Array.isArray(v) ? v.some(mentionsOutside) : mentionsOutside(v))) return;
      const iso = dateOut(e);
      if (iso) out[k] = iso;
      else delete out[k];
    };
    fix('not_before', t?.notBefore);
    fix('due', t?.due);
    fix('deadline', t?.hard);
    fix('auto_complete', t?.auto);
    if (s.date !== undefined) {
      const d = s.date;
      if (typeof d === 'string' ? mentionsOutside(d) : mentionsOutside(d.from) || mentionsOutside(d.to)) {
        const from = dateOut(t?.date);
        const to = dateOut(t?.dateEnd);
        if (!from) delete out.date;
        else out.date = typeof d === 'string' || !to ? from : { from, to };
      }
    }
    if (s.expected !== undefined) {
      const x = s.expected;
      if (typeof x === 'string' ? mentionsOutside(x) : mentionsOutside(x.from) || mentionsOutside(x.to)) {
        const from = dateOut(t?.expectFrom);
        const to = dateOut(t?.expectTo);
        if (!from && !to) delete out.expected;
        else out.expected = { ...(from ? { from } : {}), ...(to ? { to } : {}) };
      }
    }
    if (s.input && typeof s.input === 'object') {
      const inp = { ...s.input };
      if (mentionsOutside(inp.min)) {
        const v = dateOut(node?.input?.min);
        if (v) inp.min = v;
        else delete inp.min;
      }
      if (mentionsOutside(inp.max)) {
        const v = dateOut(node?.input?.max);
        if (v) inp.max = v;
        else delete inp.max;
      }
      out.input = inp;
    }
    if (s.options) {
      const opts = node ? (plan.decisions[node.id] ?? []) : [];
      out.options = s.options.map((o) => {
        if (typeof o === 'string' || !mentionsOutside(o.expires)) return o;
        const v = dateOut(opts.find((x) => x.label === o.name)?.hard);
        const copy = { ...o };
        if (v) copy.expires = v;
        else delete copy.expires;
        return copy;
      });
    }
    return out;
  };

  /* The groups that hold shared steps, and their parents (no other group of the plan) */
  const groupsSent = new Set<string>();
  {
    const byId = new Map((doc.groups ?? []).map((g) => [g.id, g]));
    for (const l of shownLines)
      for (const st of l.steps) {
        let g = st.group !== undefined ? byId.get(st.group) : undefined;
        while (g && !groupsSent.has(g.id)) {
          groupsSent.add(g.id);
          g = g.parent !== undefined ? byId.get(g.parent) : undefined;
        }
      }
  }
  const groups = (doc.groups ?? []).filter((g) => groupsSent.has(g.id));

  const lines: LineDoc[] = shownLines.map((l) => {
    const out: LineDoc = { ...l, steps: l.steps.map((s) => stepOut(s, plan.nodes[s.id])) };
    delete out.tabs;
    if (out.goal !== undefined && !inside.has(out.goal)) delete out.goal;
    return out;
  });
  if (hidden.length)
    lines.push({
      uid: deriveUid(input.seed, hiddenKey),
      id: hiddenKey,
      name: SHARE_HIDDEN_TITLE,
      steps: hidden.map((h) => ({ uid: h.uid, id: h.key, title: SHARE_HIDDEN_TITLE, ...(h.failed ? { deadline: isoOf({ date: new Date(ev.now.getTime() - 86_400_000), dateOnly: true }) } : {}) })),
    });

  const timeline: TimelineDoc[] = (doc.timeline ?? [])
    .filter((e) => !!e.step && inside.has(e.step))
    .map((e) => {
      if (!mentionsOutside(e.date) && !mentionsOutside(e.end)) return e;
      const def = plan.timeline.find((x) => x.label === e.text && x.node === e.step);
      const date = dateOut(def?.date);
      if (!date) return null;
      const end = dateOut(def?.until);
      return { ...e, date, ...(end ? { end } : {}) } satisfies TimelineDoc;
    })
    .filter((e): e is TimelineDoc => !!e);

  const info = { ...doc.plan };
  if (info.goal && !inside.has(info.goal)) delete info.goal;
  if (info.start && mentionsOutside(info.start)) delete info.start;

  const out: PlanDocument = { format: doc.format, plan: info, ...(groups.length ? { groups } : {}), lines, ...(timeline.length ? { timeline } : {}) };

  const recs: Record<string, NodeRecord> = {};
  for (const id of inside) {
    const n = plan.nodes[id];
    const r = n ? records[n.uid] : undefined;
    if (n && r) recs[n.uid] = { ...r };
  }
  for (const h of hidden) recs[h.uid] = { ...emptyRecord(), checked: h.done, doneAt: h.doneAt, failedAck: h.failedAck };
  return { document: out, records: recs, hiddenLine: hidden.length ? hiddenKey : null };
}
