import { QUANTITY_LIMITS } from '@plan/config';
import type { CompiledPlan, Evaluation, Intent, MoneyEntry, PlanNode } from '@plan/core';
import { useState } from 'react';
import { linesByKey, stateByKey } from '../../app/plan.ts';
import { runIntent } from '../../app/progress.ts';
import { useStore } from '../../app/store.ts';
import { useI18n } from '../../i18n/index.ts';
import { cleanLine } from '../../lib/sanitize.ts';
import { AmountControl } from '../ui/controls/AmountControl.tsx';
import { buildAmountScale, displayAmount, readAmount, readQuantityText, writeAmount, type AmountScale } from '../ui/controls/moneyModel.ts';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { newEntryId, previewAmountIntent, type AmountPreview } from './amountModel.ts';
import { listTitles } from './stepCommands.ts';

/**
 * AP2_DINERO_CONTROLES, AP2_PARCIAL_MODELO (sheet): the money a step needs, has and pays — required,
 * available, reserved, free, paid (confirmed) and expected shown apart — or the progress of a partial
 * quantity, with a control (slider + exact field) to record an amount. Before anything is sent the
 * change is simulated: whether the requirement becomes met or stops being met, and which steps open
 * or have to wait; removing an entry that a dependency needs asks first.
 */

type MoneyKind = MoneyEntry['kind'];
const KINDS: MoneyKind[] = ['available', 'reserved', 'paid', 'expected'];
const QUANTITY_DECIMALS = QUANTITY_LIMITS.decimals;

/** A quantity scale towards the missing amount, on round steps */
function quantityScale(target: number): AmountScale {
  const max = Math.max(target, 1);
  const raw = max / 100;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((k) => k * pow).find((s) => s >= raw) ?? pow * 10;
  return { min: 0, max, step };
}
const exact = (v: number): number => Number(v.toFixed(QUANTITY_DECIMALS));

function Effects({ plan, p }: { plan: CompiledPlan; p: AmountPreview }) {
  const { m } = useI18n();
  const x = m.areas.editor.progress;
  const lines: string[] = [];
  if (!p.metBefore && p.metAfter) lines.push(x.meets);
  if (p.metBefore && !p.metAfter) lines.push(x.stopsMeeting);
  if (p.opened.length) lines.push(m.areas.editor.effects.available({ steps: listTitles(plan, p.opened, m) }));
  if (p.closed.length) lines.push(x.closes({ steps: listTitles(plan, p.closed, m) }));
  if (!lines.length) return null;
  return (
    <ul className={`effects-list ${p.closed.length || (p.metBefore && !p.metAfter) ? 'text-warn' : ''}`} aria-live="polite">
      {lines.map((l) => (
        <li key={l}>{l}</li>
      ))}
    </ul>
  );
}

export function AmountProgress({ plan, ev, node }: { plan: CompiledPlan; ev: Evaluation; node: PlanNode }) {
  const ne = ev.nodes[node.id];
  if (!ne || (!node.money && !node.quantity)) return null;
  return node.money && ne.money ? <MoneyPanel plan={plan} ev={ev} node={node} /> : <QuantityPanel plan={plan} ev={ev} node={node} />;
}

function useSimulate(plan: CompiledPlan, ev: Evaluation) {
  const nodes = useStore((s) => s.nodes);
  const lines = useStore((s) => s.lines);
  const nowMs = useStore((s) => s.nowMs);
  return (intent: Intent) => previewAmountIntent(plan, ev, stateByKey(plan, nodes), new Date(nowMs), linesByKey(plan, lines), intent);
}

function MoneyPanel({ plan, ev, node }: { plan: CompiledPlan; ev: Evaluation; node: PlanNode }) {
  const { m, fmt } = useI18n();
  const x = m.areas.editor.progress;
  const ne = ev.nodes[node.id];
  const money = ne?.money;
  const readOnly = useStore((s) => s.share !== null);
  const busy = useStore((s) => !!s.busy[node.uid]);
  const simulate = useSimulate(plan, ev);
  const [kind, setKind] = useState<MoneyKind>(money?.mode === 'funds' ? 'available' : 'paid');
  const [amount, setAmount] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [asking, setAsking] = useState<{ id: string; p: AmountPreview } | null>(null);
  if (!money || !ne) return null;
  const cur = money.currency;
  const show = (v: number) => displayAmount(v, cur, fmt.tag);
  const missing = money.mode === 'payment' ? money.missingToPayMinor : money.missingFundsMinor;
  const target = kind === 'paid' || (kind === 'available' && money.mode === 'funds') ? Math.max(missing, 0) : money.requiredMinor;
  const scale = buildAmountScale(target > 0 ? target : money.requiredMinor, cur);
  const entry = (minor: number): MoneyEntry => ({ id: newEntryId(), kind, amountMinor: minor, currency: cur, original: null, at: new Date().toISOString(), note: cleanLine(note, 200) || null });
  const intent: Intent | null = amount !== null && amount > 0 ? { type: 'money', nodeId: node.id, entry: entry(amount) } : null;
  const preview = intent ? simulate(intent) : null;
  const figures: Array<{ key: string; label: string; value: number; tone?: string }> = [
    { key: 'required', label: x.required, value: money.requiredMinor },
    { key: 'available', label: m.areas.editor.progress.kinds.available, value: money.availableMinor },
    { key: 'reserved', label: m.areas.editor.progress.kinds.reserved, value: money.reservedMinor },
    { key: 'free', label: x.free, value: money.freeMinor },
    { key: 'paid', label: m.areas.editor.progress.kinds.paid, value: money.paidMinor, tone: 'is-paid' },
    ...(money.expectedMinor ? [{ key: 'expected', label: m.areas.editor.progress.kinds.expected, value: money.expectedMinor }] : []),
    ...(missing > 0 ? [{ key: 'missing', label: money.mode === 'payment' ? x.missingToPay : x.missingFunds, value: missing, tone: 'is-missing' }] : []),
  ];
  const entries = ne.record.money ?? [];
  const remove = (id: string) => {
    const i: Intent = { type: 'unmoney', nodeId: node.id, id };
    const p = simulate(i);
    // A dependency would lose what it needs: ask first
    if (p.closed.length || (p.metBefore && !p.metAfter)) setAsking({ id, p });
    else void runIntent(i);
  };
  return (
    <section className="sheet-section stack-sm" aria-label={x.moneyLabel}>
      <h3 className="sheet-section-title">{x.moneyLabel}</h3>
      <div className="money-figures">
        {figures.map((f) => (
          <div key={f.key} className={`money-figure ${f.tone ?? ''}`}>
            <span>{f.label}</span>
            <span>{show(f.value)}</span>
          </div>
        ))}
      </div>
      <p className={money.satisfied ? 'text-done' : 'field-hint'}>{money.satisfied ? x.moneyMet : money.mode === 'payment' ? x.paymentRule : x.fundsRule}</p>
      {money.overReserved && <p className="range-control-note is-warn">{x.overReserved({ amount: show(money.overReservedMinor) })}</p>}
      {!readOnly && (
        <div className="stack-sm">
          <div className="choice-grid" role="radiogroup" aria-label={x.kind}>
            {KINDS.map((k) => (
              <button key={k} type="button" role="radio" aria-checked={kind === k} className={`choice ${kind === k ? 'choice-on' : ''}`} onClick={() => setKind(k)}>
                {m.areas.editor.progress.kinds[k]}
              </button>
            ))}
          </div>
          <p className="field-hint">{x.kindHints[kind]}</p>
          <AmountControl
            label={x.amountToRecord({ kind: m.areas.editor.progress.kinds[kind] })}
            value={amount}
            onChange={setAmount}
            scale={scale}
            target={target > 0 ? target : null}
            read={(t) => {
              const r = readAmount(t, cur);
              return r.ok ? { ok: true, value: r.minor } : { ok: false, error: m.areas.editor.progress.amountErrors[r.error]({ n: r.decimals, currency: cur }) };
            }}
            write={(v) => writeAmount(v, cur)}
            show={show}
            suffix={cur}
            disabled={busy}
          />
          <label className="field">
            <span className="field-label">{x.note}</span>
            <span className="field-box">
              <input type="text" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
            </span>
          </label>
          {preview && <Effects plan={plan} p={preview} />}
          <button
            type="button"
            className="btn btn-filled self-start"
            disabled={!intent || busy || preview?.rejected}
            onClick={() => {
              if (!intent) return;
              void runIntent(intent).then(() => {
                setAmount(null);
                setNote('');
              });
            }}
          >
            {busy ? <Busy /> : <Icon name="add" />}
            {x.record}
          </button>
        </div>
      )}
      {entries.length > 0 && (
        <ul className="ledger" aria-label={x.ledger}>
          {entries.map((e) => (
            <li key={e.id} className="ledger-row">
              <span className="flex-1">
                <strong>{m.areas.editor.progress.kinds[e.kind]}</strong> · {show(e.amountMinor)}
                {e.note && <span className="muted"> · {e.note}</span>}
                {e.at && <span className="muted small"> · {fmt.dateTime(e.at)}</span>}
              </span>
              {!readOnly && (
                <button type="button" className="btn btn-text btn-sm" disabled={busy} onClick={() => remove(e.id)} aria-label={`${m.common.remove}: ${m.areas.editor.progress.kinds[e.kind]} ${show(e.amountMinor)}`}>
                  <Icon name="close" />
                  {m.common.remove}
                </button>
              )}
              {asking?.id === e.id && (
                <div className="decision-ask" role="alert">
                  <Effects plan={plan} p={asking.p} />
                  <div className="chip-row">
                    <button type="button" className="btn btn-danger btn-sm" onClick={() => void runIntent({ type: 'unmoney', nodeId: node.id, id: e.id }).then(() => setAsking(null))}>
                      {m.common.remove}
                    </button>
                    <button type="button" className="btn btn-text btn-sm" onClick={() => setAsking(null)}>
                      {m.common.cancel}
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function QuantityPanel({ plan, ev, node }: { plan: CompiledPlan; ev: Evaluation; node: PlanNode }) {
  const { m, fmt } = useI18n();
  const x = m.areas.editor.progress;
  const ne = ev.nodes[node.id];
  const q = ne?.quantity;
  const readOnly = useStore((s) => s.share !== null);
  const busy = useStore((s) => !!s.busy[node.uid]);
  const simulate = useSimulate(plan, ev);
  const [amount, setAmount] = useState<number | null>(null);
  const [asking, setAsking] = useState<{ id: string; p: AmountPreview } | null>(null);
  if (!q || !ne || !node.quantity) return null;
  const unit = q.unit;
  const show = (v: number) => `${fmt.number(v)} ${unit}`;
  const intent: Intent | null = amount !== null && amount > 0 ? { type: 'contribute', nodeId: node.id, contribution: { id: newEntryId(), amount, at: new Date().toISOString(), note: null } } : null;
  const preview = intent ? simulate(intent) : null;
  const remove = (id: string) => {
    const i: Intent = { type: 'uncontribute', nodeId: node.id, id };
    const p = simulate(i);
    if (p.closed.length || (p.metBefore && !p.metAfter)) setAsking({ id, p });
    else void runIntent(i);
  };
  return (
    <section className="sheet-section stack-sm" aria-label={x.quantityLabel}>
      <h3 className="sheet-section-title">{x.quantityLabel}</h3>
      <div className="money-figures">
        <div className="money-figure">
          <span>{x.required}</span>
          <span>{show(q.required)}</span>
        </div>
        <div className={`money-figure ${q.complete ? 'is-paid' : ''}`}>
          <span>{x.achieved}</span>
          <span>
            {show(q.achieved)} ({fmt.number(q.percent)} %)
          </span>
        </div>
        {q.missing > 0 && (
          <div className="money-figure is-missing">
            <span>{x.missing}</span>
            <span>{show(q.missing)}</span>
          </div>
        )}
      </div>
      {!readOnly && (
        <div className="stack-sm">
          <AmountControl
            label={x.contribution}
            value={amount}
            onChange={setAmount}
            scale={quantityScale(q.missing > 0 ? q.missing : q.required)}
            target={q.missing > 0 ? q.missing : null}
            read={(t) => {
              const v = readQuantityText(t, QUANTITY_DECIMALS);
              return v === null ? { ok: false, error: x.quantityInvalid({ n: QUANTITY_DECIMALS }) } : { ok: true, value: v };
            }}
            write={(v) => String(exact(v))}
            show={show}
            suffix={unit}
            normalize={exact}
            disabled={busy}
          />
          {preview && <Effects plan={plan} p={preview} />}
          <button
            type="button"
            className="btn btn-filled self-start"
            disabled={!intent || busy || preview?.rejected}
            onClick={() => {
              if (intent) void runIntent(intent).then(() => setAmount(null));
            }}
          >
            {busy ? <Busy /> : <Icon name="add" />}
            {x.record}
          </button>
        </div>
      )}
      {(ne.record.contributions ?? []).length > 0 && (
        <ul className="ledger" aria-label={x.ledger}>
          {(ne.record.contributions ?? []).map((c) => (
            <li key={c.id} className="ledger-row">
              <span className="flex-1">
                {show(c.amount)}
                {c.at && <span className="muted small"> · {fmt.dateTime(c.at)}</span>}
              </span>
              {!readOnly && (
                <button type="button" className="btn btn-text btn-sm" disabled={busy} onClick={() => remove(c.id)} aria-label={`${m.common.remove}: ${show(c.amount)}`}>
                  <Icon name="close" />
                  {m.common.remove}
                </button>
              )}
              {asking?.id === c.id && (
                <div className="decision-ask" role="alert">
                  <Effects plan={plan} p={asking.p} />
                  <div className="chip-row">
                    <button type="button" className="btn btn-danger btn-sm" onClick={() => void runIntent({ type: 'uncontribute', nodeId: node.id, id: c.id }).then(() => setAsking(null))}>
                      {m.common.remove}
                    </button>
                    <button type="button" className="btn btn-text btn-sm" onClick={() => setAsking(null)}>
                      {m.common.cancel}
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
