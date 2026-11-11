import type { FundSpec, MoneySpec, PartialSpec, QuotaSpec } from '@plan/core';

interface Props {
  kind: 'none' | 'quota' | 'partial' | 'money';
  onKind: (v: Props['kind']) => void;
  quota: QuotaSpec; onQuota: (v: QuotaSpec) => void;
  partial: PartialSpec; onPartial: (v: PartialSpec) => void;
  money: MoneySpec; onMoney: (v: MoneySpec) => void;
  funds: readonly FundSpec[]; locale: string;
}

/** All amounts are edited as strings; parsing to float here would lose money. */
export function QuantitativeEditor(p: Props) {
  const es = p.locale.startsWith('es');
  const setQuota = (v: Partial<QuotaSpec>) => p.onQuota({ ...p.quota, ...v });
  const setPartial = (v: Partial<PartialSpec>) => p.onPartial({ ...p.partial, ...v });
  const setMoney = (v: Partial<MoneySpec>) => p.onMoney({ ...p.money, ...v });
  return <section className="stack-sm" aria-label={es ? 'Configuración cuantitativa' : 'Quantitative configuration'}>
    <label className="field-box">{es ? 'Tipo de objetivo' : 'Goal type'}
      <select value={p.kind} onChange={(e) => p.onKind(e.target.value as Props['kind'])}>
        <option value="none">{es ? 'Ninguno' : 'None'}</option>
        <option value="quota">{es ? 'n éxitos entre m oportunidades' : 'n successes out of m opportunities'}</option>
        <option value="partial">{es ? 'Cantidad parcial' : 'Partial quantity'}</option>
        <option value="money">{es ? 'Importe monetario' : 'Money goal'}</option>
      </select>
    </label>
    {p.kind === 'quota' && <>
      <label className="field-box">{es ? 'Éxitos requeridos (n)' : 'Required successes (n)'}<input type="number" min="1" step="1" value={p.quota.required} onChange={(e) => setQuota({ required: Number(e.target.value) })} /></label>
      <label className="field-box">{es ? 'Zona horaria IANA' : 'IANA time zone'}<input value={p.quota.time_zone} onChange={(e) => setQuota({ time_zone: e.target.value })} placeholder="America/Santiago" /></label>
      <p className="field-hint">{es ? 'Cada oportunidad se cuenta una sola vez. Con varios períodos, asigne el ID del período a cada oportunidad.' : 'Each opportunity counts once. Assign a period ID to every opportunity if using multiple periods.'}</p>
      {p.quota.opportunities.map((o, i) => <fieldset className="stack-sm" key={i}>
        <legend>{es ? 'Oportunidad' : 'Opportunity'} {i + 1}</legend>
        <label className="field-box">ID<input value={o.id} onChange={(e) => setQuota({ opportunities: p.quota.opportunities.map((x, j) => i === j ? { ...x, id: e.target.value } : x) })} /></label>
        <label className="field-box">{es ? 'Nombre' : 'Label'}<input value={o.label} onChange={(e) => setQuota({ opportunities: p.quota.opportunities.map((x, j) => i === j ? { ...x, label: e.target.value } : x) })} /></label>
        {p.quota.periods.length > 0 && <label className="field-box">{es ? 'Período' : 'Period'}<select value={o.period ?? p.quota.periods[0]?.id} onChange={(e) => setQuota({ opportunities: p.quota.opportunities.map((x, j) => i === j ? { ...x, period: e.target.value } : x) })}>{p.quota.periods.map((q) => <option key={q.id} value={q.id}>{q.id}</option>)}</select></label>}
        <button className="btn btn-outlined" type="button" onClick={() => setQuota({ opportunities: p.quota.opportunities.filter((_, j) => i !== j) })}>{es ? 'Quitar' : 'Remove'}</button>
      </fieldset>)}
      <button className="btn btn-tonal" type="button" onClick={() => setQuota({ opportunities: [...p.quota.opportunities, { id: `try_${p.quota.opportunities.length + 1}`, label: `Attempt ${p.quota.opportunities.length + 1}`, ...(p.quota.periods.length ? { period: p.quota.periods[0]!.id } : {}) }] })}>{es ? 'Añadir oportunidad' : 'Add opportunity'}</button>
      <p className="field-hint">{es ? 'Períodos [inicio, fin); cada fecha lleva zona explícita (+/-HH:MM o Z). Esto preserva los cambios de horario de verano.' : 'Half-open periods [start, end), with explicit UTC offsets for DST safety.'}</p>
      {p.quota.periods.map((q, i) => <fieldset className="stack-sm" key={i}>
        <legend>{es ? 'Período' : 'Period'} {i + 1}</legend>
        {(['id', 'start', 'end'] as const).map((field) => <label className="field-box" key={field}>{field}<input value={q[field]} onChange={(e) => setQuota({ periods: p.quota.periods.map((x, j) => i === j ? { ...x, [field]: e.target.value } : x) })} placeholder={field === 'id' ? 'week_1' : '2026-11-10T00:00:00-03:00'} /></label>)}
        <button className="btn btn-outlined" type="button" onClick={() => setQuota({ periods: p.quota.periods.filter((_, j) => i !== j) })}>{es ? 'Quitar período' : 'Remove period'}</button>
      </fieldset>)}
      <button className="btn btn-tonal" type="button" onClick={() => setQuota({ periods: [...p.quota.periods, { id: `period_${p.quota.periods.length + 1}`, start: '2026-11-10T00:00:00-03:00', end: '2026-11-11T00:00:00-03:00' }] })}>{es ? 'Añadir período' : 'Add period'}</button>
    </>}
    {p.kind === 'partial' && <>
      <label className="field-box">{es ? 'Cantidad requerida' : 'Required amount'}<input type="text" inputMode="decimal" value={p.partial.required} onChange={(e) => setPartial({ required: e.target.value })} /></label>
      <label className="field-box">{es ? 'Unidad' : 'Unit'}<input value={p.partial.unit} onChange={(e) => setPartial({ unit: e.target.value })} /></label>
      <label className="field-box">{es ? 'Decimales' : 'Decimal places'}<input type="number" min={0} max={6} step={1} value={p.partial.decimals} onChange={(e) => setPartial({ decimals: Number(e.target.value) })} /></label>
      <label className="field-box">{es ? 'Umbrales explícitos (separados por comas)' : 'Explicit thresholds (comma separated)'}<input type="text" value={p.partial.thresholds.join(', ')} onChange={(e) => setPartial({ thresholds: e.target.value.split(',').map((v) => v.trim()).filter(Boolean) })} /></label>
    </>}
    {p.kind === 'money' && <>
      <p className="field-hint">{es ? 'Configure el fondo compartido en las opciones del plan antes de crear un objetivo monetario.' : 'Configure a shared fund in the plan editor first.'}</p>
      <label className="field-box">{es ? 'Fondo' : 'Fund'}<select value={p.money.fund} onChange={(e) => { const fund = p.funds.find((f) => f.id === e.target.value); setMoney({ fund: e.target.value, currency: fund?.currency ?? p.money.currency }); }}><option value="">—</option>{p.funds.map((f) => <option key={f.id} value={f.id}>{f.id} ({f.currency})</option>)}</select></label>
      <label className="field-box">{es ? 'Moneda (ISO 4217)' : 'Currency (ISO 4217)'}<input value={p.money.currency} readOnly /></label>
      {(['required', 'min', 'max', 'step'] as const).map((field) => <label className="field-box" key={field}>{({required: es ? 'Monto requerido' : 'Required amount', min: 'Minimum', max: 'Maximum', step: es ? 'Incremento' : 'Increment'} as Record<string, string>)[field]}<input type="text" inputMode="decimal" value={p.money[field]} onChange={(e) => setMoney({ [field]: e.target.value })} /></label>)}
    </>}
  </section>;
}
