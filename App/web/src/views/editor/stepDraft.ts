/** Canonical typed Step draft. Guided and advanced modes (create and update) use the same
 * form, serialisation, validation and edit operation builder. Never store the mode in this draft. */
import { PLAN_LIMITS, STEP_KEY_MAX, type LinePriority } from '@plan/config';
import { deriveUid, parseReqString, type PlanNode, type QuotaSpec, type PartialSpec, type MoneySpec } from '@plan/core';
import { suggestLineKey, suggestStepKey, type EditOp, type StepPatch } from '@plan/core/edit';
import type { PlanDocument, RequirementDoc, StepDoc, StepFields, StepType } from '@plan/core/file';
import { cleanLine, cleanList, cleanText, cleanUrl } from '../../lib/sanitize.ts';
import { docFromRows, rowsFromDoc, type CheckRow } from './checklistModel.ts';
import { dateFromDoc, dateToDoc, durationFromDoc, durationToDoc, EMPTY_DATE, reqFromExpr, reqToDoc, same, type DateValue, type DurationValue, type ReqValue } from './model.ts';

/** Step kinds that support a checklist. */
const CHECKLIST_TYPES = new Set<StepType>(['task', 'wait', 'document', 'uncertainty']);

interface OptionRow {
  uid: string;
  name: string;
  note: string;
  expires: DateValue;
  detour: boolean;
}

interface LinkRow {
  text: string;
  url: string;
}

export interface Form {
  title: string;
  type: StepType;
  priority: LinePriority | '';
  line: string;
  /** UI placement and new sibling container are draft state, not step schema fields. */
  container: string;
  newGroupName: string;
  newGroupParent: string;
  newLineName: string;
  /** Initial line-tab membership, persisted atomically with a newly created line. */
  newLineTabs: string[];
  makeGoal: boolean;
  key: string;
  label: string;
  description: string;
  req: ReqValue;
  suggested: string[];
  /** During creation: existing steps which must depend on the new step. */
  dependents: string[];
  shared: string[];
  restarts: string;
  annotates: string;
  options: OptionRow[];
  selection: 'single' | 'multiple';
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
  blockTargets: string[];
  blockReason: string;
  blockWhen: 'doing' | 'window';
  blockFrom: DateValue;
  blockUntil: DateValue;
  xorGroup: string;
  xorWhen: 'doing' | 'window';
  xorFrom: DateValue;
  xorUntil: DateValue;
  address: string;
  links: LinkRow[];
  contacts: string[];
  tags: string;
  metricKind: 'none' | 'quota' | 'partial' | 'money';
  quota: QuotaSpec;
  partial: PartialSpec;
  money: MoneySpec;
  /** The optional checklist (APP_CHECKLIST), as rows with their level */
  checklist: CheckRow[];
}

const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);
const DEFAULT_REPEAT = '2';

export function toForm(doc: StepDoc | null, node: PlanNode | null, line: string): Form {
  const d = doc;
  const range = d?.date && typeof d.date === 'object' && !Array.isArray(d.date) ? d.date : null;
  const exp = d?.expected;
  const input = d?.input && typeof d.input === 'object' ? d.input : d?.input ? { label: typeof d.input === 'string' ? d.input : '' } : null;
  const repeat = typeof d?.repeat === 'number' ? { times: d.repeat } : (d?.repeat ?? null);
  return {
    title: d?.title ?? '',
    type: d?.type ?? 'task',
    priority: d?.priority ?? '',
    line,
    container: d?.group ?? '',
    newGroupName: '',
    newGroupParent: '',
    newLineName: '',
    newLineTabs: [],
    makeGoal: false,
    key: d?.id ?? '',
    label: d?.label ?? '',
    description: d?.description ?? '',
    req: node ? reqFromExpr(node.req) : { mode: 'all', items: [], text: '' },
    suggested: d?.suggested ?? [],
    dependents: [],
    shared: d?.shared_with ?? [],
    restarts: d?.restarts ?? '',
    annotates: d?.annotates ?? '',
    options: (d?.options ?? []).map((o) => (typeof o === 'string' ? { uid: deriveUid(d?.uid ?? '', `option:${o}`), name: o, note: '', expires: { ...EMPTY_DATE }, detour: false } : { uid: o.uid ?? deriveUid(d?.uid ?? '', `option:${o.name}`), name: o.name, note: o.note ?? '', expires: dateFromDoc(o.expires), detour: !!o.detour })),
    selection: d?.selection ?? 'single',
    dateRange: !!range,
    date: range ? dateFromDoc(range.from) : dateFromDoc(typeof d?.date === 'string' ? d.date : undefined),
    dateTo: range ? dateFromDoc(range.to) : { ...EMPTY_DATE },
    duration: durationFromDoc(d?.duration),
    notBefore: dateFromDoc(d?.not_before),
    due: dateFromDoc(d?.due),
    deadline: dateFromDoc(d?.deadline),
    auto: dateFromDoc(d?.auto_complete),
    expFrom: dateFromDoc(typeof exp === 'string' ? exp : exp?.from),
    expTo: dateFromDoc(typeof exp === 'object' ? exp?.to : undefined),
    validity: durationFromDoc(d?.validity),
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
    blockedOn: d?.blocked !== undefined && d.blocked !== false,
    blockedReason: typeof d?.blocked === 'string' ? d.blocked : '',
    blockedIf: typeof d?.blocked_if === 'string' ? d.blocked_if : d?.blocked_if ? JSON.stringify(d.blocked_if) : '',
    blockTargets: (d?.blocks?.targets ?? []).map((target) => target.step ? `step:${target.step}` : `line:${target.line}`),
    blockReason: d?.blocks?.reason ?? '',
    blockWhen: d?.blocks?.when ?? 'doing',
    blockFrom: dateFromDoc(d?.blocks?.from),
    blockUntil: dateFromDoc(d?.blocks?.until),
    xorGroup: d?.xor?.group ?? '',
    xorWhen: d?.xor?.when ?? 'doing',
    xorFrom: dateFromDoc(d?.xor?.from),
    xorUntil: dateFromDoc(d?.xor?.until),
    address: d?.address ?? '',
    links: (d?.links ?? []).map((l) => (typeof l === 'string' ? { text: '', url: l } : { text: l.text ?? '', url: l.url })),
    contacts: d?.contacts ?? [],
    tags: (d?.tags ?? []).join(', '),
    checklist: rowsFromDoc(d?.checklist),
    metricKind: d?.quota ? 'quota' : d?.partial ? 'partial' : d?.money ? 'money' : 'none',
    quota: d?.quota ?? { required: 1, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', opportunities: [{ id: 'try_1', label: 'Attempt 1' }], periods: [] },
    partial: d?.partial ?? { required: '1', unit: 'units', decimals: 0, thresholds: [] },
    money: d?.money ?? { fund: '', currency: 'CLP', required: '1', min: '0', max: '2', step: '1' },
  };
}

type Fields = Partial<Omit<StepFields, 'state'>>;

/** The document fields the form stands for (undefined = not set) */
export function toFields(f: Form): Fields {
  const date = f.dateRange ? (first(dateToDoc(f.date)) ? { from: first(dateToDoc(f.date)) as string, ...(first(dateToDoc(f.dateTo)) ? { to: first(dateToDoc(f.dateTo)) } : {}) } : undefined) : first(dateToDoc(f.date)) !== undefined ? dateToDoc(f.date) : undefined;
  const expFrom = first(dateToDoc(f.expFrom));
  const expTo = first(dateToDoc(f.expTo));
  const times = Number.parseInt(f.repeatTimes, 10);
  const out: Fields = {
    title: cleanLine(f.title, PLAN_LIMITS.title),
    type: f.type,
    priority: f.priority || undefined,
    id: f.key ? cleanLine(f.key, STEP_KEY_MAX).toUpperCase() : undefined,
    label: cleanLine(f.label, PLAN_LIMITS.label) || undefined,
    description: cleanText(f.description, PLAN_LIMITS.description) || undefined,
    requires: reqToDoc(f.req.mode === 'text' ? { ...f.req, text: cleanLine(f.req.text, PLAN_LIMITS.expression) } : f.req),
    suggested: f.suggested.length ? f.suggested : undefined,
    shared_with: f.shared.length ? f.shared : undefined,
    restarts: f.restarts || undefined,
    annotates: f.type === 'note' ? f.annotates || undefined : undefined,
    selection: f.type === 'decision' ? f.selection : undefined,
    options:
      f.type === 'decision' && f.options.some((o) => o.name.trim())
        ? f.options
            .filter((o) => o.name.trim())
            .slice(0, PLAN_LIMITS.options)
            .map((o) => {
              const name = cleanLine(o.name, PLAN_LIMITS.option);
              const expires = first(dateToDoc(o.expires));
              const note = cleanLine(o.note, PLAN_LIMITS.label);
              return { uid: o.uid, name, ...(note ? { note } : {}), ...(expires ? { expires } : {}), ...(o.detour ? { detour: true } : {}) };
            })
        : undefined,
    date: date as Fields['date'],
    duration: durationToDoc(f.duration),
    not_before: dateToDoc(f.notBefore),
    due: dateToDoc(f.due),
    deadline: dateToDoc(f.deadline),
    auto_complete: dateToDoc(f.auto),
    expected: expFrom || expTo ? { ...(expFrom ? { from: expFrom } : {}), ...(expTo ? { to: expTo } : {}) } : undefined,
    validity: durationToDoc(f.validity),
    input: f.inputOn
      ? {
          label: cleanLine(f.inputLabel, PLAN_LIMITS.label),
          ...(f.inputRequired ? { required: true } : {}),
          ...(first(dateToDoc(f.inputMin)) ? { min: first(dateToDoc(f.inputMin)) } : {}),
          ...(first(dateToDoc(f.inputMax)) ? { max: first(dateToDoc(f.inputMax)) } : {}),
          ...(f.inputHelp.trim() ? { help: cleanLine(f.inputHelp, PLAN_LIMITS.label) } : {}),
        }
      : undefined,
    repeat: f.repeatOn && times > 1 ? { times: Math.min(times, PLAN_LIMITS.repeatTimes), ...(durationToDoc(f.repeatEvery) ? { every: durationToDoc(f.repeatEvery) } : {}), ...(f.repeatChained ? { chained: true } : {}), ...(f.repeatTitle.trim() ? { title: cleanLine(f.repeatTitle, PLAN_LIMITS.title) } : {}) } : undefined,
    blocked: f.blockedOn ? cleanLine(f.blockedReason, PLAN_LIMITS.label) || true : undefined,
    blocked_if: cleanLine(f.blockedIf, PLAN_LIMITS.expression) || undefined,
    blocks: f.blockTargets.length ? {
      targets: f.blockTargets.map((ref) => ref.startsWith('step:') ? { step: ref.slice(5) } : { line: ref.slice(5) }),
      ...(f.blockReason.trim() ? { reason: cleanLine(f.blockReason, PLAN_LIMITS.label) } : {}),
      when: f.blockWhen,
      ...(f.blockWhen === 'window' ? { ...(first(dateToDoc(f.blockFrom)) ? { from: first(dateToDoc(f.blockFrom)) } : {}), ...(first(dateToDoc(f.blockUntil)) ? { until: first(dateToDoc(f.blockUntil)) } : {}) } : {}),
    } : undefined,
    xor: f.xorGroup.trim() ? {
      group: f.xorGroup.trim(), when: f.xorWhen,
      ...(f.xorWhen === 'window' ? { ...(first(dateToDoc(f.xorFrom)) ? { from: first(dateToDoc(f.xorFrom)) } : {}), ...(first(dateToDoc(f.xorUntil)) ? { until: first(dateToDoc(f.xorUntil)) } : {}) } : {}),
    } : undefined,
    address: cleanLine(f.address, PLAN_LIMITS.address) || undefined,
    links: f.links.some((l) => l.url.trim())
      ? f.links
          .map((l) => ({ text: cleanLine(l.text, PLAN_LIMITS.label), url: cleanUrl(l.url, PLAN_LIMITS.url) }))
          .filter((l) => l.url)
          .slice(0, PLAN_LIMITS.links)
          .map((l) => (l.text ? l : l.url))
      : undefined,
    contacts: f.contacts.map((c) => cleanLine(c, PLAN_LIMITS.contact)).filter(Boolean).slice(0, PLAN_LIMITS.contacts),
    tags: cleanList(f.tags, PLAN_LIMITS.tag, PLAN_LIMITS.tags),
    checklist: CHECKLIST_TYPES.has(f.type) ? docFromRows(f.checklist) : undefined,
    quota: f.metricKind === 'quota' ? f.quota : undefined,
    partial: f.metricKind === 'partial' ? f.partial : undefined,
    money: f.metricKind === 'money' ? f.money : undefined,
  };
  if (!out.contacts?.length) out.contacts = undefined;
  if (!out.tags?.length) out.tags = undefined;
  return out;
}

/** Only what changed (null removes a field) */
export function patchOf(before: Fields, after: Fields): StepPatch {
  const set: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof Fields>) {
    if (!same(before[k], after[k])) set[k] = after[k] ?? null;
  }
  return set as StepPatch;
}


export interface DraftProblem {
  field: string;
  /** Corresponding section in the guided editor. */
  section: string;
  message: string;
}

/** Client-side checks for *uncommitted* values that cannot safely be normalized away.
 * The server additionally validates every resulting operation via planEdit. */
export function validateStepDraft(form: Form, locale = 'es'): DraftProblem[] {
  const spanish = locale.startsWith('es');
  const out: DraftProblem[] = [];
  const add = (field: string, section: string, es: string, en: string): void => { out.push({ field, section, message: spanish ? es : en }); };
  if (!form.title.trim()) add('title', 'basics', 'Escribe un título antes de continuar.', 'Enter a title before continuing.');
  if (!form.line || (form.line === 'new' && !form.newLineName.trim())) add('line', 'basics', 'Selecciona o crea una línea.', 'Select or create a line.');
  if (form.newGroupName && !form.newGroupName.trim())
    add('group', 'basics', 'Escribe el nombre del subgrupo.', 'Enter the subgroup name.');
  if (form.line === 'new' && (form.container || form.newGroupParent))
    add('group', 'basics', 'No puedes referenciar grupos de otra línea.', 'You cannot reference groups from another line.');
  if (form.dependents.length !== new Set(form.dependents).size) add('dependents', 'connections', 'No repitas tareas dependientes.', 'Do not duplicate dependent steps.');
  if (form.type === 'note' && form.dependents.length) add('dependents', 'connections', 'Una nota no puede ser requisito de otra tarea.', 'A note cannot be another step’s prerequisite.');
  if (form.req.mode === 'text') {
    if (form.req.text.length > PLAN_LIMITS.expression) {
      add('requires', 'connections', 'La expresión supera el largo permitido.', 'The expression exceeds the allowed length.');
    } else {
      try {
        parseReqString(form.req.text);
      } catch {
        add('requires', 'connections', 'Completa o corrige la expresión de requisitos.', 'Complete or correct the requirement expression.');
      }
    }
  } else if (form.req.items.some((item) => !item.step.trim())) {
    add('requires', 'connections', 'Selecciona la tarea de cada requisito o elimina la fila vacía.', 'Select a step for every requirement or remove the empty row.');
  }
  if (form.type === 'decision') {
    if (!form.options.length) add('options', 'options', 'Agrega al menos una opción a la decisión.', 'Add at least one decision option.');
    const names = new Set<string>();
    for (const option of form.options) {
      const name = option.name.trim().toLocaleLowerCase();
      if (!name) add('options', 'options', 'Completa el nombre de cada opción.', 'Complete each option name.');
      else if (names.has(name)) add('options', 'options', 'No repitas una misma opción.', 'Do not duplicate an option.');
      else names.add(name);
    }
  }
  const dates: Array<[string, DateValue]> = [
    ['date', form.date], ['date', form.dateTo], ['not_before', form.notBefore],
    ['due', form.due], ['deadline', form.deadline], ['auto_complete', form.auto],
    ['expected', form.expFrom], ['expected', form.expTo], ['input', form.inputMin],
    ['input', form.inputMax],
  ];
  for (const [field, value] of dates) {
    if (value.mode === 'none') continue;
    if (value.mode === 'relative' && value.amount.trim() && (!/^\d+(?:\.\d+)?$/.test(value.amount) || Number(value.amount) <= 0))
      add(field, field === 'input' ? 'advanced' : 'dates', 'El desplazamiento debe ser un número positivo.', 'The offset must be a positive number.');
    if ((value.mode === 'day' || value.mode === 'time') && !value.day ||
      (value.mode === 'time' && !value.time) ||
      (value.mode === 'relative' && !value.step) ||
      (value.mode === 'text' && !value.text.trim())) {
      add(field, field === 'input' ? 'advanced' : 'dates', 'Completa la fecha antes de continuar.', 'Complete the date before continuing.');
    }
  }
  const durations: Array<[string, DurationValue, string]> = [
    ['duration', form.duration, 'dates'], ['validity', form.validity, 'dates'],
    ['repeat', form.repeatEvery, 'advanced'],
  ];
  for (const [field, value, section] of durations) {
    if (!value.raw && value.amount.trim() && (!/^\d+(?:\.\d+)?$/.test(value.amount) || Number(value.amount) <= 0))
      add(field, section, 'La duración debe ser un número positivo.', 'Duration must be a positive number.');
    if (value.raw && value.text.length > PLAN_LIMITS.expression)
      add(field, section, 'La expresión supera el largo permitido.', 'The expression exceeds the allowed length.');
  }
  if (form.dateRange && (form.date.mode === 'none' || form.dateTo.mode === 'none'))
    add('date', 'dates', 'El rango requiere inicio y fin.', 'A range needs both start and end.');
  if (form.repeatOn && (!/^\d+$/.test(form.repeatTimes) || Number(form.repeatTimes) < 2 || Number(form.repeatTimes) > PLAN_LIMITS.repeatTimes))
    add('repeat', 'advanced', 'El número de repeticiones debe ser un entero permitido.', 'The repeat count must be an allowed integer.');
  if (form.inputOn && !form.inputLabel.trim())
    add('input', 'advanced', 'Describe el dato solicitado.', 'Describe the requested input.');
  for (const item of form.links) if ((item.url.trim() || item.text.trim()) && !cleanUrl(item.url, PLAN_LIMITS.url))
    add('links', 'details', 'Corrige el enlace inválido.', 'Fix the invalid link.');
  return out;
}

/** Single command builder for both the guided and advanced UI. */
export function buildStepOperations(args: {
  form: Form;
  initial: Form;
  uid: string;
  doc: PlanDocument;
  originalGroup: string;
  creating: boolean;
  newLineUid?: string;
  newGroupUid?: string;
  wasGoal?: boolean;
}): EditOp[] | null {
  const { form, initial, uid, doc, originalGroup, creating } = args;
  const after = toFields(form);
  if (!after.title || !form.line) return null;
  const line = form.line === 'new' ? args.newLineUid : form.line;
  if (!line) return null;
  const ops: EditOp[] = [];
  if (form.line === 'new' && !form.newLineName.trim()) return null;
  if (form.newGroupName.trim() && !args.newGroupUid) return null;
  if (form.line === 'new' && (form.container || form.newGroupParent)) return null;
  if (creating) {
    if (form.line === 'new') {
      ops.push({ op: 'line.create', uid: line, line: { name: cleanLine(form.newLineName, PLAN_LIMITS.title), id: suggestLineKey(doc, form.newLineName) } });
    }
    if (form.newGroupName.trim()) ops.push({ op: 'group.create', uid: args.newGroupUid, line, group: {
      name: cleanLine(form.newGroupName, PLAN_LIMITS.title), ...(form.newGroupParent ? { parent: form.newGroupParent } : {}),
    } });
    const id = after.id || suggestStepKey(doc, after.title);
    const group = form.newGroupName.trim() ? args.newGroupUid : form.container;
    ops.push({ op: 'step.create', uid, line, step: { ...after, id, title: after.title, ...(group ? { group } : {}) } });
    if (form.dependents.length) {
      for (const dependent of form.dependents) {
        const target = doc.lines.flatMap((lane) => lane.steps).find((step) => step.id === dependent);
        if (!target || target.type === 'note') return null;
        // Preserve the existing expression as a single term and conjunct the new prerequisite.
        const current = target.requires;
        const requires: RequirementDoc = current === undefined ? id : Array.isArray(current) ? [...current, id] : [current, id];
        ops.push({ op: 'step.update', uid: target.uid, set: { requires } });
      }
    }
    if (form.makeGoal) ops.push({ op: 'line.update', uid: line, set: { goal: id } });
  } else {
    const before = toFields(initial);
    const patch = patchOf(before, after);
    if (Object.keys(patch).length) ops.push({ op: 'step.update', uid, set: patch });
    if (form.newGroupName.trim()) ops.push({ op: 'group.create', uid: args.newGroupUid, line, group: {
      name: cleanLine(form.newGroupName, PLAN_LIMITS.title), ...(form.newGroupParent ? { parent: form.newGroupParent } : {}),
    } });
    const group = form.newGroupName.trim() ? args.newGroupUid : form.container;
    if (form.line !== initial.line || group !== originalGroup) ops.push({ op: 'step.move', uid, line, group: group || null });
    if (args.wasGoal && (!form.makeGoal || form.line !== initial.line)) ops.push({ op: 'line.update', uid: initial.line, set: { goal: null } });
    if (form.makeGoal && (!args.wasGoal || form.line !== initial.line)) ops.push({ op: 'line.update', uid: line, set: { goal: after.id ?? initial.key } });
  }
  return ops.length ? ops : null;
}
