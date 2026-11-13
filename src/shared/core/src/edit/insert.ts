import { atomsOf, formatReq, parseReqLenient } from '../expr/req.ts';
import { newUid } from '../uid.ts';
import { stepKeys } from '../file/docTools.ts';
import type { PlanDocument, RequirementDoc, StepDoc } from '../file/document.ts';
import type { ReqAtom, ReqExpr } from '../model.ts';
import { suggestStepKey, type EditOp, type NewStep } from './ops.ts';

/**
 * REQ_INSERT_NODE: «Add a node here» on a connection A → B of the diagram. The new node N takes
 * over the part of B's requirement that this connection stands for (A, or A=«option» for a branch
 * of a decision, with its label and style), and B's expression gets N in place of that reference
 * only: every other requirement, operator and branch of B stays as it was.
 *
 *   before:  B.requires = «D=«Yes» and (C or E)»       connection D=«Yes» → B
 *   after:   N.requires = «D=«Yes»»  B.requires = «N and (C or E)»
 *
 * Everything here is pure (no network, no store): the client builds the operations, shows the
 * proposal (before/after), checks them with `planEdit` and sends them as ONE batch, which the server
 * applies all or nothing (a validation failure — a cycle, a missing reference — creates nothing and
 * leaves the connection as it was).
 */

/** The connection to split, as the compiled plan has it (keys, not uids) */
export interface InsertEdge {
  from: string;
  to: string;
  kind: 'flow' | 'strong' | 'soft' | 'link';
  option: string | null;
  /** Return of a loop (`restarts`): not a requirement, nothing can be inserted there */
  back?: boolean;
  /** Drawn from the start to a step without requirements */
  implicit?: boolean;
}

/** Which atoms of an expression a connection stands for */
export interface AtomMatch {
  id: string;
  option: string | null;
  /** The connection is critical (kind «strong»): only critical atoms match, and only plain ones otherwise */
  strong: boolean;
}

export type InsertErrorCode = 'edge-not-insertable' | 'step-missing' | 'reference-missing' | 'title-empty';

export interface InsertProposal {
  ok: true;
  ops: EditOp[];
  /** Uid and key of the new node */
  uid: string;
  key: string;
  /** B's field that changes («requires» or «suggested») and its value before and after */
  field: 'requires' | 'suggested';
  before: RequirementDoc | string[] | undefined;
  after: RequirementDoc | string[] | undefined;
  /** What the new node requires (the part taken from B) */
  transferred: RequirementDoc | string[] | undefined;
  /** References of B replaced (the same connection may be written more than once) */
  replaced: number;
}

export type InsertResult = InsertProposal | { ok: false; code: InsertErrorCode };

/** The atoms of an expression a connection stands for */
export const matchOfEdge = (e: Pick<InsertEdge, 'from' | 'option' | 'kind'>): AtomMatch => ({ id: e.from, option: e.option ?? null, strong: e.kind === 'strong' });

const atomMatches = (a: ReqAtom, m: AtomMatch): boolean => a.id === m.id && (a.option ?? null) === m.option && a.strong === m.strong;

/**
 * Replaces the atoms that match `m` by `replacement` in an expression tree. Atoms under «not» are
 * conditions, not connections: they are never replaced. Returns the new tree and how many were replaced.
 */
export function substituteAtom(e: ReqExpr, m: AtomMatch, replacement: ReqAtom): { expr: ReqExpr; count: number } {
  if (e.op === 'atom') return atomMatches(e.atom, m) ? { expr: { op: 'atom', atom: { ...replacement } }, count: 1 } : { expr: e, count: 0 };
  if (e.op === 'not') return { expr: e, count: 0 };
  let count = 0;
  const items = e.items.map((i) => {
    const r = substituteAtom(i, m, replacement);
    count += r.count;
    return r.expr;
  });
  return { expr: count ? { op: e.op, items } : e, count };
}

/** The atom of a single-atom text («A», «DEC=«Yes»»), or null */
function singleAtom(text: string): ReqAtom | null {
  const r = parseReqLenient(text);
  return r.expr && r.expr.op === 'atom' ? r.expr.atom : null;
}

/**
 * An atom written back in a requirement: text when it is plain, an object when it has a label or is
 * critical. Its condition travels with it: an option, a partial threshold («A>=40%») or the money
 * measure («A.available») — inserting a node on that connection never turns it into «A done».
 */
export function atomDoc(a: ReqAtom): RequirementDoc {
  const step = a.option !== null || a.min || a.measure ? formatReq({ op: 'atom', atom: { ...a, label: null } }) : a.id;
  if (a.label === null && !a.strong) return step;
  return { step, ...(a.label !== null ? { label: a.label } : {}), ...(a.strong ? { style: 'critical' as const } : {}) };
}

/**
 * Replaces, inside a requirement as the document writes it (text, list, {all|any|step}), the
 * references a connection stands for by the key `key`, keeping the rest of its structure and text
 * untouched. `found` receives the first atom replaced (with its label and style): the new node
 * requires it.
 */
export function substituteInReqDoc(doc: RequirementDoc, m: AtomMatch, key: string, found: { atom: ReqAtom | null } = { atom: null }): { doc: RequirementDoc; count: number } {
  if (typeof doc === 'string') {
    const parsed = parseReqLenient(doc);
    if (!parsed.expr) return { doc, count: 0 };
    // A text is never critical and its labels are its options: its atoms come from the parser as they are
    const first = atomsOf(parsed.expr).find((a) => atomMatches(a, m));
    if (!first) return { doc, count: 0 };
    found.atom ??= first;
    const r = substituteAtom(parsed.expr, m, { id: key, option: null, label: null, strong: m.strong });
    return { doc: formatReq(r.expr), count: r.count };
  }
  if (Array.isArray(doc)) {
    let count = 0;
    const out = doc.map((x) => {
      const r = substituteInReqDoc(x, m, key, found);
      count += r.count;
      return r.doc;
    });
    return { doc: count ? out : doc, count };
  }
  let count = 0;
  const next: Exclude<RequirementDoc, string | RequirementDoc[]> = { ...doc };
  if (doc.all !== undefined) {
    const r = substituteInReqDoc(doc.all, m, key, found);
    count += r.count;
    next.all = r.doc;
  }
  if (doc.any !== undefined) {
    const items = doc.any.map((x) => {
      const r = substituteInReqDoc(x, m, key, found);
      count += r.count;
      return r.doc;
    });
    next.any = items;
  }
  if (doc.step !== undefined) {
    const a = singleAtom(String(doc.step));
    const strong = doc.style === 'critical';
    const label = doc.label ?? null;
    if (a) {
      const full: ReqAtom = { ...a, label: label ?? a.label, strong };
      if (atomMatches(full, m)) {
        found.atom ??= full;
        count++;
        // The label belongs to the connection that moves to the new node; the style stays (a critical chain stays critical)
        next.step = key;
        delete next.label;
      }
    } else {
      const r = substituteInReqDoc(String(doc.step), m, key, found);
      count += r.count;
      if (r.count) next.step = String(r.doc);
    }
  }
  return { doc: count ? next : doc, count };
}

export interface InsertInput {
  edge: InsertEdge;
  /** Line (uid) of the new node */
  line: string;
  /** Fields of the new node (its key is chosen here when missing; requirements are set here) */
  step: NewStep;
  /** Uid proposed for the new node (the server keeps it when free) */
  uid?: string;
}

/**
 * The batch that inserts a node on a connection: create N (requiring what B required through that
 * connection) and change B (N in place of that reference). Nothing is applied here.
 */
export function planInsertOnEdge(doc: PlanDocument, input: InsertInput): InsertResult {
  const { edge } = input;
  const title = (input.step.title ?? '').trim();
  if (!title) return { ok: false, code: 'title-empty' };
  if (edge.back || edge.kind === 'link') return { ok: false, code: 'edge-not-insertable' };
  const b = doc.lines.flatMap((l) => l.steps).find((s) => s.id === edge.to);
  if (!b) return { ok: false, code: 'step-missing' };
  const a = edge.implicit ? null : doc.lines.flatMap((l) => l.steps).find((s) => s.id === edge.from);
  if (!edge.implicit && !a) return { ok: false, code: 'step-missing' };
  const taken = stepKeys(doc);
  const key = input.step.id?.trim() || suggestStepKey(doc, title, taken);
  const uid = input.uid ?? newUid();
  const { requires: _ignoredRequires, suggested: _ignoredSuggested, ...fields } = input.step;
  void _ignoredRequires;
  void _ignoredSuggested;

  // From the start to a step without requirements: the new node starts the route and B requires it
  if (edge.implicit) {
    if (b.requires !== undefined && atomsOf(parseDocLoose(b.requires)).length) return { ok: false, code: 'reference-missing' };
    return proposal(b, key, uid, input.line, { ...fields, title, id: key }, 'requires', b.requires, key, undefined, 1);
  }

  // A suggested order (soft): N comes after A, and B after N
  if (edge.kind === 'soft') {
    const list = b.suggested ?? [];
    if (!list.includes(edge.from)) return { ok: false, code: 'reference-missing' };
    const after = list.map((x) => (x === edge.from ? key : x));
    return proposal(b, key, uid, input.line, { ...fields, title, id: key, suggested: [edge.from] }, 'suggested', list, after, [edge.from], list.filter((x) => x === edge.from).length);
  }

  if (b.requires === undefined) return { ok: false, code: 'reference-missing' };
  const found: { atom: ReqAtom | null } = { atom: null };
  const r = substituteInReqDoc(b.requires, matchOfEdge(edge), key, found);
  if (!r.count || !found.atom) return { ok: false, code: 'reference-missing' };
  const transferred = atomDoc(found.atom);
  return proposal(b, key, uid, input.line, { ...fields, title, id: key, requires: transferred }, 'requires', b.requires, r.doc, transferred, r.count);
}

function proposal(
  b: StepDoc,
  key: string,
  uid: string,
  line: string,
  step: NewStep,
  field: 'requires' | 'suggested',
  before: RequirementDoc | string[] | undefined,
  after: RequirementDoc | string[] | undefined,
  transferred: RequirementDoc | string[] | undefined,
  replaced: number,
): InsertProposal {
  const ops: EditOp[] = [
    { op: 'step.create', uid, line, step },
    { op: 'step.update', uid: b.uid, set: field === 'requires' ? { requires: after as RequirementDoc } : { suggested: after as string[] } },
  ];
  return { ok: true, ops, uid, key, field, before, after, transferred, replaced };
}

/** Every atom of a requirement as the document writes it (for checks; unparsable texts have none) */
function parseDocLoose(doc: RequirementDoc): ReqExpr | null {
  if (typeof doc === 'string') return parseReqLenient(doc).expr;
  if (Array.isArray(doc)) {
    const items = doc.map(parseDocLoose).filter((x): x is ReqExpr => !!x);
    return items.length ? { op: 'all', items } : null;
  }
  const items: ReqExpr[] = [];
  if (doc.all !== undefined) {
    const e = parseDocLoose(doc.all);
    if (e) items.push(e);
  }
  const alternatives = (doc.any ?? []).map(parseDocLoose).filter((x): x is ReqExpr => !!x);
  if (alternatives.length) items.push(alternatives.length === 1 ? (alternatives[0] as ReqExpr) : { op: 'any', items: alternatives });
  if (doc.step !== undefined) {
    const e = parseReqLenient(String(doc.step)).expr;
    if (e) items.push(e);
  }
  return items.length > 1 ? { op: 'all', items } : (items[0] ?? null);
}

/** A requirement as plain text, keys replaced by `name` (for the proposal shown before saving); null: none */
export function describeReqDoc(doc: RequirementDoc | undefined, name: (key: string) => string = (k) => k): string | null {
  const e = doc === undefined ? null : parseDocLoose(doc);
  return e ? formatReq(e, name) : null;
}
