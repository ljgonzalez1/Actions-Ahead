import { decimalUnits, quotaPeriods, unitsText, type CompiledPlan, type NodeEval, type PlanNode } from '@plan/core';
import { useEffect, useMemo, useState } from 'react';
import { runIntent } from '../../app/progress.ts';
import { useStore } from '../../app/store.ts';
import { confirmAction } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';

/** Quantitative progress is a server-confirmed operation; funds are never queued offline. */
const uniqueId = () => `e${crypto.randomUUID().replace(/-/g, '')}`;

interface Words {
  title: string; success: string; failure: string; pending: string; missing: string; reached: string;
  impossible: string; period: string; close: string; closed: string; reason: string; save: string;
  opportunities: string; acquired: string; required: string; contribution: string; amount: string;
  update: string; remove: string; confirmed: string; reserve: string; pay: string; refund: string;
  available: string; paid: string; reserved: string; confirm: string; history: string; online: string;
  invalid: string; exceeded: string; currency: string;
}
const ES: Words = {
  title: 'Progreso cuantitativo', success: 'Éxito', failure: 'Fallida', pending: 'Pendiente', missing: 'Faltantes', reached: 'Meta alcanzada',
  impossible: 'Meta matemáticamente imposible', period: 'Período', close: 'Cerrar período', closed: 'Período cerrado',
  reason: 'Motivo de la corrección', save: 'Guardar', opportunities: 'Oportunidades', acquired: 'Conseguido',
  required: 'Requerido', contribution: 'Identificador del aporte', amount: 'Importe exacto', update: 'Añadir o corregir',
  remove: 'Eliminar aporte', confirmed: 'Confirmado', reserve: 'Reservar', pay: 'Registrar pago confirmado',
  refund: 'Registrar devolución', available: 'Disponible sin asignar', paid: 'Pagado', reserved: 'Reservado',
  confirm: 'Confirmar operación', history: 'Historial de modificaciones', online: 'Los movimientos monetarios requieren conexión',
  invalid: 'Cantidad inválida para la precisión y los límites configurados', exceeded: 'No se puede reservar más saldo del disponible', currency: 'Moneda',
};
const EN: Words = {
  title: 'Quantitative progress', success: 'Success', failure: 'Failure', pending: 'Pending', missing: 'Still needed', reached: 'Target reached',
  impossible: 'Target mathematically impossible', period: 'Period', close: 'Close period', closed: 'Period closed',
  reason: 'Correction reason', save: 'Save', opportunities: 'Opportunities', acquired: 'Acquired',
  required: 'Required', contribution: 'Contribution ID', amount: 'Exact amount', update: 'Add or correct',
  remove: 'Remove contribution', confirmed: 'Confirmed', reserve: 'Reserve', pay: 'Record confirmed payment',
  refund: 'Record refund', available: 'Unallocated balance', paid: 'Paid', reserved: 'Reserved',
  confirm: 'Confirm operation', history: 'Change history', online: 'Financial movements require an internet connection',
  invalid: 'Invalid exact amount or outside configured constraints', exceeded: 'Cannot reserve more than the available balance', currency: 'Currency',
};

function validAmount(amount: string, decimals: number): boolean {
  try { decimalUnits(amount, decimals); return true; } catch { return false; }
}

/** A 0..1000 slider is only a coarse selector; the numeric field and payload remain exact bigint decimals. */
export function sliderAmount(position: number, min: string, max: string, step: string, decimals: number): string {
  const a = decimalUnits(min, decimals), b = decimalUnits(max, decimals), s = decimalUnits(step, decimals);
  if (position <= 0) return '0';
  if (b < a || s <= 0n) throw new Error('Invalid slider constraints');
  const count = (b - a) / s;
  const idx = (BigInt(Math.min(1000, Math.max(1, Math.round(position)))) * count + 500n) / 1000n;
  return unitsText(a + idx * s, decimals);
}
export function sliderPosition(amount: string, min: string, max: string, step: string, decimals: number): number {
  const value = decimalUnits(amount, decimals), a = decimalUnits(min, decimals), b = decimalUnits(max, decimals), s = decimalUnits(step, decimals);
  if (value === 0n || b === a) return value === 0n ? 0 : 1000;
  const count = (b - a) / s;
  if (count <= 0n) return 1000;
  return Number(((value - a) / s) * 1000n / count);
}

export function QuantitativeSection({ plan, node, ne, now }: { plan: CompiledPlan; node: PlanNode; ne: NodeEval; now: Date }) {
  const { locale } = useI18n();
  const w = locale.startsWith('es') ? ES : EN;
  const busy = useStore((s) => !!s.busy[node.uid]);
  const offline = useStore((s) => s.conn !== 'live');
  const [period, setPeriod] = useState(() => node.quota ? quotaPeriods(node.quota)[0]?.id ?? '' : '');
  const [reason, setReason] = useState('');
  const [contribution, setContribution] = useState('');
  const [amount, setAmount] = useState('');
  const [reservation, setReservation] = useState(ne.record.metrics?.money?.reserved ?? '0');
  const [payment, setPayment] = useState('');
  const [refund, setRefund] = useState('');
  const [error, setError] = useState('');
  useEffect(() => setReservation(ne.record.metrics?.money?.reserved ?? '0'), [ne.record.metrics?.money?.reserved]);
  const money = node.money;
  const fund = useMemo(() => plan.funds?.find((f) => f.id === money?.fund), [plan.funds, money?.fund]);
  const qPeriod = ne.metrics?.periods?.find((p) => p.period === period);
  const isDisconnected = offline || (typeof navigator !== 'undefined' && !navigator.onLine);
  if (!node.quota && !node.partial && !money) return null;

  const changeQuota = (opportunity: string, outcome: 'success' | 'failure' | 'pending') => {
    const old = ne.record.metrics?.quota?.events.filter((e) => e.period === period && e.opportunity === opportunity).at(-1);
    const historical = !!qPeriod?.closed || now.getTime() >= Date.parse(quotaPeriods(node.quota! ).find((p) => p.id === period)?.end ?? '');
    if ((old || historical) && !reason.trim()) { setError(w.reason); return; }
    setError('');
    void runIntent({ type: 'quota.result', nodeId: node.id, id: uniqueId(), period, opportunity, outcome, ...(reason.trim() ? { reason: reason.trim() } : {}) });
    setReason('');
  };
  const submitContribution = (remove = false) => {
    if (!node.partial || !contribution.trim() || (!remove && !validAmount(amount, node.partial.decimals))) { setError(w.invalid); return; }
    const existing = ne.record.metrics?.partial?.contributions.some((c) => c.id === contribution);
    if (existing && !reason.trim()) { setError(w.reason); return; }
    setError('');
    const send = () => void runIntent({ type: 'partial.update', nodeId: node.id, id: uniqueId(), contribution: contribution.trim(), amount: remove ? null : amount.trim(), ...(reason.trim() ? { reason: reason.trim() } : {}) });
    if (remove) confirmAction({ title: w.remove, message: `${contribution} · ${w.reason}: ${reason}`, confirm: w.confirm, danger: true, onConfirm: send });
    else send();
    setReason('');
  };
  const moneyChange = (kind: 'money.set' | 'money.pay' | 'money.refund', value: string) => {
    if (!money || !fund || !validAmount(value, fund.decimals)) { setError(w.invalid); return; }
    if (kind === 'money.refund' && !reason.trim()) { setError(w.reason); return; }
    const reserved = decimalUnits(ne.record.metrics?.money?.reserved ?? '0', fund.decimals);
    const paid = decimalUnits(ne.record.metrics?.money?.paid ?? '0', fund.decimals);
    const v = decimalUnits(value, fund.decimals);
    if ((kind === 'money.pay' && (v === 0n || v > reserved)) || (kind === 'money.refund' && (v === 0n || v > paid))) { setError(w.invalid); return; }
    if (kind === 'money.set') {
      const min = decimalUnits(money.min, fund.decimals), max = decimalUnits(money.max, fund.decimals), step = decimalUnits(money.step, fund.decimals);
      if (v !== 0n && (v < min || v > max || (v - min) % step !== 0n)) { setError(w.invalid); return; }
      const free = decimalUnits(ne.metrics?.money?.available ?? '0', fund.decimals);
      if (v > reserved && v - reserved > free) { setError(w.exceeded); return; }
    }
    setError('');
    const send = () => void runIntent(kind === 'money.set'
      ? { type: kind, nodeId: node.id, id: uniqueId(), amount: value, confirm: true, ...(reason.trim() ? { reason: reason.trim() } : {}) }
      : kind === 'money.pay' ? { type: kind, nodeId: node.id, id: uniqueId(), amount: value, confirm: true }
      : { type: kind, nodeId: node.id, id: uniqueId(), amount: value, reason: reason.trim(), confirm: true });
    confirmAction({ title: w.confirm, message: `${kind === 'money.set' ? w.reserve : kind === 'money.pay' ? w.pay : w.refund}: ${value} ${fund.currency}`, confirm: w.confirm, onConfirm: send });
  };

  return (
    <section className="sheet-section stack-sm" aria-label={w.title}>
      <h3 className="sheet-section-title">{w.title}</h3>
      {error && <p className="field-error" role="alert">{error}</p>}
      {node.quota && <>
        <label className="field-box">{w.period}
          <select value={period} onChange={(e) => setPeriod(e.target.value)}>
            {quotaPeriods(node.quota).map((p) => <option key={p.id} value={p.id}>{p.id}</option>)}
          </select>
        </label>
        {qPeriod && <p role="status" aria-live="polite">{w.success}: {qPeriod.successes}/{node.quota.required} · {w.pending}: {qPeriod.pending} · {w.missing}: {qPeriod.missing} {qPeriod.reached ? `· ${w.reached}` : ''} {qPeriod.impossible ? `· ${w.impossible}` : ''}</p>}
        <p className="field-hint">{node.quota.time_zone} · [inicio, fin)</p>
        <label className="field-box">{w.reason}<input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={512} /></label>
        <div className="stack-sm" role="group" aria-label={w.opportunities}>
          {node.quota.opportunities.filter((o) => (o.period ?? period) === period).map((o) => {
            const last = ne.record.metrics?.quota?.events.filter((x) => x.period === period && x.opportunity === o.id).at(-1);
            return <div key={o.id} className="stack-sm">
              <strong>{o.label}</strong><span className="field-hint">{last?.outcome ?? w.pending}</span>
              <div className="input-row" role="group" aria-label={o.label}>
                {(['success','failure','pending'] as const).map((result) => <button key={result} type="button" className="btn btn-outlined btn-sm" aria-pressed={(last?.outcome ?? 'pending') === result} disabled={busy} onClick={() => changeQuota(o.id, result)}>{w[result]}</button>)}
              </div>
            </div>;
          })}
        </div>
        {qPeriod?.closed ? <p>{w.closed} · {w.history}: {qPeriod.revision}</p> : <button type="button" className="btn btn-outlined" disabled={busy || now.getTime() < Date.parse(quotaPeriods(node.quota).find((p) => p.id === period)?.end ?? '')} onClick={() => confirmAction({ title: w.close, message: period, confirm: w.confirm, onConfirm: () => void runIntent({ type: 'quota.close', nodeId: node.id, period }) })}>{w.close}</button>}
        <details><summary>{w.history} ({ne.record.metrics?.quota?.events.filter((e) => e.period === period).length ?? 0})</summary>
          <ol>{(ne.record.metrics?.quota?.events ?? []).filter((e) => e.period === period).map((e) => <li key={e.id}><time dateTime={e.at}>{e.at}</time> · {e.opportunity}: {w[e.outcome]}{e.reason ? ` · ${w.reason}: ${e.reason}` : ''}</li>)}</ol>
          <ul>{(ne.record.metrics?.quota?.closures ?? []).filter((c) => c.period === period).map((c) => <li key={`${c.period}:${c.revision}`}><time dateTime={c.at}>{c.at}</time> · {w.closed} #{c.revision}: {w.success}: {c.successes} · {w.failure}: {c.failures}</li>)}</ul>
        </details>
      </>}
      {node.partial && <>
        <p role="status" aria-live="polite">{w.acquired}: {ne.metrics?.partial?.acquired ?? '0'} {node.partial.unit} · {w.required}: {node.partial.required} · {w.missing}: {ne.metrics?.partial?.missing ?? node.partial.required} · {ne.metrics?.partial?.percent ?? 0}%</p>
        {node.partial.thresholds.map((t) => <p key={t} className="field-hint">{t} {node.partial!.unit}: {ne.metrics?.partial?.thresholds[t] ? '✓' : '○'}</p>)}
        <div className="stack-sm">
          <label className="field-box">{w.contribution}<input value={contribution} onChange={(e) => setContribution(e.target.value)} maxLength={64} /></label>
          <label className="field-box">{w.amount}<input type="text" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
          <label className="field-box">{w.reason}<input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={512} /></label>
          <div className="input-row"><button className="btn btn-tonal" type="button" disabled={busy} onClick={() => submitContribution()}>{w.update}</button><button className="btn btn-outlined" type="button" disabled={busy} onClick={() => submitContribution(true)}>{w.remove}</button></div>
        </div>
        <ul>{(ne.record.metrics?.partial?.contributions ?? []).map((c) => <li key={c.id}><button type="button" className="link-btn" onClick={() => { setContribution(c.id); setAmount(c.amount); }}>{c.id}: {c.amount} {node.partial!.unit}</button></li>)}</ul>
        <details><summary>{w.history} ({ne.record.metrics?.partial?.events.length ?? 0})</summary>
          <ol>{(ne.record.metrics?.partial?.events ?? []).map((e) => <li key={e.id}><time dateTime={e.at}>{e.at}</time> · {e.contribution}: {e.previous ?? '—'} → {e.amount ?? '—'}{e.reason ? ` · ${w.reason}: ${e.reason}` : ''}</li>)}</ol>
        </details>
      </>}
      {money && fund && <>
        <p role="status" aria-live="polite">{w.currency}: {fund.currency} · {w.available}: {ne.metrics?.money?.available ?? fund.available} · {w.reserved}: {ne.metrics?.money?.reserved ?? '0'} · {w.paid}: {ne.metrics?.money?.paid ?? '0'} · {w.required}: {money.required} · {w.missing}: {ne.metrics?.money?.missing ?? money.required}</p>
        {isDisconnected && <p role="alert" className="field-error">{w.online}</p>}
        <label className="field-box">{w.reserve}: {reservation} {fund.currency}
          <input type="range" min="0" max="1000" step="1" value={validAmount(reservation, fund.decimals) ? Math.max(0, Math.min(1000, sliderPosition(reservation, money.min, money.max, money.step, fund.decimals))) : 0} onChange={(e) => setReservation(sliderAmount(Number(e.target.value), money.min, money.max, money.step, fund.decimals))} disabled={busy || isDisconnected} />
        </label>
        <label className="field-box">{w.amount}: {w.reserve}<input type="text" inputMode="decimal" value={reservation} onChange={(e) => setReservation(e.target.value)} disabled={busy || isDisconnected} aria-invalid={!validAmount(reservation, fund.decimals)} /></label>
        <p className="field-hint">{money.min} – {money.max} · {money.step} {fund.currency} ({fund.decimals} dec.)</p>
        <button className="btn btn-tonal" type="button" disabled={busy || isDisconnected} onClick={() => moneyChange('money.set', reservation)}>{w.reserve}</button>
        <label className="field-box">{w.pay}<input type="text" inputMode="decimal" value={payment} placeholder={ne.metrics?.money?.reserved ?? '0'} onChange={(e) => setPayment(e.target.value)} disabled={busy || isDisconnected} /></label>
        <button className="btn btn-filled" type="button" disabled={busy || isDisconnected} onClick={() => moneyChange('money.pay', payment || ne.metrics?.money?.reserved || '0')}>{w.pay}</button>
        <label className="field-box">{w.refund}<input type="text" inputMode="decimal" value={refund} onChange={(e) => setRefund(e.target.value)} disabled={busy || isDisconnected} /></label>
        <label className="field-box">{w.reason}<input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={512} /></label>
        <button className="btn btn-outlined" type="button" disabled={busy || isDisconnected} onClick={() => moneyChange('money.refund', refund)}>{w.refund}</button>
        {fund.fx && <p className="field-hint">FX: 1 {fund.fx.from} = {fund.fx.rate} {fund.currency} ({fund.fx.date}, {fund.fx.rounding})</p>}
        <details><summary>{w.history} ({ne.record.metrics?.money?.events.length ?? 0})</summary>
          <ol>{(ne.record.metrics?.money?.events ?? []).map((e) => <li key={e.id}><time dateTime={e.at}>{e.at}</time> · {e.action}: {e.amount} {fund.currency}{e.reason ? ` · ${w.reason}: ${e.reason}` : ''}</li>)}</ol>
        </details>
      </>}
    </section>
  );
}
