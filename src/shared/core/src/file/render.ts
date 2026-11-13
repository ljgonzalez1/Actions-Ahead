import { stringify } from 'yaml';
import { DEFAULT_LINE_PRIORITY } from '@plan/config';
import type { NodeRecord } from '../model.ts';
import { formatMoney } from '../quantity/money.ts';
import type { ChecklistItemDoc, GroupDoc, LineDoc, PlanDocument, StateDoc, StepDoc, TabDoc } from './document.ts';
import { renderPrivateSections, type PrivateSections } from './private.ts';
import { GROUP_SPEC, LINE_SPEC, PLAN_SPEC, ROOT_SPEC, STEP_SPEC, TAB_SPEC, TIMELINE_SPEC } from './spec.ts';

/**
 * Canonical document (+ tabs and current progress) → YAML text (the plan format), with the keys in a
 * stable, readable order. Used for downloads, the per-user backups (tasks.<user>.yaml) and the
 * documents for assistants. Attached files are never part of it.
 */

export interface RenderOptions {
  /** Current progress by step uid: every step that is checked by hand gets its «state» */
  states?: Readonly<Record<string, NodeRecord | undefined>>;
  /** Tabs of the account */
  tabs?: readonly TabDoc[];
  /** Tab keys of each line (by line uid) */
  lineTabs?: Readonly<Record<string, readonly string[] | undefined>>;
  /** Comment lines at the top (without «#») */
  header?: readonly string[];
  /** Path of the JSON schema for editors (relative to the file) */
  schemaPath?: string;
  /**
   * Owner-only private sections of a FULL private export (share history, notes, authorised S3
   * references). Never given for assistants, shares or partial downloads.
   */
  privateSections?: PrivateSections | null;
}

/** Same keys, in the order of the specification */
function ordered<T extends object>(obj: T, keys: readonly string[]): T {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    const v = (obj as Record<string, unknown>)[k];
    if (v !== undefined && !(Array.isArray(v) && !v.length && k !== 'lines' && k !== 'steps')) out[k] = v;
  }
  return out as T;
}

const STEP_KEYS = Object.keys(STEP_SPEC.fields);
const TAB_KEYS = Object.keys(TAB_SPEC.fields);
/** Steps that complete by themselves (no «state» is written for them) */
const AUTOMATIC = new Set(['milestone', 'junction', 'note']);
const LINE_KEYS = Object.keys(LINE_SPEC.fields);
const PLAN_KEYS = Object.keys(PLAN_SPEC.fields);
const TIMELINE_KEYS = Object.keys(TIMELINE_SPEC.fields);
const GROUP_KEYS = Object.keys(GROUP_SPEC.fields);
/** Root keys written in a download (an upload's mode and deletions, and the part envelope, are not plan data) */
const ROOT_KEYS = Object.keys(ROOT_SPEC.fields).filter((k) => k !== 'mode' && k !== 'delete' && k !== 'part' && k !== 'end');

const pad = (n: number) => String(n).padStart(2, '0');

/** An instant (ISO, UTC) as the local «YYYY-MM-DD HH:MM» a plan file uses */
function localStamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace('T', ' ');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * «done», «pending», «doing», «cancelled», «failed» or the detailed state (when it was done or
 * started, the options chosen and discarded, the value entered, contributions, money, occurrences,
 * attempts): every progress of the plan format survives an export → import cycle.
 */
function stateOf(step: StepDoc, rec: NodeRecord | undefined): StepDoc['state'] {
  const auto = AUTOMATIC.has(step.type ?? 'task');
  const phase = rec?.phase ?? null;
  if (auto && phase !== 'cancelled' && phase !== 'failed') return undefined;
  const s: StateDoc = {};
  if (phase === 'cancelled' || phase === 'failed') s.status = phase;
  else if (phase === 'doing' && !rec?.checked) s.status = 'doing';
  if (step.type === 'decision') {
    const chosen = [...new Set([...(rec?.chosen ?? []), ...(rec?.choice ? [rec.choice] : [])])];
    if (step.selection === 'multiple') {
      if (chosen.length) s.chosen = chosen;
      if (rec?.closed) s.closed = true;
    } else if (chosen[0]) s.choice = chosen[0];
    if (rec?.discarded?.length) s.discarded = [...rec.discarded];
  } else if (rec?.checked) s.done = true;
  if (rec?.checked && rec.doneAt) s.at = localStamp(rec.doneAt);
  else if ((phase === 'cancelled' || phase === 'failed') && rec?.phaseAt) s.at = localStamp(rec.phaseAt);
  if (rec?.startedAt && (phase === 'doing' || rec.checked)) s.started_at = localStamp(rec.startedAt);
  if (rec?.value) s.value = rec.value;
  if (rec?.contributions?.length) s.contributions = rec.contributions.map((c) => ({ id: c.id, amount: c.amount, ...(c.at ? { at: localStamp(c.at) } : {}), ...(c.note ? { note: c.note } : {}) }));
  if (rec?.money?.length)
    s.money = rec.money.map((e) => ({
      id: e.id,
      kind: e.kind,
      amount: e.original ? formatMoney(e.original.amountMinor, e.original.currency) : formatMoney(e.amountMinor, e.currency),
      ...(e.original ? { currency: e.original.currency, rate: e.original.rate, rate_date: e.original.rateDate } : {}),
      ...(e.at ? { at: localStamp(e.at) } : {}),
      ...(e.note ? { note: e.note } : {}),
    }));
  if (rec?.occurrences && Object.keys(rec.occurrences).length)
    s.occurrences = Object.entries(rec.occurrences)
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([key, r]) => ({ key: key.replace('T', ' '), status: r.status, ...(r.at ? { at: localStamp(r.at) } : {}) }));
  if (rec?.attempts?.length) s.attempts = rec.attempts.map((a) => ({ n: a.n, outcome: a.outcome, at: localStamp(a.at) }));
  if (!Object.keys(s).length) return auto ? undefined : step.type === 'decision' || !rec?.checked ? 'pending' : 'done';
  if (Object.keys(s).length === 1 && s.done) return 'done';
  if (Object.keys(s).length === 1 && s.status) return s.status;
  return s;
}

/** A checklist with «done» on the items done (the progress of the database) */
function withDone(items: Array<string | ChecklistItemDoc>, done: readonly string[] | undefined): Array<string | ChecklistItemDoc> {
  const set = new Set(done ?? []);
  const walk = (list: Array<string | ChecklistItemDoc>): Array<string | ChecklistItemDoc> =>
    list.map((i) => {
      if (typeof i === 'string') return i;
      const { done: _declared, ...rest } = i;
      if (rest.items?.length) return { ...rest, items: walk(rest.items) };
      return rest.id && set.has(rest.id) ? { ...rest, done: true } : rest;
    });
  return walk(items);
}

/** One line as it is written in a file (its steps with their progress, keys in the order of the specification) */
function renderLine(l: LineDoc, opts: RenderOptions): LineDoc {
  const states = opts.states;
  return ordered(
    {
      ...l,
      priority: l.priority ?? DEFAULT_LINE_PRIORITY,
      tabs: opts.lineTabs ? [...(opts.lineTabs[l.uid] ?? [])] : l.tabs,
      steps: l.steps.map((s) => ordered({ ...s, state: states ? stateOf(s, states[s.uid]) : s.state, checklist: states && s.checklist ? withDone(s.checklist, states[s.uid]?.checklist) : s.checklist }, STEP_KEYS)),
    },
    LINE_KEYS,
  );
}

const STRINGIFY = { lineWidth: 0, indent: 2, minContentWidth: 0, flowCollectionPadding: false } as const;

/**
 * The same text as renderYaml, as a sequence of chunks: the root keys before «lines», then every
 * line on its own, then the private sections. Only one line is rendered (and held as YAML) at a time,
 * so a plan of any admitted size can be streamed (the Word for an assistant: «one single DOCX per
 * operation, written as a stream», as the specification asks). Joined, the chunks are exactly
 * renderYaml(doc, opts).
 */
export function* renderYamlChunks(doc: PlanDocument, opts: RenderOptions = {}): Generator<string> {
  const head = [...(opts.schemaPath ? [`# yaml-language-server: $schema=${opts.schemaPath}`] : []), ...(opts.header ?? []).map((h) => `# ${h}`)];
  if (head.length) yield `${head.join('\n')}\n`;
  const root = ordered(
    {
      ...doc,
      format: doc.format,
      plan: ordered(doc.plan, PLAN_KEYS),
      tabs: (opts.tabs ?? doc.tabs ?? []).map((t) => ordered(t, TAB_KEYS)),
      groups: (doc.groups ?? []).map((g) => ordered(g, GROUP_KEYS)),
      timeline: (doc.timeline ?? []).map((t) => ordered(t, TIMELINE_KEYS)),
      lines: doc.lines,
      private: opts.privateSections ? renderPrivateSections(opts.privateSections) : undefined,
    },
    ROOT_KEYS,
  ) as Record<string, unknown>;
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  let seen = false;
  for (const [k, v] of Object.entries(root)) {
    if (k === 'lines') seen = true;
    else (seen ? after : before)[k] = v;
  }
  if (Object.keys(before).length) yield stringify(before, STRINGIFY);
  if (!doc.lines.length) yield 'lines: []\n';
  else {
    yield 'lines:\n';
    for (const l of doc.lines) yield stringify([renderLine(l, opts)], STRINGIFY).replace(/^(?=.)/gm, '  ');
  }
  if (Object.keys(after).length) yield stringify(after, STRINGIFY);
}

export function renderYaml(doc: PlanDocument, opts: RenderOptions = {}): string {
  const lines: LineDoc[] = doc.lines.map((l) => renderLine(l, opts));
  const tabs = (opts.tabs ?? doc.tabs ?? []).map((t) => ordered(t, TAB_KEYS));
  const groups: GroupDoc[] = (doc.groups ?? []).map((g) => ordered(g, GROUP_KEYS));
  const priv = opts.privateSections ? renderPrivateSections(opts.privateSections) : undefined;
  const out = ordered(
    {
      ...doc,
      format: doc.format,
      plan: ordered(doc.plan, PLAN_KEYS),
      tabs,
      groups,
      timeline: (doc.timeline ?? []).map((t) => ordered(t, TIMELINE_KEYS)),
      lines,
      private: priv,
    },
    ROOT_KEYS,
  );
  const head = [
    ...(opts.schemaPath ? [`# yaml-language-server: $schema=${opts.schemaPath}`] : []),
    ...(opts.header ?? []).map((h) => `# ${h}`),
  ];
  const body = stringify(out, { lineWidth: 0, indent: 2, minContentWidth: 0, flowCollectionPadding: false });
  return `${head.length ? `${head.join('\n')}\n` : ''}${body}`;
}

/**
 * A plan as a delivery in parts (REQ_YAML_PARTS_FORMAT): every part a complete YAML with its
 * header («part») and its footer («end», the last key). `parts` comes from splitPlanIntoParts.
 */
export function renderYamlPart(part: Record<string, unknown>, opts: Pick<RenderOptions, 'header' | 'schemaPath'> = {}): string {
  const head = [...(opts.schemaPath ? [`# yaml-language-server: $schema=${opts.schemaPath}`] : []), ...(opts.header ?? []).map((h) => `# ${h}`)];
  const body = stringify(part, { lineWidth: 0, indent: 2, minContentWidth: 0, flowCollectionPadding: false });
  return `${head.length ? `${head.join('\n')}\n` : ''}${body}`;
}
