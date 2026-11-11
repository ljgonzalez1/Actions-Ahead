import { blockingLabels } from '../../lib/blockingLabels.ts';
import { decisionLabels } from '../../lib/decisionLabels.ts';
import { priorityLabel } from '../../i18n/v8.ts';
import { LINE_PRIORITIES, PLAN_LIMITS, STEP_KEY_MAX, type LinePriority } from '@plan/config';
import { deriveUid, newUid, type CompiledPlan, type PlanNode, type QuotaSpec, type PartialSpec, type MoneySpec } from '@plan/core';
import type { EditOp, StepPatch } from '@plan/core/edit';
import { STEP_TYPES, type StepDoc, type StepFields, type StepType } from '@plan/core/file';
import { useMemo, useState } from 'react';
import { applyEdit } from '../../app/editing.ts';
import { planOf, usePlan } from '../../app/plan.ts';
import { getState, useStore } from '../../app/store.ts';
import { closeEditor, openDialog, openNode } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { issueText } from '../../lib/issues.ts';
import { cleanLine, cleanList, cleanText, cleanUrl } from '../../lib/sanitize.ts';
import { AttachmentList } from '../attachments/AttachmentList.tsx';
import { SelectField, Switch, TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { ChecklistEditor, docFromRows, rowsFromDoc, type CheckRow } from './ChecklistEditor.tsx';
import { DateInput, DurationInput, MarkdownField, MultiPick, RowList, StepSelect } from './inputs.tsx';
import { dateFromDoc, dateToDoc, durationFromDoc, durationToDoc, EMPTY_DATE, reqFromExpr, reqToDoc, same, type DateValue, type DurationValue, type ReqItem, type ReqValue } from './model.ts';
import { EditorShell, type EditorTab } from './Shell.tsx';
import { QuantitativeEditor } from './QuantitativeEditor.tsx';
import { GroupManager } from './GroupManager.tsx';
import { locationOptions } from '../../lib/groupHierarchy.ts';
import { groupLabels } from '../../lib/groupLabels.ts';
import { issueField, useEditCheck } from './useEditCheck.ts';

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

interface Form {
  title: string;
  type: StepType;
  priority: LinePriority | '';
  line: string;
  key: string;
  label: string;
  description: string;
  req: ReqValue;
  suggested: string[];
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

function toForm(doc: StepDoc | null, node: PlanNode | null, line: string): Form {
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
    key: d?.id ?? '',
    label: d?.label ?? '',
    description: d?.description ?? '',
    req: node ? reqFromExpr(node.req) : { mode: 'all', items: [], text: '' },
    suggested: d?.suggested ?? [],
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
function toFields(f: Form): Fields {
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
function patchOf(before: Fields, after: Fields): StepPatch {
  const set: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof Fields>) {
    if (!same(before[k], after[k])) set[k] = after[k] ?? null;
  }
  return set as StepPatch;
}

type Tab = 'basics' | 'metrics' | 'connections' | 'dates' | 'blocking' | 'options' | 'checklist' | 'details' | 'files' | 'advanced';
/** Steps checked by hand can have a checklist */
const CHECKLIST_TYPES = new Set<StepType>(['task', 'wait', 'document', 'uncertainty']);
const TAB_FIELDS: Record<Tab, readonly string[]> = {
  basics: ['title', 'type', 'id', 'line', 'description'],
  metrics: ['quota', 'partial', 'money'],
  connections: ['requires', 'suggested', 'shared_with', 'restarts', 'annotates'],
  dates: ['date', 'end', 'duration', 'not_before', 'notBefore', 'due', 'deadline', 'auto', 'auto_complete', 'expected', 'validity'],
  options: ['options', 'selection'],
  blocking: ['blocks', 'xor'],
  checklist: ['checklist'],
  details: ['address', 'links', 'contacts', 'tags'],
  files: [],
  advanced: ['label', 'input', 'repeat', 'blocked', 'blocked_if'],
};

/** Everything about a step: what it is, what it needs, its dates, options, details, files and the advanced fields */
export function StepEditor({ uid }: { uid: string }) {
  const { m, locale } = useI18n();
  const e = m.editor;
  const bl = blockingLabels(locale);
  const plan = usePlan() as CompiledPlan;
  const doc = useStore((s) => s.data?.document);
  const selected = useStore((s) => s.selected);
  const found = useMemo(() => {
    if (!doc) return null;
    for (const l of doc.lines) for (const st of l.steps) if (st.uid === uid) return { step: st, line: l.uid };
    return null;
  }, [uid, doc]);
  const key = plan.uidToId[uid];
  const node = key ? (plan.nodes[key] ?? null) : null;
  const defaultLine = found?.line ?? (selected ? plan.lanes.find((l) => l.id === plan.nodes[selected]?.lane)?.uid : undefined) ?? plan.lanes.find((l) => !l.synthetic && !l.archived)?.uid ?? '';
  const [initial] = useState(() => toForm(found?.step ?? null, node, defaultLine));
  const [form, setForm] = useState<Form>(initial);
  const [container, setContainer] = useState(found?.step.group ?? '');
  const [tab, setTab] = useState<Tab>('basics');
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<Form>) => setForm((f) => ({ ...f, ...p }));

  const before = useMemo(() => toFields(initial), [initial]);
  const after = useMemo(() => toFields(form), [form]);
  const lanes = plan.lanes.filter((l) => !l.synthetic);
  const ops = useMemo((): EditOp[] | null => {
    if (!after.title) return null;
    const list: EditOp[] = [];
    const set = patchOf(before, after);
    if (Object.keys(set).length) list.push({ op: 'step.update', uid, set });
    if (form.line && (form.line !== initial.line || container !== (found?.step.group ?? '')))
      list.push({ op: 'step.move', uid, line: form.line, group: container || null });
    return list.length ? list : null;
  }, [after, before, form.line, initial.line, container, found?.step.group, uid]);
  const { issues, blocking, checking } = useEditCheck(ops);
  const dirty = ops !== null && ops.length > 0;

  // Problems of this step, shown next to their fields
  const ownKey = form.key || key || null;
  const mine = blocking.filter((i) => !i.nodeId || i.nodeId === ownKey);
  const errorOf = (...fields: string[]): string | null => {
    const hit = mine.find((i) => {
      const f = issueField(i);
      return f !== null && fields.includes(f);
    });
    return hit ? issueText(hit) : null;
  };
  const tabErrors = (t: Tab): number => mine.filter((i) => TAB_FIELDS[t].includes(issueField(i) ?? '')).length;

  const save = async () => {
    if (!ops) return;
    setBusy(true);
    const r = await applyEdit(ops, e.saved);
    setBusy(false);
    if (!r.ok) return;
    closeEditor();
    const k = planOf(getState())?.uidToId[uid];
    if (k) openNode(k, { sheet: true });
  };

  const tabs: EditorTab[] = (
    [
      { id: 'basics', label: e.sections.basics, icon: 'editNote' },
      { id: 'connections', label: e.sections.connections, icon: 'sitemap' },
      { id: 'metrics', label: locale.startsWith('es') ? 'Metas y cantidades' : 'Goals and quantities', icon: 'tune' },
      { id: 'dates', label: e.sections.dates, icon: 'event' },
      ...(form.type === 'decision' ? [{ id: 'options' as const, label: e.sections.options, icon: 'callSplit' as const }] : []),
      ...(CHECKLIST_TYPES.has(form.type) ? [{ id: 'checklist' as const, label: m.checklist.title, icon: 'checklist' as const }] : []),
      { id: 'blocking', label: bl.tab, icon: 'block' },
      { id: 'details', label: e.sections.details, icon: 'info' },
      { id: 'files', label: e.sections.files, icon: 'attachFile' },
      { id: 'advanced', label: e.sections.advanced, icon: 'tune' },
    ] as Array<{ id: Tab; label: string; icon: EditorTab['icon'] }>
  ).map((t) => ({ ...t, errors: tabErrors(t.id) }));

  const stepOptions = plan.topo.filter((k) => k !== key && plan.nodes[k]?.kind !== 'start' && plan.nodes[k]?.kind !== 'note').map((k) => ({ value: k, label: `${plan.nodes[k]?.title ?? k} (${k})` }));
  const decisions = (k: string) => plan.decisions[k]?.map((o) => o.label) ?? [];

  return (
    <EditorShell
      title={e.editStep}
      icon="edit"
      tabs={tabs}
      tab={tab}
      onTab={(t) => setTab(t as Tab)}
      dirty={dirty}
      busy={busy}
      checking={checking}
      issues={issues}
      blocking={blocking.length}
      onSave={() => void save()}
      extraActions={<IconButton icon="del" label={m.sheet.delete} onClick={() => openDialog({ kind: 'deleteStep', uid })} className="text-error" />}
    >
      {tab === 'basics' && (
        <div className="form-grid">
          <TextField label={e.title} value={form.title} onChange={(v) => set({ title: v })} placeholder={e.titlePlaceholder} required autoFocus maxLength={PLAN_LIMITS.title} error={errorOf('title')} className="span-2" />
          <SelectField label={m.priority.label} value={form.priority} onChange={(priority) => set({ priority })} options={(['', ...LINE_PRIORITIES] as const).map((value) => ({ value, label: priorityLabel(m, locale, value) }))} />
          <div className="field span-2">
            <span className="field-label">{e.type}</span>
            <div className="type-grid" role="radiogroup" aria-label={e.type}>
              {STEP_TYPES.map((t) => (
                <button key={t} type="button" role="radio" aria-checked={form.type === t} className="type-option" onClick={() => set({ type: t })}>
                  <span className="type-name">{m.stepTypes[t].name}</span>
                  <span className="type-hint">{m.stepTypes[t].hint}</span>
                </button>
              ))}
            </div>
          </div>
          <SelectField label={e.line} value={form.line} onChange={(v) => { set({ line: v }); setContainer(''); }} options={lanes.map((l) => ({ value: l.uid, label: l.name }))} error={errorOf('line')} />
          <SelectField label={groupLabels(locale).parent} value={container} onChange={setContainer} options={[{ value: '', label: groupLabels(locale).root }, ...(doc ? locationOptions(doc, form.line) : [])]} />
          <TextField
            label={e.key}
            value={form.key}
            onChange={(v) => set({ key: v.toUpperCase().replace(/[^A-Z0-9_]/g, '_') })}
            hint={e.keyHint}
            maxLength={STEP_KEY_MAX}
            spellCheck={false}
            error={errorOf('id')}
          />
          <MarkdownField label={e.description} value={form.description} onChange={(v) => set({ description: v })} rows={4} maxLength={PLAN_LIMITS.description} className="span-2" />
        </div>
      )}

      {tab === 'metrics' && <QuantitativeEditor kind={form.metricKind} onKind={(metricKind) => set({ metricKind })} quota={form.quota} onQuota={(quota) => set({ quota })} partial={form.partial} onPartial={(partial) => set({ partial })} money={form.money} onMoney={(money) => set({ money })} funds={plan.funds ?? []} locale={locale} />}

      {tab === 'connections' && (
        <div className="form-grid">
          <RequirementBuilder plan={plan} self={key ?? null} value={form.req} onChange={(req) => set({ req })} decisions={decisions} error={errorOf('requires')} />
          <MultiPick label={e.suggested} values={form.suggested} options={stepOptions} onChange={(v) => set({ suggested: v })} />
          <MultiPick
            label={e.sharedWith}
            values={form.shared}
            options={lanes.filter((l) => l.uid !== form.line).map((l) => ({ value: l.id, label: l.name }))}
            onChange={(v) => set({ shared: v })}
          />
          <StepSelect plan={plan} value={form.restarts} onChange={(v) => set({ restarts: v })} label={e.restarts} exclude={key} />
          {form.type === 'note' && <StepSelect plan={plan} value={form.annotates} onChange={(v) => set({ annotates: v })} label={e.annotates} exclude={key} />}
          {(errorOf('restarts', 'annotates', 'shared_with', 'suggested') ?? '') && <p className="field-error span-2">{errorOf('restarts', 'annotates', 'shared_with', 'suggested')}</p>}
        </div>
      )}

      {tab === 'dates' && (
        <div className="form-grid">
          <div className="span-2 stack-sm">
            <Switch label={e.dateRange} checked={form.dateRange} onChange={(v) => set({ dateRange: v })} />
            {form.dateRange ? (
              <div className="grid-2">
                <DateInput label={e.from} value={form.date} onChange={(v) => set({ date: v })} plan={plan} self={key ?? null} modes={['none', 'day', 'time']} error={errorOf('date', 'end')} />
                <DateInput label={e.to} value={form.dateTo} onChange={(v) => set({ dateTo: v })} plan={plan} self={key ?? null} modes={['none', 'day', 'time']} />
              </div>
            ) : (
              <DateInput label={e.date} value={form.date} onChange={(v) => set({ date: v })} plan={plan} self={key ?? null} error={errorOf('date', 'end')} />
            )}
          </div>
          <DurationInput label={e.duration} value={form.duration} onChange={(v) => set({ duration: v })} error={errorOf('duration')} />
          <DateInput label={e.notBefore} value={form.notBefore} onChange={(v) => set({ notBefore: v })} plan={plan} self={key ?? null} error={errorOf('not_before', 'notBefore')} />
          <DateInput label={e.due} value={form.due} onChange={(v) => set({ due: v })} plan={plan} self={key ?? null} error={errorOf('due')} />
          <DateInput label={e.deadline} value={form.deadline} onChange={(v) => set({ deadline: v })} plan={plan} self={key ?? null} error={errorOf('deadline')} />
          {(form.type === 'wait' || form.type === 'uncertainty' || form.auto.mode !== 'none') && (
            <DateInput label={e.autoComplete} value={form.auto} onChange={(v) => set({ auto: v })} plan={plan} self={key ?? null} error={errorOf('auto', 'auto_complete')} />
          )}
          {(form.type === 'wait' || form.type === 'uncertainty' || form.expFrom.mode !== 'none') && (
            <div className="span-2 grid-2">
              <DateInput label={m.chips.value({ label: e.expected, value: e.from })} value={form.expFrom} onChange={(v) => set({ expFrom: v })} plan={plan} self={key ?? null} error={errorOf('expected')} />
              <DateInput label={m.chips.value({ label: e.expected, value: e.to })} value={form.expTo} onChange={(v) => set({ expTo: v })} plan={plan} self={key ?? null} />
            </div>
          )}
          {(form.type === 'document' || form.validity.amount || form.validity.raw) && <DurationInput label={e.validity} value={form.validity} onChange={(v) => set({ validity: v })} error={errorOf('validity')} />}
        </div>
      )}

      {tab === 'options' && (
        <div className="stack">
          <p className="field-hint">{m.stepTypes.decision.hint}</p>
          <SelectField label={decisionLabels(locale).selectionMode} value={form.selection} onChange={(value) => set({ selection: value as 'single' | 'multiple' })} options={[{ value: 'single', label: decisionLabels(locale).single }, { value: 'multiple', label: decisionLabels(locale).multiple }]} />
          {form.selection === 'single' && node?.selection === 'multiple' && (getState().nodes[uid]?.choices?.length ?? 0) > 1 && <p role="alert" className="field-error">{decisionLabels(locale).reduceWarning}</p>
          }
          <RowList
            items={form.options}
            onChange={(options) => set({ options })}
            make={() => ({ uid: newUid(), name: '', note: '', expires: { ...EMPTY_DATE }, detour: false })}
            addLabel={e.addOption}
            removeLabel={e.remove}
            max={PLAN_LIMITS.options}
            render={(o, setO, i) => (
              <div className="option-row">
                <TextField label={`${e.optionName} ${i + 1}`} value={o.name} onChange={(v) => setO({ ...o, name: v })} maxLength={PLAN_LIMITS.option} />
                <TextField label={e.optionNote} value={o.note} onChange={(v) => setO({ ...o, note: v })} maxLength={PLAN_LIMITS.label} />
                <DateInput label={e.optionExpires} value={o.expires} onChange={(v) => setO({ ...o, expires: v })} plan={plan} self={key ?? null} modes={['none', 'day', 'time', 'relative']} />
                <Switch label={e.optionDetour} checked={o.detour} onChange={(v) => setO({ ...o, detour: v })} />
              </div>
            )}
          />
          {errorOf('options') && <p className="field-error">{errorOf('options')}</p>}
        </div>
      )}

      {tab === 'checklist' && (
        <div className="stack">
          <p className="note">{m.checklist.intro}</p>
          <ChecklistEditor rows={form.checklist} onChange={(checklist) => set({ checklist })} />
          {errorOf('checklist') && <p className="field-error">{errorOf('checklist')}</p>}
        </div>
      )}

      {tab === 'details' && (
        <div className="form-grid">
          <TextField label={e.address} value={form.address} onChange={(v) => set({ address: v })} icon="locationOn" maxLength={PLAN_LIMITS.address} className="span-2" />
          <div className="field span-2">
            <span className="field-label">{e.links}</span>
            <RowList
              items={form.links}
              onChange={(links) => set({ links })}
              make={() => ({ text: '', url: '' })}
              addLabel={e.addLink}
              removeLabel={e.remove}
              max={PLAN_LIMITS.links}
              render={(l, setL) => (
                <div className="grid-2">
                  <TextField label={e.linkText} value={l.text} onChange={(v) => setL({ ...l, text: v })} maxLength={PLAN_LIMITS.label} />
                  <TextField label={e.linkUrl} type="url" value={l.url} onChange={(v) => setL({ ...l, url: v })} maxLength={PLAN_LIMITS.url} error={l.url && !cleanUrl(l.url, PLAN_LIMITS.url) ? m.issues['link-invalid']({ value: l.url, step: form.title }) : null} />
                </div>
              )}
            />
          </div>
          <div className="field span-2">
            <span className="field-label">{e.contacts}</span>
            <RowList items={form.contacts} onChange={(contacts) => set({ contacts })} make={() => ''} addLabel={e.addContact} removeLabel={e.remove} max={PLAN_LIMITS.contacts} render={(c, setC, i) => <TextField label={`${e.contacts} ${i + 1}`} value={c} onChange={setC} maxLength={PLAN_LIMITS.contact} />} />
          </div>
          <TextField label={e.tags} value={form.tags} onChange={(v) => set({ tags: v })} hint={e.tagsHint} icon="tag" className="span-2" />
        </div>
      )}

      {tab === 'blocking' && (
        <div className="form-grid">
          <div className="span-2 stack-sm card-flat">
            <MultiPick label={bl.targets} values={form.blockTargets} options={[
              ...plan.topo.filter((id) => id !== key && plan.nodes[id]?.kind !== 'start').map((id) => ({ value: `step:${plan.nodes[id]!.uid}`, label: `${plan.nodes[id]!.title} (${id})` })),
              ...plan.lanes.filter((lane) => !lane.synthetic && lane.uid !== plan.lanes.find((l) => l.id === node?.lane)?.uid).map((lane) => ({ value: `line:${lane.uid}`, label: lane.name })),
            ]} onChange={(blockTargets) => set({ blockTargets })} />
            {form.blockTargets.length > 0 && <>
              <TextField label={bl.reason} value={form.blockReason} onChange={(blockReason) => set({ blockReason })} maxLength={PLAN_LIMITS.label} />
              <SelectField label={bl.when} value={form.blockWhen} onChange={(blockWhen) => set({ blockWhen: blockWhen as Form['blockWhen'] })} options={[{ value: 'doing', label: bl.doing }, { value: 'window', label: bl.window }]} />
              {form.blockWhen === 'window' && <div className="grid-2">
                <DateInput label={bl.from} value={form.blockFrom} onChange={(blockFrom) => set({ blockFrom })} plan={plan} self={key ?? null} error={errorOf('blocks')} />
                <DateInput label={bl.until} value={form.blockUntil} onChange={(blockUntil) => set({ blockUntil })} plan={plan} self={key ?? null} />
              </div>}
            </>}
          </div>
          <div className="span-2 stack-sm card-flat">
            <TextField label={bl.xor} hint={bl.xorHint} value={form.xorGroup} onChange={(v) => set({ xorGroup: v.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) })} maxLength={64} error={errorOf('xor')} />
            {form.xorGroup && <>
              <SelectField label={bl.when} value={form.xorWhen} onChange={(xorWhen) => set({ xorWhen: xorWhen as Form['xorWhen'] })} options={[{ value: 'doing', label: bl.doing }, { value: 'window', label: bl.window }]} />
              {form.xorWhen === 'window' && <div className="grid-2">
                <DateInput label={bl.from} value={form.xorFrom} onChange={(xorFrom) => set({ xorFrom })} plan={plan} self={key ?? null} error={errorOf('xor')} />
                <DateInput label={bl.until} value={form.xorUntil} onChange={(xorUntil) => set({ xorUntil })} plan={plan} self={key ?? null} />
              </div>}
            </>}
          </div>
        </div>
      )}

      {tab === 'files' && <AttachmentList owner={uid} ownerKind="step" title={form.title} />}

      {tab === 'advanced' && (
        <div className="form-grid">
          <div className="span-2"><GroupManager lineUid={form.line} compact /></div>
          <TextField label={e.label} value={form.label} onChange={(v) => set({ label: v })} hint={e.labelHint} maxLength={PLAN_LIMITS.label} className="span-2" />
          <div className="span-2 stack-sm card-flat">
            <Switch label={e.input} checked={form.inputOn} onChange={(v) => set({ inputOn: v })} />
            {form.inputOn && (
              <div className="form-grid">
                <TextField label={e.inputLabel} value={form.inputLabel} onChange={(v) => set({ inputLabel: v })} maxLength={PLAN_LIMITS.label} error={errorOf('input')} />
                <Switch label={e.inputRequired} checked={form.inputRequired} onChange={(v) => set({ inputRequired: v })} />
                <DateInput label={e.inputMin} value={form.inputMin} onChange={(v) => set({ inputMin: v })} plan={plan} self={key ?? null} />
                <DateInput label={e.inputMax} value={form.inputMax} onChange={(v) => set({ inputMax: v })} plan={plan} self={key ?? null} />
                <TextField label={e.inputHelp} value={form.inputHelp} onChange={(v) => set({ inputHelp: v })} maxLength={PLAN_LIMITS.label} className="span-2" />
              </div>
            )}
          </div>
          <div className="span-2 stack-sm card-flat">
            <Switch label={e.repeat} checked={form.repeatOn} onChange={(v) => set({ repeatOn: v })} />
            {form.repeatOn && (
              <div className="form-grid">
                <TextField label={e.repeatTimes} type="number" min={2} max={PLAN_LIMITS.repeatTimes} value={form.repeatTimes} onChange={(v) => set({ repeatTimes: v })} error={errorOf('repeat')} />
                <DurationInput label={e.repeatEvery} value={form.repeatEvery} onChange={(v) => set({ repeatEvery: v })} />
                <Switch label={e.repeatChained} checked={form.repeatChained} onChange={(v) => set({ repeatChained: v })} />
                <TextField label={e.repeatTitle} value={form.repeatTitle} onChange={(v) => set({ repeatTitle: v })} maxLength={PLAN_LIMITS.title} />
              </div>
            )}
          </div>
          <div className="span-2 stack-sm card-flat">
            <Switch label={e.blocked} checked={form.blockedOn} onChange={(v) => set({ blockedOn: v })} />
            {form.blockedOn && <TextField label={e.blockedReason} value={form.blockedReason} onChange={(v) => set({ blockedReason: v })} maxLength={PLAN_LIMITS.label} />}
          </div>
          <TextField label={e.blockedIf} value={form.blockedIf} onChange={(v) => set({ blockedIf: v })} hint={e.expressionHint} spellCheck={false} maxLength={PLAN_LIMITS.expression} error={errorOf('blocked_if')} className="span-2" />
        </div>
      )}
    </EditorShell>
  );
}

/** Requirements: a list of steps (all or any of them), each one optionally with a decision option */
function RequirementBuilder({ plan, self, value, onChange, decisions, error }: { plan: CompiledPlan; self: string | null; value: ReqValue; onChange: (v: ReqValue) => void; decisions: (k: string) => string[]; error: string | null }) {
  const { m } = useI18n();
  const e = m.editor;
  const setItem = (i: number, p: Partial<ReqItem>) => onChange({ ...value, items: value.items.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  return (
    <fieldset className={`req-builder span-2 ${error ? 'field-invalid' : ''}`}>
      <legend className="field-label">{e.requires}</legend>
      <p className="field-hint">{e.requiresHint}</p>
      <div className="seg" role="radiogroup" aria-label={e.requires}>
        {(['all', 'any', 'text'] as const).map((mode) => (
          <button key={mode} type="button" role="radio" aria-checked={value.mode === mode} onClick={() => onChange({ ...value, mode, text: mode === 'text' && !value.text ? (reqToText(value) ?? '') : value.text })}>
            {mode === 'all' ? e.requiresAll : mode === 'any' ? e.requiresAny : e.advancedExpression}
          </button>
        ))}
      </div>
      {value.mode === 'text' ? (
        <TextField label={e.advancedExpression} value={value.text} onChange={(v) => onChange({ ...value, text: v })} hint={e.expressionHint} spellCheck={false} maxLength={PLAN_LIMITS.expression} />
      ) : (
        <div className="req-items">
          {value.items.length === 0 && <p className="muted small">{m.sheet.noRequirements}</p>}
          {value.items.map((it, i) => {
            const opts = decisions(it.step);
            return (
              <div key={i} className="req-item">
                <div className="flex-1 min-w-0">
                  <StepSelect plan={plan} value={it.step} onChange={(v) => setItem(i, { step: v, option: '' })} label={e.requirementN({ n: i + 1 })} exclude={self} />
                </div>
                {opts.length > 0 && (
                  <SelectField label={e.option} value={it.option} onChange={(v) => setItem(i, { option: v })} options={[{ value: '', label: e.anyOption }, ...opts.map((o) => ({ value: o, label: o }))]} />
                )}
                {!!plan.nodes[it.step]?.partial && <label className="field-box"><span className="field-label">{localeMetricLabel(m, 'partial')}</span><input type="text" inputMode="decimal" value={it.atLeast} onChange={(evt) => setItem(i, { atLeast: evt.target.value })} /></label>}
                {!!plan.nodes[it.step]?.money && <label className="field-box"><span className="field-label">{localeMetricLabel(m, 'money')}</span><input type="text" inputMode="decimal" value={it.paidAtLeast} onChange={(evt) => setItem(i, { paidAtLeast: evt.target.value })} /></label>}
                <IconButton icon="close" label={m.chips.value({ label: e.remove, value: plan.nodes[it.step]?.title ?? it.step })} onClick={() => onChange({ ...value, items: value.items.filter((_, j) => j !== i) })} className="icon-btn-sm" />
              </div>
            );
          })}
          <button type="button" className="btn btn-text btn-sm self-start" onClick={() => onChange({ ...value, items: [...value.items, { step: '', option: '', label: '', strong: false, atLeast: '', paidAtLeast: '' }] })}>
            <Icon name="addLink" />
            {e.addRequirement}
          </button>
        </div>
      )}
      {error && (
        <span className="field-error" role="alert">
          <Icon name="error" />
          {error}
        </span>
      )}
    </fieldset>
  );
}

function reqToText(v: ReqValue): string | null {
  const d = reqToDoc(v);
  return typeof d === 'string' ? d : null;
}

function localeMetricLabel(_m: unknown, kind: 'partial' | 'money'): string {
  return kind === 'partial' ? 'At least (quantity)' : 'Paid at least';
}
