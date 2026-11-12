import { DOCUMENT_ACCEPT, EXCLUSIVE_KEY_MAX, GROUP_LIMITS, PLAN_LIMITS, PRIORITY_LEVELS, QUANTITY_LIMITS, STEP_KEY_MAX } from '@plan/config';
import { getCurrencyMinorDigits, isCurrencyCode, listGroupAncestors, resolveEffectivePriority, type CompiledPlan } from '@plan/core';
import { STEP_TYPES, type GroupDoc } from '@plan/core/file';
import { useMemo, type ReactNode } from 'react';
import { useStore } from '../../../app/store.ts';
import { useI18n } from '../../../i18n/index.ts';
import { cssVars, laneVar } from '../../../lib/colors.ts';
import { pickFiles } from '../../../lib/files.ts';
import { cleanLine, cleanUrl } from '../../../lib/sanitize.ts';
import { AttachmentList } from '../../attachments/AttachmentList.tsx';
import { analyzeCardinalityChange } from '../../sheet/decisionModel.ts';
import { DateRangeControl, type RangeLimit } from '../../ui/controls/DateRangeControl.tsx';
import { SelectField, Switch, TextField } from '../../ui/Field.tsx';
import { Icon } from '../../ui/Icon.tsx';
import { ChecklistEditor } from '../ChecklistEditor.tsx';
import { CHECKLIST_TYPES, canPlaceGroup, type DraftContext, type DraftField, type NodeDraft, type PriorityChoice } from '../draft/draft.ts';
import { DateInput, DurationInput, MarkdownField, MultiPick, RowList, StepSelect } from '../inputs.tsx';
import { EMPTY_DATE, type DateValue } from '../model.ts';
import { RequirementBuilder } from '../RequirementBuilder.tsx';

/**
 * The fields of the node editor, grouped by what they are about. Both modes are built from these
 * same groups (the simple mode one group per stage with its question, the advanced mode one group
 * per section), so they offer exactly the same capabilities with the same checks; only the order,
 * the words around them and how many are shown at once change.
 */

export interface FieldsProps {
  d: NodeDraft;
  set: (p: Partial<NodeDraft>) => void;
  ctx: DraftContext;
  /** The error of a field (the draft's own checks and the plan rules), already in words */
  err: (f: DraftField) => string | null;
  /** The guided mode (more explanation, choices as big buttons) */
  guided: boolean;
}

/** The step's key in the plan (null for a new step) */
const selfKey = (p: FieldsProps): string | null => p.ctx.plan.uidToId[p.d.uid] ?? null;

function FieldError({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <span className="field-error" role="alert">
      <Icon name="error" />
      {text}
    </span>
  );
}

/** A group with a title (the advanced sections and the stages use the same frame) */
export function FieldGroup({ title, hint, children, id }: { title?: string; hint?: string; children: ReactNode; id?: string }) {
  return (
    <section className="ed-group" aria-labelledby={title && id ? `${id}-t` : undefined}>
      {title && (
        <h3 id={id ? `${id}-t` : undefined} className="ed-group-title">
          {title}
        </h3>
      )}
      {hint && <p className="field-hint">{hint}</p>}
      <div className="form-grid">{children}</div>
    </section>
  );
}

/**
 * Fields a guided stage does not ask first: behind «More options» in the simple mode (never
 * removed: both modes can do the same), shown directly in the advanced mode.
 */
export function Extra({ guided, children }: { guided: boolean; children: ReactNode }) {
  const { m } = useI18n();
  if (!guided) return <>{children}</>;
  return (
    <details className="ed-extra span-2">
      <summary>{m.areas.editor.moreOptions}</summary>
      <div className="form-grid">{children}</div>
    </details>
  );
}

/* ───────────── What it is ───────────── */

export function TitleTypeFields(p: FieldsProps) {
  const { m } = useI18n();
  const e = m.editor;
  const { d, set, err } = p;
  return (
    <>
      <TextField label={e.title} value={d.title} onChange={(v) => set({ title: v })} placeholder={e.titlePlaceholder} required autoFocus maxLength={PLAN_LIMITS.title} error={err('title')} className="span-2" id="ed-title" />
      <div className="field span-2" id="ed-type" tabIndex={-1}>
        <span className="field-label">{e.type}</span>
        <div className={p.guided ? 'type-grid type-grid-guided' : 'type-grid'} role="radiogroup" aria-label={e.type}>
          {STEP_TYPES.map((t) => (
            <button key={t} type="button" role="radio" aria-checked={d.type === t} className="type-option" onClick={() => set({ type: t })}>
              <span className="type-name">{m.stepTypes[t].name}</span>
              <span className="type-hint">{m.stepTypes[t].hint}</span>
            </button>
          ))}
        </div>
      </div>
      <MarkdownField label={e.description} value={d.description} onChange={(v) => set({ description: v })} rows={p.guided ? 3 : 4} maxLength={PLAN_LIMITS.description} className="span-2" />
    </>
  );
}

/* ───────────── Where it goes ───────────── */

/** Path of a box: «Papeles › Banco» */
export function groupPath(groups: readonly GroupDoc[], uid: string): string {
  const byKey = new Map(groups.map((g) => [g.id, g]));
  const g = groups.find((x) => x.uid === uid);
  if (!g) return '';
  const names: string[] = [g.name];
  let cur = g.parent ? byKey.get(g.parent) : undefined;
  let guard = 0;
  while (cur && guard++ < GROUP_LIMITS.depth) {
    names.unshift(cur.name);
    cur = cur.parent ? byKey.get(cur.parent) : undefined;
  }
  return names.join(' › ');
}

export function LocationFields(p: FieldsProps) {
  const { m } = useI18n();
  const x = m.areas.editor;
  const { d, set, ctx, err } = p;
  const tab = useStore((s) => s.prefs.tab);
  const lineTabs = useStore((s) => s.lineTabs);
  const lanes = ctx.plan.lanes.filter((l) => !l.synthetic && (!l.archived || l.uid === d.line));
  // The lines of the open tab first (the context of the creation)
  const ordered = tab ? [...lanes.filter((l) => (lineTabs[l.uid] ?? []).includes(tab)), ...lanes.filter((l) => !(lineTabs[l.uid] ?? []).includes(tab))] : lanes;
  const groups = ctx.doc.groups ?? [];
  const groupOptions = [{ value: '', label: x.group.none }, ...groups.map((g) => ({ value: g.uid, label: groupPath(groups, g.uid) }))];
  const goalNow = d.line ? ctx.plan.lanes.find((l) => l.uid === d.line)?.objective : null;
  return (
    <>
      {p.guided ? (
        <fieldset className="span-2" id="ed-line" tabIndex={-1}>
          <legend className="field-label">{m.wizard.lineQuestion}</legend>
          <div className="choice-grid" role="radiogroup" aria-label={m.editor.line}>
            {ordered.map((l) => (
              <span key={l.uid} style={cssVars({ lc: laneVar(l.id) })}>
                <button type="button" role="radio" aria-checked={d.line === l.uid} className={`choice ${d.line === l.uid ? 'choice-on' : ''}`} onClick={() => set({ line: l.uid })}>
                  <Icon name="route" />
                  {l.name}
                </button>
              </span>
            ))}
          </div>
          <FieldError text={err('line')} />
        </fieldset>
      ) : (
        <div id="ed-line" tabIndex={-1}>
          <SelectField label={m.editor.line} value={d.line} onChange={(v) => set({ line: v })} options={[...(d.line ? [] : [{ value: '', label: x.pickLine }]), ...ordered.map((l) => ({ value: l.uid, label: l.name }))]} error={err('line')} />
        </div>
      )}
      <div className="field span-2 stack-sm" id="ed-group" tabIndex={-1}>
        <SelectField label={x.group.label} value={d.newGroup.on ? '' : d.group} onChange={(v) => set({ group: v, newGroup: { ...d.newGroup, on: false } })} options={groupOptions} hint={x.group.hint} error={err('group')} />
        <Switch label={x.group.newBox} checked={d.newGroup.on} onChange={(v) => set({ newGroup: { ...d.newGroup, on: v } })} />
        {d.newGroup.on && (
          <div className="grid-2" id="ed-newGroup" tabIndex={-1}>
            <TextField label={x.group.newName} value={d.newGroup.name} onChange={(v) => set({ newGroup: { ...d.newGroup, name: v } })} maxLength={GROUP_LIMITS.name} error={err('newGroup')} />
            <SelectField
              label={x.group.inside}
              value={d.newGroup.parent}
              onChange={(v) => set({ newGroup: { ...d.newGroup, parent: v } })}
              options={[{ value: '', label: x.group.topLevel }, ...groups.map((g) => ({ value: g.uid, label: groupPath(groups, g.uid) }))]}
            />
          </div>
        )}
        {(d.group || d.newGroup.on) && (
          <p className="field-hint">{x.group.preview({ path: d.newGroup.on ? [d.newGroup.parent ? groupPath(groups, d.newGroup.parent) : '', d.newGroup.name || '…'].filter(Boolean).join(' › ') : groupPath(groups, d.group) })}</p>
        )}
      </div>
      {d.kind === 'create' && d.type !== 'note' && (
        <div className="span-2">
          <Switch label={m.wizard.goalQuestion} hint={goalNow ? m.wizard.check.goalReplaces({ goal: ctx.plan.nodes[goalNow]?.title ?? goalNow }) : m.wizard.goalHint} checked={d.goal} onChange={(v) => set({ goal: v })} />
        </div>
      )}
    </>
  );
}

/* ───────────── Priority (AP2_PRIORIDAD_EDITAR) ───────────── */

export function PriorityField(p: FieldsProps) {
  const { m } = useI18n();
  const x = m.areas.editor.priority;
  const { d, set, ctx } = p;
  const lane = ctx.plan.lanes.find((l) => l.uid === d.line);
  const lineLevel = lane?.priority ?? 'normal';
  const key = ctx.plan.uidToId[d.uid];
  // What is used now, from the engine (the line's when the step has none of its own)
  const effective = key && d.kind === 'edit' ? resolveEffectivePriority(ctx.plan, key) : null;
  const choices: PriorityChoice[] = ['inherit', ...PRIORITY_LEVELS];
  return (
    <fieldset className="span-2" id="ed-priority" tabIndex={-1}>
      <legend className="field-label">{m.priority.label}</legend>
      <div className="choice-grid" role="radiogroup" aria-label={m.priority.label}>
        {choices.map((c) => (
          <button key={c} type="button" role="radio" aria-checked={d.priority === c} className={`choice ${d.priority === c ? 'choice-on' : ''}`} onClick={() => set({ priority: c })}>
            <Icon name={c === 'inherit' ? 'layers' : 'flag'} />
            {c === 'inherit' ? x.inherit({ level: m.priority.names[lineLevel] }) : m.priority.names[c]}
          </button>
        ))}
      </div>
      <p className="field-hint">
        {d.priority === 'inherit' ? x.inherited({ level: m.priority.names[lineLevel], line: lane?.name ?? '' }) : x.own({ level: m.priority.names[d.priority] })}
        {effective && d.priority !== 'inherit' && effective.inherited && ` ${x.savedInherits}`}
      </p>
      {d.priority !== 'inherit' && (
        <button type="button" className="btn btn-text btn-sm" onClick={() => set({ priority: 'inherit' })}>
          <Icon name="undo" />
          {x.restore}
        </button>
      )}
    </fieldset>
  );
}

export function KeyField(p: FieldsProps) {
  const { m } = useI18n();
  return (
    <TextField
      label={m.editor.key}
      value={p.d.key}
      onChange={(v) => p.set({ key: v.toUpperCase().replace(/[^A-Z0-9_]/g, '_') })}
      hint={p.d.kind === 'create' ? m.areas.editor.keyAuto : m.editor.keyHint}
      maxLength={STEP_KEY_MAX}
      spellCheck={false}
      error={p.err('key')}
      id="ed-key"
    />
  );
}

/* ───────────── Decisions (AP2_DEC_RUTAS_UI) ───────────── */

export function DecisionFields(p: FieldsProps) {
  const { m } = useI18n();
  const e = m.editor;
  const x = m.areas.editor.decisionEdit;
  const { d, set, ctx, err } = p;
  const key = selfKey(p);
  const node = key ? ctx.plan.nodes[key] : undefined;
  const reduce = d.kind === 'edit' && key && node?.selection === 'multiple' && d.selection === 'single' && ctx.ev ? analyzeCardinalityChange(ctx.plan, ctx.ev, key, 'single') : null;
  const addPending = () => {
    const name = cleanLine(d.pending.option, PLAN_LIMITS.option);
    if (!name || d.options.some((o) => o.name.trim() === name) || d.options.length >= PLAN_LIMITS.options) return;
    set({ options: [...d.options, { name, note: '', expires: { ...EMPTY_DATE }, detour: false }], pending: { ...d.pending, option: '' } });
  };
  return (
    <>
      <fieldset className="span-2" id="ed-selection" tabIndex={-1}>
        <legend className="field-label">{x.selection}</legend>
        <div className="choice-grid" role="radiogroup" aria-label={x.selection}>
          {(['single', 'multiple'] as const).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={d.selection === s} className={`choice ${d.selection === s ? 'choice-on' : ''}`} onClick={() => set({ selection: s, keepRoute: '' })}>
              <Icon name={s === 'single' ? 'callSplit' : 'checklist'} />
              {s === 'single' ? x.single : x.multiple}
            </button>
          ))}
        </div>
        <p className="field-hint">{d.selection === 'single' ? x.singleHint : x.multipleHint}</p>
        {reduce?.needsResolution && (
          <div className="callout callout-warn" role="group" aria-label={x.reduceTitle}>
            <div className="stack-sm">
              <p className="text-strong">{x.reduceTitle}</p>
              <p>{x.reduceHint({ n: reduce.branches.length })}</p>
              {reduce.branches.map((b) => (
                <label key={b.option} className="check-row">
                  <input type="radio" name={`keep-${d.uid}`} checked={d.keepRoute === b.option} onChange={() => set({ keepRoute: b.option })} />
                  <span>{x.keep({ option: b.option, done: b.done, active: b.doing, steps: b.steps })}</span>
                </label>
              ))}
              <p className="field-hint">{x.reduceCancel}</p>
              <FieldError text={err('selection')} />
            </div>
          </div>
        )}
      </fieldset>
      <div className="span-2 stack" id="ed-options" tabIndex={-1}>
        <span className="field-label">{e.options}</span>
        <RowList
          items={d.options}
          onChange={(options) => set({ options })}
          make={() => ({ name: '', note: '', expires: { ...EMPTY_DATE }, detour: false })}
          addLabel={e.addOption}
          removeLabel={e.remove}
          max={PLAN_LIMITS.options}
          render={(o, setO, i) => (
            <div className="option-row">
              <TextField label={`${e.optionName} ${i + 1}`} value={o.name} onChange={(v) => setO({ ...o, name: v })} maxLength={PLAN_LIMITS.option} />
              <Extra guided={p.guided}>
                <TextField label={e.optionNote} value={o.note} onChange={(v) => setO({ ...o, note: v })} maxLength={PLAN_LIMITS.label} />
                <DateInput label={e.optionExpires} value={o.expires} onChange={(v) => setO({ ...o, expires: v })} plan={ctx.plan} self={key} modes={['none', 'day', 'time', 'relative']} />
                <Switch label={e.optionDetour} checked={o.detour} onChange={(v) => setO({ ...o, detour: v })} />
              </Extra>
            </div>
          )}
        />
        {p.guided && (
          <form
            className="inline-add"
            onSubmit={(ev) => {
              ev.preventDefault();
              addPending();
            }}
          >
            <TextField label={m.wizard.option} value={d.pending.option} onChange={(v) => set({ pending: { ...d.pending, option: v } })} maxLength={PLAN_LIMITS.option} />
            <button type="submit" className="btn btn-tonal">
              <Icon name="add" />
              {m.common.add}
            </button>
          </form>
        )}
        <FieldError text={err('options')} />
      </div>
    </>
  );
}

/* ───────────── Dates (AP2_SLIDER_*, AP2_FECHAS_HABILES_EDITOR) ───────────── */

type DateShape = 'none' | 'single' | 'range' | 'window';

const isFixed = (v: DateValue): boolean => (v.mode === 'day' || v.mode === 'time') && !!v.day;

/** How the date of the draft is shaped now (a «±» window: a fixed date with symmetric limits) */
export function dateShapeOf(d: NodeDraft): DateShape {
  if (d.dateRange) return 'range';
  if (d.date.mode === 'none') return 'none';
  return 'single';
}

const deviceZone = (): string | null => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
};

export function DateFields(p: FieldsProps) {
  const { m } = useI18n();
  const e = m.editor;
  const x = m.areas.editor.dates;
  const { d, set, ctx, err } = p;
  const key = selfKey(p);
  const zone = useMemo(deviceZone, []);
  const ne = key ? ctx.ev?.nodes[key] : undefined;
  const shape = dateShapeOf(d);
  const bd = { ev: ctx.ev ?? null };
  const limits: RangeLimit[] = [...(isFixed(d.notBefore) ? [{ value: d.notBefore, label: e.notBefore, side: 'min' as const }] : []), ...(isFixed(d.deadline) ? [{ value: d.deadline, label: e.deadline, side: 'max' as const }] : [])];
  const [windowOn, setWindowOn] = [
    d.date.mode === 'time' && isFixed(d.notBefore) && isFixed(d.due) && !d.dateRange,
    (on: boolean) => (on ? set({ dateRange: false, notBefore: d.date, due: d.date }) : set({ notBefore: { ...EMPTY_DATE }, due: { ...EMPTY_DATE } })),
  ];
  const setShape = (s: DateShape) => {
    if (s === 'none') set({ dateRange: false, date: { ...EMPTY_DATE }, dateTo: { ...EMPTY_DATE } });
    else if (s === 'single') set({ dateRange: false, date: d.date.mode === 'none' ? { ...EMPTY_DATE, mode: 'day' } : d.date });
    else if (s === 'range') set({ dateRange: true, date: d.date.mode === 'none' ? { ...EMPTY_DATE, mode: 'day' } : d.date });
  };
  return (
    <>
      <fieldset className="span-2" id="ed-date" tabIndex={-1}>
        <legend className="field-label">{e.date}</legend>
        <div className="choice-grid" role="radiogroup" aria-label={e.date}>
          {(['none', 'single', 'range'] as const).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={shape === s} className={`choice ${shape === s ? 'choice-on' : ''}`} onClick={() => setShape(s)}>
              {x.shape[s]}
            </button>
          ))}
        </div>
        {shape !== 'none' && (
          <div className="stack-sm">
            {shape === 'range' ? (
              <div className="grid-2">
                <DateInput label={e.from} value={d.date} onChange={(v) => set({ date: v })} plan={ctx.plan} self={key} modes={['day', 'time', 'relative']} businessDays={bd} error={err('date')} />
                <DateInput label={e.to} value={d.dateTo} onChange={(v) => set({ dateTo: v })} plan={ctx.plan} self={key} modes={['none', 'day', 'time', 'relative']} businessDays={bd} />
              </div>
            ) : (
              <DateInput label={e.date} value={d.date} onChange={(v) => set({ date: v })} plan={ctx.plan} self={key} modes={['day', 'time', 'relative', 'text']} businessDays={bd} error={err('date')} />
            )}
            <DateRangeControl
              label={shape === 'range' ? x.rangeSlider : x.pointSlider}
              kind={shape === 'range' ? 'range' : 'point'}
              from={d.date}
              to={shape === 'range' ? d.dateTo : null}
              onChange={(from, to) => set({ date: from, ...(shape === 'range' && to ? { dateTo: to } : {}) })}
              limits={limits}
              resolvedFrom={ne?.timing.scheduled ?? null}
              zone={zone}
            />
            {d.date.mode === 'time' && shape === 'single' && <Switch label={x.window} hint={x.windowHint} checked={windowOn} onChange={setWindowOn} />}
            {windowOn && <DateRangeControl label={x.windowSlider} kind="window" anchor={d.date} from={d.notBefore} to={d.due} onChange={(from, to) => set({ notBefore: from, due: to ?? d.due })} zone={zone} />}
          </div>
        )}
      </fieldset>
      <DurationInput label={e.duration} value={d.duration} onChange={(v) => set({ duration: v })} error={err('duration')} />
      {!windowOn && <DateInput id="ed-notBefore" label={e.notBefore} value={d.notBefore} onChange={(v) => set({ notBefore: v })} plan={ctx.plan} self={key} businessDays={bd} error={err('notBefore')} />}
      {!windowOn && <DateInput id="ed-due" label={e.due} value={d.due} onChange={(v) => set({ due: v })} plan={ctx.plan} self={key} businessDays={bd} error={err('due')} />}
      <DateInput id="ed-deadline" label={e.deadline} value={d.deadline} onChange={(v) => set({ deadline: v })} plan={ctx.plan} self={key} businessDays={bd} error={err('deadline')} />
      {(d.type === 'wait' || d.type === 'uncertainty' || d.auto.mode !== 'none') && <DateInput id="ed-auto" label={e.autoComplete} value={d.auto} onChange={(v) => set({ auto: v })} plan={ctx.plan} self={key} businessDays={bd} error={err('auto')} />}
      {(d.type === 'wait' || d.type === 'uncertainty' || d.expFrom.mode !== 'none') && (
        <div className="span-2 grid-2" id="ed-expected" tabIndex={-1}>
          <DateInput label={m.chips.value({ label: e.expected, value: e.from })} value={d.expFrom} onChange={(v) => set({ expFrom: v })} plan={ctx.plan} self={key} error={err('expected')} />
          <DateInput label={m.chips.value({ label: e.expected, value: e.to })} value={d.expTo} onChange={(v) => set({ expTo: v })} plan={ctx.plan} self={key} />
        </div>
      )}
      {(d.type === 'document' || d.validity.amount || d.validity.raw) && <DurationInput label={e.validity} value={d.validity} onChange={(v) => set({ validity: v })} error={err('validity')} />}
    </>
  );
}

/* ───────────── Money and partial amounts (AP2_DINERO_CONTROLES) ───────────── */

export function AmountFields(p: FieldsProps) {
  const { m } = useI18n();
  const x = m.areas.editor.amounts;
  const { d, set, err } = p;
  const digits = isCurrencyCode(d.money.currency.toUpperCase()) ? getCurrencyMinorDigits(d.money.currency.toUpperCase()) : null;
  return (
    <>
      <div className="span-2 stack-sm card-flat" id="ed-money" tabIndex={-1}>
        <Switch label={x.moneyOn} hint={x.moneyHint} checked={d.money.on} onChange={(v) => set({ money: { ...d.money, on: v }, ...(v ? { quantity: { ...d.quantity, on: false } } : {}) })} />
        {d.money.on && (
          <div className="form-grid">
            <TextField
              label={x.amount}
              value={d.money.amount}
              onChange={(v) => set({ money: { ...d.money, amount: v } })}
              inputMode="decimal"
              hint={digits !== null ? x.decimals({ n: digits, currency: d.money.currency.toUpperCase() }) : undefined}
              error={err('money')}
            />
            <TextField
              label={x.currency}
              value={d.money.currency}
              onChange={(v) =>
                set({
                  money: {
                    ...d.money,
                    currency: v
                      .toUpperCase()
                      .replace(/[^A-Z]/g, '')
                      .slice(0, 3),
                  },
                })
              }
              hint={x.currencyHint}
              maxLength={3}
              spellCheck={false}
            />
            <fieldset className="span-2">
              <legend className="field-label">{x.mode}</legend>
              <div className="choice-grid" role="radiogroup" aria-label={x.mode}>
                {(['payment', 'funds'] as const).map((mode) => (
                  <button key={mode} type="button" role="radio" aria-checked={d.money.mode === mode} className={`choice ${d.money.mode === mode ? 'choice-on' : ''}`} onClick={() => set({ money: { ...d.money, mode } })}>
                    {x.modes[mode]}
                  </button>
                ))}
              </div>
              <p className="field-hint">{x.modeHints[d.money.mode]}</p>
            </fieldset>
          </div>
        )}
      </div>
      <div className="span-2 stack-sm card-flat" id="ed-quantity" tabIndex={-1}>
        <Switch label={x.quantityOn} hint={x.quantityHint} checked={d.quantity.on && !d.money.on} disabled={d.money.on} onChange={(v) => set({ quantity: { ...d.quantity, on: v } })} />
        {d.quantity.on && !d.money.on && (
          <div className="grid-2">
            <TextField label={x.required} value={d.quantity.required} onChange={(v) => set({ quantity: { ...d.quantity, required: v } })} inputMode="decimal" error={err('quantity')} />
            <TextField label={x.unit} value={d.quantity.unit} onChange={(v) => set({ quantity: { ...d.quantity, unit: v } })} maxLength={QUANTITY_LIMITS.unit} placeholder={x.unitPlaceholder} />
          </div>
        )}
      </div>
    </>
  );
}

/* ───────────── Requirements and connections ───────────── */

export function RequirementFields(p: FieldsProps) {
  const { m } = useI18n();
  const e = m.editor;
  const x = m.areas.editor;
  const { d, set, ctx, err } = p;
  const key = selfKey(p);
  const plan = ctx.plan;
  const lanes = plan.lanes.filter((l) => !l.synthetic);
  const stepOptions = plan.topo.filter((k) => k !== key && plan.nodes[k]?.kind !== 'start' && plan.nodes[k]?.kind !== 'note').map((k) => ({ value: k, label: `${plan.nodes[k]?.title ?? k} (${k})` }));
  const decisions = (k: string) => plan.decisions[k]?.map((o) => o.label) ?? [];
  if (d.type === 'note')
    return (
      <div className="span-2" id="ed-annotates" tabIndex={-1}>
        <StepSelect plan={plan} value={d.annotates} onChange={(v) => set({ annotates: v })} label={e.annotates} exclude={key} />
        <p className="field-hint">{m.wizard.check.noteLinks}</p>
      </div>
    );
  return (
    <>
      <RequirementBuilder plan={plan} self={key} value={d.req} onChange={(req) => set({ req })} decisions={decisions} error={err('req')} />
      {d.kind === 'create' && (
        <div className="span-2" id="ed-dependents" tabIndex={-1}>
          <MultiPick label={x.dependents} hint={x.dependentsHint} values={d.dependents} options={stepOptions} onChange={(v) => set({ dependents: v })} />
          <FieldError text={err('dependents')} />
        </div>
      )}
      <Extra guided={p.guided}>
        <MultiPick label={e.suggested} values={d.suggested} options={stepOptions} onChange={(v) => set({ suggested: v })} />
        <MultiPick label={e.sharedWith} values={d.shared} options={lanes.filter((l) => l.uid !== d.line).map((l) => ({ value: l.id, label: l.name }))} onChange={(v) => set({ shared: v })} />
        <StepSelect plan={plan} value={d.restarts} onChange={(v) => set({ restarts: v })} label={e.restarts} exclude={key} />
      </Extra>
    </>
  );
}

/* ───────────── Blocks, blocking events and XOR (AP2_BLOQUEO_UI) ───────────── */

export function RuleFields(p: FieldsProps) {
  const { m } = useI18n();
  const e = m.editor;
  const x = m.areas.editor.rules;
  const { d, set, ctx, err } = p;
  const plan = ctx.plan;
  // Targets by uid: the lines and the steps (never itself nor its own line)
  const targetOptions = [
    ...plan.lanes.filter((l) => !l.synthetic && !l.archived && l.uid !== d.line).map((l) => ({ value: l.uid, label: x.lineTarget({ name: l.name }) })),
    ...plan.topo.filter((k) => plan.nodes[k]?.uid !== d.uid && plan.nodes[k]?.kind !== 'start' && plan.nodes[k]?.kind !== 'note').map((k) => ({ value: plan.nodes[k]?.uid ?? k, label: plan.nodes[k]?.title ?? k })),
  ];
  const groupsXor = Object.keys(plan.exclusives ?? {});
  return (
    <>
      <div className="span-2 stack-sm card-flat" id="ed-blocked" tabIndex={-1}>
        <Switch label={e.blocked} checked={d.blockedOn} onChange={(v) => set({ blockedOn: v })} hint={x.manualHint} />
        {d.blockedOn && <TextField label={e.blockedReason} value={d.blockedReason} onChange={(v) => set({ blockedReason: v })} maxLength={PLAN_LIMITS.label} />}
      </div>
      <Extra guided={p.guided}>
        <TextField label={e.blockedIf} value={d.blockedIf} onChange={(v) => set({ blockedIf: v })} hint={e.expressionHint} spellCheck={false} maxLength={PLAN_LIMITS.expression} error={err('blockedIf')} className="span-2" id="ed-blockedIf" />
      </Extra>
      <div className="span-2 stack-sm card-flat" id="ed-blocks" tabIndex={-1}>
        <Switch label={x.blocksOn} hint={x.blocksHint} checked={d.blocks.on} onChange={(v) => set({ blocks: { ...d.blocks, on: v } })} />
        {d.blocks.on && (
          <div className="form-grid">
            <div className="span-2">
              <MultiPick label={x.targets} hint={x.targetsHint} values={d.blocks.targets} options={targetOptions} onChange={(v) => set({ blocks: { ...d.blocks, targets: v } })} />
            </div>
            <TextField label={x.reason} value={d.blocks.reason} onChange={(v) => set({ blocks: { ...d.blocks, reason: v } })} maxLength={PLAN_LIMITS.label} />
            <SelectField
              label={x.when}
              value={d.blocks.when}
              onChange={(v) => set({ blocks: { ...d.blocks, when: v } })}
              options={[
                { value: '' as const, label: x.whenDefault },
                { value: 'doing' as const, label: x.whenDoing },
                { value: 'window' as const, label: x.whenWindow },
              ]}
            />
            <FieldError text={err('blocks')} />
          </div>
        )}
      </div>
      <div className="span-2" id="ed-exclusive" tabIndex={-1}>
        <TextField label={x.exclusive} hint={x.exclusiveHint} value={d.exclusive} onChange={(v) => set({ exclusive: v.toUpperCase().replace(/[^A-Z0-9_]/g, '_') })} maxLength={EXCLUSIVE_KEY_MAX} spellCheck={false} error={err('exclusive')} />
        {groupsXor.length > 0 && (
          <div className="chip-row" aria-label={x.exclusiveExisting}>
            {groupsXor.map((g) => (
              <button key={g} type="button" className={`choice ${d.exclusive === g ? 'choice-on' : ''}`} aria-pressed={d.exclusive === g} onClick={() => set({ exclusive: d.exclusive === g ? '' : g })}>
                {g}
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

/* ───────────── Details, more, checklist, files ───────────── */

export function DetailFields(p: FieldsProps) {
  const { m } = useI18n();
  const e = m.editor;
  const { d, set } = p;
  return (
    <>
      <TextField label={e.address} value={d.address} onChange={(v) => set({ address: v })} icon="locationOn" maxLength={PLAN_LIMITS.address} className="span-2" id="ed-address" />
      <div className="field span-2" id="ed-links" tabIndex={-1}>
        <span className="field-label">{e.links}</span>
        <RowList
          items={d.links}
          onChange={(links) => set({ links })}
          make={() => ({ text: '', url: '' })}
          addLabel={e.addLink}
          removeLabel={e.remove}
          max={PLAN_LIMITS.links}
          render={(l, setL) => (
            <div className="grid-2">
              <TextField label={e.linkText} value={l.text} onChange={(v) => setL({ ...l, text: v })} maxLength={PLAN_LIMITS.label} />
              <TextField
                label={e.linkUrl}
                type="url"
                value={l.url}
                onChange={(v) => setL({ ...l, url: v })}
                maxLength={PLAN_LIMITS.url}
                error={l.url && !cleanUrl(l.url, PLAN_LIMITS.url) ? m.issues['link-invalid']({ value: l.url, step: d.title }) : null}
              />
            </div>
          )}
        />
      </div>
      <div className="field span-2" id="ed-contacts" tabIndex={-1}>
        <span className="field-label">{e.contacts}</span>
        <RowList
          items={d.contacts}
          onChange={(contacts) => set({ contacts })}
          make={() => ''}
          addLabel={e.addContact}
          removeLabel={e.remove}
          max={PLAN_LIMITS.contacts}
          render={(c, setC, i) => <TextField label={`${e.contacts} ${i + 1}`} value={c} onChange={setC} maxLength={PLAN_LIMITS.contact} />}
        />
      </div>
      <TextField label={e.tags} value={d.tags} onChange={(v) => set({ tags: v })} hint={e.tagsHint} icon="tag" className="span-2" id="ed-tags" error={p.err('tags')} />
    </>
  );
}

export function MoreFields(p: FieldsProps) {
  const { m } = useI18n();
  const e = m.editor;
  const { d, set, ctx, err } = p;
  const key = selfKey(p);
  return (
    <>
      <TextField label={e.label} value={d.label} onChange={(v) => set({ label: v })} hint={e.labelHint} maxLength={PLAN_LIMITS.label} className="span-2" id="ed-label" />
      <div className="span-2 stack-sm card-flat" id="ed-input" tabIndex={-1}>
        <Switch label={e.input} checked={d.inputOn} onChange={(v) => set({ inputOn: v })} />
        {d.inputOn && (
          <div className="form-grid">
            <TextField label={e.inputLabel} value={d.inputLabel} onChange={(v) => set({ inputLabel: v })} maxLength={PLAN_LIMITS.label} error={err('input')} />
            <Switch label={e.inputRequired} checked={d.inputRequired} onChange={(v) => set({ inputRequired: v })} />
            <DateInput label={e.inputMin} value={d.inputMin} onChange={(v) => set({ inputMin: v })} plan={ctx.plan} self={key} />
            <DateInput label={e.inputMax} value={d.inputMax} onChange={(v) => set({ inputMax: v })} plan={ctx.plan} self={key} />
            <TextField label={e.inputHelp} value={d.inputHelp} onChange={(v) => set({ inputHelp: v })} maxLength={PLAN_LIMITS.label} className="span-2" />
          </div>
        )}
      </div>
      <div className="span-2 stack-sm card-flat" id="ed-repeat" tabIndex={-1}>
        <Switch label={e.repeat} checked={d.repeatOn} onChange={(v) => set({ repeatOn: v })} />
        {d.repeatOn && (
          <div className="form-grid">
            <TextField label={e.repeatTimes} type="number" min={2} max={PLAN_LIMITS.repeatTimes} value={d.repeatTimes} onChange={(v) => set({ repeatTimes: v })} error={err('repeat')} />
            <DurationInput label={e.repeatEvery} value={d.repeatEvery} onChange={(v) => set({ repeatEvery: v })} />
            <Switch label={e.repeatChained} checked={d.repeatChained} onChange={(v) => set({ repeatChained: v })} />
            <TextField label={e.repeatTitle} value={d.repeatTitle} onChange={(v) => set({ repeatTitle: v })} maxLength={PLAN_LIMITS.title} />
          </div>
        )}
      </div>
    </>
  );
}

export function ChecklistFields(p: FieldsProps) {
  const { m } = useI18n();
  if (!CHECKLIST_TYPES.has(p.d.type)) return null;
  return (
    <div className="span-2 stack" id="ed-checklist" tabIndex={-1}>
      <p className="note">{m.checklist.intro}</p>
      <ChecklistEditor rows={p.d.checklist} onChange={(checklist) => p.set({ checklist })} />
      <FieldError text={p.err('checklist')} />
    </div>
  );
}

export function FileFields(p: FieldsProps) {
  const { m } = useI18n();
  const { d, set } = p;
  if (d.kind === 'edit') return <AttachmentList owner={d.uid} ownerKind="step" title={d.title} />;
  return (
    <div className="span-2 stack-sm" id="ed-files" tabIndex={-1}>
      <p className="note">{m.wizard.filesHint}</p>
      <div className="chip-row">
        <button type="button" className="btn btn-tonal" onClick={async () => set({ files: [...d.files, ...(await pickFiles('image/*', { multiple: true }))] })}>
          <Icon name="image" />
          {m.attachments.library}
        </button>
        <button type="button" className="btn btn-outlined" onClick={async () => set({ files: [...d.files, ...(await pickFiles(DOCUMENT_ACCEPT, { multiple: true }))] })}>
          <Icon name="attachFile" />
          {m.attachments.document}
        </button>
      </div>
      <ul className="files-docs">
        {d.files.map((f, i) => (
          <li key={`${f.name}-${i}`} className="file-row">
            <span className="file-row-text">
              <span className="file-name">{f.name}</span>
            </span>
            <button type="button" className="icon-btn" aria-label={`${m.common.remove}: ${f.name}`} onClick={() => set({ files: d.files.filter((_, j) => j !== i) })}>
              <Icon name="close" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A box can go inside another one (used by the box editor; never into itself or a descendant) */
export const placeGroupAllowed = (ctx: DraftContext, group: string, parent: string): boolean => canPlaceGroup(ctx, group, parent);

/** The chain of boxes of a step, by key (for the sheet's «inside» line) */
export function listStepBoxes(plan: CompiledPlan, key: string): string[] {
  const g = plan.nodes[key]?.group;
  if (!g || !plan.groups) return [];
  return [...listGroupAncestors(plan.groups, g).reverse(), g];
}
