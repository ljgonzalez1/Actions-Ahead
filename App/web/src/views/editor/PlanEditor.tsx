import { v8Messages } from '@plan/i18n';
import { PLAN_LIMITS } from '@plan/config';
import type { CompiledPlan, FundSpec } from '@plan/core';
import type { EditOp, PlanPatch } from '@plan/core/edit';
import { WEEKDAYS, type TimelineDoc } from '@plan/core/file';
import { useMemo, useState } from 'react';
import { applyEdit } from '../../app/editing.ts';
import { usePlan } from '../../app/plan.ts';
import { useStore } from '../../app/store.ts';
import { closeEditor } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { issueText } from '../../lib/issues.ts';
import { cleanLine } from '../../lib/sanitize.ts';
import { SelectField, TextField } from '../ui/Field.tsx';
import { RowList, StepSelect } from './inputs.tsx';
import { same } from './model.ts';
import { EditorShell } from './Shell.tsx';
import { issueField, useEditCheck } from './useEditCheck.ts';

type Weekday = (typeof WEEKDAYS)[number];
const DEFAULT_WORKDAYS: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri'];
/** ISO weekday numbers (1 = Monday) written as numbers in a file */
const ISO_WEEKDAY: Record<string, Weekday> = { '1': 'mon', '2': 'tue', '3': 'wed', '4': 'thu', '5': 'fri', '6': 'sat', '7': 'sun' };
const MONDAY = new Date(2026, 10, 2);

interface Row {
  date: string;
  end: string;
  text: string;
  kind: NonNullable<TimelineDoc['kind']>;
  step: string;
}

type Tab = 'basics' | 'calendar' | 'timeline' | 'funds';

/** Title, start, goal, workdays, holidays and the context dates of the plan */
export function PlanEditor() {
  const { m, fmt, locale } = useI18n();
  const e = m.editor;
  const plan = usePlan() as CompiledPlan;
  const doc = useStore((s) => s.data?.document);
  const info = doc?.plan;
  const [tab, setTab] = useState<Tab>('basics');
  const initialWork = (info?.workdays ?? DEFAULT_WORKDAYS).map((d) => ISO_WEEKDAY[String(d)] ?? (String(d).slice(0, 3).toLowerCase() as Weekday));
  const [initial] = useState(() => ({
    title: info?.title ?? '',
    subtitle: info?.subtitle ?? '',
    start: info?.start ?? '',
    timezone: info?.timezone ?? '',
    goal: info?.goal ?? '',
    workdays: WEEKDAYS.filter((d) => initialWork.includes(d)),
    holidays: info?.holidays ?? [],
    funds: (info?.funds ?? []) as FundSpec[],
    timeline: (doc?.timeline ?? []).map((t): Row => ({ date: t.date, end: t.end ?? '', text: t.text, kind: t.kind ?? 'context', step: t.step ?? '' })),
  }));
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));

  const ops = useMemo((): EditOp[] | null => {
    const fields = (f: typeof form): PlanPatch => ({
      title: cleanLine(f.title, PLAN_LIMITS.title),
      subtitle: cleanLine(f.subtitle, PLAN_LIMITS.title) || null,
      start: f.start || null,
      timezone: f.timezone.trim() || null,
      goal: f.goal || null,
      workdays: same(f.workdays, DEFAULT_WORKDAYS) && !info?.workdays ? null : f.workdays,
      holidays: f.holidays.filter(Boolean).length ? f.holidays.filter(Boolean).slice(0, PLAN_LIMITS.holidays) : null,
      funds: f.funds.length ? f.funds : null,
    });
    const a = fields(form);
    const b = fields(initial);
    if (!a.title) return null;
    const out: EditOp[] = [];
    const patch: Record<string, unknown> = {};
    for (const k of Object.keys(a) as Array<keyof PlanPatch>) if (!same(a[k], b[k])) patch[k] = a[k];
    if (Object.keys(patch).length) out.push({ op: 'plan.update', set: patch as PlanPatch });
    const rows = (list: Row[]): TimelineDoc[] =>
      list
        .filter((r) => r.date && r.text.trim())
        .slice(0, PLAN_LIMITS.timeline)
        .map((r) => ({ date: r.date, ...(r.end ? { end: r.end } : {}), text: cleanLine(r.text, PLAN_LIMITS.timelineText), ...(r.kind !== 'context' ? { kind: r.kind } : {}), ...(r.step ? { step: r.step } : {}) }));
    if (!same(rows(form.timeline), rows(initial.timeline))) out.push({ op: 'timeline.replace', items: rows(form.timeline) });
    return out.length ? out : null;
  }, [form, initial, info?.workdays]);
  const { issues, blocking, checking } = useEditCheck(ops);
  const errorOf = (...fields: string[]): string | null => {
    const hit = blocking.find((i) => fields.includes(issueField(i) ?? ''));
    return hit ? issueText(hit) : null;
  };
  const save = async () => {
    if (!ops) return;
    setBusy(true);
    const r = await applyEdit(ops, e.saved);
    setBusy(false);
    if (r.ok) closeEditor();
  };
  const dayNames = fmt.weekdays(MONDAY.getDay());

  return (
    <EditorShell
      title={e.plan}
      icon="tune"
      tabs={[
        { id: 'basics', label: e.sections.basics, icon: 'editNote' },
        { id: 'calendar', label: m.calendar.title, icon: 'calendarMonth' },
        { id: 'funds', label: 'Funds / Fondos', icon: 'tune' },
        { id: 'timeline', label: e.timeline, icon: 'timeline' },
      ]}
      tab={tab}
      onTab={(t) => setTab(t as Tab)}
      dirty={!!ops}
      busy={busy}
      checking={checking}
      issues={issues}
      blocking={blocking.length}
      onSave={() => void save()}
      summary={<div className="stack-sm">
        <p><strong>{e.planTitle}:</strong> {form.title}</p>
        <p><strong>{e.planSubtitle}:</strong> {form.subtitle || '—'}</p>
        <p><strong>{e.planStart}:</strong> {form.start || '—'}</p>
        <p><strong>{e.planGoal}:</strong> {form.goal || '—'}</p>
        <p><strong>{e.workdays}:</strong> {form.workdays.join(', ')}</p>
        <p><strong>{e.holidays}:</strong> {form.holidays.filter(Boolean).join(', ') || '—'}</p>
        <p><strong>{e.timeline}:</strong> {form.timeline.filter((row) => row.date && row.text).length}</p>
        <p><strong>Funds:</strong> {form.funds.length}</p>
      </div>}
    >
      {tab === 'funds' && <section className="stack-sm" aria-label="Fondos monetarios">
        <p className="field-hint">Los fondos son compartidos entre las tareas que los utilicen. La disponibilidad no incluye montos reservados o pagados. Cada moneda es independiente.</p>
        {form.funds.map((fund, i) => {
          const edit = (p: Partial<FundSpec>) => set({ funds: form.funds.map((x, j) => j === i ? { ...x, ...p } : x) });
          return <fieldset key={i} className="stack-sm" style={{ border: '1px solid var(--border, #999)', padding: '0.75rem' }}>
            <legend>{fund.id || `Fondo ${i + 1}`}</legend>
            <label className="field-box">ID<input value={fund.id} onChange={(ev) => edit({ id: ev.target.value })} /></label>
            <label className="field-box">Moneda ISO 4217<input value={fund.currency} onChange={(ev) => edit({ currency: ev.target.value.toUpperCase() })} maxLength={3} /></label>
            <label className="field-box">Disponible total (exacto)<input type="text" inputMode="decimal" value={fund.available} onChange={(ev) => edit({ available: ev.target.value })} /></label>
            <label className="field-box">Decimales<input type="number" min={0} max={3} value={fund.decimals} onChange={(ev) => edit({ decimals: Number(ev.target.value) })} /></label>
            <label className="input-row"><input type="checkbox" checked={!!fund.fx} onChange={(ev) => edit({ fx: ev.target.checked ? { from: fund.currency === 'USD' ? 'CLP' : 'USD', rate: '1', date: new Date().toISOString().slice(0, 10), rounding: 'half-up' } : undefined })} />Registrar conversión con tasa y fecha</label>
            {fund.fx && <>
              <label className="field-box">Moneda de origen (ISO 4217)<input value={fund.fx.from} maxLength={3} onChange={(ev) => edit({ fx: { ...fund.fx!, from: ev.target.value.toUpperCase() } })} /></label>
              <label className="field-box">Tasa exacta (1 unidad de origen)<input type="text" inputMode="decimal" value={fund.fx.rate} onChange={(ev) => edit({ fx: { ...fund.fx!, rate: ev.target.value } })} /></label>
              <label className="field-box">Fecha de conversión<input type="date" value={fund.fx.date} onChange={(ev) => edit({ fx: { ...fund.fx!, date: ev.target.value } })} /></label>
              <p className="field-hint">Redondeo half-up, documentado. No se convierte automáticamente ni se mezclan fondos de distintas monedas.</p>
            </>}
            <button type="button" className="btn btn-outlined" onClick={() => set({ funds: form.funds.filter((_, j) => i !== j) })}>Eliminar fondo</button>
          </fieldset>;
        })}
        <button type="button" className="btn btn-tonal" onClick={() => set({ funds: [...form.funds, { id: `fund_${form.funds.length + 1}`, currency: 'CLP', available: '0', decimals: 0 }] })}>Añadir fondo</button>
      </section>}
      {tab === 'basics' && (
        <div className="form-grid">
          <TextField label={e.planTitle} value={form.title} onChange={(v) => set({ title: v })} required autoFocus maxLength={PLAN_LIMITS.title} error={errorOf('title')} className="span-2" />
          <TextField label={e.planSubtitle} value={form.subtitle} onChange={(v) => set({ subtitle: v })} maxLength={PLAN_LIMITS.title} className="span-2" />
          <TextField label={e.planStart} type="date" value={form.start} onChange={(v) => set({ start: v })} error={errorOf('start', 'plan.start')} />
          <StepSelect plan={plan} value={form.goal} onChange={(v) => set({ goal: v })} label={e.planGoal} />
        </div>
      )}
      {tab === 'calendar' && (
        <div className="stack">
          <TextField label={v8Messages(locale).schedule.timezone} value={form.timezone} onChange={(timezone) => set({ timezone })}
            error={errorOf('timezone')} placeholder="America/Santiago" maxLength={80} />
          <fieldset className="field">
            <legend className="field-label">{e.workdays}</legend>
            <div className="chip-row" role="group" aria-label={e.workdays}>
              {WEEKDAYS.map((d, i) => (
                <button key={d} type="button" className="chip" aria-pressed={form.workdays.includes(d)} onClick={() => set({ workdays: form.workdays.includes(d) ? form.workdays.filter((x) => x !== d) : WEEKDAYS.filter((x) => x === d || form.workdays.includes(x)) })}>
                  {dayNames[i]}
                </button>
              ))}
            </div>
          </fieldset>
          <div className="field">
            <span className="field-label">{e.holidays}</span>
            <RowList items={form.holidays} onChange={(holidays) => set({ holidays })} make={() => ''} addLabel={e.addHoliday} removeLabel={e.remove} max={PLAN_LIMITS.holidays} render={(h, setH, i) => <TextField label={`${e.holidays} ${i + 1}`} type="date" value={h} onChange={setH} />} />
          </div>
        </div>
      )}
      {tab === 'timeline' && (
        <div className="stack">
          <p className="field-hint">{e.timelineHint}</p>
          <RowList
            items={form.timeline}
            onChange={(timeline) => set({ timeline })}
            make={(): Row => ({ date: '', end: '', text: '', kind: 'context', step: '' })}
            addLabel={e.addTimeline}
            removeLabel={e.remove}
            max={PLAN_LIMITS.timeline}
            render={(r, setR) => (
              <div className="form-grid">
                <TextField label={e.timelineText} value={r.text} onChange={(v) => setR({ ...r, text: v })} maxLength={PLAN_LIMITS.timelineText} className="span-2" />
                <TextField label={e.from} type="date" value={r.date} onChange={(v) => setR({ ...r, date: v })} />
                <TextField label={e.to} type="date" value={r.end} onChange={(v) => setR({ ...r, end: v })} />
                <SelectField label={e.timelineKind} value={r.kind} onChange={(v) => setR({ ...r, kind: v })} options={(['context', 'event', 'deadline'] as const).map((k) => ({ value: k, label: e.timelineKinds[k] }))} />
                <StepSelect plan={plan} value={r.step} onChange={(v) => setR({ ...r, step: v })} label={e.relativeTo} />
              </div>
            )}
          />
          {errorOf('timeline', 'timeline.date', 'timeline.end') && <p className="field-error">{errorOf('timeline', 'timeline.date', 'timeline.end')}</p>}
        </div>
      )}
    </EditorShell>
  );
}
