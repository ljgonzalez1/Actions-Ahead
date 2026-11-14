import { toForm, toFields, validateStepDraft, buildStepOperations, type Form } from './stepDraft.ts';
import { blockingLabels } from '../../lib/blockingLabels.ts';
import { decisionLabels } from '../../lib/decisionLabels.ts';
import { priorityLabel } from '../../i18n/v8.ts';
import { DOCUMENT_ACCEPT, LINE_PRIORITIES, PLAN_LIMITS, STEP_KEY_MAX } from '@plan/config';
import { newUid, type CompiledPlan } from '@plan/core';
import type { EditOp } from '@plan/core/edit';
import { STEP_TYPES, type StepType } from '@plan/core/file';
import { useMemo, useState } from 'react';
import { applyEdit } from '../../app/editing.ts';
import { planOf, usePlan } from '../../app/plan.ts';
import { addFiles } from '../../app/files.ts';
import { pickFiles } from '../../lib/files.ts';
import { getState, useStore } from '../../app/store.ts';
import { closeDialog, closeEditor, openDialog, openNode } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { issueText } from '../../lib/issues.ts';
import { cleanUrl } from '../../lib/sanitize.ts';
import { same } from './model.ts';
import { AttachmentList } from '../attachments/AttachmentList.tsx';
import { SelectField, Switch, TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { ChecklistEditor } from './ChecklistEditor.tsx';
import { DateInput, DurationInput, MarkdownField, MultiPick, RowList, StepSelect } from './inputs.tsx';
import { dateFromDoc, reqToDoc, EMPTY_DATE, type ReqItem, type ReqValue } from './model.ts';
import { EditorShell, type EditorTab } from './Shell.tsx';
import { QuantitativeEditor } from './QuantitativeEditor.tsx';
import { GroupManager } from './GroupManager.tsx';
import { locationOptions } from '../../lib/groupHierarchy.ts';
import { groupLabels } from '../../lib/groupLabels.ts';
import { issueField, useEditCheck } from './useEditCheck.ts';

type Tab = 'basics' | 'metrics' | 'connections' | 'dates' | 'blocking' | 'options' | 'checklist' | 'details' | 'files' | 'advanced';
/** Steps checked by hand can have a checklist */
const CHECKLIST_TYPES = new Set<StepType>(['task', 'wait', 'document', 'uncertainty']);
const TAB_FIELDS: Record<Tab, readonly string[]> = {
  basics: ['title', 'type', 'id', 'line', 'description'],
  metrics: ['quota', 'partial', 'money'],
  connections: ['requires', 'dependents', 'suggested', 'shared_with', 'restarts', 'annotates'],
  dates: ['date', 'end', 'duration', 'not_before', 'notBefore', 'due', 'deadline', 'auto', 'auto_complete', 'expected', 'validity'],
  options: ['options', 'selection'],
  blocking: ['blocks', 'xor'],
  checklist: ['checklist'],
  details: ['address', 'links', 'contacts', 'tags'],
  files: [],
  advanced: ['label', 'input', 'repeat', 'blocked', 'blocked_if'],
};

/** One canonical typed draft for creating and editing a step, regardless of display mode. */
export function StepEditor({ uid, create }: { uid: string; create?: { line: string | null; date?: string; time?: string } }) {
  const { m, locale } = useI18n();
  const e = m.editor;
  const bl = blockingLabels(locale);
  const plan = usePlan() as CompiledPlan;
  const doc = useStore((s) => s.data?.document);
  const selected = useStore((s) => s.selected);
  const availableTabs = useStore((s) => s.tabs);
  const currentTab = useStore((s) => s.prefs.tab);
  const found = useMemo(() => {
    if (!doc) return null;
    for (const l of doc.lines) for (const st of l.steps) if (st.uid === uid) return { step: st, line: l.uid };
    return null;
  }, [uid, doc]);
  const key = plan.uidToId[uid];
  const node = key ? (plan.nodes[key] ?? null) : null;
  const defaultLine = (create?.line || found?.line) ?? (selected ? plan.lanes.find((l) => l.id === plan.nodes[selected]?.lane)?.uid : undefined) ?? plan.lanes.find((l) => !l.synthetic && !l.archived)?.uid ?? (create ? 'new' : '');
  const [initial] = useState(() => {
    const draft = toForm(create ? null : found?.step ?? null, create ? null : node, defaultLine);
    draft.makeGoal = !create && !!found?.step && doc?.lines.find((line) => line.uid === found.line)?.goal === found.step.id;
    if (create) draft.newLineTabs = currentTab ? [currentTab] : [];
    if (create?.date) draft.date = dateFromDoc(`${create.date}${create.time ? ` ${create.time}` : ''}`);
    return draft;
  });
  const [form, setForm] = useState<Form>(initial);
  const [tab, setTab] = useState<Tab>('basics');
  const [newLineUid] = useState(() => newUid());
  const [newGroupUid] = useState(() => newUid());
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const originalGoal = !create && !!found?.step && doc?.lines.find((line) => line.uid === found.line)?.goal === found.step.id;
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<Form>) => setForm((f) => ({ ...f, ...p }));

  const lanes = plan.lanes.filter((l) => !l.synthetic);
  const ops = useMemo((): EditOp[] | null => doc ? buildStepOperations({
    form, initial, uid, doc, originalGroup: found?.step.group ?? '',
    creating: !!create, newLineUid, newGroupUid, wasGoal: !!originalGoal,
  }) : null, [form, initial, uid, doc, found?.step.group, create, newLineUid, newGroupUid, originalGoal]);
  const draftProblems = useMemo(() => validateStepDraft(form, locale), [form, locale]);
  const touched = !same(form, initial) || pendingFiles.length > 0;
  const { issues, blocking, checking } = useEditCheck(ops);
  const dirty = !!ops?.length || touched;

  // Problems of this step, shown next to their fields
  const ownKey = form.key || key || null;
  const mine = blocking.filter((i) => !i.nodeId || i.nodeId === ownKey);
  const errorOf = (...fields: string[]): string | null => {
    const hit = mine.find((i) => {
      const f = issueField(i);
      return f !== null && fields.includes(f);
    });
    return hit ? issueText(hit) : draftProblems.find((problem) => fields.includes(problem.field))?.message ?? null;
  };
  const tabErrors = (t: Tab): number => mine.filter((i) => TAB_FIELDS[t].includes(issueField(i) ?? '')).length + draftProblems.filter((p) => p.section === t).length;

  const save = async () => {
    if (!ops || draftProblems.length || blocking.length || checking) return;
    setBusy(true);
    const r = await applyEdit(ops, e.saved, create && form.line === 'new' && form.newLineTabs.length
      ? { lineTabs: { [newLineUid]: form.newLineTabs } } : {});
    setBusy(false);
    if (!r.ok) return;
    if (create && pendingFiles.length) await addFiles(r.uidMap[uid] ?? uid, 'step', pendingFiles);
    if (create) closeDialog(); else closeEditor();
    const k = planOf(getState())?.uidToId[r.uidMap[uid] ?? uid];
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
      title={create ? m.wizard.newStep : e.editStep}
      icon="edit"
      tabs={tabs}
      tab={tab}
      onTab={(t) => setTab(t as Tab)}
      dirty={dirty}
      draftErrors={draftProblems.length}
      onClose={create ? closeDialog : closeEditor}
      busy={busy}
      checking={checking}
      issues={issues}
      blocking={blocking.length}
      onSave={() => void save()}
      extraActions={!create && <IconButton icon="del" label={m.sheet.delete} onClick={() => openDialog({ kind: 'deleteStep', uid })} className="text-error" />}
      summary={<div className="stack-sm editor-review-fields">
        <p><strong>{e.title}:</strong> {form.title}</p>
        <p><strong>{e.type}:</strong> {m.stepTypes[form.type].name}</p>
        <p><strong>{e.line}:</strong> {form.line === 'new' ? form.newLineName : lanes.find((lane) => lane.uid === form.line)?.name}</p>
        <p><strong>{e.requires}:</strong> {form.req.mode === 'text' ? form.req.text : `${form.req.mode}: ${form.req.items.map((i) => i.step).join(', ') || '—'}`}</p>
        <p><strong>{e.date}:</strong> {form.date.mode === 'none' ? '—' : form.date.mode === 'text' ? form.date.text : `${form.date.day || form.date.step} ${form.date.time}`}</p>
        <p><strong>{e.description}:</strong> {form.description || '—'}</p>
        <p><strong>{e.sections.options}:</strong> {form.options.map((o) => o.name).join(', ') || '—'}</p>
        <p><strong>{e.sections.advanced}:</strong> {Object.keys(toFields(form)).filter((field) => JSON.stringify(toFields(form)[field as keyof ReturnType<typeof toFields>]) !== JSON.stringify(toFields(initial)[field as keyof ReturnType<typeof toFields>])).join(', ') || '—'}</p>
      </div>}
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
          <SelectField label={e.line} value={form.line} onChange={(v) => set({ line: v, container: '', newGroupParent: '' })} options={[
            ...lanes.map((l) => ({ value: l.uid, label: l.name })),
            ...(create ? [{ value: 'new', label: m.wizard.newLine }] : []),
          ]} error={errorOf('line')} />
          {create && form.line === 'new' && <>
            <TextField label={m.wizard.newLine} value={form.newLineName} onChange={(v) => set({ newLineName: v })} required maxLength={PLAN_LIMITS.title} error={errorOf('line')} />
            <fieldset className="span-2 field">
              <legend className="field-label">{m.tabs.title}</legend>
              <div className="chip-row">{availableTabs.map((item) => <label key={item.uid} className="check-row">
                <input type="checkbox" checked={form.newLineTabs.includes(item.uid)} onChange={(event) => set({ newLineTabs: event.target.checked ? [...form.newLineTabs, item.uid] : form.newLineTabs.filter((id) => id !== item.uid) })} />{item.name}
              </label>)}</div>
            </fieldset>
          </>}
          <Switch label={m.wizard.goalQuestion} hint={m.wizard.goalHint} checked={form.makeGoal} onChange={(v) => set({ makeGoal: v })} />
          <SelectField label={groupLabels(locale).parent} value={form.container} onChange={(v) => set({ container: v })} options={[{ value: '', label: groupLabels(locale).root }, ...(doc && form.line !== 'new' ? locationOptions(doc, form.line) : [])]} />
          <TextField label={groupLabels(locale).createChild} value={form.newGroupName} onChange={(v) => set({ newGroupName: v })} maxLength={PLAN_LIMITS.title} placeholder={groupLabels(locale).name} />
          {form.newGroupName.trim() && <SelectField label={groupLabels(locale).parent} value={form.newGroupParent}
            onChange={(v) => set({ newGroupParent: v })}
            options={[{ value: '', label: groupLabels(locale).root }, ...(doc && form.line !== 'new' ? locationOptions(doc, form.line) : [])]} />}
          {form.line !== 'new' && !create && <div className="span-2"><GroupManager lineUid={form.line} compact /></div>}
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
          {create && <MultiPick label={m.wizard.dependentsQuestion} values={form.dependents}
            options={stepOptions.filter((option) => option.value !== form.key)} onChange={(dependents) => set({ dependents })} />}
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

      {tab === 'files' && (create ? <div className="stack-sm">
        <p className="field-hint">{locale.startsWith('es') ? 'Los archivos se subirán una vez creada la tarea. Se conservan al cambiar entre modos.' : 'Files will be uploaded after creating the step. Switching modes keeps the selection.'}</p>
        <div className="chip-row">
          <button type="button" className="btn btn-tonal" onClick={async () => { const files = await pickFiles('image/*', { multiple: true }); setPendingFiles((old) => [...old, ...files]); }}><Icon name="image" />{m.attachments.library}</button>
          <button type="button" className="btn btn-outlined" onClick={async () => { const files = await pickFiles(DOCUMENT_ACCEPT, { multiple: true }); setPendingFiles((old) => [...old, ...files]); }}><Icon name="attachFile" />{m.attachments.document}</button>
        </div>
        <ul className="files-docs">{pendingFiles.map((file, i) => <li key={`${file.name}-${i}`} className="file-row">
          <span className="file-row-text">{file.name}</span>
          <button type="button" className="icon-btn" aria-label={`${m.common.remove}: ${file.name}`} onClick={() => setPendingFiles((old) => old.filter((_, j) => j !== i))}><Icon name="close" /></button>
        </li>)}</ul>
      </div> : <AttachmentList owner={uid} ownerKind="step" title={form.title} />)}

      {tab === 'advanced' && (
        <div className="form-grid">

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
