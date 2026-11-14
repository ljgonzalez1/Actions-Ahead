import { stringify } from 'yaml';
import { DEFAULT_LINE_PRIORITY } from '@plan/config';
import { deriveUid } from '../uid.ts';
import type { NodeRecord } from '../model.ts';
import type { ChecklistItemDoc, LineDoc, PlanDocument, StateDoc, StepDoc, TabDoc } from './document.ts';
import { GROUP_SPEC, LINE_SPEC, PLAN_SPEC, ROOT_SPEC, STEP_SPEC, TAB_SPEC, TIMELINE_SPEC } from './spec.ts';

/**
 * Canonical document (+ tabs and current progress) → YAML text (format 8), with the keys in a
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
const GROUP_KEYS = Object.keys(GROUP_SPEC.fields);
const PLAN_KEYS = Object.keys(PLAN_SPEC.fields);
const TIMELINE_KEYS = Object.keys(TIMELINE_SPEC.fields);
const ROOT_KEYS = Object.keys(ROOT_SPEC.fields).filter((k) => k !== 'mode' && k !== 'remove_lines');

/** «done», «pending» or the detailed state (when it was done, the option chosen, the value entered) */
function stateOf(step: StepDoc, rec: NodeRecord | undefined): StepDoc['state'] {
  if (AUTOMATIC.has(step.type ?? 'task')) return undefined;
  const s: StateDoc = {};
  if (rec?.metrics) s.metrics = rec.metrics;
  if (rec?.phase) s.phase = rec.phase;
  if (step.type === 'decision') {
    const identities = (step.options ?? []).map((o) => typeof o === 'string' ? { uid: deriveUid(step.uid, `option:${o}`), name: o } : { uid: o.uid ?? deriveUid(step.uid, `option:${o.name}`), name: o.name });
    const labels = (uids: readonly string[] | undefined): string[] => (uids ?? []).map((uid) => identities.find((o) => o.uid === uid)?.name).filter((label): label is string => !!label);
    const selected = rec?.choices ? labels(rec.choices) : (rec?.choice ? [rec.choice] : []);
    const discarded = labels(rec?.discarded);
    if (step.selection === 'multiple') {
      if (selected.length) s.choices = selected;
    } else if (selected.length || rec?.choice) s.choice = selected[0] ?? rec?.choice;
    if (discarded.length) s.discarded = discarded;
  } else if (rec?.checked) s.done = true;
  if ((rec?.checked || rec?.choice || rec?.choices?.length) && rec.doneAt) s.at = rec.doneAt;
  if (rec?.value) s.value = rec.value;
  if (!Object.keys(s).length) return 'pending';
  if (Object.keys(s).length === 1 && s.done) return 'done';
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

export function renderYaml(doc: PlanDocument, opts: RenderOptions = {}): string {
  const states = opts.states;
  const lines: LineDoc[] = doc.lines.map((l) =>
    ordered(
      {
        ...l,
        priority: l.priority ?? DEFAULT_LINE_PRIORITY,
        tabs: opts.lineTabs ? [...(opts.lineTabs[l.uid] ?? [])] : l.tabs,
        groups: l.groups?.map((g) => ordered(g, GROUP_KEYS)),
        steps: l.steps.map((s) => ordered({ ...s, state: states ? stateOf(s, states[s.uid]) : s.state, checklist: states && s.checklist ? withDone(s.checklist, states[s.uid]?.checklist) : s.checklist }, STEP_KEYS)),
      },
      LINE_KEYS,
    ),
  );
  const tabs = (opts.tabs ?? doc.tabs ?? []).map((t) => ordered(t, TAB_KEYS));
  const out = ordered(
    {
      ...doc,
      format: doc.format,
      plan: ordered(doc.plan, PLAN_KEYS),
      tabs,
      timeline: (doc.timeline ?? []).map((t) => ordered(t, TIMELINE_KEYS)),
      lines,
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
