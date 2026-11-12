import { DEFAULT_LINE_PRIORITY, DEFAULT_WORKDAYS, EXCLUSIVE_KEY_MAX, EXCLUSIVE_KEY_PATTERN, GROUP_LIMITS, isGoalHue, LINE_CHROMA, LINE_KEY_MAX, LINE_PRIORITIES, outsideGoalHue, PLAN_LIMITS, PRIORITY_LEVELS, RETRY_LIMITS, STEP_KEY_MAX, TAB_ICONS, TAB_LIMITS, type LinePriority, type Priority, type ProgressStatus } from '@plan/config';
import { parseLocal } from '../dates.ts';
import { fold, parseAbsolute, parseDateRange, parseDateString, parseDuration } from '../expr/date.ts';
import { all, any, atom, ExprError, formatReq, hasNot, ID_PATTERN, liftNegations, parseReqLenient, RESERVED_IDS } from '../expr/req.ts';
import type { IssueParams } from '../issues.ts';
import { EMPTY_TIMING, type AttemptRecord, type BlockRule, type ChecklistItem, type DateExpr, type DateOffset, type DeclaredState, type GroupDef, type LaneDef, type LinkRef, type NodeKind, type OptionDef, type PlanDefinition, type ReqExpr, type RetryRule, type SourcePath, type TabDef, type TaskDef, type TimelineDef, type TimelineKind } from '../model.ts';
import { readMoneyEntries, readMoneySpec, type MoneyProblem, type MoneySpec } from '../quantity/money.ts';
import { readQuantityProgress, readQuantitySpec, type QuantityProblem, type QuantitySpec } from '../quantity/quantity.ts';
import { readRecurrence, type RecurrenceProblem } from '../recurrence/spec.ts';
import { findOccurrenceIndex, type RecurrenceRule } from '../recurrence/series.ts';
import { OCCURRENCE_KEY_PATTERN, type OccurrenceResult } from '../recurrence/results.ts';
import { isValidTimeZone, readLocalDateTime, formatLocalDateTime } from '../recurrence/zone.ts';
import { isStateAllowed } from '../engine/states.ts';
import { validateGroupTree } from '../engine/groups.ts';
import { countPlanNodes } from './limits.ts';
import { deriveUid, hash32, newUid } from '../uid.ts';
import { checklistLeaves } from '../checklist.ts';
import { colorFrom } from './color.ts';
import type { Ctx } from './ctx.ts';
import { isPlainObject, normKey, stripQuotes, toBool } from './normalize.ts';
import { colorNotCanonical, dateNotCanonical, durationNotCanonical, reqNotCanonical } from './strict.ts';
import { FORMAT_VERSION, WEEKDAYS, type StepType } from './spec.ts';

/**
 * Canonical document → plan definition. Ids and uids are checked (missing or invalid ones are
 * generated and reported as fixes to write back), expressions are parsed, series are expanded.
 * Whole-plan checks (references, goals, cycles…) happen afterwards in repair.ts.
 */

export type UidOwner = 'plan' | 'tab' | 'line' | 'step' | 'group';

/** A fix that must be written back into the document (uids and keys) */
export interface DocFix {
  /** Path of the value (its last element is the key) */
  path: SourcePath;
  key: string;
  value: string;
}

export interface BuildResult {
  definition: PlanDefinition;
  fixes: DocFix[];
  /** Keys renamed while reading (invalid or reserved keys): old → new */
  renames: Map<string, string>;
}

const KIND_MAP: Readonly<Record<StepType, NodeKind>> = {
  task: 'task',
  wait: 'wait',
  decision: 'decision',
  milestone: 'milestone',
  document: 'doc',
  uncertainty: 'cloud',
  note: 'note',
  junction: 'junction',
};

const TIMELINE_KIND: Readonly<Record<string, TimelineKind>> = {
  context: 'horizon',
  event: 'task',
  deadline: 'deadline',
};

const pad = (n: number) => String(n).padStart(2, '0');
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Uppercase key from any text: «Visit flat-2» → VISIT_FLAT_2 */
export function sanitizeId(raw: string, max = STEP_KEY_MAX): string {
  let s = fold(raw.normalize('NFC'))
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  if (s && /^[0-9]/.test(s)) s = `S_${s}`;
  return s.slice(0, max).replace(/_$/, '');
}

/** Key made from the first words of a title */
export function slugWords(s: string, words: number, max = STEP_KEY_MAX): string {
  return sanitizeId(
    fold(s)
      .replace(/[^a-z0-9\s]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 1 || /\d/.test(w))
      .slice(0, words)
      .join('_'),
    max,
  );
}

/** Natural order: «A2» before «A10» */
export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0);
}

/** Completes addresses without a scheme: www.x.com → https://www.x.com · e-mail → mailto: · phone → tel: */
function fixUrl(raw: string): { url: string; fixed: boolean } {
  const u = raw.trim();
  if (/^(https?:\/\/|mailto:|tel:)/i.test(u)) return { url: u, fixed: false };
  if (/^[^@\s/]+@[^@\s/]+\.[^@\s/]+$/.test(u)) return { url: `mailto:${u}`, fixed: true };
  if (/^\+?[\d\s().-]{7,}$/.test(u)) return { url: `tel:${u.replace(/[^\d+]/g, '')}`, fixed: true };
  if (/^(www\.)?[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+([/?#].*)?$/u.test(u)) return { url: `https://${u}`, fixed: true };
  return { url: u, fixed: false };
}

function hostOf(url: string): string {
  const m = /^[a-z]+:\/\/(?:www\.)?([^/?#]+)/i.exec(url);
  return m?.[1] ?? url.replace(/^(mailto|tel):/i, '');
}

function clip(text: string, max: number, field: string, path: SourcePath, ctx: Ctx, nodeId?: string): string {
  if (text.length <= max) return text;
  ctx.issue('warning', 'text-truncated', { field, max }, path, { nodeId });
  return `${text.slice(0, max - 1)}…`;
}

interface Helpers {
  ctx: Ctx;
  substDate: (s: string) => string;
  substReq: (s: string) => string;
  substId: (s: string) => string;
  /** v0.8.3: IANA zone of the plan (recurrences without a zone use it) */
  zone: string;
}

/* ───────────── v0.8.3 problems of the field readers → issues ───────────── */

function reportQuantity(problems: readonly QuantityProblem[], base: SourcePath, step: string, field: string, h: Helpers): void {
  for (const pr of problems) h.ctx.issue('error', 'quantity-invalid', { step, field, reason: pr.code, value: String(pr.params['value'] ?? '') }, [...base, ...pr.path], { nodeId: step });
}

function reportMoney(problems: readonly MoneyProblem[], base: SourcePath, step: string, h: Helpers): void {
  for (const pr of problems) {
    if (pr.code === 'money-currency-mismatch') h.ctx.issue('error', 'money-currency-mismatch', { step, currency: String(pr.params['currency'] ?? ''), expected: String(pr.params['expected'] ?? '') }, [...base, ...pr.path], { nodeId: step });
    else h.ctx.issue('error', 'money-invalid', { step, reason: pr.code, value: String(pr.params['value'] ?? ''), currency: String(pr.params['currency'] ?? '') }, [...base, ...pr.path], { nodeId: step });
  }
}

function reportRecurrence(problems: readonly RecurrenceProblem[], base: SourcePath, step: string, h: Helpers): void {
  for (const pr of problems) {
    const path = [...base, ...pr.path];
    if (pr.code === 'goal-invalid') h.ctx.issue('error', 'count-goal-invalid', { step, n: String(pr.params['n'] ?? ''), m: String(pr.params['m'] ?? ''), max: Number(pr.params['max'] ?? 0) }, path, { nodeId: step });
    else h.ctx.issue(pr.severity, 'recurrence-invalid', { step, reason: pr.code, value: String(pr.params['value'] ?? pr.params['field'] ?? '') }, path, { nodeId: step });
  }
}

/** What the reader of «state» needs to know about its step (v0.8.3) */
interface StateContext {
  kind: NodeKind;
  options: OptionDef[] | null;
  selection: 'single' | 'multiple';
  quantity: QuantitySpec | null;
  money: MoneySpec | null;
  recurrence: RecurrenceRule | null;
  retry: RetryRule | null;
}

function exprParams(e: unknown, extra: IssueParams): IssueParams {
  if (!(e instanceof ExprError)) return extra;
  return { ...extra, reason: e.code, ...e.params };
}

function parseDate(v: unknown, path: SourcePath, field: string, h: Helpers, nodeId?: string): DateExpr | null {
  if (v === undefined || v === null || v === '') return null;
  if (Array.isArray(v)) {
    const items = v.map((x, i) => parseDate(x, [...path, i], field, h, nodeId)).filter((x): x is DateExpr => !!x);
    if (!items.length) return null;
    return items.length === 1 ? (items[0] ?? null) : { type: 'first', items, src: v.map(String).join(' | ') };
  }
  const raw = String(v);
  try {
    const text = h.substDate(raw);
    const expr = parseDateString(text);
    const expected = dateNotCanonical(text, expr);
    if (expected !== null) h.ctx.issue('error', 'expr-not-canonical', { field, value: raw, expected }, path, { nodeId });
    return expr;
  } catch (e) {
    if (!(e instanceof ExprError)) throw e;
    h.ctx.issue('error', 'date-invalid', exprParams(e, { field, value: raw }), path, { nodeId, offset: e.offset });
    return null;
  }
}

/** Fixed date → ISO (plan start, holidays, declared states) */
function parseFixed(v: unknown, path: SourcePath, field: string, h: Helpers, nodeId?: string): { iso: string; dateOnly: boolean } | null {
  const raw = String(v ?? '').trim();
  if (!raw) return null;
  try {
    const a = parseAbsolute(raw);
    if (a && a.len === raw.length) {
      const expected = a.dateOnly ? a.iso : a.iso.replace('T', ' ');
      if (!/^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2})?$/.test(raw)) h.ctx.issue('error', 'expr-not-canonical', { field, value: raw, expected }, path, { nodeId });
      return { iso: a.iso, dateOnly: a.dateOnly };
    }
  } catch (e) {
    h.ctx.issue('error', 'date-invalid', exprParams(e, { field, value: raw }), path, { nodeId });
    return null;
  }
  h.ctx.issue('error', 'date-fixed-expected', { field, value: raw }, path, { nodeId });
  return null;
}

function parseReqField(v: unknown, path: SourcePath, field: string, h: Helpers, nodeId: string): ReqExpr | null {
  if (v === undefined || v === null || v === false) return null;
  if (v === true) {
    h.ctx.issue('error', 'requires-invalid', { field, value: 'true', reason: 'missing-step' }, path, { nodeId });
    return null;
  }
  if (typeof v === 'number') return atom(h.substReq(String(v)));
  if (typeof v === 'string') {
    const r = parseReqLenient(h.substReq(v));
    if (!r.expr && r.error) {
      h.ctx.issue('error', 'requires-invalid', exprParams(r.error, { field, value: v }), path, { nodeId, offset: r.error.offset });
      return null;
    }
    const expected = r.fixed ?? reqNotCanonical(v, r.expr);
    if (expected !== null) h.ctx.issue('error', 'expr-not-canonical', { field, value: v, expected }, path, { nodeId, offset: r.error?.offset });
    return r.expr;
  }
  if (Array.isArray(v)) return all(v.map((x, i) => parseReqField(x, [...path, i], field, h, nodeId)).filter((x): x is ReqExpr => !!x));
  if (isPlainObject(v)) {
    // Only these keys, in English (the others are named to explain the rejection)
    const KEYS: Readonly<Record<string, string>> = {
      all: 'all', every: 'all', todos: 'all', todas: 'all',
      any: 'any', either: 'any', one_of: 'any', alguno: 'any', alguna: 'any', cualquiera: 'any',
      step: 'step', id: 'step', paso: 'step',
      label: 'label', text: 'label', etiqueta: 'label', texto: 'label',
      style: 'style', estilo: 'style',
    };
    const o: Record<string, unknown> = {};
    const others: Array<[string, unknown]> = [];
    for (const [k, x] of Object.entries(v)) {
      const c = KEYS[normKey(k)];
      if (c) {
        if (c !== k) h.ctx.issue('error', 'key-not-canonical', { key: k, expected: c }, [...path, k], { nodeId });
        o[c] = x;
      } else others.push([k, x]);
    }
    // `requires: { DEC: Yes }` is not a requirement: «DEC=«Yes»» is
    if (!Object.keys(o).length && others.length) {
      const text = others.map(([k, x]) => (x === null || x === undefined || x === '' ? k : `${k}=«${String(x)}»`)).join(' and ');
      h.ctx.issue('error', 'expr-not-canonical', { field, value: JSON.stringify(v), expected: text }, path, { nodeId });
      return all(others.map(([k, x]) => atom(h.substReq(k.trim()), x === null || x === undefined || x === '' ? null : stripQuotes(String(x)))));
    }
    for (const [k] of others) h.ctx.issue('error', 'key-unknown', { key: k, suggestion: 'all, any, step, label, style' }, [...path, k], { nodeId });
    const parts: ReqExpr[] = [];
    if (o['all'] !== undefined) {
      const e = parseReqField(o['all'], [...path, 'all'], field, h, nodeId);
      if (e) parts.push(e);
    }
    if (o['any'] !== undefined) {
      const list = Array.isArray(o['any']) ? o['any'] : [o['any']];
      const items = list.map((x, i) => parseReqField(x, [...path, 'any', i], field, h, nodeId)).filter((x): x is ReqExpr => !!x);
      if (items.length) parts.push(items.length === 1 ? (items[0] as ReqExpr) : { op: 'any', items });
    }
    if (o['step'] !== undefined) {
      const inner = parseReqField(String(o['step']), [...path, 'step'], field, h, nodeId);
      const styleRaw = o['style'] !== undefined ? fold(String(o['style'])) : '';
      const strong = /^(critic|strong|important|key|main|fuerte|importante|clave)/.test(styleRaw);
      if (styleRaw && !strong && !/^(normal|weak|soft|regular|debil|suave)/.test(styleRaw))
        h.ctx.issue('error', 'value-not-allowed', { field: 'style', value: String(o['style']), allowed: 'critical, normal' }, [...path, 'style'], { nodeId });
      else if (styleRaw && String(o['style']) !== (strong ? 'critical' : 'normal'))
        h.ctx.issue('error', 'value-not-canonical', { field: 'style', value: String(o['style']), expected: strong ? 'critical' : 'normal' }, [...path, 'style'], { nodeId });
      const label = o['label'] !== undefined && o['label'] !== null ? String(o['label']).slice(0, PLAN_LIMITS.label) : null;
      if (inner && inner.op === 'atom') parts.push({ op: 'atom', atom: { ...inner.atom, label, strong } });
      else if (inner) {
        h.ctx.issue('warning', 'requires-fixed', { field, value: String(o['step']), fixed: formatReq(inner), reason: 'step-not-single' }, [...path, 'step'], { nodeId });
        parts.push(inner);
      }
    } else if (o['label'] !== undefined || o['style'] !== undefined) h.ctx.issue('warning', 'value-dropped', { field: 'label', value: String(o['label'] ?? o['style']) }, path, { nodeId });
    return all(parts);
  }
  h.ctx.issue('error', 'requires-invalid', { field, value: String(v), reason: 'unexpected-char' }, path, { nodeId });
  return null;
}

function shiftDate(e: DateExpr | null, shift: DateOffset[]): DateExpr | null {
  if (!e || !shift.length) return e;
  if (e.type === 'first') return { ...e, items: e.items.map((i) => shiftDate(i, shift) as DateExpr) };
  return { ...e, offsets: [...e.offsets, ...shift], src: `${e.src} ${shift.map((o) => `${o.n < 0 ? '-' : '+'} ${Math.abs(o.n)} ${o.unit}`).join(' ')}` };
}

const DONE_WORDS = /^(done|completed?|finished|ok|yes|true|checked|hecho|hecha|listo|lista|completado|completada|terminado|terminada|realizado|si)$/;
const PENDING_WORDS = /^(pending|todo|to_do|open|not_done|no|false|pendiente|por_hacer|abierto|abierta)$/;

/**
 * `maxSteps`: steps the plan may have, «repeat» instances included. Past it nothing more is built (a
 * file far over the limit cannot take the memory of the server): the count is still exact.
 */
export function buildDefinition(js: Record<string, unknown>, ctx: Ctx, now: Date, maxSteps: number = PLAN_LIMITS.steps): BuildResult {
  const planObj = isPlainObject(js['plan']) ? js['plan'] : {};
  if (js['format'] === undefined) ctx.issue('info', 'format-missing', { version: FORMAT_VERSION }, ['format']);
  else if (js['format'] !== FORMAT_VERSION) ctx.issue('error', 'format-unsupported', { found: String(js['format']), version: FORMAT_VERSION }, ['format']);

  /* Uids */
  const fixes: DocFix[] = [];
  const seenUids = new Map<string, string>();
  const takeUid = (raw: unknown, owner: UidOwner, path: SourcePath, key: string): string => {
    const v = raw === undefined || raw === null ? '' : String(raw).trim();
    let reason: 'missing' | 'invalid' | 'duplicate' | null = null;
    if (!v) reason = 'missing';
    else if (!/^[A-Za-z0-9]{64}$/.test(v)) reason = 'invalid';
    else if (seenUids.has(v)) reason = 'duplicate';
    if (!reason) {
      seenUids.set(v, key);
      return v;
    }
    const uid = newUid((u) => seenUids.has(u));
    seenUids.set(uid, key);
    fixes.push({ path: [...path, 'uid'], key: 'uid', value: uid });
    const nodeId = owner === 'step' ? key : undefined;
    if (reason === 'missing') ctx.once('uid-assigned', 'info', 'uid-assigned', { kind: owner, id: key }, [...path, 'uid'], { nodeId });
    else if (reason === 'invalid') ctx.issue('warning', 'uid-invalid', { kind: owner, id: key, value: v.slice(0, 70) }, [...path, 'uid'], { nodeId });
    else ctx.issue('warning', 'uid-duplicate', { kind: owner, id: key, other: seenUids.get(v) ?? '' }, [...path, 'uid'], { nodeId });
    return uid;
  };

  /* Plan */
  const planUid = takeUid(planObj['uid'], 'plan', ['plan'], '');
  const ident = (s: string) => s;
  // v0.8.3: IANA zone of the plan (recurrences without their own zone use it)
  let zone: string | null = null;
  if (planObj['zone'] !== undefined && planObj['zone'] !== null) {
    const z = String(planObj['zone']).trim();
    if (isValidTimeZone(z)) zone = z;
    else ctx.issue('error', 'zone-invalid', { value: String(planObj['zone']).trim().slice(0, 70) }, ['plan', 'zone']);
  }
  const h0: Helpers = { ctx, substDate: ident, substReq: ident, substId: ident, zone: zone ?? 'UTC' };
  let start: string | null = null;
  if (planObj['start'] !== undefined) {
    const a = parseFixed(planObj['start'], ['plan', 'start'], 'plan.start', h0);
    if (a) start = a.iso;
  }
  const rawDays = Array.isArray(planObj['workdays']) ? planObj['workdays'] : null;
  const workdays = rawDays
    ? [...new Set(rawDays.map((d) => (typeof d === 'number' ? d : WEEKDAYS.indexOf(String(d) as (typeof WEEKDAYS)[number]) + 1)).filter((d) => d >= 1 && d <= 7))].sort()
    : [...DEFAULT_WORKDAYS];
  if (rawDays && !workdays.length) ctx.issue('warning', 'value-dropped', { field: 'workdays', value: rawDays.join(', ') }, ['plan', 'workdays']);
  const holidays: string[] = [];
  if (Array.isArray(planObj['holidays']))
    planObj['holidays'].forEach((f, i) => {
      const path: SourcePath = ['plan', 'holidays', i];
      const range = typeof f === 'string' ? parseDateRange(f) : null;
      if (range) {
        // A range of holidays (vacations): every day counts
        const a = parseLocal(range.from.slice(0, 10));
        const b = parseLocal(range.to.slice(0, 10));
        if (a && b) for (let d = new Date(a.date), n = 0; d <= b.date && n < PLAN_LIMITS.holidays; d.setDate(d.getDate() + 1), n++) holidays.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
        return;
      }
      const a = parseFixed(f, path, 'plan.holidays', h0);
      if (a) holidays.push(a.iso.slice(0, 10));
    });

  /* Tabs */
  const tabs: TabDef[] = [];
  const tabList = Array.isArray(js['tabs']) ? js['tabs'] : [];
  tabList.forEach((item, i) => {
    const tpath: SourcePath = ['tabs', i];
    const raw = isPlainObject(item) ? item : {};
    let id = raw['id'] !== undefined ? String(raw['id']).trim() : '';
    const name = raw['name'] !== undefined ? clip(String(raw['name']).trim(), TAB_LIMITS.name, 'name', [...tpath, 'name'], ctx) : '';
    if (!id || !TAB_LIMITS.keyPattern.test(id) || id.length > TAB_LIMITS.keyMax) {
      const fixed = sanitizeId(id || name, TAB_LIMITS.keyMax) || `T${i + 1}`;
      ctx.issue('warning', id ? 'id-fixed' : 'id-generated', id ? { kind: 'tab', from: id, to: fixed } : { kind: 'tab', id: fixed }, [...tpath, 'id']);
      fixes.push({ path: [...tpath, 'id'], key: 'id', value: fixed });
      id = fixed;
    }
    let unique = id;
    for (let n = 2; tabs.some((t) => t.id === unique); n++) unique = `${id}${n}`;
    if (unique !== id) {
      ctx.issue('warning', 'id-duplicate', { kind: 'tab', id, renamed: unique }, [...tpath, 'id']);
      fixes.push({ path: [...tpath, 'id'], key: 'id', value: unique });
      id = unique;
    }
    if (tabs.length >= TAB_LIMITS.tabs) {
      ctx.issue('error', 'limit-exceeded', { what: 'tabs', max: TAB_LIMITS.tabs }, tpath);
      return;
    }
    const icon = raw['icon'] !== undefined ? String(raw['icon']).trim() : null;
    if (icon !== null && !(TAB_ICONS as readonly string[]).includes(icon)) ctx.issue('warning', 'tab-icon-unknown', { tab: id, value: icon, allowed: TAB_ICONS.join(', ') }, [...tpath, 'icon']);
    const color = raw['color'] !== undefined ? colorFrom(raw['color']) : null;
    if (raw['color'] !== undefined && !color) ctx.issue('warning', 'color-invalid', { line: id, value: String(raw['color']) }, [...tpath, 'color']);
    if (typeof raw['color'] === 'string') {
      const expected = colorNotCanonical(raw['color']);
      if (expected && expected !== raw['color']) ctx.issue('error', 'value-not-canonical', { field: 'color', value: raw['color'], expected }, [...tpath, 'color']);
    }
    tabs.push({
      uid: takeUid(raw['uid'], 'tab', tpath, id),
      id,
      name: name || id,
      icon: icon !== null && (TAB_ICONS as readonly string[]).includes(icon) ? icon : null,
      color: color ? { hue: color.hue, chroma: color.chroma ?? LINE_CHROMA } : null,
      order: typeof raw['order'] === 'number' && Number.isFinite(raw['order']) ? raw['order'] : null,
      src: tpath,
    });
  });
  tabs.sort((a, b) => (a.order ?? Number.POSITIVE_INFINITY) - (b.order ?? Number.POSITIVE_INFINITY) || naturalCompare(a.id, b.id));

  /* Groups (boxes) of steps and sub-groups — v0.8.3, AP2_SUBOBJ_MODELO */
  const groups: GroupDef[] = [];
  const groupList = Array.isArray(js['groups']) ? js['groups'] : [];
  groupList.forEach((item, i) => {
    const gpath: SourcePath = ['groups', i];
    const raw = isPlainObject(item) ? item : {};
    let id = raw['id'] !== undefined ? String(raw['id']).trim() : '';
    const name = raw['name'] !== undefined ? clip(String(raw['name']).trim(), GROUP_LIMITS.name, 'name', [...gpath, 'name'], ctx) : '';
    if (!id || !/^[A-Z][A-Z0-9_]*$/.test(id) || id.length > STEP_KEY_MAX) {
      const fixed = sanitizeId(id || name) || `G${i + 1}`;
      ctx.issue('warning', id ? 'id-fixed' : 'id-generated', id ? { kind: 'group', from: id, to: fixed } : { kind: 'group', id: fixed }, [...gpath, 'id']);
      fixes.push({ path: [...gpath, 'id'], key: 'id', value: fixed });
      id = fixed;
    }
    let unique = id;
    for (let n = 2; groups.some((g) => g.id === unique); n++) unique = `${id}${n}`;
    if (unique !== id) {
      ctx.issue('warning', 'id-duplicate', { kind: 'group', id, renamed: unique }, [...gpath, 'id']);
      fixes.push({ path: [...gpath, 'id'], key: 'id', value: unique });
      id = unique;
    }
    if (groups.length >= GROUP_LIMITS.groups) {
      ctx.once('limit-groups', 'error', 'limit-exceeded', { what: 'groups', max: GROUP_LIMITS.groups }, gpath);
      return;
    }
    groups.push({
      uid: takeUid(raw['uid'], 'group', gpath, id),
      id,
      name: name || id,
      description: raw['description'] !== undefined ? clip(String(raw['description']), PLAN_LIMITS.description, 'description', [...gpath, 'description'], ctx) : null,
      parent: raw['parent'] !== undefined && raw['parent'] !== null && String(raw['parent']).trim() ? String(raw['parent']).trim() : null,
      order: typeof raw['order'] === 'number' && Number.isFinite(raw['order']) ? raw['order'] : null,
      src: gpath,
    });
  });
  groups.sort((a, b) => (a.order ?? Number.POSITIVE_INFINITY) - (b.order ?? Number.POSITIVE_INFINITY) || naturalCompare(a.id, b.id));

  /* Lines: keys and uids */
  interface RawLane {
    id: string;
    uid: string;
    raw: Record<string, unknown>;
    path: SourcePath;
  }
  const rawLanes: RawLane[] = [];
  const lineList = Array.isArray(js['lines']) ? js['lines'] : [];
  if (!lineList.length) ctx.issue('info', 'lines-empty', {}, ['lines']);
  lineList.forEach((item, i) => {
    const lpath: SourcePath = ['lines', i];
    const raw = isPlainObject(item) ? item : {};
    let id = raw['id'] !== undefined ? String(raw['id']).trim() : '';
    if (!id) {
      id = slugWords(String(raw['name'] ?? ''), 1, LINE_KEY_MAX) || `L${i + 1}`;
      ctx.issue('warning', 'id-generated', { kind: 'line', id }, lpath);
      fixes.push({ path: [...lpath, 'id'], key: 'id', value: id });
    } else if (!ID_PATTERN.test(id) || RESERVED_IDS.has(id.toLowerCase())) {
      let s = sanitizeId(id) || `L${i + 1}`;
      if (RESERVED_IDS.has(s.toLowerCase())) s = `${s}_LINE`;
      ctx.issue('warning', 'id-fixed', { kind: 'line', from: id, to: s }, [...lpath, 'id']);
      fixes.push({ path: [...lpath, 'id'], key: 'id', value: s });
      id = s;
    }
    let unique = id;
    for (let n = 2; rawLanes.some((l) => l.id === unique); n++) unique = `${id}${n}`;
    if (unique !== id) {
      ctx.issue('warning', 'line-id-duplicate', { id, renamed: unique }, [...lpath, 'id']);
      fixes.push({ path: [...lpath, 'id'], key: 'id', value: unique });
      id = unique;
    }
    rawLanes.push({ id, uid: takeUid(raw['uid'], 'line', lpath, id), raw, path: lpath });
  });

  /* Steps — 1st pass: keys and uids */
  interface RawTask {
    o: Record<string, unknown>;
    lane: string;
    path: SourcePath;
    id: string;
    uid: string;
  }
  const rawTasks: RawTask[] = [];
  const renames = new Map<string, string>();
  const reservedRenames = new Set<string>();
  const explicit = new Set<string>();
  for (const { raw } of rawLanes) if (Array.isArray(raw['steps'])) for (const t of raw['steps']) if (isPlainObject(t) && t['id'] !== undefined) explicit.add(String(t['id']).trim());
  const used = new Set<string>(explicit);
  for (const { id: lane, raw, path: lpath } of rawLanes) {
    const list = Array.isArray(raw['steps']) ? raw['steps'] : [];
    list.forEach((t, i) => {
      const path: SourcePath = [...lpath, 'steps', i];
      if (!isPlainObject(t)) {
        ctx.issue('warning', 'value-dropped', { field: 'steps', value: String(t) }, path);
        return;
      }
      let id = t['id'] !== undefined ? String(t['id']).trim() : '';
      if (!id) {
        const title = t['title'] ?? t['label'];
        const base = title !== undefined ? `${lane}_${slugWords(String(title), 3)}` : `${lane}_S${i + 1}`;
        id = sanitizeId(base) || `${lane}_S${i + 1}`;
        for (let n = 2; used.has(id); n++) id = `${sanitizeId(base)}${n}`;
        used.add(id);
        ctx.once('id-generated', 'warning', 'id-generated', { kind: 'step', id }, path);
        fixes.push({ path: [...path, 'id'], key: 'id', value: id });
      } else if (!ID_PATTERN.test(id)) {
        let s = sanitizeId(id) || `${lane}_S${i + 1}`;
        for (let n = 2; used.has(s) && !explicit.has(id); n++) s = `${sanitizeId(id)}${n}`;
        renames.set(id, s);
        used.add(s);
        ctx.issue('warning', 'id-fixed', { kind: 'step', from: id, to: s }, [...path, 'id']);
        fixes.push({ path: [...path, 'id'], key: 'id', value: s });
        id = s;
      }
      if (RESERVED_IDS.has(id.toLowerCase())) {
        const s = `${id}_STEP`;
        renames.set(id, s);
        reservedRenames.add(id);
        ctx.issue('warning', 'id-reserved', { from: id, to: s }, [...path, 'id']);
        fixes.push({ path: [...path, 'id'], key: 'id', value: s });
        id = s;
      }
      rawTasks.push({ o: t, lane, path, id, uid: takeUid(t['uid'], 'step', path, id) });
    });
  }

  // Renamed keys are also replaced inside expressions (longest first)
  const pairs = [...renames.entries()].filter(([a, b]) => a !== b).sort((x, y) => y[0].length - x[0].length);
  const mkSubst = (list: Array<[string, string]>) => {
    if (!list.length) return ident;
    const res = list.map(([from, to]) => [new RegExp(`(^|[^\\p{L}\\p{N}_])${escapeRe(from)}(?=$|[^\\p{L}\\p{N}_])`, 'gu'), to] as const);
    return (s: string) => res.reduce((acc, [re, to]) => acc.replace(re, (_m, pre: string) => pre + to), s);
  };
  const h: Helpers = {
    ctx,
    substReq: mkSubst(pairs),
    substDate: mkSubst(pairs.filter(([a]) => !reservedRenames.has(a))),
    substId: (s: string) => renames.get(s.trim()) ?? s.trim(),
    zone: zone ?? 'UTC',
  };

  /* Steps — 2nd pass: conversion */
  const laneIds = new Set(rawLanes.map((l) => l.id));
  const tasks: TaskDef[] = [];
  // Counted before building anything (AP2_LIMITE_NODOS): «repeat» expansions are precomputed by the
  // central counter, and a plan over the limit is not built at all (memory of the server)
  const nodeCount = countPlanNodes(js);
  if (nodeCount > maxSteps) ctx.issue('error', 'plan-nodes-exceeded', { count: nodeCount, max: maxSteps });
  else for (const r of rawTasks) tasks.push(...convertStep(r.o, r.id, r.uid, r.lane, r.path, h, laneIds));

  // Containment tree (AP2_SUBOBJ_MODELO): references, cycles and depth, apart from the requirements
  const stepGroups = new Map<string, string>();
  for (const t of tasks) if (t.group && !t.series) stepGroups.set(t.id, t.group);
  for (const pr of validateGroupTree(groups, stepGroups)) {
    const src = pr.at.kind === 'group' ? groups.find((g) => g.id === pr.at.id)?.src : tasks.find((t) => t.id === pr.at.id)?.src;
    const path = src ? [...src, pr.code === 'group-unknown' ? pr.params.field : 'parent'] : undefined;
    ctx.issue('error', pr.code, pr.params, path, pr.at.kind === 'step' ? { nodeId: pr.at.id } : undefined);
  }

  /* Lines: conversion */
  const tabIds = new Set(tabs.map((t) => t.id));
  const lanes: LaneDef[] = rawLanes.map(({ id, uid, raw, path }) => {
    let color = raw['color'] !== undefined ? colorFrom(raw['color']) : null;
    if (raw['color'] !== undefined && !color) ctx.issue('warning', 'color-invalid', { line: id, value: String(raw['color']) }, [...path, 'color']);
    // The colour of goals belongs to goals (APP_COLOR_OBJETIVO): a line chosen in it moves just outside
    if (color && isGoalHue(color.hue, color.chroma)) {
      const hue = outsideGoalHue(color.hue, color.chroma);
      ctx.issue('warning', 'color-reserved', { line: id, value: String(raw['color']), hue }, [...path, 'color']);
      color = { ...color, hue };
    }
    if (typeof raw['color'] === 'string') {
      const expected = colorNotCanonical(raw['color']);
      if (expected && expected !== raw['color']) ctx.issue('error', 'value-not-canonical', { field: 'color', value: raw['color'], expected }, [...path, 'color']);
    }
    // Tabs of the line: keys of tabs defined in the file (or in the current plan)
    const lineTabs: string[] = [];
    (Array.isArray(raw['tabs']) ? raw['tabs'] : []).forEach((t, ti) => {
      const key = String(t).trim();
      if (!key || lineTabs.includes(key)) return;
      if (tabIds.has(key)) lineTabs.push(key);
      else {
        const close = [...tabIds].find((x) => x.toLowerCase() === key.toLowerCase());
        if (close) {
          ctx.issue('warning', 'ref-fixed', { field: 'tabs', from: key, to: close }, [...path, 'tabs', ti]);
          if (!lineTabs.includes(close)) lineTabs.push(close);
        } else ctx.issue('error', 'tab-unknown', { line: id, tab: key, tabs: [...tabIds].join(', ') || '∅' }, [...path, 'tabs', ti]);
      }
    });
    const priority = typeof raw['priority'] === 'string' && (LINE_PRIORITIES as readonly string[]).includes(raw['priority']) ? (raw['priority'] as LinePriority) : DEFAULT_LINE_PRIORITY;
    void PRIORITY_LEVELS;
    return {
      priority,
      tabs: lineTabs,
      uid,
      id,
      name: raw['name'] !== undefined ? clip(String(raw['name']).trim(), PLAN_LIMITS.title, 'name', [...path, 'name'], ctx) || id : id,
      description: raw['description'] !== undefined ? clip(String(raw['description']), PLAN_LIMITS.description, 'description', [...path, 'description'], ctx) : null,
      objective: raw['goal'] !== undefined && raw['goal'] !== null ? h.substId(String(raw['goal'])) : null,
      order: typeof raw['order'] === 'number' && Number.isFinite(raw['order']) ? raw['order'] : null,
      color: color ? { hue: color.hue, chroma: color.chroma ?? LINE_CHROMA } : null,
      archived: toBool(raw['archived']) ?? false,
      cancelled: toBool(raw['cancelled']) ?? false,
      src: path,
    };
  });

  /* Context dates */
  const timeline: TimelineDef[] = [];
  if (Array.isArray(js['timeline']))
    js['timeline'].forEach((raw, i) => {
      if (!isPlainObject(raw)) return;
      const path: SourcePath = ['timeline', i];
      let date: DateExpr | null;
      let until: DateExpr | null;
      const range = typeof raw['date'] === 'string' && raw['end'] === undefined ? parseDateRange(raw['date']) : null;
      if (range) {
        date = parseDate(range.from, [...path, 'date'], 'timeline.date', h);
        until = parseDate(range.to, [...path, 'date'], 'timeline.end', h);
      } else {
        date = parseDate(raw['date'], [...path, 'date'], 'timeline.date', h);
        until = parseDate(raw['end'], [...path, 'end'], 'timeline.end', h);
      }
      if (!date) {
        if (raw['date'] === undefined) ctx.issue('warning', 'value-dropped', { field: 'timeline', value: String(raw['text'] ?? '') }, path);
        return;
      }
      const node = raw['step'] !== undefined ? h.substId(String(raw['step'])) : null;
      let label = raw['text'] !== undefined ? String(raw['text']).slice(0, PLAN_LIMITS.timelineText) : '';
      if (!label) label = node ? (tasks.find((t) => t.id === node)?.title ?? node) : '';
      timeline.push({ date, until, label, node, kind: TIMELINE_KIND[String(raw['kind'] ?? 'context')] ?? 'horizon', src: path });
    });

  // The order in the document does not matter: lines by (order, key), steps by key
  lanes.sort((a, b) => (a.order ?? Number.POSITIVE_INFINITY) - (b.order ?? Number.POSITIVE_INFINITY) || naturalCompare(a.id, b.id));
  tasks.sort((a, b) => naturalCompare(a.id, b.id));

  // Without a start, relative dates would move every day: the creation date is written into the plan
  const planStart = start ?? `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  if (!start) fixes.push({ path: ['plan', 'start'], key: 'start', value: planStart });
  return {
    definition: {
      format: FORMAT_VERSION,
      uid: planUid,
      title: planObj['title'] !== undefined ? String(planObj['title']).slice(0, PLAN_LIMITS.title) : '',
      subtitle: planObj['subtitle'] !== undefined ? String(planObj['subtitle']).slice(0, PLAN_LIMITS.title) : null,
      start: planStart,
      objective: planObj['goal'] !== undefined && planObj['goal'] !== null ? h.substId(String(planObj['goal'])) : null,
      workdays: workdays.length ? workdays : [...DEFAULT_WORKDAYS],
      holidays: [...new Set(holidays)].sort(),
      tabs,
      lanes,
      tasks,
      timeline,
      zone,
      groups,
    },
    fixes,
    renames,
  };
}

function convertStep(o: Record<string, unknown>, id: string, uid: string, lane: string, path: SourcePath, h: Helpers, laneIds: ReadonlySet<string>): TaskDef[] {
  const { ctx } = h;
  const has = (k: string) => o[k] !== undefined && o[k] !== null;
  const p = (k: string, ...more: Array<string | number>): SourcePath => [...path, k, ...more];

  let title = has('title') ? String(o['title']).trim() : has('label') ? String(o['label']).split('\n')[0]?.trim() : undefined;
  if (!title) {
    title = id;
    ctx.once('title-missing', 'warning', 'title-missing', { step: id }, path, { nodeId: id });
  }
  title = clip(title, PLAN_LIMITS.title, 'title', p('title'), ctx, id);
  const text = has('label') ? clip(String(o['label']).replace(/\\n/g, '\n').replace(/\s+$/, ''), PLAN_LIMITS.label, 'label', p('label'), ctx, id) : title;

  let kind: NodeKind;
  if (has('type')) kind = KIND_MAP[String(o['type']) as StepType] ?? 'task';
  else if (has('options')) {
    kind = 'decision';
    ctx.once(`type-decision`, 'info', 'type-inferred', { step: id, type: 'decision' }, path, { nodeId: id });
  } else if (has('annotates')) {
    kind = 'note';
    ctx.once(`type-note`, 'info', 'type-inferred', { step: id, type: 'note' }, path, { nodeId: id });
  } else kind = 'task';

  let req: ReqExpr | null = has('requires') ? parseReqField(o['requires'], p('requires'), 'requires', h, id) : null;
  // «requires: A and not B» = requires A, blocked while B is done
  let liftedBlock: ReqExpr | null = null;
  if (hasNot(req)) {
    const l = liftNegations(req);
    if (l.block) ctx.issue('warning', 'requires-not-lifted', { step: id, expr: formatReq(l.block) }, p('requires'), { nodeId: id });
    if (l.dropped) ctx.issue('error', 'requires-not-in-any', { step: id }, p('requires'), { nodeId: id });
    req = l.req;
    liftedBlock = l.block;
  }

  const options: OptionDef[] | null = has('options') ? parseOptions(o['options'], p('options'), h, id) : null;

  const timing = { ...EMPTY_TIMING };
  if (has('date')) {
    const f = o['date'];
    if (isPlainObject(f)) {
      if (f['from'] === undefined && f['to'] !== undefined) {
        ctx.issue('warning', 'range-incomplete', { step: id }, p('date'), { nodeId: id });
        timing.date = parseDate(f['to'], p('date', 'to'), 'date', h, id);
      } else {
        timing.date = parseDate(f['from'], p('date', 'from'), 'date.from', h, id);
        timing.dateEnd = parseDate(f['to'], p('date', 'to'), 'date.to', h, id);
      }
    } else if (typeof f === 'string' && parseDateRange(f)) {
      const r = parseDateRange(f);
      if (r && !/\sto\s/.test(f)) ctx.issue('error', 'expr-not-canonical', { field: 'date', value: f, expected: `{ from: ${r.from.replace('T', ' ')}, to: ${r.to.replace('T', ' ')} }` }, p('date'), { nodeId: id });
      timing.date = r ? parseDate(r.from, p('date'), 'date', h, id) : null;
      timing.dateEnd = r ? parseDate(r.to, p('date'), 'date', h, id) : null;
    } else timing.date = parseDate(f, p('date'), 'date', h, id);
  }
  const durationOf = (v: unknown, field: string): TaskDef['timing']['duration'] => {
    try {
      const d = typeof v === 'number' ? { offsets: [{ n: v, unit: 'd' as const }], src: `${v} d` } : parseDuration(String(v));
      const expected = durationNotCanonical(typeof v === 'number' ? v : String(v), d);
      if (expected !== null) ctx.issue('error', 'expr-not-canonical', { field, value: String(v), expected }, p(field), { nodeId: id });
      return d;
    } catch (e) {
      if (!(e instanceof ExprError)) throw e;
      ctx.issue('error', 'duration-invalid', exprParams(e, { field, value: String(v) }), p(field), { nodeId: id, offset: e.offset });
      return null;
    }
  };
  if (has('duration')) {
    timing.duration = durationOf(o['duration'], 'duration');
    if (timing.duration && timing.dateEnd) {
      ctx.issue('warning', 'value-dropped', { field: 'duration', value: String(o['duration']) }, p('duration'), { nodeId: id });
      timing.duration = null;
    }
  }
  if (has('not_before')) timing.notBefore = parseDate(o['not_before'], p('not_before'), 'not_before', h, id);
  if (has('due')) timing.due = parseDate(o['due'], p('due'), 'due', h, id);
  if (has('deadline')) timing.hard = parseDate(o['deadline'], p('deadline'), 'deadline', h, id);
  if (has('auto_complete')) timing.auto = parseDate(o['auto_complete'], p('auto_complete'), 'auto_complete', h, id);
  if (has('expected')) {
    const r = o['expected'];
    if (isPlainObject(r)) {
      timing.expectFrom = parseDate(r['from'], p('expected', 'from'), 'expected.from', h, id);
      timing.expectTo = parseDate(r['to'], p('expected', 'to'), 'expected.to', h, id);
    } else if (typeof r === 'string') {
      const range = parseDateRange(r);
      const split = range ? null : /^(.+?)\s+(?:to|until|a|al|hasta)\s+(.+)$/i.exec(r);
      if (range) {
        timing.expectFrom = parseDate(range.from, p('expected'), 'expected.from', h, id);
        timing.expectTo = parseDate(range.to, p('expected'), 'expected.to', h, id);
      } else if (split?.[1] && split[2]) {
        timing.expectFrom = parseDate(split[1], p('expected'), 'expected.from', h, id);
        timing.expectTo = parseDate(split[2], p('expected'), 'expected.to', h, id);
      } else timing.expectFrom = parseDate(r, p('expected'), 'expected.from', h, id);
    }
  }
  if (has('validity')) timing.validity = durationOf(o['validity'], 'validity');

  let input: TaskDef['input'] = null;
  if (has('input')) {
    const e = o['input'];
    if (isPlainObject(e))
      input = {
        type: 'date',
        label: String(e['label'] ?? '').slice(0, PLAN_LIMITS.title),
        required: toBool(e['required']) ?? true,
        min: parseDate(e['min'], p('input', 'min'), 'input.min', h, id),
        max: parseDate(e['max'], p('input', 'max'), 'input.max', h, id),
        help: e['help'] !== undefined ? String(e['help']).slice(0, PLAN_LIMITS.label) : null,
      };
    else if (typeof e === 'string' && e.trim()) input = { type: 'date', label: e.trim().slice(0, PLAN_LIMITS.title), required: true, min: null, max: null, help: null };
    else if (e === true) input = { type: 'date', label: '', required: true, min: null, max: null, help: null };
  }

  /* ── v0.8.3 fields (format 0.8.3) ── */
  const priority: Priority | null = typeof o['priority'] === 'string' && (PRIORITY_LEVELS as readonly string[]).includes(o['priority']) ? (o['priority'] as Priority) : null;
  const group = has('group') ? String(o['group']).trim() || null : null;
  let selection: 'single' | 'multiple' = o['selection'] === 'multiple' ? 'multiple' : 'single';
  if (has('selection') && kind !== 'decision') {
    ctx.issue('warning', 'value-dropped', { field: 'selection', value: String(o['selection']) }, p('selection'), { nodeId: id });
    selection = 'single';
  }
  const AUTO_KINDS = new Set<NodeKind>(['decision', 'note', 'junction', 'milestone']);
  let quantity: QuantitySpec | null = null;
  if (has('quantity')) {
    const r = readQuantitySpec(o['quantity'], p('quantity'));
    reportQuantity(r.problems, [], id, 'quantity', h);
    quantity = r.spec;
  }
  let money: MoneySpec | null = null;
  if (has('money')) {
    const r = readMoneySpec(o['money'], p('money'));
    reportMoney(r.problems, [], id, h);
    money = r.spec;
  }
  if ((quantity || money) && AUTO_KINDS.has(kind)) {
    ctx.issue('error', quantity ? 'quantity-invalid' : 'money-invalid', { step: id, field: quantity ? 'quantity' : 'money', reason: 'kind', value: kind, currency: '' }, p(quantity ? 'quantity' : 'money'), { nodeId: id });
    quantity = null;
    money = null;
  }
  if (quantity && money) {
    ctx.issue('error', 'quantity-invalid', { step: id, field: 'quantity', reason: 'quantity-and-money', value: '' }, p('quantity'), { nodeId: id });
    quantity = null;
  }
  let recurrence: RecurrenceRule | null = null;
  let goal: TaskDef['goal'] = null;
  if (has('recurrence')) {
    const r = readRecurrence(o['recurrence'], { defaultZone: h.zone });
    reportRecurrence(r.problems, p('recurrence'), id, h);
    recurrence = r.rule;
    goal = r.goal;
    if (recurrence && (AUTO_KINDS.has(kind) || has('repeat'))) {
      ctx.issue('error', 'recurrence-invalid', { step: id, reason: has('repeat') ? 'with-repeat' : 'kind', value: has('repeat') ? 'repeat' : kind }, p('recurrence'), { nodeId: id });
      recurrence = null;
      goal = null;
    }
  }
  let retry: RetryRule | null = null;
  if (has('retry') && isPlainObject(o['retry'])) {
    const r = o['retry'];
    const exits = (Array.isArray(r['exit']) ? r['exit'] : r['exit'] !== undefined && r['exit'] !== null ? [r['exit']] : []).map((x) => h.substId(String(x))).filter(Boolean);
    const until = r['until'] !== undefined ? parseReqField(r['until'], p('retry', 'until'), 'retry.until', h, id) : null;
    const maxRaw = typeof r['max_attempts'] === 'number' ? Math.round(r['max_attempts']) : RETRY_LIMITS.defaultMaxAttempts;
    if (AUTO_KINDS.has(kind)) ctx.issue('error', 'retry-exit-unreachable', { step: id, exit: '', reason: 'kind' }, p('retry'), { nodeId: id });
    else if (!exits.length && !until) ctx.issue('error', 'retry-exit-missing', { step: id }, p('retry'), { nodeId: id });
    else retry = { exits: [...new Set(exits)], until, maxAttempts: Math.min(RETRY_LIMITS.maxAttempts, Math.max(1, maxRaw)) };
    if (retry && has('restarts')) {
      ctx.issue('warning', 'value-dropped', { field: 'restarts', value: String(o['restarts']) }, p('restarts'), { nodeId: id });
    }
  }
  let blocks: BlockRule | null = null;
  if (has('blocks') && isPlainObject(o['blocks'])) {
    const b = o['blocks'];
    const targets = (Array.isArray(b['targets']) ? b['targets'] : []).map((x) => String(x).trim()).filter(Boolean);
    const hasRange = !!timing.dateEnd || !!timing.duration;
    const activation = b['when'] === 'window' || b['when'] === 'doing' ? b['when'] : hasRange ? 'window' : 'doing';
    if (activation === 'window' && !timing.date) ctx.issue('error', 'block-window-missing', { step: id }, p('blocks', 'when'), { nodeId: id });
    else if (targets.length)
      blocks = {
        targets: [...new Set(targets)].map((t) => (laneIds.has(t) ? { kind: 'line' as const, id: t } : { kind: 'step' as const, id: h.substId(t) })),
        reason: b['reason'] !== undefined && b['reason'] !== null ? String(b['reason']).slice(0, PLAN_LIMITS.label) : null,
        activation,
      };
    if (AUTO_KINDS.has(kind) && blocks) {
      ctx.issue('error', 'block-window-missing', { step: id }, p('blocks'), { nodeId: id });
      blocks = null;
    }
  }
  let exclusive: string | null = null;
  if (has('exclusive')) {
    const raw = String(o['exclusive']).trim();
    if (EXCLUSIVE_KEY_PATTERN.test(raw) && raw.length <= EXCLUSIVE_KEY_MAX) exclusive = raw;
    else {
      exclusive = sanitizeId(raw, EXCLUSIVE_KEY_MAX) || null;
      if (exclusive) ctx.issue('warning', 'id-fixed', { kind: 'exclusive', from: raw, to: exclusive }, p('exclusive'), { nodeId: id });
    }
    if (AUTO_KINDS.has(kind)) {
      ctx.issue('warning', 'value-dropped', { field: 'exclusive', value: raw }, p('exclusive'), { nodeId: id });
      exclusive = null;
    }
  }

  let declared: DeclaredState | null = null;
  if (has('state')) declared = parseState(o['state'], { kind, options, selection, quantity, money, recurrence, retry }, p('state'), h, id);
  // Checklist (APP_CHECKLIST): only steps checked by hand can have one
  let checklist: ChecklistItem[] | null = null;
  if (Array.isArray(o['checklist']) && o['checklist'].length) {
    if (kind === 'milestone' || kind === 'junction' || kind === 'note' || kind === 'decision') ctx.issue('warning', 'checklist-ignored', { step: id }, p('checklist'), { nodeId: id });
    else {
      const read = readChecklist(o['checklist'], uid, p('checklist'), ctx, id);
      checklist = read.items.length ? read.items : null;
      if (checklist && read.done !== null) declared = { ...(declared ?? {}), checklist: read.done };
    }
  }
  if (declared?.checked !== undefined && (kind === 'milestone' || kind === 'junction' || kind === 'note')) {
    // «done» by hand does not make it done (what it requires does): worth a warning, «pending» only a note
    ctx.issue(declared.checked ? 'warning' : 'info', 'state-ignored', { step: id }, p('state'), { nodeId: id });
    declared = null;
  }

  let block: string | null = null;
  if (has('blocked')) {
    const bb = toBool(o['blocked']);
    block = bb === true ? '' : bb === false ? null : String(o['blocked']).slice(0, PLAN_LIMITS.label);
  }

  const description = has('description') ? clip(String(o['description']).trim(), PLAN_LIMITS.description, 'description', p('description'), ctx, id) : null;
  const tags = Array.isArray(o['tags'])
    ? [...new Set(o['tags'].map((x) => String(x).trim().replace(/^#/, '').slice(0, PLAN_LIMITS.tag)).filter(Boolean))].slice(0, PLAN_LIMITS.tags)
    : [];

  const links: LinkRef[] = [];
  if (Array.isArray(o['links']))
    o['links'].slice(0, PLAN_LIMITS.links).forEach((x, i) => {
      const rawUrl = typeof x === 'string' ? x : isPlainObject(x) ? String(x['url'] ?? '') : '';
      if (!rawUrl.trim()) return;
      const { url, fixed } = fixUrl(rawUrl);
      if (!/^(https?:\/\/|mailto:|tel:)/i.test(url) || url.length > PLAN_LIMITS.url) {
        ctx.issue('warning', 'link-invalid', { step: id, value: rawUrl.slice(0, 60) }, p('links', i), { nodeId: id });
        return;
      }
      if (fixed) ctx.issue('info', 'link-fixed', { step: id, from: rawUrl.trim(), to: url }, p('links', i), { nodeId: id });
      links.push({ label: isPlainObject(x) && x['text'] !== undefined ? String(x['text']).slice(0, PLAN_LIMITS.title) : hostOf(url), url });
    });

  const shared = Array.isArray(o['shared_with'])
    ? [...new Set(o['shared_with'].map((x) => String(x).trim()).filter((x) => x && x !== lane))]
    : [];
  for (const s of shared) if (!laneIds.has(s)) ctx.issue('error', 'shared-unknown', { step: id, line: s }, p('shared_with'), { nodeId: id });

  const task: TaskDef = {
    uid,
    id,
    lane,
    shared: shared.filter((s) => laneIds.has(s)),
    title,
    text,
    kind,
    description,
    tags,
    address: has('address') ? String(o['address']).trim().slice(0, PLAN_LIMITS.address) || null : null,
    links,
    contacts: Array.isArray(o['contacts']) ? o['contacts'].slice(0, PLAN_LIMITS.contacts).map((x) => String(x).slice(0, PLAN_LIMITS.contact)) : [],
    req,
    soft: Array.isArray(o['suggested']) ? o['suggested'].map((x) => h.substId(String(x))) : [],
    block,
    blockIf: any([has('blocked_if') ? parseReqField(o['blocked_if'], p('blocked_if'), 'blocked_if', h, id) : null, liftedBlock].filter((x): x is ReqExpr => !!x)),
    restarts: has('restarts') ? h.substId(String(o['restarts'])) : null,
    annotates: has('annotates') ? h.substId(String(o['annotates'])) : null,
    options,
    timing,
    input,
    checklist,
    declared,
    series: null,
    src: path,
    priority,
    group,
    selection,
    quantity,
    money,
    recurrence,
    goal,
    retry,
    blocks,
    exclusive,
  };
  if (task.kind === 'note' && !task.annotates) ctx.issue('warning', 'note-orphan', { step: id }, path, { nodeId: id });
  if (task.restarts && task.kind === 'note') {
    ctx.issue('warning', 'restarts-invalid', { step: id, target: task.restarts }, p('restarts'), { nodeId: id });
    task.restarts = null;
  }

  if (!has('repeat')) return [task];
  return expandSeries(task, o['repeat'], p('repeat'), h, text);
}

const STATUS_WORDS: Readonly<Record<string, ProgressStatus>> = { pending: 'pending', doing: 'doing', done: 'done', cancelled: 'cancelled', failed: 'failed' };

/** Declared progress of a step (format 0.8.3): «state: done | pending | doing | cancelled | failed | <option>» or the detailed object */
function parseState(s: unknown, sc: StateContext, path: SourcePath, h: Helpers, id: string): DeclaredState | null {
  const { ctx } = h;
  const { kind, options } = sc;
  const word = typeof s === 'string' ? normKey(s) : '';
  const instant = (v: unknown, field: string): string | undefined => {
    if (v === undefined || v === null || v === '') return undefined;
    const a = parseFixed(v, [...path, field], `state.${field}`, h, id);
    const d = a ? parseLocal(a.dateOnly ? `${a.iso}T12:00` : a.iso) : null;
    return d ? d.date.toISOString() : undefined;
  };
  const notAllowed = (status: ProgressStatus, at: SourcePath): null => {
    ctx.issue('error', 'state-not-allowed', { step: id, status, type: kind }, at, { nodeId: id });
    return null;
  };
  /** A status word → the declared state of that status (null when the kind does not admit it) */
  const ofStatus = (status: ProgressStatus, at: SourcePath): DeclaredState | null => {
    if (!isStateAllowed(kind, status)) {
      // pending and done of automatic steps are just informative (they follow their requirements)
      if ((status === 'pending' || status === 'done') && (kind === 'milestone' || kind === 'junction' || kind === 'note')) return status === 'done' ? { checked: true } : { checked: false };
      return notAllowed(status, at);
    }
    switch (status) {
      case 'pending':
        return kind === 'decision' ? { choice: null, phase: null } : { checked: false, phase: null };
      case 'doing':
        return { checked: false, phase: 'doing' };
      case 'done':
        if (kind === 'decision') {
          ctx.issue('error', 'state-invalid', { step: id, value: 'done' }, at, { nodeId: id });
          return null;
        }
        return { checked: true, phase: null };
      case 'cancelled':
        return { checked: false, phase: 'cancelled' };
      case 'failed':
        return { checked: false, phase: 'failed' };
    }
  };
  // The option as written or, written in another form, the only option with that form (a text in
  // another script has no form of letters a-z: only the exact text chooses it)
  const sameForm = word ? (options ?? []).filter((x) => normKey(x.label) === word) : [];
  const optionMatch = kind === 'decision' && typeof s === 'string' ? ((options ?? []).find((x) => x.label === stripQuotes(s)) ?? (sameForm.length === 1 ? sameForm[0] : undefined)) : undefined;
  if (optionMatch) return sc.selection === 'multiple' ? { chosen: [optionMatch.label] } : { choice: optionMatch.label };
  if (typeof s === 'string' && STATUS_WORDS[s]) return ofStatus(STATUS_WORDS[s] as ProgressStatus, path);
  // Only the English words (pending, doing, done, cancelled, failed): other words are named to explain the rejection
  if (typeof s === 'boolean') ctx.issue('error', 'value-not-canonical', { field: 'state', value: String(s), expected: s ? 'done' : 'pending' }, path, { nodeId: id });
  else if (typeof s === 'string' && (DONE_WORDS.test(word) || PENDING_WORDS.test(word)))
    ctx.issue('error', 'value-not-canonical', { field: 'state', value: s, expected: DONE_WORDS.test(word) ? 'done' : 'pending' }, path, { nodeId: id });
  if (typeof s === 'boolean' || DONE_WORDS.test(word)) {
    const done = s === true || (typeof s === 'string' && DONE_WORDS.test(word));
    if (kind === 'decision') {
      if (done) {
        ctx.issue('error', 'state-invalid', { step: id, value: String(s) }, path, { nodeId: id });
        return null;
      }
      return { choice: null };
    }
    return { checked: done };
  }
  if (PENDING_WORDS.test(word)) return kind === 'decision' ? { choice: null } : { checked: false };
  if (typeof s === 'string' && kind === 'decision') return { choice: stripQuotes(s) };
  if (typeof s === 'string') {
    ctx.issue('error', 'state-invalid', { step: id, value: s }, path, { nodeId: id });
    return null;
  }
  if (!isPlainObject(s)) return null;
  let declared: DeclaredState = {};
  // status (v0.8.3) and the shorthand done: true/false must agree
  const hb = typeof s['done'] === 'boolean' ? s['done'] : toBool(s['done']);
  if (s['done'] !== undefined && typeof s['done'] !== 'boolean') ctx.issue('error', 'value-not-canonical', { field: 'state.done', value: String(s['done']), expected: String(hb ?? false) }, [...path, 'done'], { nodeId: id });
  const status = typeof s['status'] === 'string' ? STATUS_WORDS[s['status']] : undefined;
  if (status && hb !== null && (hb ? status !== 'done' : status === 'done')) {
    ctx.issue('error', 'state-invalid', { step: id, value: `status: ${status}, done: ${String(hb)}` }, [...path, 'done'], { nodeId: id });
    return null;
  }
  if (status) {
    const st = ofStatus(status, [...path, 'status']);
    if (!st) return null;
    declared = { ...st };
  } else if (hb !== null) {
    if (kind === 'decision' && hb) {
      ctx.issue('error', 'state-invalid', { step: id, value: 'done: true' }, [...path, 'done'], { nodeId: id });
      return null;
    }
    if (kind !== 'decision') declared.checked = hb;
  }
  // Decisions: chosen, discarded and closed (AP2_DEC_RUTAS_MODELO, AP2_DEC_DESCARTAR_MODELO)
  const labels = new Set((options ?? []).map((o) => o.label));
  const optionList = (key: 'chosen' | 'discarded'): string[] | undefined => {
    const v = s[key];
    if (v === undefined || v === null) return undefined;
    const list = (Array.isArray(v) ? v : [v]).map((x) => stripQuotes(String(x)));
    if (kind !== 'decision') {
      ctx.issue('warning', 'state-ignored', { step: id }, [...path, key], { nodeId: id });
      return undefined;
    }
    const out: string[] = [];
    list.forEach((x, i) => {
      if (!labels.has(x)) ctx.issue('error', 'option-unknown', { step: id, decision: id, option: x, options: [...labels].join(', ') }, [...path, key, i], { nodeId: id });
      else if (!out.includes(x)) out.push(x);
    });
    return out;
  };
  if (s['choice'] !== undefined) declared.choice = s['choice'] === null ? null : stripQuotes(String(s['choice']));
  const chosen = optionList('chosen');
  const discarded = optionList('discarded');
  if (kind === 'decision') {
    const picked = [...new Set([...(chosen ?? []), ...(typeof declared.choice === 'string' ? [declared.choice] : [])])];
    if (sc.selection === 'single' && picked.length > 1) {
      ctx.issue('error', 'decision-selection-incompatible', { step: id, chosen: picked.join(', '), selection: 'single' }, [...path, 'chosen'], { nodeId: id });
      return null;
    }
    if (sc.selection === 'multiple') {
      if (picked.length) declared.chosen = picked;
      delete declared.choice;
    } else if (chosen?.length) declared.choice = chosen[0] ?? null;
    if (discarded) {
      const overlap = discarded.filter((x) => picked.includes(x));
      for (const x of overlap) ctx.issue('error', 'decision-discard-overlap', { step: id, option: x }, [...path, 'discarded'], { nodeId: id });
      if (overlap.length) return null;
      declared.discarded = discarded;
    }
    if (s['closed'] !== undefined) {
      if (sc.selection !== 'multiple') ctx.issue('warning', 'value-dropped', { field: 'state.closed', value: String(s['closed']) }, [...path, 'closed'], { nodeId: id });
      else declared.closed = s['closed'] === true;
    }
  }
  if (s['value'] !== undefined) {
    if (s['value'] === null) declared.value = null;
    else {
      const a = parseFixed(s['value'], [...path, 'value'], 'state.value', h, id);
      if (a) declared.value = a.iso;
    }
  }
  const at = instant(s['at'], 'at');
  if (at) {
    declared.doneAt = at;
    if (declared.checked === undefined && declared.phase === undefined && kind !== 'decision') declared.checked = true;
  }
  const startedAt = instant(s['started_at'], 'started_at');
  if (startedAt) {
    declared.startedAt = startedAt;
    if (declared.phase === undefined && declared.checked === undefined && kind !== 'decision') declared.phase = 'doing';
  }
  // Quantities and money (AP2_PARCIAL_MODELO, AP2_DINERO_MODELO)
  if (s['achieved'] !== undefined || s['contributions'] !== undefined) {
    if (!sc.quantity) ctx.issue('warning', 'state-ignored', { step: id }, [...path, s['contributions'] !== undefined ? 'contributions' : 'achieved'], { nodeId: id });
    else {
      const r = readQuantityProgress(s, path);
      reportQuantity(r.problems, [], id, 'state', h);
      declared.contributions = r.contributions;
    }
  }
  if (s['money'] !== undefined) {
    if (!sc.money) ctx.issue('warning', 'state-ignored', { step: id }, [...path, 'money'], { nodeId: id });
    else {
      const r = readMoneyEntries(s['money'], sc.money.currency, [...path, 'money']);
      reportMoney(r.problems, [], id, h);
      declared.money = r.entries;
    }
  }
  // Occurrences of a recurring step (AP2_REC_CUMPLIMIENTO)
  if (Array.isArray(s['occurrences'])) {
    if (!sc.recurrence) ctx.issue('warning', 'state-ignored', { step: id }, [...path, 'occurrences'], { nodeId: id });
    else {
      const results: Record<string, OccurrenceResult> = {};
      s['occurrences'].forEach((raw, i) => {
        const at2: SourcePath = [...path, 'occurrences', i];
        if (!isPlainObject(raw)) return;
        const read = readLocalDateTime(raw['key']);
        const key = read ? formatLocalDateTime(read.local, read.dateOnly) : '';
        const rule = sc.recurrence as RecurrenceRule;
        if (!key || !OCCURRENCE_KEY_PATTERN.test(key) || findOccurrenceIndex(rule, key) === null) {
          ctx.issue('warning', 'recurrence-invalid', { step: id, reason: 'occurrence-unknown', value: String(raw['key'] ?? '') }, [...at2, 'key'], { nodeId: id });
          return;
        }
        if (results[key]) {
          ctx.issue('warning', 'recurrence-invalid', { step: id, reason: 'occurrence-duplicate', value: key }, [...at2, 'key'], { nodeId: id });
          return;
        }
        const st = typeof raw['status'] === 'string' ? STATUS_WORDS[raw['status']] : undefined;
        if (!st) return;
        const when = raw['at'] !== undefined ? instant(raw['at'], `occurrences.${i}.at`) : undefined;
        results[key] = { status: st, at: when ?? null };
      });
      declared.occurrences = results;
    }
  }
  // Attempts of a retry loop (AP2_BUCLE_SALIDA)
  if (Array.isArray(s['attempts'])) {
    if (!sc.retry) ctx.issue('warning', 'state-ignored', { step: id }, [...path, 'attempts'], { nodeId: id });
    else {
      const attempts: AttemptRecord[] = [];
      s['attempts'].forEach((raw, i) => {
        if (!isPlainObject(raw) || typeof raw['n'] !== 'number') return;
        const outcome = raw['outcome'] === 'failed' || raw['outcome'] === 'done' || raw['outcome'] === 'cancelled' ? raw['outcome'] : null;
        if (!outcome) return;
        const when = instant(raw['at'], `attempts.${i}.at`);
        attempts.push({ n: raw['n'], outcome, at: when ?? new Date(0).toISOString() });
      });
      attempts.sort((a, b) => a.n - b.n);
      declared.attempts = attempts;
    }
  }
  return Object.keys(declared).length ? declared : null;
}

function expandSeries(task: TaskDef, r: unknown, path: SourcePath, h: Helpers, text: string): TaskDef[] {
  const { ctx } = h;
  const id = task.id;
  let total = Number.NaN;
  let everyRaw: unknown;
  let chain = true;
  let pattern: string | null = null;
  if (typeof r === 'number') total = r;
  else if (isPlainObject(r)) {
    total = Number(r['times']);
    everyRaw = r['every'];
    chain = toBool(r['chained']) ?? true;
    pattern = r['title'] !== undefined ? String(r['title']).slice(0, PLAN_LIMITS.title) : null;
  }
  if (!Number.isFinite(total) || total < 1) {
    ctx.issue('warning', 'repeat-invalid', { step: id }, path, { nodeId: id });
    return [task];
  }
  total = Math.min(PLAN_LIMITS.repeatTimes, Math.round(total));
  if (task.kind === 'decision' || task.kind === 'note' || task.kind === 'junction') {
    ctx.issue('warning', 'repeat-invalid', { step: id }, path, { nodeId: id });
    return [task];
  }
  let every: DateOffset[] = [];
  if (everyRaw !== undefined && everyRaw !== null && everyRaw !== '') {
    try {
      every = typeof everyRaw === 'number' ? [{ n: everyRaw, unit: 'd' }] : parseDuration(String(everyRaw)).offsets;
    } catch (e) {
      if (!(e instanceof ExprError)) throw e;
      ctx.issue('warning', 'duration-invalid', exprParams(e, { field: 'repeat.every', value: String(everyRaw) }), [...path, 'every'], { nodeId: id });
    }
  }
  const out: TaskDef[] = [];
  for (let n = 1; n <= total; n++) {
    const shift = every.flatMap((o2) => (n > 1 ? [{ n: o2.n * (n - 1), unit: o2.unit }] : []));
    const t2 = { ...task.timing };
    for (const k of Object.keys(t2) as Array<keyof typeof t2>) {
      if (k === 'validity' || k === 'duration') continue;
      t2[k] = shiftDate(t2[k] as DateExpr | null, shift) as never;
    }
    const name = pattern ? pattern.replace(/\{n\}/g, String(n)).replace(/\{total\}/g, String(total)) : `${task.title} (${n}/${total})`;
    out.push({
      ...task,
      uid: deriveUid(task.uid, n),
      id: `${id}_${n}`,
      title: name,
      text: pattern ? name : `${text} (${n}/${total})`,
      req: n === 1 || !chain ? task.req : atom(`${id}_${n - 1}`),
      timing: t2,
      declared: null,
      series: { of: id, n, total },
    });
  }
  out.push({
    ...task,
    kind: 'milestone',
    title: task.title,
    text: `${text}\n(×${total})`,
    req: all(out.map((t) => atom(t.id))),
    timing: { ...EMPTY_TIMING },
    input: null,
    checklist: null,
    declared: null,
    series: null,
  });
  if (task.declared) ctx.issue('warning', 'state-ignored', { step: id }, path, { nodeId: id });
  return out;
}

function parseOptions(v: unknown, path: SourcePath, h: Helpers, nodeId: string): OptionDef[] {
  const out: OptionDef[] = [];
  const one = (rawLabel: string, raw: unknown, p: SourcePath) => {
    const label = stripQuotes(rawLabel).replace(/\s+/g, ' ').trim().slice(0, PLAN_LIMITS.option);
    if (!label) {
      h.ctx.issue('warning', 'option-empty', { step: nodeId }, p, { nodeId });
      return;
    }
    const o = isPlainObject(raw) ? raw : {};
    out.push({
      label,
      note: o['note'] !== undefined ? String(o['note']).slice(0, PLAN_LIMITS.label) : null,
      hard: parseDate(o['expires'], [...p, 'expires'], 'options.expires', h, nodeId),
      exception: o['detour'] !== undefined ? toBool(o['detour']) : null,
    });
  };
  if (Array.isArray(v))
    v.slice(0, PLAN_LIMITS.options).forEach((x, i) => {
      if (typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean') one(typeof x === 'boolean' ? (x ? 'Yes' : 'No') : String(x), null, [...path, i]);
      else if (isPlainObject(x)) {
        if (x['name'] === undefined || x['name'] === null) h.ctx.issue('warning', 'option-empty', { step: nodeId }, [...path, i], { nodeId });
        else one(String(x['name']), x, [...path, i]);
      }
    });
  return out;
}

/* ───────────── Checklists (APP_CHECKLIST) ───────────── */

const CHECK_ID = /^[A-Za-z0-9_-]{1,24}$/;

/**
 * The checklist of a step: items with a stable id (the one written, or one made from the step, the
 * parent and the text: the same file always gives the same ids), at most PLAN_LIMITS.checklistItems
 * items of at most PLAN_LIMITS.checklistText characters. `done`: the items marked done in the file
 * (an item with sub-items marked done marks all of them), or null when the file says nothing.
 */
function readChecklist(list: unknown[], stepUid: string, path: SourcePath, ctx: Ctx, stepId: string): { items: ChecklistItem[]; done: string[] | null } {
  const used = new Set<string>();
  const done = new Set<string>();
  let declaredAny = false;
  let count = 0;
  const walk = (arr: unknown[], at: SourcePath, parent: string, level: number): ChecklistItem[] => {
    const out: ChecklistItem[] = [];
    arr.forEach((raw, i) => {
      const here: SourcePath = [...at, i];
      const obj: Record<string, unknown> = isPlainObject(raw) ? raw : { text: raw };
      const text = String(obj['text'] ?? '').replace(/\s+/g, ' ').trim();
      if (!text) {
        ctx.issue('warning', 'checklist-empty', { step: stepId }, here, { nodeId: stepId });
        return;
      }
      if (count >= PLAN_LIMITS.checklistItems) {
        ctx.once(`checklist-limit:${stepId}`, 'error', 'limit-exceeded', { what: 'checklist', step: stepId, max: PLAN_LIMITS.checklistItems }, here, { nodeId: stepId });
        return;
      }
      count++;
      let cid = typeof obj['id'] === 'string' ? obj['id'].trim() : '';
      if (!CHECK_ID.test(cid) || used.has(cid)) {
        let n = 0;
        do cid = `c${hash32(`${stepUid}|${parent}|${text}|${n++}`).toString(36)}`;
        while (used.has(cid));
      }
      used.add(cid);
      // Deeper levels are not part of the format (the spec reports their «items» as unknown)
      const kids = Array.isArray(obj['items']) && level < PLAN_LIMITS.checklistDepth ? walk(obj['items'], [...here, 'items'], cid, level + 1) : [];
      const item: ChecklistItem = { id: cid, text: text.slice(0, PLAN_LIMITS.checklistText), items: kids };
      if (text.length > PLAN_LIMITS.checklistText) ctx.issue('warning', 'text-truncated', { field: 'checklist', max: PLAN_LIMITS.checklistText }, [...here, 'text'], { nodeId: stepId });
      if (obj['done'] !== undefined) {
        declaredAny = true;
        if (obj['done'] === true) for (const leaf of kids.length ? checklistLeaves(kids) : [cid]) done.add(leaf);
      }
      out.push(item);
    });
    return out;
  };
  const items = walk(list, path, '', 1);
  return { items, done: declaredAny ? [...done] : null };
}
