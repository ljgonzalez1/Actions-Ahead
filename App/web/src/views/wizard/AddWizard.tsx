import { decisionLabels } from '../../lib/decisionLabels.ts';
import { priorityLabel } from '../../i18n/v8.ts';
import { DOCUMENT_ACCEPT, LINE_PRIORITIES, PLAN_LIMITS } from '@plan/config';
import { newUid, type CompiledPlan, type Issue } from '@plan/core';
import { advancedEditorLabel, decisionMessages } from '@plan/i18n';
import { insertRequirement, suggestLineKey, suggestStepKey, type ConnectionRef, type EditOp } from '@plan/core/edit';
import type { RequirementDoc, StepDoc } from '@plan/core/file';
import { useEffect, useMemo, useRef, useState } from 'react';
import { applyEdit, checkEdit } from '../../app/editing.ts';
import { useHoldLeave } from '../../app/leave.ts';
import { addFiles } from '../../app/files.ts';
import { useEvaluation, usePlan } from '../../app/plan.ts';
import { getState, useStore } from '../../app/store.ts';
import { closeDialog, openNode } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { locationOptions } from '../../lib/groupHierarchy.ts';
import { groupLabels } from '../../lib/groupLabels.ts';
import { cssVars, laneVar } from '../../lib/colors.ts';
import { pickFiles } from '../../lib/files.ts';
import { isIconName, type IconName } from '../../lib/icons.ts';
import { issueText } from '../../lib/issues.ts';
import { cleanLine, cleanText } from '../../lib/sanitize.ts';
import { IssueList } from '../dialogs/IssueList.tsx';
import { SelectField, Switch, TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Modal } from '../ui/Modal.tsx';
import { ScrollRow } from '../ui/ScrollRow.tsx';
import { MarkdownField } from '../editor/inputs.tsx';
import { StepCreationEditor } from '../editor/StepEditor.tsx';
import { GroupFields, groupDocumentOf, groupDraftOf } from '../editor/GroupFields.tsx';
import { combineProblems, issueKey, UNITS, wizardProblems, type Kind, type Problem, type WizardForm as Form, type WizardStep as Step } from './checks.ts';

/**
 * Adding things, one friendly question at a time. Every question can be skipped and «Create»
 * works as soon as there is a title: what it is (an activity, a decision, a wait, a goal…),
 * where it goes (a line, its tabs, whether it is the goal of the line), what it depends on and
 * what depends on it, whether something blocks it, its dates and duration, the place, tags,
 * a description and files. What is missing or contradictory is said at its question, with how
 * to fix it (APP_CREAR_ERRORES, APP_CREAR_FECHAS): the wizard's own checks, and the plan rules
 * of the edit it would send (checked here as the server will).
 */

const STEPS: Step[] = ['what', 'where', 'links', 'when', 'details', 'files'];
const KINDS: Array<{ kind: Kind; icon: IconName }> = [
  { kind: 'task', icon: 'checkbox' },
  { kind: 'decision', icon: 'callSplit' },
  { kind: 'wait', icon: 'hourglass' },
  { kind: 'milestone', icon: 'flag' },
  { kind: 'document', icon: 'description' },
  { kind: 'note', icon: 'note' },
];
const when = (day: string, time: string): string | undefined => (day ? (time ? `${day} ${time}` : day) : undefined);

function StepPicker({ plan, picked, onChange, exclude, label, hint }: { plan: CompiledPlan; picked: string[]; onChange: (v: string[]) => void; exclude?: string; label: string; hint: string }) {
  const { m } = useI18n();
  const [q, setQ] = useState('');
  const all = plan.topo.filter((id) => id !== exclude && plan.nodes[id]?.kind !== 'start' && plan.nodes[id]?.kind !== 'note' && !plan.nodes[id]?.series);
  const needle = q.trim().toLocaleLowerCase();
  const shown = all.filter((id) => !needle || (plan.nodes[id]?.title ?? '').toLocaleLowerCase().includes(needle)).slice(0, 60);
  const toggle = (id: string) => onChange(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
  return (
    <fieldset className="picker">
      <legend className="field-label">{label}</legend>
      <p className="field-hint">{hint}</p>
      {picked.length > 0 && (
        <div className="chip-row">
          {picked.map((id) => (
            <button key={id} type="button" className="tag tag-removable" onClick={() => toggle(id)} aria-label={`${m.common.remove}: ${plan.nodes[id]?.title ?? id}`}>
              {plan.nodes[id]?.title ?? id}
              <Icon name="close" />
            </button>
          ))}
        </div>
      )}
      <TextField label={m.common.search} type="search" value={q} onChange={setQ} icon="search" />
      <ul className="picker-list scroll-area">
        {shown.map((id) => {
          const n = plan.nodes[id];
          const lane = plan.lanes.find((l) => l.id === n?.lane);
          return (
            <li key={id} style={cssVars({ lc: laneVar(n?.lane ?? '') })}>
              <label className="check-row">
                <input type="checkbox" checked={picked.includes(id)} onChange={() => toggle(id)} />
                <span className="line-badge">{lane?.id.slice(0, 6)}</span>
                <span className="flex-1">{n?.title}</span>
              </label>
            </li>
          );
        })}
        {!shown.length && <li className="muted small">{m.wizard.noSteps}</li>}
      </ul>
    </fieldset>
  );
}

export default function AddWizard({ mode, line, date = '', time = '' }: { mode: 'step' | 'line'; line: string | null; date?: string; time?: string }) {
  const { m, fmt, locale } = useI18n();
  const plan = usePlan();
  const tabs = useStore((s) => s.tabs);
  const lineTabs = useStore((s) => s.lineTabs);
  const groupDocument = useStore((s) => s.data?.document);
  const openTab = useStore((s) => s.prefs.tab);
  const lanes = useMemo(() => (plan?.lanes ?? []).filter((l) => !l.synthetic && !l.archived), [plan]);
  const firstLine = line ?? lanes[0]?.uid ?? 'new';
  const [form, setForm] = useState<Form>({
    title: '',
    description: '',
    kind: 'task',
    options: [],
    selection: 'single',
    lineUid: mode === 'line' ? 'new' : firstLine,
    newLine: '',
    priority: 'normal',
    tabs: mode === 'line' || firstLine === 'new' ? (openTab ? [openTab] : []) : (lineTabs[firstLine] ?? []),
    goal: false,
    requires: [],
    dependents: [],
    blocked: '',
    date,
    time,
    durationN: '',
    durationU: 'd',
    due: '',
    deadline: '',
    address: '',
    tags: [],
    files: [],
  });
  const [step, setStep] = useState<Step>(mode === 'line' ? 'where' : 'what');
  const [groupUid, setGroupUid] = useState('');
  const [newGroupName, setNewGroupName] = useState('');
  const [groupParent, setGroupParent] = useState('');
  const newGroupUid = useRef(newUid());
  const [busy, setBusy] = useState(false);
  const [full, setFull] = useState<ReturnType<typeof build>>(null);
  const [issues, setIssues] = useState<Parameters<typeof IssueList>[0]['issues']>([]);
  const [option, setOption] = useState('');
  const [tag, setTag] = useState('');
  /** Questions left at least once, and whether «Create» was pressed: then what is missing is said */
  const [left, setLeft] = useState<ReadonlySet<Step>>(new Set());
  const [attempted, setAttempted] = useState(false);
  /** Plan rules broken by the edit (checked here as the server will), and those the plan already had */
  const [found, setFound] = useState<{ issues: Issue[]; titles: Record<string, string> }>({ issues: [], titles: {} });
  const before = useRef<Set<string> | null>(null);
  /** Uids of what will be created: the same for the checks and for «Create» */
  const uids = useRef({ lane: newUid(), step: newUid() });
  const optionUids = useRef(new Map<string, string>());
  const ev = useEvaluation();
  const nowMs = useStore((s) => s.nowMs);
  // Something written: leaving asks first (APP_CIERRE)
  const started = !!(newGroupName.trim() || form.title.trim() || form.description.trim() || form.options.length || form.newLine.trim() || form.requires.length || form.dependents.length || form.date || form.due || form.deadline || form.durationN || form.address.trim() || form.tags.length || form.files.length || form.blocked.trim());
  useHoldLeave(started || busy, 'edit');

  /** The edit the wizard sends (also checked while answering) */
  const build = () => {
    const current = getState().data;
    const doc = current?.document;
    if (!plan || !doc) return null;
    const title = cleanLine(form.title, PLAN_LIMITS.title);
    const lineName = cleanLine(form.newLine, PLAN_LIMITS.title);
    const isNewLine = form.lineUid === 'new';
    const lineOnly = mode === 'line' && !title;
    if ((isNewLine && !lineName) || (!lineOnly && !title)) return null;
    const ops: EditOp[] = [];
    let laneUid = form.lineUid;
    const lineTabsOut: Record<string, string[]> = {};
    if (isNewLine) {
      laneUid = uids.current.lane;
      const id = suggestLineKey(doc, lineName);
      ops.push({ op: 'line.create', uid: laneUid, line: { id, name: lineName, ...(form.priority !== 'normal' ? { priority: form.priority } : {}) } });
      if (form.tabs.length) lineTabsOut[laneUid] = form.tabs;
    } else if (JSON.stringify([...(lineTabs[laneUid] ?? [])].sort()) !== JSON.stringify([...form.tabs].sort())) {
      lineTabsOut[laneUid] = form.tabs;
    }
    let stepUid: string | null = null;
    let key: string | null = null;
    if (!lineOnly) {
      if (newGroupName.trim()) {
        ops.push({ op: 'group.create', uid: newGroupUid.current, line: laneUid, group: { name: cleanLine(newGroupName, PLAN_LIMITS.title), ...(groupParent && !isNewLine ? { parent: groupParent } : {}) } });
      }
      stepUid = uids.current.step;
      key = suggestStepKey(doc, title);
      const st: Partial<StepDoc> & { title: string } = { id: key, title };
      if (newGroupName.trim()) st.group = newGroupUid.current;
      else if (groupUid && !isNewLine) st.group = groupUid;
      if (form.kind !== 'task') st.type = form.kind;
      const description = cleanText(form.description, PLAN_LIMITS.description);
      if (description) st.description = description;
      if (form.kind === 'decision') { st.options = form.options.map((name) => { let uid = optionUids.current.get(name); if (!uid) { uid = newUid(); optionUids.current.set(name, uid); } return { uid, name }; }); if (form.selection === 'multiple') st.selection = 'multiple'; }
      // Notes neither wait for other steps nor are waited for
      const linked = form.kind !== 'note';
      if (linked && form.requires.length) st.requires = form.requires.length === 1 ? form.requires[0] : form.requires;
      const blocked = cleanLine(form.blocked, PLAN_LIMITS.label);
      if (blocked) st.blocked = blocked;
      const date = when(form.date, form.time);
      if (date) st.date = date;
      const n = Number(form.durationN.trim().replace(',', '.'));
      if (form.durationN.trim() && Number.isFinite(n) && n > 0) st.duration = `${n} ${form.durationU}`;
      if (form.due) st.due = form.due;
      if (form.deadline) st.deadline = form.deadline;
      const address = cleanLine(form.address, PLAN_LIMITS.address);
      if (address) st.address = address;
      if (form.tags.length) st.tags = form.tags;
      ops.push({ op: 'step.create', uid: stepUid, line: laneUid, step: st });
      // What depends on this: the new step joins their requirements
      for (const id of linked ? form.dependents : []) {
        const node = plan.nodes[id];
        if (!node) continue;
        const current = doc.lines.flatMap((l) => l.steps).find((x) => x.uid === node.uid)?.requires;
        const next: RequirementDoc = current === undefined ? key : Array.isArray(current) ? [...current, key] : [current, key];
        ops.push({ op: 'step.update', uid: node.uid, set: { requires: next } });
      }
      if (connection) {
        const insert = current && linked ? insertRequirement(current.plan, connection, key) : null;
        if (!insert) return null;
        st.requires = st.requires === undefined ? insert.incoming : { all: [insert.incoming, st.requires] };
        ops.push({ op: 'step.update', uid: insert.target, set: { requires: insert.outgoing } });
      }
      if (form.goal) ops.push({ op: 'line.update', uid: laneUid, set: { goal: key } });
    }
    return { ops, laneUid, stepUid, key, title, lineName, lineOnly, isNewLine, lineTabsOut };
  };

  // The plan rules, checked while answering (a moment after the last change)
  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      void (async () => {
        const built = build();
        if (!built) {
          if (live) setFound({ issues: [], titles: {} });
          return;
        }
        before.current ??= new Set((await checkEdit([])).map(issueKey));
        const list = await checkEdit(built.ops);
        if (live) setFound({ issues: list, titles: built.key ? { [built.key]: built.title } : {} });
      })();
    }, 350);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the edit depends on the answers only
  }, [form, mode, groupUid, newGroupName, groupParent]);

  if (!plan) return null;
  const w = m.wizard;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const isNewLine = form.lineUid === 'new';
  const steps = mode === 'line' ? (['where', 'what', 'links', 'when', 'details', 'files'] as Step[]) : STEPS;
  const index = steps.indexOf(step);

  const local = wizardProblems({ form, mode, plan, ev, now: new Date(nowMs), pendingOption: option, pendingTag: tag, m });
  const problems = combineProblems(local, found.issues, before.current ?? new Set(), (i) => issueText(i, found.titles));
  /** What is said now: missing things once their question was left (or on «Create») */
  const visible = (p: Problem) => !p.lazy || attempted || (p.step !== null && left.has(p.step));
  const errors = problems.filter((p) => p.severity === 'error');
  const errorSteps = steps.filter((s) => errors.some((p) => p.step === s));
  const atField = new Set(['title-missing', 'line-name-missing']);
  const here = problems.filter((p) => (p.step === step || p.step === null) && visible(p) && !atField.has(p.code));
  const mark = (s: Step): 'error' | 'warning' | null => {
    const mine = problems.filter((p) => p.step === s && visible(p));
    return mine.some((p) => p.severity === 'error') ? 'error' : mine.some((p) => p.severity === 'warning') ? 'warning' : null;
  };
  /** A missing answer said at its field (then not repeated in the list below) */
  const fieldError = (code: string): string | null => problems.find((p) => p.code === code && visible(p))?.text ?? null;
  const go = (next: Step) => {
    if (next === step) return;
    setLeft((l) => (l.has(step) ? l : new Set([...l, step])));
    setStep(next);
  };

  const create = async () => {
    if (errors.length) {
      // Nothing is sent: the first question with something to fix is shown
      setAttempted(true);
      const first = errorSteps[0];
      if (first) go(first);
      return;
    }
    const built = build();
    if (!built) {
      if (connection) setIssues([{ code: 'ref-unknown', severity: 'error', params: { owner: connection.to, field: 'requires', ref: connection.from } }]);
      return;
    }
    await persist(built, built.ops, built.lineOnly ? built.lineName : built.title);
  };

  const persist = async (built: NonNullable<ReturnType<typeof build>>, ops: EditOp[], title: string): Promise<Issue[] | null> => {
    setBusy(true);
    setIssues([]);
    try {
      const result = await applyEdit(ops, m.editor.created({ title }), { lineTabs: Object.keys(built.lineTabsOut).length ? built.lineTabsOut : undefined });
      if (!result.ok) {
        setIssues(result.issues);
        return result.issues;
      }
      if (built.stepUid && form.files.length) await addFiles(built.stepUid, 'step', form.files);
      closeDialog();
      const key = built.stepUid ? getState().data?.plan.uidToId[built.stepUid] : null;
      if (key) window.setTimeout(() => openNode(key, { sheet: true, zoom: true }), 80);
      return null;
    } finally {
      setBusy(false);
    }
  };

  /** A choice button (`key`: its place in a list) */
  const chip = (key: string, active: boolean, label: string, onClick: () => void, icon?: IconName) => (
    <button key={key} type="button" className={`choice ${active ? 'choice-on' : ''}`} aria-pressed={active} onClick={onClick}>
      {icon && <Icon name={icon} />}
      {label}
    </button>
  );

  const filesPanel = () => (
    <div className="stack">
      <p className="note">{w.filesHint}</p>
      <div className="chip-row">
        <button type="button" className="btn btn-tonal" onClick={async () => set('files', [...form.files, ...(await pickFiles('image/*', { multiple: true }))])}>
          <Icon name="image" />
          {m.attachments.library}
        </button>
        <button type="button" className="btn btn-outlined" onClick={async () => set('files', [...form.files, ...(await pickFiles(DOCUMENT_ACCEPT, { multiple: true }))])}>
          <Icon name="attachFile" />
          {m.attachments.document}
        </button>
      </div>
      <ul className="files-docs">
        {form.files.map((f, i) => (
          <li key={`${f.name}-${i}`} className="file-row">
            <span className="file-row-text">
              <span className="file-name">{f.name}</span>
            </span>
            <button type="button" className="icon-btn" aria-label={`${m.common.remove}: ${f.name}`} onClick={() => set('files', form.files.filter((_, j) => j !== i))}>
              <Icon name="close" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );

  const body = () => {
    switch (step) {
      case 'what':
        return (
          <div className="stack">
            <TextField
              label={w.title}
              value={form.title}
              onChange={(v) => set('title', v)}
              autoFocus={mode === 'step'}
              required={mode === 'step'}
              maxLength={PLAN_LIMITS.title}
              placeholder={w.titlePlaceholder}
              error={fieldError('title-missing')}
            />
            <fieldset>
              <legend className="field-label">{w.kindQuestion}</legend>
              <div className="choice-grid">{KINDS.map((k) => chip(k.kind, form.kind === k.kind, w.kinds[k.kind], () => set('kind', k.kind), k.icon))}</div>
              <p className="field-hint">{w.kindHints[form.kind]}</p>
            </fieldset>
            {form.kind === 'decision' && (
              <fieldset>
                <legend className="field-label">{w.options}</legend>
                <label className="field-label" htmlFor="wizard-selection">{decisionLabels(locale).selectionMode}</label>
                <select id="wizard-selection" value={form.selection} onChange={(event) => set('selection', event.target.value as 'single' | 'multiple')}>
                  <option value="single">{decisionLabels(locale).single}</option>
                  <option value="multiple">{decisionLabels(locale).multiple}</option>
                </select>
                <div className="chip-row">
                  {form.options.map((o) => (
                    <button key={o} type="button" className="tag tag-removable" onClick={() => set('options', form.options.filter((x) => x !== o))}>
                      {o}
                      <Icon name="close" />
                    </button>
                  ))}
                </div>
                <form
                  className="inline-add"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const v = cleanLine(option, PLAN_LIMITS.option);
                    if (v && !form.options.includes(v) && form.options.length < PLAN_LIMITS.options) set('options', [...form.options, v]);
                    setOption('');
                  }}
                >
                  <TextField label={w.option} value={option} onChange={setOption} maxLength={PLAN_LIMITS.option} />
                  <button type="submit" className="btn btn-tonal">
                    <Icon name="add" />
                    {m.common.add}
                  </button>
                </form>
              </fieldset>
            )}
            <MarkdownField label={w.description} value={form.description} onChange={(v) => set('description', v)} rows={3} hint={w.descriptionHint} maxLength={PLAN_LIMITS.description} />
          </div>
        );
      case 'where':
        return (
          <div className="stack">
            {mode === 'step' && (
              <fieldset>
                <legend className="field-label">{w.lineQuestion}</legend>
                <div className="choice-grid">
                  {lanes.map((l) => (
                    <span key={l.uid} style={cssVars({ lc: laneVar(l.id) })}>
                      {chip(l.uid, form.lineUid === l.uid, l.name, () => { setForm((f) => ({ ...f, lineUid: l.uid, group: { ...(f.group ?? groupDraftOf()), parent: f.lineUid === l.uid ? f.group?.parent ?? '' : '' }, tabs: lineTabs[l.uid] ?? [] })); setGroupUid(''); setGroupParent(''); }, 'route')}
                    </span>
                  ))}
                  {chip('new', isNewLine, w.newLineChoice, () => { set('lineUid', 'new'); setGroupUid(''); setGroupParent(''); }, 'add')}
                </div>
              </fieldset>
            )}
            {(mode === 'step' || form.title.trim()) && <fieldset className="stack-sm">
              <legend className="field-label">{groupLabels(locale).title}</legend>
              <label className="field">
                <span className="field-label">{groupLabels(locale).parent}</span>
                <select disabled={!!newGroupName.trim()} value={groupUid} onChange={(e) => setGroupUid(e.target.value)}>
                  <option value="">{groupLabels(locale).root}</option>
                  {!isNewLine && groupDocument && locationOptions(groupDocument, form.lineUid).map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
                </select>
              </label>
              <TextField label={groupLabels(locale).createChild} value={newGroupName} onChange={(v) => { setNewGroupName(v); if (v.trim()) setGroupUid(''); }} maxLength={PLAN_LIMITS.title} placeholder={groupLabels(locale).name} />
              {!!newGroupName.trim() && !isNewLine && <label className="field">
                <span className="field-label">{groupLabels(locale).parent}</span>
                <select value={groupParent} onChange={(e) => setGroupParent(e.target.value)}>
                  <option value="">{groupLabels(locale).root}</option>
                  {locationOptions(groupDocument!, form.lineUid).map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
                </select>
              </label>}
            </fieldset>}
            {isNewLine && (
              <>
                <TextField
                  label={w.lineName}
                  value={form.newLine}
                  onChange={(v) => set('newLine', v)}
                  autoFocus={mode === 'line'}
                  maxLength={PLAN_LIMITS.title}
                  required
                  placeholder={w.lineNamePlaceholder}
                  error={fieldError('line-name-missing')}
                />
                <fieldset>
                  <legend className="field-label">{m.priority.label}</legend>
                  <div className="choice-grid">{LINE_PRIORITIES.map((p) => chip(p, form.priority === p, priorityLabel(m, locale, p), () => set('priority', p), 'flag'))}</div>
                  <p className="field-hint">{m.priority.hint}</p>
                </fieldset>
              </>
            )}
            <fieldset>
              <legend className="field-label">{w.tabsQuestion}</legend>
              <p className="field-hint">{w.tabsHint}</p>
              <div className="choice-grid">
                {tabs.map((t) => chip(t.uid, form.tabs.includes(t.uid), t.name, () => set('tabs', form.tabs.includes(t.uid) ? form.tabs.filter((x) => x !== t.uid) : [...form.tabs, t.uid]), isIconName(t.icon) ? t.icon : 'folder'))}
                {!tabs.length && <p className="muted small">{m.tabs.none}</p>}
              </div>
            </fieldset>
            {(mode === 'step' || form.title.trim()) && <Switch label={w.goalQuestion} hint={w.goalHint} checked={form.goal} onChange={(v) => set('goal', v)} />}
            {(mode === 'step' || form.title.trim()) && <GroupFields draft={form.group ?? groupDraftOf()} onChange={(group) => set('group', group)} plan={plan}
              laneUid={form.lineUid} allowContainer={form.kind === 'milestone'} />}
          </div>
        );
      case 'links':
        return (
          <div className="stack">
            <StepPicker plan={plan} picked={form.requires} onChange={(v) => set('requires', v)} label={w.requiresQuestion} hint={w.requiresHint} />
            <StepPicker plan={plan} picked={form.dependents} onChange={(v) => set('dependents', v)} label={w.dependentsQuestion} hint={w.dependentsHint} />
            <TextField label={w.blockedQuestion} hint={w.blockedHint} value={form.blocked} onChange={(v) => set('blocked', v)} maxLength={PLAN_LIMITS.label} />
          </div>
        );
      case 'when':
        return (
          <div className="stack">
            <p className="note">{w.whenHint}</p>
            <div className="grid-2">
              <TextField label={w.date} type="date" value={form.date} onChange={(v) => set('date', v)} />
              <TextField label={`${w.time} (${m.common.optional})`} type="time" value={form.time} onChange={(v) => set('time', v)} disabled={!form.date} />
            </div>
            <div className="grid-2">
              <TextField label={w.duration} type="number" inputMode="numeric" min={0} value={form.durationN} onChange={(v) => set('durationN', v)} />
              <label className="field">
                <span className="field-label">{w.unit}</span>
                <span className="field-box">
                  <select value={form.durationU} onChange={(e) => set('durationU', e.target.value as Form['durationU'])}>
                    {UNITS.map((u) => (
                      <option key={u} value={u}>
                        {m.editor.units[u]}
                      </option>
                    ))}
                  </select>
                </span>
              </label>
            </div>
            <div className="grid-2">
              <TextField label={w.due} hint={w.dueHint} type="date" value={form.due} onChange={(v) => set('due', v)} />
              <TextField label={w.deadline} hint={w.deadlineHint} type="date" value={form.deadline} onChange={(v) => set('deadline', v)} />
            </div>
          </div>
        );
      case 'details':
        return (
          <div className="stack">
            <TextField label={w.place} value={form.address} onChange={(v) => set('address', v)} icon="locationOn" maxLength={PLAN_LIMITS.address} />
            <fieldset>
              <legend className="field-label">{w.tags}</legend>
              <div className="chip-row">
                {form.tags.map((t) => (
                  <button key={t} type="button" className="tag tag-removable" onClick={() => set('tags', form.tags.filter((x) => x !== t))}>
                    <Icon name="tag" />
                    {t}
                    <Icon name="close" />
                  </button>
                ))}
              </div>
              <form
                className="inline-add"
                onSubmit={(e) => {
                  e.preventDefault();
                  const v = cleanLine(tag, PLAN_LIMITS.tag);
                  if (v && !form.tags.includes(v) && form.tags.length < PLAN_LIMITS.tags) set('tags', [...form.tags, v]);
                  setTag('');
                }}
              >
                <TextField label={w.tag} value={tag} onChange={setTag} maxLength={PLAN_LIMITS.tag} />
                <button type="submit" className="btn btn-tonal">
                  <Icon name="add" />
                  {m.common.add}
                </button>
              </form>
            </fieldset>
          </div>
        );
      case 'files':
        return filesPanel();
    }
  };

  const creation = full?.ops.find((op): op is Extract<EditOp, { op: 'step.create' }> => op.op === 'step.create');
  if (full && creation) return <StepCreationEditor creation={{
    operation: creation,
    ops: full.ops,
    lineName: full.isNewLine ? full.lineName : lanes.find(({ uid }) => uid === full.laneUid)?.name ?? '',
    lockKey: !!connection || form.goal || form.dependents.length > 0,
    files: filesPanel(),
    onCreate: (ops, title) => persist(full, ops, title),
    onBack: () => setFull(null),
  }} />;

  return (
    <Modal
      title={mode === 'line' ? w.newLine : w.newStep}
      icon="wand"
      size="lg"
      fullOnPhone
      onClose={closeDialog}
      locked={busy}
      className="wizard"
      header={
        <ScrollRow as="ol" className="wizard-steps" aria-label={w.progress}>
          {steps.map((s, i) => (
            <li key={s}>
              <button
                type="button"
                className={`wizard-step ${s === step ? 'is-current' : i < index ? 'is-done' : ''} ${mark(s) ? `has-${mark(s)}` : ''}`}
                aria-current={s === step ? 'step' : undefined}
                onClick={() => go(s)}
              >
                <span className="wizard-dot">{mark(s) === 'error' ? <Icon name="error" /> : i < index ? <Icon name="check" /> : i + 1}</span>
                <span className="wizard-step-label">{w.steps[s]}</span>
              </button>
            </li>
          ))}
        </ScrollRow>
      }
      actions={
        <>
          <button type="button" className="btn btn-text" disabled={busy || index <= 0} onClick={() => go(steps[index - 1] ?? step)}>
            <Icon name="chevronLeft" />
            {m.common.back}
          </button>
          <button type="button" className="btn btn-text" disabled={busy || !form.title.trim() || isNewLine && !form.newLine.trim()}
            onClick={() => setFull(build())}>{advancedEditorLabel(locale)}</button>
          <span className="flex-1" />
          {index < steps.length - 1 && (
            <button type="button" className="btn btn-outlined" disabled={busy} onClick={() => go(steps[index + 1] ?? step)}>
              {m.common.next}
              <Icon name="chevronRight" />
            </button>
          )}
          <button type="button" data-hotkey-save className="btn btn-filled" disabled={busy} aria-describedby={attempted && errors.length ? 'wizard-blocked' : undefined} onClick={() => void create()}>
            {busy ? <Busy /> : <Icon name="check" />}
            {m.common.create}
          </button>
        </>
      }
    >
      <div className="wizard-body">
        <h3 className="wizard-question">{w.questions[step]}</h3>
        {body()}
        {here.length > 0 && (
          <ul className="issue-list wizard-problems" aria-label={w.check.listLabel} aria-live="polite">
            {here.map((p, n) => (
              <li key={`${p.code}-${n}`} className={p.severity === 'error' ? 'issue-error' : p.severity === 'warning' ? 'issue-warning' : 'issue-info'}>
                <Icon name={p.severity === 'error' ? 'error' : p.severity === 'warning' ? 'warning' : 'info'} />
                <span className="flex-1">{p.text}</span>
              </li>
            ))}
          </ul>
        )}
        {attempted && errorSteps.length > 0 && (
          <p id="wizard-blocked" className="wizard-blocked" role="alert">
            {w.check.fixFirst({ where: fmt.list(errorSteps.map((s) => w.steps[s])) })}
          </p>
        )}
        {issues.length > 0 && <IssueList issues={issues} />}
      </div>
    </Modal>
  );
}
