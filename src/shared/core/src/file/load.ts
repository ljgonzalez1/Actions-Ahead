import { PLAN_LIMITS } from '@plan/config';
import { checkConsistency } from '../engine/consistency.ts';
import { checkDeclaredProgress } from '../engine/progress.ts';
import { compileDefinition } from '../engine/compile.ts';
import { blockingIssues, hasFatal, SEVERITY_ORDER, sortIssues, type Issue } from '../issues.ts';
import type { CompiledPlan, NodeRecord, PlanDefinition, SourcePath } from '../model.ts';
import { hashText } from '../uid.ts';
import { buildDefinition, type DocFix } from './build.ts';
import { makeCtx, type Ctx } from './ctx.ts';
import { applyFixes, canonicalChecklists } from './docTools.ts';
import type { PlanDocument } from './document.ts';
import { isPlainObject, normalizeRoot, type Origin } from './normalize.ts';
import { reconcileIds } from './reconcile.ts';
import { repairDefinition } from './repair.ts';
import { cleanText, isBlankYaml } from './text.ts';
import { locate, MAX_ALIAS_COUNT, originalPath, parseYaml, type ParsedYaml } from './yaml.ts';
import { FILE_LIMITS } from '@plan/config';
import { measureUtf8Bytes } from './bytes.ts';
import type { DeleteDoc } from './document.ts';
import { countDeclaredNodes } from './limits.ts';
import { normalizeYamlFileName } from './names.ts';
import { checkPartEnvelopes, combineParts, stripPartEnvelope, type DeliveryInfo, type PartFile } from './parts.ts';
import { readPrivateSections, type PrivateSections } from './private.ts';
import type { UploadMode } from './spec.ts';
import { mergeUpdate, type UpdateReport } from './update.ts';

/**
 * Reads a plan (YAML text or canonical document) → canonical document + definition + compiled
 * plan + problems. The result never depends on the order of lines or steps.
 *
 * `ok` is true when there are no errors: uploads and edits are rejected otherwise, with every
 * problem (and its line and column, for YAML text).
 *
 * v0.8.1 delivery pipeline (the same for one file and for a set of parts, browser and API):
 *   1. YAML bytes of the whole delivery ≤ FILE_LIMITS.yamlBytes (AP2_LIMITE_YAML), measured before
 *      anything is parsed (the API also measures the raw bytes before decoding them);
 *   2. every file read on its own (syntax, keys), names normalized (AP2_YAML_TXT);
 *   3. header and footer of every part (AP2_YAML_PARTES_FORMATO / _IMPORTAR), ordered by index;
 *   4. declared nodes per file ≤ FILE_LIMITS.nodesPerFile (AP2_LIMITE_NODOS);
 *   5. the parts joined by uid; «mode: update» merged into the current plan without deleting
 *      anything absent, with the explicit «delete» entries (AP2_ACTUALIZAR_SIN_BORRAR);
 *   6. the whole plan validated: effective nodes ≤ the plan limit, references, cycles, dates…;
 *   7. the optional private sections read apart from the plan data.
 */

export interface LoadOptions {
  fileName?: string;
  now?: Date;
  /** The plan being replaced: lost or altered uids are recovered from it by key */
  previous?: PlanDefinition | null;
  /** Current progress by step uid: the declared progress of a file is checked against it */
  states?: Readonly<Record<string, NodeRecord>>;
  /** Nodes a plan may have, «repeat» instances included (the server's PLAN_STEPS_MAX; default FILE_LIMITS.planNodes) */
  maxSteps?: number;
  /** Declared nodes per file or part (default FILE_LIMITS.nodesPerFile) */
  maxNodesPerFile?: number;
  /** YAML bytes of a delivery (default FILE_LIMITS.yamlBytes) */
  maxBytes?: number;
}

export interface LoadResult {
  ok: boolean;
  /** Canonical document with the fixes applied (uids, keys, start), or null when unreadable */
  document: PlanDocument | null;
  definition: PlanDefinition | null;
  plan: CompiledPlan | null;
  issues: Issue[];
  /** The text had no content (empty, only spaces or only comments) */
  empty: boolean;
  /** Hash of the input (text or JSON) */
  hash: string;
  /** Upload mode written in the file */
  mode: UploadMode;
  /** Explicit deletions of an update (by uid) */
  deletions: DeleteDoc[];
  /** Fixes applied to the document (to tell the user what changed) */
  fixes: DocFix[];
  /** v0.8.1: the owner-only private sections of a full export (sanitized), null when the file has none */
  privateSections: PrivateSections | null;
}

export interface ReadResult {
  /** Normalized document (not validated yet), or null */
  doc: Record<string, unknown> | null;
  issues: Issue[];
  empty: boolean;
  hash: string;
  origin: Origin | null;
  parsed: ParsedYaml | null;
  ctx: Ctx;
}

/** YAML text → normalized document (keys and value shapes), without whole-plan validation */
export function readPlanText(input: string): ReadResult {
  const ctx = makeCtx();
  const hash = hashText(input);
  const cleaned = cleanText(input);
  const text = cleaned.text;
  const empty = isBlankYaml(text);
  for (const n of cleaned.notes) ctx.issue('info', 'text-cleaned', { what: n.kind, count: n.count }, undefined, { line: n.line, col: 1 });
  if (empty) {
    ctx.issue('fatal', 'file-empty', {});
    return { doc: null, issues: ctx.issues, empty, hash, origin: null, parsed: null, ctx };
  }
  const parsed = parseYaml(text);
  for (const p of parsed.problems) ctx.issue('fatal', 'yaml-syntax', { kind: p.kind, detail: p.detail }, undefined, { line: p.line, col: p.col });
  if (parsed.documents > 1) ctx.issue('warning', 'documents-merged', { count: parsed.documents }, undefined, { line: 1, col: 1 });
  let js: unknown = null;
  if (!hasFatal(ctx.issues) && parsed.doc) {
    try {
      js = parsed.doc.toJS({ maxAliasCount: MAX_ALIAS_COUNT });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const alias = /alias[^:]*:?\s*\*?(\S+)?/i.exec(msg);
      ctx.issue('fatal', 'yaml-alias', { name: alias?.[1] ?? '' });
    }
  }
  if (hasFatal(ctx.issues)) return { doc: null, issues: ctx.issues, empty, hash, origin: null, parsed, ctx };
  if (!isPlainObject(js)) {
    ctx.issue('fatal', 'file-not-mapping', {});
    return { doc: null, issues: ctx.issues, empty, hash, origin: null, parsed, ctx };
  }
  const { doc, origin } = normalizeRoot(js, ctx);
  return { doc, issues: ctx.issues, empty, hash, origin, parsed, ctx };
}

type Base = Omit<LoadResult, 'issues' | 'empty' | 'hash'>;

function validate(doc: Record<string, unknown>, ctx: Ctx, opts: LoadOptions): Base {
  const now = opts.now ?? new Date();
  const mode: UploadMode = doc['mode'] === 'update' ? 'update' : 'full';
  const deletions = (Array.isArray(doc['delete']) ? doc['delete'] : []).filter(isPlainObject) as unknown as DeleteDoc[];
  // Private sections (owner-only): read apart, never part of the plan data
  let privateSections: PrivateSections | null = null;
  if (doc['private'] !== undefined) {
    const read = readPrivateSections(doc['private']);
    privateSections = read.sections;
    for (const pr of read.problems) ctx.issue('warning', 'private-invalid', { section: String(pr.path[1] ?? pr.params['section'] ?? ''), reason: pr.code, value: String(pr.params['value'] ?? pr.params['field'] ?? '') }, pr.path);
  }
  const built = buildDefinition(doc, ctx, now, opts.maxSteps ?? FILE_LIMITS.planNodes);
  const definition = built.definition;
  const fixes = reconcileIds(definition, built.fixes, opts.previous ?? null, ctx);
  repairDefinition(definition, ctx);
  if (definition.lanes.length > PLAN_LIMITS.lines) ctx.issue('error', 'limit-exceeded', { what: 'lines', count: definition.lanes.length, max: PLAN_LIMITS.lines });
  const finishDocument = (): PlanDocument => {
    const document = structuredClone(doc) as unknown as PlanDocument;
    delete document.mode;
    delete document.delete;
    delete document.part;
    delete document.end;
    delete document.private;
    return document;
  };
  // Over the limit of nodes, the plan is not compiled (its steps were not all built)
  if (ctx.issues.some((i) => i.code === 'plan-nodes-exceeded')) return { ok: false, document: finishDocument(), definition, plan: null, mode, deletions, fixes, privateSections };
  let plan: CompiledPlan | null = null;
  const compiled = compileDefinition(definition);
  ctx.issues.push(...compiled.issues);
  if (compiled.plan && !hasFatal(ctx.issues)) {
    plan = compiled.plan;
    ctx.issues.push(...checkConsistency(plan, now));
    ctx.issues.push(...checkDeclaredProgress(plan, opts.states ?? {}, now));
  }
  const document = finishDocument();
  applyFixes(document, fixes);
  canonicalChecklists(document, definition);
  if (!Array.isArray(document.lines)) document.lines = [];
  for (const l of document.lines) if (!Array.isArray(l.steps)) l.steps = [];
  return { ok: false, document, definition, plan, mode, deletions, fixes, privateSections };
}

/** Problems that usually mean the file was written in another language (or with synonyms) */
const LANGUAGE_CODES = new Set(['key-not-canonical', 'value-not-canonical', 'expr-not-canonical', 'key-unknown', 'value-not-allowed']);

function finish(ctx: Ctx, base: Base, empty: boolean, hash: string): LoadResult {
  // A probable cause, explained once: keys and fixed values are English, texts may be in any language
  const count = ctx.issues.filter((i) => LANGUAGE_CODES.has(i.code)).length;
  if (count) ctx.issue('info', 'format-english', { count });
  ctx.finish();
  const issues = sortIssues(ctx.issues);
  const ok = !blockingIssues(issues).length && !!base.plan;
  return { ...base, ok, issues, empty, hash };
}

/** Line and column of one problem, at `path` of the (normalized) document `r` was read into */
function locateOne(r: ReadResult, issue: Issue, path: SourcePath, offsets: WeakMap<Issue, number>): void {
  if (!r.parsed?.doc || !r.origin || !r.doc) return;
  const orig = originalPath(r.doc, r.origin, path);
  const loc = locate(r.parsed.doc, orig.length ? orig : path, issue.code === 'key-unknown');
  if (!loc) return;
  const offset = offsets.get(issue);
  const start = offset !== undefined && loc.inline ? loc.start + loc.quote + offset : loc.start;
  const p = r.parsed.lc.linePos(start);
  const q = r.parsed.lc.linePos(loc.end);
  issue.line = p.line;
  issue.col = p.col;
  issue.endLine = q.line;
  issue.endCol = q.col;
}

/** Puts line and column on the problems that point into the YAML text */
function locateIssues(r: ReadResult, issues: readonly Issue[], translate: (path: SourcePath) => SourcePath | null): void {
  if (!r.parsed?.doc || !r.origin || !r.doc) return;
  for (const issue of issues) {
    if (issue.line !== undefined || !issue.path) continue;
    const path = translate(issue.path);
    if (!path) {
      issue.existing = true;
      continue;
    }
    locateOne(r, issue, path, r.ctx.offsets);
  }
}

const FAILED: Base = { ok: false, document: null, definition: null, plan: null, mode: 'full', deletions: [], fixes: [], privateSections: null };

export interface UploadResult extends LoadResult {
  /** With «mode: update»: what the file did to the current plan (by names of lines) */
  merge: { replaced: string[]; added: string[]; removed: string[] } | null;
  /** v0.8.1: what an update creates, changes, moves and deletes (with the consequences of every deletion) */
  update: UpdateReport | null;
  /** The mode the file declares (also when there is no plan to merge it into) */
  declaredMode: UploadMode;
}

export interface DeliveryResult extends UploadResult {
  /** Names of the files (normalized: x.yaml.txt → x.yaml), in the order of their parts */
  files: string[];
  /** Identity of a delivery in parts (null for a single file without header) */
  delivery: DeliveryInfo | null;
  /** YAML bytes of the whole delivery */
  bytes: number;
}

const declared = (doc: Record<string, unknown> | null): UploadMode => (doc?.['mode'] === 'update' ? 'update' : 'full');

/**
 * Upload of a plan in one file or in several (AP2_YAML_PARTES_IMPORTAR): the v0.8.1 pipeline described
 * at the top. Every problem of a delivery in parts names its file, with the line and column inside
 * it; problems in the untouched part of the plan (an update) are marked `existing`. One file without
 * a part header works as one plan, its problems without a file name. The current plan is never
 * changed here: the caller applies the result only after the preview was confirmed.
 */
export function loadDelivery(parts: readonly PartFile[], current: PlanDocument | null, opts: LoadOptions = {}): DeliveryResult {
  const names = parts.map((p) => {
    const n = normalizeYamlFileName(p.name);
    return n.ok ? n.name : p.name;
  });
  const single = parts.length === 1;
  const hash = single ? hashText((parts[0] as PartFile).text) : hashText(parts.map((p) => `${p.name}\n${p.text}`).join('\u0000'));
  const ctx = makeCtx();
  const bytes = parts.reduce((n, p) => n + measureUtf8Bytes(p.text), 0);
  const order = (i: Issue): number => (i.file === undefined ? -1 : names.indexOf(i.file));
  let delivery: DeliveryInfo | null = null;
  let files = names;
  const done = (base: Base, empty: boolean, extra: Pick<UploadResult, 'merge' | 'declaredMode' | 'update'>): DeliveryResult => {
    if (single) for (const i of ctx.issues) delete i.file;
    const r = finish(ctx, base, empty, hash);
    r.issues.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || order(a) - order(b) || (a.line ?? Number.POSITIVE_INFINITY) - (b.line ?? Number.POSITIVE_INFINITY) || (a.col ?? 0) - (b.col ?? 0));
    return { ...r, ...extra, files, delivery, bytes };
  };
  const none = { merge: null, update: null, declaredMode: 'full' as UploadMode };

  // 1. Bytes of the delivery, before parsing anything (AP2_LIMITE_YAML)
  const maxBytes = opts.maxBytes ?? FILE_LIMITS.yamlBytes;
  if (bytes > maxBytes) {
    const largest = parts.reduce((best, p, k) => (measureUtf8Bytes(p.text) > measureUtf8Bytes((parts[best] as PartFile).text) ? k : best), 0);
    ctx.issue('fatal', 'yaml-bytes-exceeded', { bytes, max: maxBytes, file: names[largest] ?? '' });
    return done({ ...FAILED }, false, none);
  }

  // 2. Every file on its own: syntax and keys, located in it
  const reads = parts.map((p) => readPlanText(p.text));
  reads.forEach((r, k) => {
    locateIssues(r, r.ctx.issues, (p) => p);
    r.ctx.finish();
    for (const i of r.ctx.issues) {
      i.file = names[k];
      ctx.issues.push(i);
    }
  });
  if (reads.some((r) => !r.doc)) return done({ ...FAILED }, reads.every((r) => r.empty), none);
  const docs = reads.map((r) => r.doc as Record<string, unknown>);

  /** Problems found on one file (path inside it) → its line and column */
  const placeIn = (from: number, partOf: WeakMap<Issue, number>, readsInOrder: readonly ReadResult[], namesInOrder: readonly string[]) => {
    for (const issue of ctx.issues.slice(from)) {
      const k = partOf.get(issue);
      if (k === undefined) continue;
      issue.file = namesInOrder[k];
      if (issue.path && issue.line === undefined) locateOne(readsInOrder[k] as ReadResult, issue, issue.path, ctx.offsets);
    }
  };

  // 3. Header and footer of every part; the parts in the order of their index
  const envFrom = ctx.issues.length;
  const envPartOf = new WeakMap<Issue, number>();
  const env = checkPartEnvelopes(docs, names, ctx, envPartOf);
  placeIn(envFrom, envPartOf, reads, names);
  delivery = env.delivery;
  if (!env.ok) return done({ ...FAILED }, false, none);
  const ordered = env.order.map((k) => reads[k] as ReadResult);
  const orderedNames = env.order.map((k) => names[k] as string);
  files = orderedNames;

  // 4. Declared nodes per file (AP2_LIMITE_NODOS)
  const maxPerFile = opts.maxNodesPerFile ?? FILE_LIMITS.nodesPerFile;
  const limFrom = ctx.issues.length;
  const limPartOf = new WeakMap<Issue, number>();
  ordered.forEach((r, k) => {
    const c = countDeclaredNodes(r.doc as Record<string, unknown>);
    if (c.nodes > maxPerFile) limPartOf.set(ctx.issue('error', 'file-nodes-exceeded', { file: orderedNames[k] ?? '', count: c.nodes, max: maxPerFile }), k);
  });
  placeIn(limFrom, limPartOf, ordered, orderedNames);
  if (ctx.issues.length > limFrom) return done({ ...FAILED }, false, none);

  // 5. Joined by uid (a single file is its own combination)
  const before = ctx.issues.length;
  const combined = combineParts(
    ordered.map((r) => stripPartEnvelope(r.doc as Record<string, unknown>)),
    orderedNames,
    ctx,
  );
  /** Problems of the combined plan → their file, line and column */
  const place = (translate: (path: SourcePath) => SourcePath | null) => {
    for (const issue of ctx.issues.slice(before)) {
      if (issue.line !== undefined) continue;
      const own = combined.partOf.get(issue);
      if (!issue.path) {
        if (own !== undefined) issue.file = orderedNames[own];
        continue;
      }
      let part = own;
      let path: SourcePath = issue.path;
      if (part === undefined) {
        const t = translate(issue.path);
        if (!t) {
          issue.existing = true;
          continue;
        }
        const src = combined.source(t);
        if (!src) continue;
        part = src.part;
        path = src.path;
      }
      issue.file = orderedNames[part];
      locateOne(ordered[part] as ReadResult, issue, path, ctx.offsets);
    }
  };
  if (combined.doc['mode'] !== 'update' || !current) {
    if (combined.doc['delete'] !== undefined) ctx.issue('error', 'delete-mode', {}, ['delete']);
    const base = validate(combined.doc, ctx, opts);
    place((p) => p);
    return done({ ...base, mode: 'full' }, false, { merge: null, update: null, declaredMode: declared(combined.doc) });
  }
  const merged = mergeUpdate(current, combined.doc, ctx);
  const base = validate(merged.doc, ctx, opts);
  place(merged.source);
  return done({ ...base, mode: 'update' }, false, { merge: { replaced: merged.replaced, added: merged.added, removed: merged.removed }, update: merged.report, declaredMode: 'update' });
}

/** YAML text (one file) → validated plan, with line and column for every problem */
export function loadPlanText(input: string, opts: LoadOptions = {}): LoadResult {
  return loadDelivery([{ name: opts.fileName ?? 'tasks.yaml', text: input }], null, opts);
}

/**
 * Upload of one YAML file over the current plan. «mode: full» (default) replaces the whole plan;
 * «mode: update» changes only what the file names (see update.ts).
 */
export function loadPlanUpload(input: string, current: PlanDocument | null, opts: LoadOptions = {}): UploadResult {
  return loadDelivery([{ name: opts.fileName ?? 'tasks.yaml', text: input }], current, opts);
}

/** Upload of a plan in one file or in several parts (kept name: the API calls it) */
export function loadPlanParts(parts: readonly PartFile[], current: PlanDocument | null, opts: LoadOptions = {}): DeliveryResult {
  return loadDelivery(parts, current, opts);
}

/** Canonical document (database or edit) → validated plan */
export function loadPlanDocument(input: unknown, opts: LoadOptions = {}): LoadResult {
  const ctx = makeCtx();
  const hash = hashText(JSON.stringify(input ?? null));
  if (!isPlainObject(input)) {
    ctx.issue('fatal', 'file-not-mapping', {});
    return finish(ctx, { ...FAILED }, true, hash);
  }
  const { doc } = normalizeRoot(input, ctx);
  return finish(ctx, validate(doc, ctx, opts), false, hash);
}

/** Paths of problems inside a step (to highlight the fields of the editor) */
export function issuesOfStep(issues: readonly Issue[], stepPath: SourcePath): Issue[] {
  const prefix = JSON.stringify(stepPath).slice(0, -1);
  return issues.filter((i) => i.path && JSON.stringify(i.path).startsWith(prefix));
}
