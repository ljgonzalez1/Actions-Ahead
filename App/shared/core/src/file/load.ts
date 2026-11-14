import { FORMAT_VERSION, PLAN_LIMITS, YAML_PARTS } from '@plan/config';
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
import { invalidYamlNul, locate, MAX_ALIAS_COUNT, originalPath, parseYaml, type ParsedYaml } from './yaml.ts';
import { mergeLines } from './merge.ts';
import { checkPartEnvelope, combineParts, countDeclarations, orderParts, type PartEnvelope, type PartFile } from './parts.ts';
import { hierarchyIssues } from '../hierarchy.ts';
import { FILE_STEP_DECLARATIONS_MAX } from './limitGuards.ts';

/**
 * Reads a plan (YAML text or canonical document) → canonical document + definition + compiled
 * plan + problems. The result never depends on the order of lines or steps.
 *
 * `ok` is true when there are no errors: uploads and edits are rejected otherwise, with every
 * problem (and its line and column, for YAML text).
 */

export interface LoadOptions {
  fileName?: string;
  now?: Date;
  /** The plan being replaced: lost or altered uids are recovered from it by key */
  previous?: PlanDefinition | null;
  /** Current progress by step uid: the declared progress of a file is checked against it */
  states?: Readonly<Record<string, NodeRecord>>;
  /** Steps a plan may have, «repeat» instances included (the server's PLAN_STEPS_MAX; default PLAN_LIMITS.steps) */
  maxSteps?: number;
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
  mode: 'full' | 'lines';
  removeLines: string[];
  privateBackup?: unknown;
  /** Fixes applied to the document (to tell the user what changed) */
  fixes: DocFix[];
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
  envelope?: PartEnvelope;
}

/** YAML text → normalized document (keys and value shapes), without whole-plan validation */
export function readPlanText(input: string, part?: { name: string; count: number }): ReadResult {
  const ctx = makeCtx();
  const hash = hashText(input);
  // Never let the text normalizer erase a literal NUL before YAML validation.
  const nul = invalidYamlNul(input);
  if (nul) {
    ctx.issue('fatal', 'yaml-syntax', { kind: 'reserved-char', detail: 'NUL (U+0000) is not permitted in YAML' }, undefined, nul);
    return { doc: null, issues: ctx.issues, empty: false, hash, origin: null, parsed: null, ctx };
  }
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
  if (parsed.documents > 1) ctx.issue('fatal', 'yaml-syntax', { kind: 'other', detail: 'Each file must contain exactly one YAML document' }, undefined, { line: 1, col: 1 });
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
  const envelope = part ? checkPartEnvelope(js, part.name, part.count, parsed.documents, ctx) : undefined;
  if (!part && (js.part !== undefined || js.end_part !== undefined)) {
    ctx.issue('error', 'value-not-allowed', { field: 'part', value: 'part / end_part', allowed: '<base>.partN.yaml, <base>.partN.yml' }, ['part']);
  }
  const { doc, origin } = normalizeRoot(js, ctx);
  return { doc, issues: ctx.issues, empty, hash, origin, parsed, ctx, ...(envelope ? { envelope } : {}) };
}

function validate(doc: Record<string, unknown>, ctx: Ctx, opts: LoadOptions): Omit<LoadResult, 'issues' | 'empty' | 'hash'> {
  const now = opts.now ?? new Date();
  const mode = doc['mode'] === 'lines' ? 'lines' : 'full';
  const removeLines = Array.isArray(doc['remove_lines']) ? doc['remove_lines'].map(String) : [];
  const built = buildDefinition(doc, ctx, now, opts.maxSteps ?? PLAN_LIMITS.steps);
  const definition = built.definition;
  const fixes = reconcileIds(definition, built.fixes, opts.previous ?? null, ctx);
  repairDefinition(definition, ctx);
  if (definition.lanes.length > PLAN_LIMITS.lines) ctx.issue('error', 'limit-exceeded', { what: 'lines', count: definition.lanes.length, max: PLAN_LIMITS.lines });
  let plan: CompiledPlan | null = null;
  // Over the limit of steps, the plan is not compiled (its steps were not all built)
  if (ctx.issues.some((i) => i.code === 'limit-exceeded' && i.params['what'] === 'steps')) {
    const document = structuredClone(doc) as unknown as PlanDocument;
    return { ok: false, document, definition, plan: null, mode, removeLines, fixes };
  }
  const compiled = compileDefinition(definition);
  ctx.issues.push(...compiled.issues);
  if (compiled.plan && !hasFatal(ctx.issues)) {
    plan = compiled.plan;
    ctx.issues.push(...checkConsistency(plan, now));
    ctx.issues.push(...checkDeclaredProgress(plan, opts.states, now));
  }
  const document = structuredClone(doc) as unknown as PlanDocument;
  delete (document as unknown as Record<string, unknown>)['private_backup'];
  delete document.mode;
  delete document.remove_lines;
  applyFixes(document, fixes);
  ctx.issues.push(...hierarchyIssues(document));
  canonicalChecklists(document, definition);
  if (!Array.isArray(document.lines)) document.lines = [];
  for (const l of document.lines) if (!Array.isArray(l.steps)) l.steps = [];
  return { ok: false, document, definition, plan, mode, removeLines, fixes, ...(doc['private_backup'] !== undefined ? { privateBackup: doc['private_backup'] } : {}) };
}

/** Problems that usually mean the file was written in another language (or with synonyms) */
const LANGUAGE_CODES = new Set(['key-not-canonical', 'value-not-canonical', 'expr-not-canonical', 'key-unknown', 'value-not-allowed']);

function finish(ctx: Ctx, base: Omit<LoadResult, 'issues' | 'empty' | 'hash'>, empty: boolean, hash: string): LoadResult {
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

/** Puts line and column on the problems that point into the YAML text (from index `from` on) */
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

const FAILED: Omit<LoadResult, 'issues' | 'empty' | 'hash'> = { ok: false, document: null, definition: null, plan: null, mode: 'full', removeLines: [], fixes: [] };

/** YAML text (upload) → validated plan, with line and column for every problem */
export function loadPlanText(input: string, opts: LoadOptions = {}): LoadResult {
  const r = readPlanText(input);
  if (!r.doc) return finish(r.ctx, { ...FAILED }, r.empty, r.hash);
  const base = validate(r.doc, r.ctx, opts);
  locateIssues(r, r.ctx.issues, (p) => p);
  return finish(r.ctx, base, r.empty, r.hash);
}

export interface UploadResult extends LoadResult {
  /** With «mode: lines»: what the file did to the current plan */
  merge: { replaced: string[]; added: string[]; removed: string[] } | null;
  /** The mode the file declares (also when there is no plan to merge it into) */
  declaredMode: 'full' | 'lines';
}

const declared = (doc: Record<string, unknown> | null): 'full' | 'lines' => (doc?.['mode'] === 'lines' ? 'lines' : 'full');

/**
 * Upload of a YAML file over the current plan. «mode: full» (default) describes the whole plan;
 * «mode: lines» updates only the supplied content (see merge.ts). Problems point at the line
 * and column of the file; problems in the untouched part of the plan are marked `existing`.
 */
export function loadPlanUpload(input: string, current: PlanDocument | null, opts: LoadOptions = {}): UploadResult {
  const r = readPlanText(input);
  checkFileDeclarations(r);
  if (!r.doc) return { ...finish(r.ctx, { ...FAILED }, r.empty, r.hash), merge: null, declaredMode: 'full' };
  if (r.doc['mode'] !== 'lines' || !current) {
    const base = validate(r.doc, r.ctx, opts);
    locateIssues(r, r.ctx.issues, (p) => p);
    return { ...finish(r.ctx, base, r.empty, r.hash), mode: 'full', merge: null, declaredMode: declared(r.doc) };
  }
  if (r.doc['private_backup'] !== undefined) r.ctx.issue('error', 'part-conflict', { what: 'private_backup', file: '', other: '' }, ['private_backup']);
  const readIssues = r.ctx.issues.length;
  locateIssues(r, r.ctx.issues, (p) => p);
  const merged = mergeLines(current, r.doc, r.ctx);
  const base = validate(merged.doc, r.ctx, opts);
  locateIssues(r, r.ctx.issues.slice(readIssues), merged.source);
  return { ...finish(r.ctx, base, r.empty, r.hash), mode: 'lines', removeLines: Array.isArray(r.doc['remove_lines']) ? r.doc['remove_lines'].map(String) : [], merge: { replaced: merged.replaced, added: merged.added, removed: merged.removed }, declaredMode: 'lines' };
}

/**
 * Upload of a plan in one file or in several (APP_YAML_COMBINAR, APP_YAML_VALIDAR). The files come
 * in the order of their parts (orderParts). Each part is read and checked on its own (its syntax
 * and its keys, located in it); then the parts are combined (what they share must agree) and the
 * result is validated as one plan, with the references between parts. Every problem names its
 * file, with the line and column inside it. One file works exactly as loadPlanUpload.
 */
function checkFileDeclarations(r: ReadResult): void {
  if (!r.doc) return;
  if (r.doc['format'] !== FORMAT_VERSION) {
    const issue = r.ctx.issue('error', 'format-unsupported', { found: String(r.doc['format'] ?? ''), version: FORMAT_VERSION }, ['format']);
    locateIssues(r, [issue], (path) => path);
    r.doc = null;
    return;
  }
  if (!Array.isArray(r.doc.lines)) return;
  const count = r.doc.lines.reduce((total: number, line: unknown) => total + (isPlainObject(line) && Array.isArray(line.steps) ? line.steps.length : 0), 0);
  if (count > FILE_STEP_DECLARATIONS_MAX) {
    const issue = r.ctx.issue('error', 'limit-exceeded', { what: 'steps per YAML file', count, max: FILE_STEP_DECLARATIONS_MAX }, ['lines']);
    locateIssues(r, [issue], (path) => path);
    r.doc = null;
  }
}

export function loadPlanParts(parts: readonly PartFile[], current: PlanDocument | null, opts: LoadOptions = {}): UploadResult & { files: string[] } {
  const names = parts.map((p) => p.name);
  if (parts.length === 1) {
    const result = loadPlanUpload((parts[0] as PartFile).text, current, opts);
    return { ...result, files: names };
  }
  const reads = parts.map((p) => readPlanText(p.text));
  // Detect incompatible multipart headers before rejecting individual unsupported formats.
  // Otherwise the per-file validation discards a document and hides the cross-part conflict.
  const firstFormatIndex = reads.findIndex((r) => r.doc?.['format'] !== undefined);
  if (firstFormatIndex >= 0) {
    const expected = reads[firstFormatIndex]?.doc?.['format'];
    reads.forEach((r, k) => {
      const actual = r.doc?.['format'];
      if (actual === undefined || actual === expected) return;
      const issue = r.ctx.issue('error', 'part-conflict', {
        what: 'format', file: names[k] ?? '', other: names[firstFormatIndex] ?? '',
        value: String(actual), expected: String(expected),
      }, ['format']);
      locateIssues(r, [issue], (path) => path);
    });
  }
  reads.forEach((read) => {
    checkFileDeclarations(read);
    if (read.doc?.['private_backup'] !== undefined) {
      read.ctx.issue('error', 'part-conflict', { what: 'private_backup', file: '', other: '' }, ['private_backup']);
      read.doc = null;
    }
  });
  const hash = hashText(parts.map((p) => `${p.name}\n${p.text}`).join('\u0000'));
  const ctx = makeCtx();
  const order = (i: Issue): number => (i.file === undefined ? -1 : names.indexOf(i.file));
  const done = (base: Omit<LoadResult, 'issues' | 'empty' | 'hash'>, empty: boolean, extra: Pick<UploadResult, 'merge' | 'declaredMode'>) => {
    const r = finish(ctx, base, empty, hash);
    r.issues.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || order(a) - order(b) || (a.line ?? Number.POSITIVE_INFINITY) - (b.line ?? Number.POSITIVE_INFINITY) || (a.col ?? 0) - (b.col ?? 0));
    return { ...r, ...extra, files: names };
  };
  // Each file on its own: syntax and keys, located in it
  reads.forEach((r, k) => {
    locateIssues(r, r.ctx.issues, (p) => p);
    r.ctx.finish();
    for (const i of r.ctx.issues) {
      i.file = names[k];
      ctx.issues.push(i);
    }
  });
  if (reads.some((r) => !r.doc || !r.envelope) || blockingIssues(ctx.issues).length) {
    return done({ ...FAILED }, reads.every((r) => r.empty), { merge: null, declaredMode: 'full' });
  }
  const before = ctx.issues.length;
  const combined = combineParts(
    reads.map((r) => r.doc as Record<string, unknown>),
    names,
    ctx,
  );
  /** Problems of the combined plan → their file, line and column */
  const place = (translate: (path: SourcePath) => SourcePath | null) => {
    for (const issue of ctx.issues.slice(before)) {
      if (issue.line !== undefined) continue;
      const own = combined.partOf.get(issue);
      if (!issue.path) {
        if (own !== undefined) issue.file = names[own];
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
      issue.file = names[part];
      locateOne(reads[part] as ReadResult, issue, path, ctx.offsets);
    }
  };
  if (combined.doc['mode'] !== 'lines' || !current) {
    const base = validate(combined.doc, ctx, opts);
    place((p) => p);
    return done({ ...base, mode: 'full' }, false, { merge: null, declaredMode: declared(combined.doc) });
  }
  const merged = mergeLines(current, combined.doc, ctx);
  const base = validate(merged.doc, ctx, opts);
  const upload = combined.doc;
  place((p) => {
    const [head, index, ...rest] = p;
    if (head === 'lines' && typeof index === 'number') {
      const ui = merged.fromUpload.get(index);
      return ui === undefined ? null : ['lines', ui, ...rest];
    }
    if (head === 'plan' && upload['plan'] !== undefined) return p;
    if (head === 'timeline' && upload['timeline'] !== undefined) return p;
    if (head === 'remove_lines' || head === 'format' || head === 'mode') return p;
    return null;
  });
  return done({ ...base, mode: 'lines', removeLines: Array.isArray(upload['remove_lines']) ? upload['remove_lines'].map(String) : [] }, false, { merge: { replaced: merged.replaced, added: merged.added, removed: merged.removed }, declaredMode: 'lines' });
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
