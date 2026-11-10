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
import { locate, MAX_ALIAS_COUNT, originalPath, parseYaml, type ParsedYaml } from './yaml.ts';
import { mergeLines } from './merge.ts';
import { combineParts, type PartFile } from './parts.ts';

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
    ctx.issues.push(...checkDeclaredProgress(plan, opts.states ?? {}, now));
  }
  const document = structuredClone(doc) as unknown as PlanDocument;
  delete (document as unknown as Record<string, unknown>)['private_backup'];
  delete document.mode;
  delete document.remove_lines;
