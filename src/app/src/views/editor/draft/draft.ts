import { BLOCK_ACTIVATIONS, EXCLUSIVE_KEY_MAX, EXCLUSIVE_KEY_PATTERN, GROUP_LIMITS, PLAN_LIMITS, PRIORITY_LEVELS, QUANTITY_LIMITS, STEP_KEY_MAX, type BlockActivation, type DecisionSelection, type Priority } from '@plan/config';
import { canMoveGroup, isCurrencyCode, newUid, formatMoney, readDecimal, type CompiledPlan, type Evaluation, type Intent, type PlanNode } from '@plan/core';
import { suggestStepKey, type EditOp, type StepPatch } from '@plan/core/edit';
import { sanitizeId, slugWords, type GroupDoc, type PlanDocument, type RequirementDoc, type StepDoc, type StepFields, type StepType } from '@plan/core/file';
import { cleanLine, cleanList, cleanText, cleanUrl } from '../../../lib/sanitize.ts';
import { docFromRows, rowsFromDoc, type CheckRow } from '../ChecklistEditor.tsx';
import { dateFromDoc, dateToDoc, durationFromDoc, durationToDoc, EMPTY_DATE, reqFromExpr, reqToDoc, same, type DateValue, type DurationValue, type ReqValue } from '../model.ts';
import { analyzeCardinalityChange, resolveToSingleIntent } from '../../sheet/decisionModel.ts';
import { readAmount } from '../../ui/controls/moneyModel.ts';

/**
 * AP2_EDITOR_BASE: the one typed draft of a step, shared by the simple (guided) and the advanced
 * (direct) mode. Both modes read and write the same object with the same `updateDraft`, are checked
 * by the same rules (`validateDraft` + the core check of the edit) and save through the same
 * command (`buildDraftCommand` → checkEdit → applyEdit), so they can create and edit exactly the
 * same things. Values that a mode does not show at the moment (the options of a step that stopped
 * being a decision, a date range turned off…) stay in the draft and come back when shown again; only
 * what applies to the step is sent.
 *
 * Steps are chosen by key in requirements (as the document writes them); boxes and blocking targets
 * are chosen by uid and written as keys when the command is built, so a rename elsewhere never
 * breaks the draft.
 */

export type EditorMode = 'simple' | 'advanced';
export const EDITOR_MODES: readonly EditorMode[] = ['simple', 'advanced'];
/** The device preference value (offline area: `editorMode`, a short token; absent = simple) */
export const readEditorMode = (v: string | null | undefined): EditorMode => (v === 'advanced' ? 'advanced' : 'simple');

export type PriorityChoice = 'inherit' | Priority;
export type MoneyModeChoice = 'payment' | 'funds';

export interface OptionRow {
  name: string;
  note: string;
  expires: DateValue;
  detour: boolean;
}

export interface LinkRow {
  text: string;
  url: string;
}

export interface MoneyDraft {
  on: boolean;
  currency: string;
  /** As typed (kept while invalid) */
  amount: string;
  mode: MoneyModeChoice;
}

export interface QuantityDraft {
  on: boolean;
  unit: string;
  required: string;
}

export interface BlocksDraft {
  on: boolean;
  /** Uids of the lines and steps it blocks */
  targets: string[];
  reason: string;
  /** '' = the default of the format (window for a step with a range, else doing) */
  when: '' | BlockActivation;
}

/** A new box created with the step (AP2_SUBOBJ_EDITOR) */
export interface NewGroupDraft {
  on: boolean;
  name: string;
  /** Uid of the box that contains it ('' = top level) */
  parent: string;
  uid: string;
}

export interface NodeDraft {
  kind: 'create' | 'edit';
  /** The step's uid (proposed for a new one: the same for the checks and the save) */
  uid: string;
  title: string;
  type: StepType;
  /** Uid of its line ('' = not chosen yet) */
  line: string;
  key: string;
  label: string;
  description: string;
  priority: PriorityChoice;
  /** Uid of its box ('' = none) */
  group: string;
  newGroup: NewGroupDraft;
  /** New step: it becomes the goal of its line */
  goal: boolean;
  req: ReqValue;
  suggested: string[];
  shared: string[];
  restarts: string;
  annotates: string;
  /** New step: keys of the steps that will need it */
  dependents: string[];
  options: OptionRow[];
  selection: DecisionSelection;
  /** Reducing a decision to one route with several chosen: the route that stays */
  keepRoute: string;
  dateRange: boolean;
  date: DateValue;
  dateTo: DateValue;
  duration: DurationValue;
  notBefore: DateValue;
  due: DateValue;
  deadline: DateValue;
  auto: DateValue;
  expFrom: DateValue;
  expTo: DateValue;
  validity: DurationValue;
  money: MoneyDraft;
  quantity: QuantityDraft;
  blocks: BlocksDraft;
  exclusive: string;
  inputOn: boolean;
  inputLabel: string;
  inputRequired: boolean;
  inputMin: DateValue;
  inputMax: DateValue;
  inputHelp: string;
  repeatOn: boolean;
  repeatTimes: string;
  repeatEvery: DurationValue;
  repeatChained: boolean;
  repeatTitle: string;
  blockedOn: boolean;
  blockedReason: string;
  blockedIf: string;
  address: string;
  links: LinkRow[];
  contacts: string[];
  tags: string;
  checklist: CheckRow[];
  /** New step: files added once it exists */
  files: File[];
  /** Texts typed but not added yet (an option, a tag): kept when the mode changes */
  pending: { option: string; tag: string };
}

/** What the draft needs from the plan */
export interface DraftContext {
  plan: CompiledPlan;
  doc: PlanDocument;
  ev?: Evaluation | null;
}

/** Steps checked by hand can have a checklist */
export const CHECKLIST_TYPES: ReadonlySet<StepType> = new Set<StepType>(['task', 'wait', 'document', 'uncertainty']);
const DEFAULT_REPEAT = '2';
const DEFAULT_CURRENCY = 'CLP';
const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

/** A new box key from its name («Papeles del banco» → PAPELES_DEL_BANCO, or _2…) */
export function suggestGroupKey(doc: PlanDocument, name: string): string {
  const WORDS = 3;
  const taken = new Set((doc.groups ?? []).map((g) => g.id));
  let base = slugWords(name, WORDS) || sanitizeId(name) || 'GROUP';
  if (!/^[A-Z]/.test(base)) base = `G_${base}`;
  base = base.slice(0, STEP_KEY_MAX);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `_${n}`;
    const key = `${base.slice(0, STEP_KEY_MAX - suffix.length)}${suffix}`;
    if (!taken.has(key)) return key;
  }
}

const groupByUid = (doc: PlanDocument, uid: string): GroupDoc | undefined => (doc.groups ?? []).find((g) => g.uid === uid);
const groupByKey = (doc: PlanDocument, key: string | undefined): GroupDoc | undefined => (key ? (doc.groups ?? []).find((g) => g.id === key) : undefined);

/** Uid of a line or step by its key (blocking targets are written as keys) */
function uidOfTarget(plan: CompiledPlan, key: string): string | null {
  const lane = plan.lanes.find((l) => l.id === key && !l.synthetic);
  if (lane) return lane.uid;
  return plan.nodes[key]?.uid ?? null;
}
function keyOfTarget(plan: CompiledPlan, uid: string): string | null {
  const lane = plan.lanes.find((l) => l.uid === uid && !l.synthetic);
  if (lane) return lane.id;
  return plan.uidToId[uid] ?? null;
}

/** Values of a request to create a step from another place (calendar, menus…) */
export interface DraftSeed {
  title?: string;
  type?: StepType;
  line?: string | null;
  group?: string | null;
  /** Local day YYYY-MM-DD */
  date?: string;
  /** Local time HH:MM */
  time?: string;
  endDate?: string;
  endTime?: string;
  allDay?: boolean;
  /** «45 min», «2 h» */
  duration?: string;
}

const emptyDate = (): DateValue => ({ ...EMPTY_DATE });

/** A blank draft for a new step */
export function createDraft(ctx: DraftContext, seed: DraftSeed = {}): NodeDraft {
  const lanes = ctx.plan.lanes.filter((l) => !l.synthetic && !l.archived);
  const line = seed.line && lanes.some((l) => l.uid === seed.line) ? seed.line : lanes.length === 1 ? (lanes[0]?.uid ?? '') : '';
  const at = (day?: string, time?: string): DateValue => (day ? (time && !seed.allDay ? { ...EMPTY_DATE, mode: 'time', day, time } : { ...EMPTY_DATE, mode: 'day', day }) : emptyDate());
  const ranged = !!seed.date && (!!seed.endDate || !!seed.endTime) && !(seed.endDate === seed.date && !seed.endTime);
  return {
    kind: 'create',
    uid: newUid(),
    title: seed.title ?? '',
    type: seed.type ?? 'task',
    line,
    key: '',
    label: '',
    description: '',
    priority: 'inherit',
    group: seed.group ?? '',
    newGroup: { on: false, name: '', parent: '', uid: newUid() },
    goal: false,
    req: { mode: 'all', items: [], text: '' },
    suggested: [],
    shared: [],
    restarts: '',
    annotates: '',
    dependents: [],
    options: [],
    selection: 'single',
    keepRoute: '',
    dateRange: ranged,
    date: at(seed.date, seed.time),
    dateTo: ranged ? at(seed.endDate ?? seed.date, seed.endTime) : emptyDate(),
    duration: durationFromDoc(seed.duration),
    notBefore: emptyDate(),
    due: emptyDate(),
    deadline: emptyDate(),
    auto: emptyDate(),
    expFrom: emptyDate(),
    expTo: emptyDate(),
    validity: durationFromDoc(undefined),
    money: { on: false, currency: DEFAULT_CURRENCY, amount: '', mode: 'payment' },
    quantity: { on: false, unit: '', required: '' },
    blocks: { on: false, targets: [], reason: '', when: '' },
    exclusive: '',
    inputOn: false,
    inputLabel: '',
    inputRequired: false,
    inputMin: emptyDate(),
    inputMax: emptyDate(),
    inputHelp: '',
    repeatOn: false,
    repeatTimes: DEFAULT_REPEAT,
    repeatEvery: durationFromDoc(undefined),
    repeatChained: false,
    repeatTitle: '',
    blockedOn: false,
    blockedReason: '',
    blockedIf: '',
    address: '',
    links: [],
    contacts: [],
    tags: '',
    checklist: [],
    files: [],
    pending: { option: '', tag: '' },
  };
}

/** The draft of an existing step (null when it is not in the document) */
export function draftFromStep(ctx: DraftContext, uid: string): NodeDraft | null {
  let found: { step: StepDoc; line: string } | null = null;
  for (const l of ctx.doc.lines) for (const st of l.steps) if (st.uid === uid) found = { step: st, line: l.uid };
  if (!found) return null;
  const d = found.step;
  const key = ctx.plan.uidToId[uid];
  const node: PlanNode | null = key ? (ctx.plan.nodes[key] ?? null) : null;
  const range = d.date && typeof d.date === 'object' && !Array.isArray(d.date) ? d.date : null;
  const exp = d.expected;
  const input = d.input && typeof d.input === 'object' ? d.input : d.input ? { label: typeof d.input === 'string' ? d.input : '' } : null;
  const repeat = typeof d.repeat === 'number' ? { times: d.repeat } : (d.repeat ?? null);
  const base = createDraft(ctx);
  return {
    ...base,
    kind: 'edit',
    uid,
    title: d.title,
    type: d.type ?? 'task',
    line: found.line,
    key: d.id,
    label: d.label ?? '',
    description: d.description ?? '',
    priority: d.priority ?? 'inherit',
    group: groupByKey(ctx.doc, d.group)?.uid ?? '',
    req: node ? reqFromExpr(node.req) : base.req,
    suggested: d.suggested ?? [],
    shared: d.shared_with ?? [],
    restarts: d.restarts ?? '',
    annotates: d.annotates ?? '',
    options: (d.options ?? []).map((o) => (typeof o === 'string' ? { name: o, note: '', expires: emptyDate(), detour: false } : { name: o.name, note: o.note ?? '', expires: dateFromDoc(o.expires), detour: !!o.detour })),
    selection: d.selection ?? 'single',
    dateRange: !!range,
    date: range ? dateFromDoc(range.from) : dateFromDoc(typeof d.date === 'string' ? d.date : undefined),
    dateTo: range ? dateFromDoc(range.to) : emptyDate(),
    duration: durationFromDoc(d.duration),
    notBefore: dateFromDoc(d.not_before),
    due: dateFromDoc(d.due),
    deadline: dateFromDoc(d.deadline),
    auto: dateFromDoc(d.auto_complete),
    expFrom: dateFromDoc(typeof exp === 'string' ? exp : exp?.from),
    expTo: dateFromDoc(typeof exp === 'object' ? exp?.to : undefined),
    validity: durationFromDoc(d.validity),
    money: d.money ? { on: true, currency: d.money.currency, amount: String(d.money.amount), mode: d.money.mode ?? 'payment' } : base.money,
    quantity: d.quantity ? { on: true, unit: d.quantity.unit, required: String(d.quantity.required) } : base.quantity,
    blocks: d.blocks ? { on: true, targets: d.blocks.targets.map((k) => uidOfTarget(ctx.plan, k)).filter((x): x is string => !!x), reason: d.blocks.reason ?? '', when: d.blocks.when ?? '' } : base.blocks,
    exclusive: d.exclusive ?? '',
    inputOn: !!input,
    inputLabel: input?.label ?? '',
    inputRequired: !!(input && 'required' in input && input.required),
    inputMin: dateFromDoc(input && 'min' in input ? input.min : undefined),
    inputMax: dateFromDoc(input && 'max' in input ? input.max : undefined),
    inputHelp: input && 'help' in input ? (input.help ?? '') : '',
    repeatOn: !!repeat,
    repeatTimes: repeat ? String(repeat.times) : DEFAULT_REPEAT,
    repeatEvery: durationFromDoc(repeat && 'every' in repeat ? repeat.every : undefined),
    repeatChained: !!(repeat && 'chained' in repeat && repeat.chained),
    repeatTitle: repeat && 'title' in repeat ? (repeat.title ?? '') : '',
    blockedOn: d.blocked !== undefined && d.blocked !== false,
    blockedReason: typeof d.blocked === 'string' ? d.blocked : '',
    blockedIf: typeof d.blocked_if === 'string' ? d.blocked_if : d.blocked_if ? JSON.stringify(d.blocked_if) : '',
    address: d.address ?? '',
    links: (d.links ?? []).map((l) => (typeof l === 'string' ? { text: '', url: l } : { text: l.text ?? '', url: l.url })),
    contacts: d.contacts ?? [],
    tags: (d.tags ?? []).join(', '),
    checklist: rowsFromDoc(d.checklist),
  };
}

/** Changes some fields of the draft (the one reducer of both modes) */
export function updateDraft(d: NodeDraft, patch: Partial<NodeDraft>): NodeDraft {
  return { ...d, ...patch };
}

/* ───────────── Draft → document fields ───────────── */

export type DraftFields = Partial<Omit<StepFields, 'state'>>;

/** An exact money amount as the document writes it (null: invalid) */
export function readMoneyDraft(m: MoneyDraft): { currency: string; amount: string; mode: MoneyModeChoice } | null {
  const currency = m.currency.trim().toUpperCase();
  if (!isCurrencyCode(currency)) return null;
  const r = readAmount(m.amount, currency);
  if (!r.ok || r.minor <= 0) return null;
  return { currency, amount: formatMoney(r.minor, currency), mode: m.mode };
}

/** A quantity as the document writes it (null: invalid) */
export function readQuantityDraft(q: QuantityDraft): { unit: string; required: number } | null {
  const unit = cleanLine(q.unit, QUANTITY_LIMITS.unit);
  const d = readDecimal(q.required.trim().replace(',', '.'));
  if (!unit || !d.ok || d.negative || d.frac.length > QUANTITY_LIMITS.decimals) return null;
  const n = Number(`${d.int}.${d.frac || '0'}`);
  return n > 0 && n <= QUANTITY_LIMITS.max ? { unit, required: n } : null;
}

/** Key of the box the step goes to: a new one, an existing one or none */
function groupKeyOf(d: NodeDraft, ctx: DraftContext): string | undefined {
  if (d.newGroup.on && d.newGroup.name.trim()) return suggestGroupKey(ctx.doc, cleanLine(d.newGroup.name, GROUP_LIMITS.name));
  return d.group ? groupByUid(ctx.doc, d.group)?.id : undefined;
}

/** The document fields the draft stands for (undefined = not set) */
export function draftToFields(f: NodeDraft, ctx: DraftContext): DraftFields {
  const date = f.dateRange
    ? first(dateToDoc(f.date))
      ? { from: first(dateToDoc(f.date)) as string, ...(first(dateToDoc(f.dateTo)) ? { to: first(dateToDoc(f.dateTo)) } : {}) }
      : undefined
    : first(dateToDoc(f.date)) !== undefined
      ? dateToDoc(f.date)
      : undefined;
  const expFrom = first(dateToDoc(f.expFrom));
  const expTo = first(dateToDoc(f.expTo));
  const times = Number.parseInt(f.repeatTimes, 10);
  const money = f.money.on ? readMoneyDraft(f.money) : null;
  const quantity = f.quantity.on ? readQuantityDraft(f.quantity) : null;
  const targets = f.blocks.on ? f.blocks.targets.map((u) => keyOfTarget(ctx.plan, u)).filter((x): x is string => !!x) : [];
  const exclusive = cleanLine(f.exclusive, EXCLUSIVE_KEY_MAX).toUpperCase();
  const out: DraftFields = {
    title: cleanLine(f.title, PLAN_LIMITS.title),
    type: f.type,
    id: f.key ? cleanLine(f.key, STEP_KEY_MAX).toUpperCase() : undefined,
    label: cleanLine(f.label, PLAN_LIMITS.label) || undefined,
    description: cleanText(f.description, PLAN_LIMITS.description) || undefined,
    priority: f.priority === 'inherit' ? undefined : f.priority,
    group: groupKeyOf(f, ctx),
    requires: f.type === 'note' ? undefined : reqToDoc(f.req.mode === 'text' ? { ...f.req, text: cleanLine(f.req.text, PLAN_LIMITS.expression) } : f.req),
    suggested: f.suggested.length ? f.suggested : undefined,
    shared_with: f.shared.length ? f.shared : undefined,
    restarts: f.restarts || undefined,
    annotates: f.type === 'note' ? f.annotates || undefined : undefined,
    options:
      f.type === 'decision' && f.options.some((o) => o.name.trim())
        ? f.options
            .filter((o) => o.name.trim())
            .slice(0, PLAN_LIMITS.options)
            .map((o) => {
              const name = cleanLine(o.name, PLAN_LIMITS.option);
              const expires = first(dateToDoc(o.expires));
              const note = cleanLine(o.note, PLAN_LIMITS.label);
              return note || expires || o.detour ? { name, ...(note ? { note } : {}), ...(expires ? { expires } : {}), ...(o.detour ? { detour: true } : {}) } : name;
            })
        : undefined,
    // The format's default is «single»: only «multiple» is written
    selection: f.type === 'decision' && f.selection === 'multiple' ? 'multiple' : undefined,
    date: date as DraftFields['date'],
    duration: durationToDoc(f.duration),
    not_before: dateToDoc(f.notBefore),
    due: dateToDoc(f.due),
    deadline: dateToDoc(f.deadline),
    auto_complete: dateToDoc(f.auto),
    expected: expFrom || expTo ? { ...(expFrom ? { from: expFrom } : {}), ...(expTo ? { to: expTo } : {}) } : undefined,
    validity: durationToDoc(f.validity),
    money: money && f.type !== 'decision' && f.type !== 'note' ? money : undefined,
    quantity: quantity && !money && f.type !== 'decision' && f.type !== 'note' ? quantity : undefined,
    blocks: targets.length ? { targets, ...(cleanLine(f.blocks.reason, PLAN_LIMITS.label) ? { reason: cleanLine(f.blocks.reason, PLAN_LIMITS.label) } : {}), ...(f.blocks.when ? { when: f.blocks.when } : {}) } : undefined,
    exclusive: exclusive && EXCLUSIVE_KEY_PATTERN.test(exclusive) ? exclusive : undefined,
    input: f.inputOn
      ? {
          label: cleanLine(f.inputLabel, PLAN_LIMITS.label),
          ...(f.inputRequired ? { required: true } : {}),
          ...(first(dateToDoc(f.inputMin)) ? { min: first(dateToDoc(f.inputMin)) } : {}),
          ...(first(dateToDoc(f.inputMax)) ? { max: first(dateToDoc(f.inputMax)) } : {}),
          ...(f.inputHelp.trim() ? { help: cleanLine(f.inputHelp, PLAN_LIMITS.label) } : {}),
        }
      : undefined,
    repeat:
      f.repeatOn && times > 1
        ? {
            times: Math.min(times, PLAN_LIMITS.repeatTimes),
            ...(durationToDoc(f.repeatEvery) ? { every: durationToDoc(f.repeatEvery) } : {}),
            ...(f.repeatChained ? { chained: true } : {}),
            ...(f.repeatTitle.trim() ? { title: cleanLine(f.repeatTitle, PLAN_LIMITS.title) } : {}),
          }
        : undefined,
    blocked: f.blockedOn ? cleanLine(f.blockedReason, PLAN_LIMITS.label) || true : undefined,
    blocked_if: cleanLine(f.blockedIf, PLAN_LIMITS.expression) || undefined,
    address: cleanLine(f.address, PLAN_LIMITS.address) || undefined,
    links: f.links.some((l) => l.url.trim())
      ? f.links
          .map((l) => ({ text: cleanLine(l.text, PLAN_LIMITS.label), url: cleanUrl(l.url, PLAN_LIMITS.url) }))
          .filter((l) => l.url)
          .slice(0, PLAN_LIMITS.links)
          .map((l) => (l.text ? l : l.url))
      : undefined,
    contacts: f.contacts
      .map((c) => cleanLine(c, PLAN_LIMITS.contact))
      .filter(Boolean)
      .slice(0, PLAN_LIMITS.contacts),
    tags: cleanList(f.tags, PLAN_LIMITS.tag, PLAN_LIMITS.tags),
    checklist: CHECKLIST_TYPES.has(f.type) ? docFromRows(f.checklist) : undefined,
  };
  if (!out.contacts?.length) out.contacts = undefined;
  if (!out.tags?.length) out.tags = undefined;
  return out;
}

/** Only what changed (null removes a field) */
export function patchOf(before: DraftFields, after: DraftFields): StepPatch {
  const set: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof DraftFields>) {
    if (!same(before[k], after[k])) set[k] = after[k] ?? null;
  }
  return set as StepPatch;
}

/** Drops the undefined values (what the server receives) */
function definedOnly<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

/* ───────────── The command ───────────── */

export interface DraftCommand {
  /** Intents sent first (resolving a decision's routes before it becomes single) */
  intents: Intent[];
  ops: EditOp[];
  uid: string;
  key: string;
  lineUid: string;
}

/**
 * The command both modes save: the edit operations of the draft (and, for a decision reduced to one
 * route with several chosen, the intent that keeps the chosen route first). Null when there is
 * nothing to send yet (no title, no line, nothing changed).
 */
export function buildDraftCommand(d: NodeDraft, base: NodeDraft | null, ctx: DraftContext): DraftCommand | null {
  const fields = draftToFields(d, ctx);
  if (!fields.title || !d.line) return null;
  const ops: EditOp[] = [];
  const intents: Intent[] = [];
  const newGroupKey = d.newGroup.on && d.newGroup.name.trim() ? fields.group : undefined;
  if (newGroupKey) {
    const parent = d.newGroup.parent ? groupByUid(ctx.doc, d.newGroup.parent)?.id : undefined;
    ops.push({ op: 'group.create', uid: d.newGroup.uid, group: { id: newGroupKey, name: cleanLine(d.newGroup.name, GROUP_LIMITS.name), ...(parent ? { parent } : {}) } });
  }
  if (d.kind === 'create') {
    const key = fields.id && !ctx.plan.nodes[fields.id] ? fields.id : suggestStepKey(ctx.doc, fields.title);
    ops.push({ op: 'step.create', uid: d.uid, line: d.line, step: { ...definedOnly(fields), id: key, title: fields.title } });
    // What depends on this: the new step joins their requirements (notes neither wait nor are waited for)
    for (const id of d.type === 'note' ? [] : d.dependents) {
      const node = ctx.plan.nodes[id];
      if (!node) continue;
      const current = ctx.doc.lines.flatMap((l) => l.steps).find((x) => x.uid === node.uid)?.requires;
      const next: RequirementDoc = current === undefined ? key : Array.isArray(current) ? [...current, key] : [current, key];
      ops.push({ op: 'step.update', uid: node.uid, set: { requires: next } });
    }
    if (d.goal) ops.push({ op: 'line.update', uid: d.line, set: { goal: key } });
    return { intents, ops, uid: d.uid, key, lineUid: d.line };
  }
  const before = base ? draftToFields(base, ctx) : {};
  const set = patchOf(before, fields);
  if (Object.keys(set).length) ops.push({ op: 'step.update', uid: d.uid, set });
  if (base && d.line !== base.line) ops.push({ op: 'step.move', uid: d.uid, line: d.line });
  // AP2_DEC_RUTAS_UI: several routes chosen and the decision becomes single: keep the route chosen first
  const key = ctx.plan.uidToId[d.uid] ?? d.key;
  if (base && d.type === 'decision' && base.selection === 'multiple' && d.selection === 'single' && ctx.ev && d.keepRoute) {
    const change = analyzeCardinalityChange(ctx.plan, ctx.ev, key, 'single');
    if (change.needsResolution) intents.push(resolveToSingleIntent(key, d.keepRoute));
  }
  if (!ops.length) return null;
  return { intents, ops, uid: d.uid, key, lineUid: d.line };
}

/* ───────────── Problems of the draft (said next to their field) ───────────── */

/** Fields of the draft (an element id `ed-<field>` focuses it) */
export type DraftField =
  | 'title'
  | 'type'
  | 'line'
  | 'key'
  | 'group'
  | 'newGroup'
  | 'priority'
  | 'description'
  | 'goal'
  | 'req'
  | 'suggested'
  | 'shared'
  | 'restarts'
  | 'annotates'
  | 'dependents'
  | 'options'
  | 'selection'
  | 'date'
  | 'dateTo'
  | 'duration'
  | 'notBefore'
  | 'due'
  | 'deadline'
  | 'auto'
  | 'expected'
  | 'validity'
  | 'money'
  | 'quantity'
  | 'blocks'
  | 'exclusive'
  | 'checklist'
  | 'address'
  | 'links'
  | 'contacts'
  | 'tags'
  | 'label'
  | 'input'
  | 'repeat'
  | 'blocked'
  | 'blockedIf'
  | 'files';

export type DraftProblemCode =
  | 'title-missing'
  | 'line-missing'
  | 'options-missing'
  | 'option-pending'
  | 'tag-pending'
  | 'money-currency'
  | 'money-amount'
  | 'quantity-unit'
  | 'quantity-amount'
  | 'blocks-targets'
  | 'blocks-self'
  | 'exclusive-key'
  | 'group-name'
  | 'group-cycle'
  | 'route-to-keep'
  | 'dependent-also-required'
  | 'priority-invalid';

export interface DraftProblem {
  field: DraftField;
  code: DraftProblemCode;
  severity: 'error' | 'warning';
  params: Record<string, string | number>;
}

/** The draft's own checks (the plan rules come from the core check of the edit) */
export function validateDraft(d: NodeDraft, ctx: DraftContext): DraftProblem[] {
  const out: DraftProblem[] = [];
  const add = (field: DraftField, code: DraftProblemCode, severity: DraftProblem['severity'] = 'error', params: Record<string, string | number> = {}) => out.push({ field, code, severity, params });
  if (!cleanLine(d.title, PLAN_LIMITS.title)) add('title', 'title-missing');
  if (!d.line || !ctx.plan.lanes.some((l) => l.uid === d.line && !l.synthetic)) add('line', 'line-missing');
  if (d.priority !== 'inherit' && !PRIORITY_LEVELS.includes(d.priority)) add('priority', 'priority-invalid');
  if (d.type === 'decision' && !d.options.some((o) => o.name.trim())) add('options', 'options-missing');
  const pendingOption = cleanLine(d.pending.option, PLAN_LIMITS.option);
  if (d.type === 'decision' && pendingOption && !d.options.some((o) => o.name.trim() === pendingOption)) add('options', 'option-pending', 'warning', { text: pendingOption });
  const pendingTag = cleanLine(d.pending.tag, PLAN_LIMITS.tag);
  if (pendingTag) add('tags', 'tag-pending', 'warning', { text: pendingTag });
  if (d.money.on && d.type !== 'decision' && d.type !== 'note') {
    const currency = d.money.currency.trim().toUpperCase();
    if (!isCurrencyCode(currency)) add('money', 'money-currency', 'error', { value: d.money.currency });
    else {
      const r = readAmount(d.money.amount, currency);
      if (!r.ok || r.minor <= 0) add('money', 'money-amount', 'error', { value: d.money.amount, currency, decimals: r.ok ? -1 : r.error === 'decimals' ? r.decimals : -1 });
    }
  }
  if (d.quantity.on && !d.money.on && d.type !== 'decision' && d.type !== 'note') {
    if (!cleanLine(d.quantity.unit, QUANTITY_LIMITS.unit)) add('quantity', 'quantity-unit');
    else if (!readQuantityDraft(d.quantity)) add('quantity', 'quantity-amount', 'error', { value: d.quantity.required, decimals: QUANTITY_LIMITS.decimals });
  }
  if (d.blocks.on) {
    if (!d.blocks.targets.length) add('blocks', 'blocks-targets');
    if (d.blocks.targets.includes(d.uid) || d.blocks.targets.includes(d.line)) add('blocks', 'blocks-self');
    if (d.blocks.when && !BLOCK_ACTIVATIONS.includes(d.blocks.when)) add('blocks', 'blocks-targets');
  }
  const xor = d.exclusive.trim();
  if (xor && (!EXCLUSIVE_KEY_PATTERN.test(xor.toUpperCase()) || xor.length > EXCLUSIVE_KEY_MAX)) add('exclusive', 'exclusive-key', 'error', { value: xor, max: EXCLUSIVE_KEY_MAX });
  if (d.newGroup.on) {
    if (!cleanLine(d.newGroup.name, GROUP_LIMITS.name)) add('newGroup', 'group-name');
  }
  // A dependent that is also a requirement would be a circle
  const required = new Set(d.req.items.map((i) => i.step));
  for (const k of d.kind === 'create' ? d.dependents : []) if (required.has(k)) add('dependents', 'dependent-also-required', 'error', { step: ctx.plan.nodes[k]?.title ?? k });
  // AP2_DEC_RUTAS_UI: reducing the cardinality with several routes chosen needs the route that stays
  if (d.kind === 'edit' && d.type === 'decision' && d.selection === 'single' && ctx.ev) {
    const key = ctx.plan.uidToId[d.uid];
    const node = key ? ctx.plan.nodes[key] : undefined;
    if (key && node?.selection === 'multiple') {
      const change = analyzeCardinalityChange(ctx.plan, ctx.ev, key, 'single');
      if (change.needsResolution && !change.branches.some((b) => b.option === d.keepRoute)) add('selection', 'route-to-keep', 'error', { n: change.branches.length });
    }
  }
  return out;
}

/** Can box `group` (uid) go inside `parent` (uid, '' = top level)? Never into itself or a descendant */
export function canPlaceGroup(ctx: DraftContext, group: string, parent: string): boolean {
  const g = groupByUid(ctx.doc, group);
  if (!g) return false;
  const p = parent ? groupByUid(ctx.doc, parent) : null;
  if (parent && !p) return false;
  return canMoveGroup(ctx.plan.groups ?? {}, g.id, p?.id ?? null);
}
