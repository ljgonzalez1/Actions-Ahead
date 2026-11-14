import { DEFAULT_LINE_PRIORITY, DEFAULT_WORKDAYS, isGoalHue, LINE_CHROMA, LINE_KEY_MAX, LINE_PRIORITIES, outsideGoalHue, PLAN_LIMITS, STEP_KEY_MAX, TAB_ICONS, TAB_LIMITS, UID_PATTERN, type LinePriority } from '@plan/config';
import { assertMetricsRecord, decimalUnits, unitsText, validateFund, validateMoneySpec, validatePartialSpec, validateQuotaSpec, type FundSpec, type MoneySpec, type PartialSpec, type QuotaSpec } from '../metrics.ts';
import { parseLocal } from '../dates.ts';
import { fold, parseAbsolute, parseDateRange, parseDateString, parseDuration } from '../expr/date.ts';
import { all, any, atom, ExprError, formatReq, hasNot, ID_PATTERN, liftNegations, parseReqLenient, RESERVED_IDS } from '../expr/req.ts';
import type { IssueParams } from '../issues.ts';
import { validTimeZone } from '../timeZone.ts';
import { EMPTY_TIMING, STATE_EXCEPTION_RULES, type ChecklistItem, type DateExpr, type DateOffset, type DeclaredState, type LaneDef, type LinkRef, type NodeKind, type OptionDef, type PlanDefinition, type ReqExpr, type SourcePath, type StateExceptions, type TabDef, type TaskDef, type TimelineDef, type TimelineKind } from '../model.ts';
import { deriveUid, hash32, newUid } from '../uid.ts';
import { checklistLeaves } from '../checklist.ts';
import { hasDistinctOptions } from '../engine/decision.ts';
import { colorFrom } from './color.ts';
import type { Ctx } from './ctx.ts';
import { isPlainObject, normKey, stripQuotes, toBool } from './normalize.ts';
import { colorNotCanonical, dateNotCanonical, durationNotCanonical, reqNotCanonical } from './strict.ts';
import { FORMAT_VERSION, WEEKDAYS, type StepType } from './spec.ts';
import { countBeforeExpansion } from './limitGuards.ts';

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
  timezone?: string;
  ctx: Ctx;
  substDate: (s: string) => string;
  substReq: (s: string) => string;
  substId: (s: string) => string;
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
      at_least: 'at_least', paid_at_least: 'paid_at_least',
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
      if (inner && inner.op === 'atom') {
        const atLeast = o['at_least'] === undefined ? null : String(o['at_least']);
        const paidAtLeast = o['paid_at_least'] === undefined ? null : String(o['paid_at_least']);
        if (atLeast && paidAtLeast) h.ctx.issue('error', 'requires-invalid', { field, value: 'Cannot combine at_least and paid_at_least' }, path, { nodeId });
        parts.push({ op: 'atom', atom: { ...inner.atom, label, strong, ...(atLeast ? { atLeast } : {}), ...(paidAtLeast ? { paidAtLeast } : {}) } });
      }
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

function shiftDate(e: DateExpr | null, shift: DateOffset[], zone?: string): DateExpr | null {
  if (!e || (!shift.length && !zone)) return e;
  if (e.type === 'first') return { ...e, items: e.items.map((i) => shiftDate(i, shift, zone) as DateExpr) };
  const src = shift.length ? `${e.src} ${shift.map((o) => `${o.n < 0 ? '-' : '+'} ${Math.abs(o.n)} ${o.unit}`).join(' ')}` : e.src;
  return { ...e, offsets: [...e.offsets, ...shift], src, ...(zone ? { zone } : {}) };
}

const DONE_WORDS = /^(done|completed?|finished|ok|yes|true|checked|hecho|hecha|listo|lista|completado|completada|terminado|terminada|realizado|si)$/;
const PENDING_WORDS = /^(pending|todo|to_do|open|not_done|no|false|pendiente|por_hacer|abierto|abierta)$/;

/** Kinds of step that cannot be repeated (a «repeat» on them is ignored) */
const NOT_REPEATED = new Set(['decision', 'note', 'junction']);

/**
 * How many steps an entry of «steps» becomes, without building them: 1, or the instances of its
 * «repeat» plus the milestone that keeps its key and requires the whole series (expandSeries)
 */
function instancesOf(o: Record<string, unknown>): number {
  const r = o['repeat'];
  const raw = typeof r === 'number' ? r : isPlainObject(r) ? Number(r['times']) : Number.NaN;
  if (!Number.isFinite(raw) || raw < 1 || NOT_REPEATED.has(String(o['type'] ?? ''))) return 1;
  return Math.min(PLAN_LIMITS.repeatTimes, Math.round(raw)) + 1;
}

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
  const h0: Helpers = { ctx, substDate: ident, substReq: ident, substId: ident };
  let start: string | null = null;
  if (planObj['start'] !== undefined) {
    const a = parseFixed(planObj['start'], ['plan', 'start'], 'plan.start', h0);
    if (a) start = a.iso;
  }
  const rawTimeZone = planObj['timezone'];
  const timezone = validTimeZone(rawTimeZone) ? rawTimeZone : undefined;
  if (rawTimeZone !== undefined && !timezone) ctx.issue('fatal', 'value-not-allowed', { field: 'timezone', value: String(rawTimeZone) }, ['plan', 'timezone']);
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

  // Group identities are separate from task identities. Existing task UIDs have precedence,
  // so an invalid or duplicated group UID cannot unexpectedly change a step's progress key.
  for (const { raw, path } of rawLanes) {
    if (!Array.isArray(raw['groups'])) continue;
    raw['groups'].forEach((item, i) => {
      if (!isPlainObject(item)) return;
      const groupPath: SourcePath = [...path, 'groups', i];
      takeUid(item['uid'], 'group', groupPath, String(item['name'] ?? ''));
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
    timezone,
    ctx,
    substReq: mkSubst(pairs),
    substDate: mkSubst(pairs.filter(([a]) => !reservedRenames.has(a))),
    substId: (s: string) => renames.get(s.trim()) ?? s.trim(),
  };

  /* Steps — 2nd pass: conversion */
  const laneIds = new Set(rawLanes.map((l) => l.id));
  const tasks: TaskDef[] = [];
  // Counted before building anything: a plan over the limit is not built at all (memory of the server)
  const counts = (function* () { for (const r of rawTasks) yield instancesOf(r.o); })();
  const { allowed: stepsAllowed } = countBeforeExpansion(counts, maxSteps);
  if (!stepsAllowed) {
    // The validator reports the total number of requested instances without constructing them.
    // Keep existing exact-count diagnostics for callers even though the guard stops early.
    const requested = rawTasks.reduce((sum, item) => sum + instancesOf(item.o), 0);
    ctx.issue('error', 'limit-exceeded', { what: 'steps', count: requested, max: maxSteps });
  }
  else for (const r of rawTasks) tasks.push(...convertStep(r.o, r.id, r.uid, r.lane, r.path, h, laneIds));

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
  const funds: FundSpec[] = [];
  for (const [i, raw] of (Array.isArray(planObj['funds']) ? planObj['funds'] : []).entries()) {
    try {
      const fund = raw as FundSpec;
      const normalized: FundSpec = { ...fund, decimals: fund.decimals ?? new Intl.NumberFormat('en', { style: 'currency', currency: fund.currency }).resolvedOptions().maximumFractionDigits };
      validateFund(normalized);
      if (funds.some((f) => f.id === normalized.id)) throw new Error('Duplicate fund key');
      funds.push(normalized);
    } catch (e) { ctx.issue('error', 'state-invalid', { step: 'plan', value: `funds: ${(e as Error).message}` }, ['plan', 'funds', i]); }
  }
  for (const task of tasks) {
    if (task.money) {
      try { validateMoneySpec(task.money, funds); } catch (e) { ctx.issue('error', 'state-invalid', { step: task.id, value: `money: ${(e as Error).message}` }, task.src ? [...task.src, 'money'] : []); }
    }
    if (task.declared?.metrics) {
      try { assertMetricsRecord(task, task.declared.metrics, funds); } catch (e) { ctx.issue('error', 'state-invalid', { step: task.id, value: `state.metrics: ${(e as Error).message}` }, task.src ? [...task.src, 'state', 'metrics'] : []); }
    }
  }
  const planStart = start ?? `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  if (!start) fixes.push({ path: ['plan', 'start'], key: 'start', value: planStart });
  return {
    definition: {
      format: FORMAT_VERSION,
      uid: planUid,
      title: planObj['title'] !== undefined ? String(planObj['title']).slice(0, PLAN_LIMITS.title) : '',
      subtitle: planObj['subtitle'] !== undefined ? String(planObj['subtitle']).slice(0, PLAN_LIMITS.title) : null,
      start: planStart,
      ...(timezone ? { timezone } : {}),
      objective: planObj['goal'] !== undefined && planObj['goal'] !== null ? h.substId(String(planObj['goal'])) : null,
      workdays: workdays.length ? workdays : [...DEFAULT_WORKDAYS],
      holidays: [...new Set(holidays)].sort(),
      funds,
      tabs,
      lanes,
      tasks,
      timeline,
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

  const group = o['group'];
  const container = isPlainObject(group) && group['container'] === true;
  const parent = isPlainObject(group) && typeof group['parent'] === 'string' ? group['parent'] : null;
  const groupOrder = isPlainObject(group) && typeof group['order'] === 'number' ? group['order'] : null;
  if (parent !== null && !UID_PATTERN.test(parent))
    ctx.issue('error', 'value-not-allowed', { step: id, field: 'group.parent', value: parent }, p('group', 'parent'), { nodeId: id });
  let kind: NodeKind;
  if (has('type')) kind = KIND_MAP[String(o['type']) as StepType] ?? 'task';
  else if (container) kind = 'milestone';
  else if (has('options')) {
    kind = 'decision';
    ctx.once(`type-decision`, 'info', 'type-inferred', { step: id, type: 'decision' }, path, { nodeId: id });
  } else if (has('annotates')) {
    kind = 'note';
    ctx.once(`type-note`, 'info', 'type-inferred', { step: id, type: 'note' }, path, { nodeId: id });
  } else kind = 'task';
  if (container && (kind !== 'milestone' || has('repeat')))
    ctx.issue('error', 'value-not-allowed', { step: id, field: 'group.container', value: String(o['type'] ?? 'repeat') }, p('group', 'container'), { nodeId: id });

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

  const options: OptionDef[] | null = has('options') ? parseOptions(o['options'], p('options'), h, id, uid) : null;
  const selection = o['selection'] === 'multiple' ? 'multiple' : 'single';
  if (has('selection') && o['selection'] !== 'single' && o['selection'] !== 'multiple') ctx.issue('error', 'state-invalid', { step: id, value: String(o['selection']) }, p('selection'), { nodeId: id });
  if (has('selection') && kind !== 'decision') ctx.issue('error', 'state-invalid', { step: id, value: 'selection on a non-decision' }, p('selection'), { nodeId: id });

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

  let declared: DeclaredState | null = null;
  if (has('state')) declared = parseState(o['state'], kind, options, p('state'), h, id);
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

  /** Read controlled destinations and exclusive resources without converting UIDs to mutable keys. */
  const parsedWindow = (obj: Record<string, unknown>, field: 'blocks' | 'xor') => {
    const when = obj['when'] === undefined ? 'doing' as const : obj['when'];
    if (when !== 'doing' && when !== 'window') ctx.issue('error', 'state-invalid', { step: id, value: `${field}.when` }, p(field, 'when'), { nodeId: id });
    const from = obj['from'] !== undefined ? parseDate(obj['from'], p(field, 'from'), `${field}.from`, h, id) : null;
    const until = obj['until'] !== undefined ? parseDate(obj['until'], p(field, 'until'), `${field}.until`, h, id) : null;
    if (when === 'window' && (!from || !until)) ctx.issue('error', 'state-invalid', { step: id, value: `${field} requires from and until` }, p(field), { nodeId: id });
    if (when === 'doing' && (from || until)) ctx.issue('error', 'state-invalid', { step: id, value: `${field}: doing must not specify from/until` }, p(field), { nodeId: id });
    return { when: when === 'window' ? 'window' as const : 'doing' as const, from, until };
  };
  let blocks: TaskDef['blocks'] = null;
  if (has('blocks')) {
    const value = o['blocks'];
    if (!isPlainObject(value) || !Array.isArray(value['targets']) || value['targets'].length === 0 || value['targets'].length > 256) ctx.issue('error', 'state-invalid', { step: id, value: 'blocks.targets' }, p('blocks'), { nodeId: id });
    else {
      const targets: NonNullable<TaskDef['blocks']>['targets'] = [];
      value['targets'].forEach((raw, i) => {
        if (!isPlainObject(raw) || Object.keys(raw).length !== 1 || (raw['step'] === undefined) === (raw['line'] === undefined)) {
          ctx.issue('error', 'state-invalid', { step: id, value: 'blocks.targets' }, p('blocks', 'targets', i), { nodeId: id }); return;
        }
        const kind = raw['step'] === undefined ? 'line' : 'step';
        const target = raw[kind];
        if (typeof target !== 'string' || !/^[A-Za-z0-9]{64}$/.test(target)) {
          ctx.issue('error', 'state-invalid', { step: id, value: 'blocks target UID' }, p('blocks', 'targets', i), { nodeId: id }); return;
        }
        targets.push({ kind, uid: target });
      });
      const reason = typeof value['reason'] === 'string' ? clip(value['reason'], PLAN_LIMITS.label, 'blocks.reason', p('blocks', 'reason'), ctx, id) : '';
      blocks = { targets, reason, ...parsedWindow(value, 'blocks') };
    }
  }
  let xor: TaskDef['xor'] = null;
  if (has('xor')) {
    const value = o['xor'];
    if (!isPlainObject(value) || typeof value['group'] !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value['group'])) ctx.issue('error', 'state-invalid', { step: id, value: 'xor.group' }, p('xor'), { nodeId: id });
    else xor = { group: value['group'], ...parsedWindow(value, 'xor') };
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

  const quantitative = <T>(field: 'quota' | 'partial' | 'money', normalize: (value: any) => T, validate: (spec: T) => void): T | null => {
    if (!has(field)) return null;
    try { const spec = normalize(o[field]); validate(spec); return spec; }
    catch (e) { ctx.issue('error', 'state-invalid', { step: id, value: `${field}: ${(e as Error).message}` }, p(field), { nodeId: id }); return null; }
  };
  const quota = quantitative<QuotaSpec>('quota', (v) => ({ ...v, periods: v.periods ?? [] }), validateQuotaSpec);
  const partial = quantitative<PartialSpec>('partial', (v) => ({ ...v, decimals: v.decimals ?? 0, thresholds: v.thresholds ?? [] }), validatePartialSpec);
  const money = quantitative<MoneySpec>('money', (v) => ({ ...v, min: v.min ?? '0', max: v.max ?? unitsText(decimalUnits(v.required, 6) * 2n, 6), step: v.step ?? '1' }), (v) => {
    if (!v.fund || !v.currency || !v.required) throw new Error('Missing fund, currency or required amount');
  });
  if ([quota, partial, money].filter(Boolean).length > 1) ctx.issue('error', 'state-invalid', { step: id, value: 'Choose one of quota, partial, or money per step' }, path, { nodeId: id });
  if ((quota || partial || money) && !['task', 'wait', 'doc', 'cloud'].includes(kind)) ctx.issue('error', 'state-invalid', { step: id, value: 'Quantitative progress only applies to checkable steps' }, path, { nodeId: id });
  const task: TaskDef = {
    ...(typeof o['priority'] === 'string' && (LINE_PRIORITIES as readonly string[]).includes(o['priority']) ? { priority: o['priority'] as LinePriority } : {}),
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
    blocks,
    xor,
    blockIf: any([has('blocked_if') ? parseReqField(o['blocked_if'], p('blocked_if'), 'blocked_if', h, id) : null, liftedBlock].filter((x): x is ReqExpr => !!x)),
    restarts: has('restarts') ? h.substId(String(o['restarts'])) : null,
    annotates: has('annotates') ? h.substId(String(o['annotates'])) : null,
    options,
    selection,
    timing,
    input,
    checklist,
    quota, partial, money,
    declared,
    series: null,
    src: path,
  };
  if (task.kind === 'note' && !task.annotates) ctx.issue('warning', 'note-orphan', { step: id }, path, { nodeId: id });
  if (task.restarts && task.kind === 'note') {
    ctx.issue('warning', 'restarts-invalid', { step: id, target: task.restarts }, p('restarts'), { nodeId: id });
    task.restarts = null;
  }

  if (!has('repeat')) return [task];
  return expandSeries(task, o['repeat'], p('repeat'), h, text);
}

function parseState(s: unknown, kind: NodeKind, options: OptionDef[] | null, path: SourcePath, h: Helpers, id: string): DeclaredState | null {
  const { ctx } = h;
  const word = typeof s === 'string' ? normKey(s) : '';
  const doneAt = (v: unknown): string | undefined => {
    if (v === undefined || v === null || v === '') return undefined;
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/.test(v) && Number.isFinite(Date.parse(v))) return new Date(v).toISOString();
    const a = parseFixed(v, [...path, 'at'], 'state.at', h, id);
    const d = a ? parseLocal(a.dateOnly ? `${a.iso}T12:00` : a.iso, h.timezone) : null;
    return d ? d.date.toISOString() : undefined;
  };
  // The option as written or, written in another form, the only option with that form (a text in
  // another script has no form of letters a-z: only the exact text chooses it)
  const sameForm = word ? (options ?? []).filter((x) => normKey(x.label) === word) : [];
  const optionMatch = kind === 'decision' && typeof s === 'string' ? ((options ?? []).find((x) => x.label === stripQuotes(s)) ?? (sameForm.length === 1 ? sameForm[0] : undefined)) : undefined;
  if (optionMatch && s !== 'pending' && s !== 'done') return { choice: optionMatch.label };
  // Only «done» and «pending» (in English): other words are named to explain the rejection
  if (typeof s === 'boolean') ctx.issue('error', 'value-not-canonical', { field: 'state', value: String(s), expected: s ? 'done' : 'pending' }, path, { nodeId: id });
  else if (typeof s === 'string' && (DONE_WORDS.test(word) || PENDING_WORDS.test(word)) && s !== 'done' && s !== 'pending')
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
  if (PENDING_WORDS.test(word)) return kind === 'decision' ? { choice: null, phase: null } : { checked: false, phase: null };
  if (typeof s === 'string' && kind === 'decision') return { choice: stripQuotes(s) };
  if (typeof s === 'string') {
    ctx.issue('error', 'state-invalid', { step: id, value: s }, path, { nodeId: id });
    return null;
  }
  if (isPlainObject(s)) {
    const declared: DeclaredState = {};
    if (s['metrics'] !== undefined) {
      if (!isPlainObject(s['metrics'])) ctx.issue('error', 'state-invalid', { step: id, value: 'state.metrics must be an object' }, [...path, 'metrics'], { nodeId: id });
      else declared.metrics = s['metrics'] as DeclaredState['metrics'];
    }
    if (s['phase'] === 'doing' || s['phase'] === 'cancelled') {
      if (s['done'] === true || typeof s['choice'] === 'string' || s['at'] || ['note', 'milestone', 'junction'].includes(kind)) {
        ctx.issue('error', 'state-invalid', { step: id, value: s['phase'] }, [...path, 'phase'], { nodeId: id });
      } else {
        declared.phase = s['phase'];
        declared.checked = false;
        if (kind === 'decision') declared.choice = null;
      }
    }
    const hb = typeof s['done'] === 'boolean' ? s['done'] : toBool(s['done']);
    if (s['done'] !== undefined && typeof s['done'] !== 'boolean') ctx.issue('error', 'value-not-canonical', { field: 'state.done', value: String(s['done']), expected: String(hb ?? false) }, [...path, 'done'], { nodeId: id });
    if (hb !== null) declared.checked = hb;
    if (s['choice'] !== undefined) declared.choice = s['choice'] === null ? null : stripQuotes(String(s['choice']));
    for (const field of ['choices', 'discarded'] as const) {
      const raw = s[field];
      if (raw === undefined) continue;
      if (!Array.isArray(raw) || raw.length > PLAN_LIMITS.options || !raw.every((x) => typeof x === 'string')) {
        ctx.issue('error', 'state-invalid', { step: id, value: `state.${field}` }, [...path, field], { nodeId: id });
      } else declared[field] = [...new Set(raw)];
    }
    if (declared.choices && declared.choice !== undefined) ctx.issue('error', 'state-invalid', { step: id, value: 'state.choice and state.choices cannot both be present' }, path, { nodeId: id });
    if (declared.choices?.some((x) => declared.discarded?.includes(x))) ctx.issue('error', 'state-invalid', { step: id, value: 'selected and discarded option overlap' }, path, { nodeId: id });
    if (kind !== 'decision' && (declared.choices || declared.discarded)) ctx.issue('error', 'state-invalid', { step: id, value: 'option state on a non-decision' }, path, { nodeId: id });
    if (s['value'] !== undefined) {
      if (s['value'] === null) declared.value = null;
      else {
        const a = parseFixed(s['value'], [...path, 'value'], 'state.value', h, id);
        if (a) declared.value = a.iso;
      }
    }
    const startedAt = doneAt(s['started_at']);
    if (startedAt) declared.startedAt = startedAt;
    const at = doneAt(s['at']);
    if (at) {
      declared.doneAt = at;
      if (declared.checked === undefined && kind !== 'decision') declared.checked = true;
    }
    if (declared.timerPaused && (declared.checked || kind === 'decision' || ['note', 'milestone', 'junction'].includes(kind)))
      ctx.issue('error', 'state-invalid', { step: id, value: 'timer_paused' }, [...path, 'timer_paused'], { nodeId: id });
    return Object.keys(declared).length ? declared : null;
  }
  return null;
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
  const extended = isPlainObject(r) ? r : {};
  const zone = extended['timezone'];
  const timezone = validTimeZone(zone) ? zone : undefined;
  if (zone !== undefined && !timezone) ctx.issue('fatal', 'value-not-allowed', { field: 'repeat.timezone', value: String(zone), step: id }, [...path, 'timezone'], { nodeId: id });
  const successes = extended['successes'];
  const goal = typeof successes === 'number' && Number.isSafeInteger(successes) && successes >= 1 && successes <= total ? successes : null;
  if (successes !== undefined && goal === null || extended['closes'] !== undefined && goal === null)
    ctx.issue('error', 'repeat-invalid', { step: id }, path, { nodeId: id });
  if (goal !== null && extended['chained'] === undefined) chain = false;
  const overrides = new Map<number, { value: Record<string, unknown>; path: SourcePath }>();
  if (Array.isArray(extended['occurrences'])) for (const [index, occurrence] of extended['occurrences'].entries()) {
    const at = [...path, 'occurrences', index];
    const n = isPlainObject(occurrence) ? occurrence['n'] : null;
    if (!isPlainObject(occurrence) || typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1 || n > total || overrides.has(n))
      ctx.issue('error', 'repeat-invalid', { step: id }, at, { nodeId: id });
    else overrides.set(n, { value: occurrence, path: at });
  }
  const closes = goal !== null ? shiftDate(parseDate(extended['closes'], [...path, 'closes'], 'repeat.closes', h, id), [], timezone) : null;
  const out: TaskDef[] = [];
  for (let n = 1; n <= total; n++) {
    const shift = every.flatMap((o2) => (n > 1 ? [{ n: o2.n * (n - 1), unit: o2.unit }] : []));
    const t2 = { ...task.timing };
    for (const k of Object.keys(t2) as Array<keyof typeof t2>) {
      if (k === 'validity' || k === 'duration') continue;
      t2[k] = shiftDate(t2[k] as DateExpr | null, shift, timezone) as never;
    }
    const occurrence = overrides.get(n);
    let declared: DeclaredState | null = null;
    if (occurrence) {
      const override = occurrence.value['date'];
      if (override !== undefined) {
        t2.date = shiftDate(parseDate(isPlainObject(override) ? override['from'] : override, [...occurrence.path, 'date'], 'date', h, id), [], timezone);
        t2.dateEnd = isPlainObject(override) ? shiftDate(parseDate(override['to'], [...occurrence.path, 'date', 'to'], 'date.to', h, id), [], timezone) : null;
      }
      if (occurrence.value['state'] !== undefined) declared = parseState(occurrence.value['state'], task.kind, null, [...occurrence.path, 'state'], timezone ? { ...h, timezone } : h, id);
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
      declared,
      series: { of: id, n, total },
    });
  }
  out.push({
    ...task,
    kind: 'milestone',
    title: task.title,
    text: `${text}\n(×${total})`,
    req: goal !== null ? task.req : all(out.map((t) => atom(t.id))),
    ...(goal !== null ? { successGoal: { required: goal, opportunities: out.map((t) => t.id), closes } } : {}),
    quantity: undefined,
    funds: undefined,
    amounts: undefined,
    timing: { ...EMPTY_TIMING },
    input: null,
    checklist: null,
    quota: null, partial: null, money: null,
    declared: null,
    series: null,
  });
  if (task.declared) ctx.issue('warning', 'state-ignored', { step: id }, path, { nodeId: id });
  return out;
}

function parseOptions(v: unknown, path: SourcePath, h: Helpers, nodeId: string, decisionUid: string): OptionDef[] {
  const out: OptionDef[] = [];
  const one = (rawLabel: string, raw: unknown, p: SourcePath) => {
    const label = stripQuotes(rawLabel).replace(/\s+/g, ' ').trim().slice(0, PLAN_LIMITS.option);
    if (!label) {
      h.ctx.issue('warning', 'option-empty', { step: nodeId }, p, { nodeId });
      return;
    }
    const o = isPlainObject(raw) ? raw : {};
    const optionUid = typeof o['uid'] === 'string' && /^[A-Za-z0-9]{64}$/.test(o['uid']) ? o['uid'] : deriveUid(decisionUid, `option:${label}`);
    if (o['uid'] !== undefined && optionUid !== o['uid']) h.ctx.issue('error', 'state-invalid', { step: nodeId, value: 'invalid option UID' }, [...p, 'uid'], { nodeId });
    out.push({
      uid: optionUid,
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
