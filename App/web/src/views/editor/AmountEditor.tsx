import { formatAmount, fundsBalances, parseAmount, type AmountRule, type AmountRules, type CompiledPlan, type Funds, type Quantity } from '@plan/core';
import { v8Messages } from '@plan/i18n';
import { useId } from 'react';
import { useI18n } from '../../i18n/index.ts';
import { SelectField, Switch, TextField } from '../ui/Field.tsx';
import { RowList } from './inputs.tsx';

export interface AmountDraft {
  quantity: Quantity | null;
  funds: Funds | null;
  amounts: AmountRules | null;
}

const NEW_RULE: AmountRule = { source: '', metric: 'collected', unit: '', minimum: '' };
const POSITIONS = 1000n;

function ExactAmount({ label, value, limit, unit, onChange, error }: {
  label: string; value: string; limit?: string; unit: string; onChange: (value: string) => void; error?: string | null;
}) {
  const id = useId();
  const maximum = parseAmount(limit);
  const amount = parseAmount(value);
  const scale = maximum && maximum > 0n && amount !== null ? maximum : null;
  return <div className="stack-sm">
    <TextField label={unit ? `${label} (${unit})` : label} value={value} onChange={onChange} maxLength={25} error={error} />
    {scale && amount !== null ? <>
      <input id={id} type="range" min={0} max={Number(POSITIONS)} step={1}
        value={Number((amount > scale ? scale : amount) * POSITIONS / scale)}
        aria-label={label} aria-valuetext={`${value} ${unit}`}
        onChange={(event) => onChange(formatAmount(BigInt(event.currentTarget.valueAsNumber) * scale / POSITIONS))} />
      <small className="muted">{`0 – ${formatAmount(scale)} ${unit}`}</small>
    </> : null}
  </div>;
}

export function AmountEditor({ value, plan, self, changed, onChange, errorOf }: {
  value: AmountDraft; plan: CompiledPlan; self: string | null; changed: boolean;
  onChange: (patch: Partial<AmountDraft>) => void; errorOf: (...fields: string[]) => string | null;
}) {
  const { m, locale } = useI18n();
  const labels = v8Messages(locale).schedule;
  const e = m.editor;
  const { quantity, funds, amounts } = value;
  const balance = funds ? fundsBalances(funds) : null;
  const reservedMax = funds && balance ? formatAmount(balance.free + balance.reserved) : undefined;
  const paidMax = funds && balance ? formatAmount(balance.free + balance.paid) : undefined;
  const affected = changed && self && plan.topo.some((key) => plan.nodes[key]?.amounts?.items.some((rule) => rule.source === self));
  const sources = plan.topo.flatMap((key) => {
    const node = plan.nodes[key];
    return node && (node.funds || node.quantity) ? [{ value: node.uid, label: `${node.title} (${key})` }] : [];
  });
  const chooseSource = (rule: AmountRule, source: string): AmountRule => {
    const node = plan.nodes[plan.uidToId[source] ?? ''];
    if (!node) return { ...rule, source, unit: '' };
    return node.quantity ? { ...rule, source, unit: node.quantity.unit, metric: 'collected' } :
      { ...rule, source, unit: node.funds?.currency ?? '', metric: 'free' };
  };
  return <>
    <div className="span-2 stack-sm card-flat">
      <Switch label={labels.quantity} checked={!!quantity} onChange={(on) => onChange({ quantity: on ? { unit: '', target: '', collected: '0' } : null })} />
      {quantity && <div className="form-grid">
        <TextField label={labels.unit} value={quantity.unit} onChange={(unit) => onChange({ quantity: { ...quantity, unit } })} maxLength={64} />
        <ExactAmount label={labels.target} value={quantity.target} unit={quantity.unit} onChange={(target) => onChange({ quantity: { ...quantity, target } })} />
        <ExactAmount label={labels.collected} value={quantity.collected} unit={quantity.unit} limit={quantity.target}
          onChange={(collected) => onChange({ quantity: { ...quantity, collected } })} error={errorOf('quantity')} />
        {(() => {
          const target = parseAmount(quantity.target);
          const collected = parseAmount(quantity.collected);
          if (target === null || collected === null) return null;
          return <output>{labels.missing} · {formatAmount(collected >= target ? 0n : target - collected)} {quantity.unit}</output>;
        })()}
      </div>}
    </div>
    <div className="span-2 stack-sm card-flat">
      <Switch label={labels.funds} checked={!!funds} onChange={(on) => onChange({ funds: on ? { currency: 'CLP', total: '0' } : null })} />
      {funds && <div className="form-grid">
        <TextField label={labels.currency} value={funds.currency} onChange={(currency) => onChange({ funds: { ...funds, currency: currency.toUpperCase() } })} maxLength={3} />
        <ExactAmount label={labels.balance} value={funds.total} unit={funds.currency} onChange={(total) => onChange({ funds: { ...funds, total } })} error={errorOf('funds')} />
        <ExactAmount label={labels.reserved} value={funds.reserved ?? '0'} unit={funds.currency} limit={reservedMax}
          onChange={(reserved) => onChange({ funds: { ...funds, reserved } })} />
        <ExactAmount label={labels.paid} value={funds.paid ?? '0'} unit={funds.currency} limit={paidMax}
          onChange={(paid) => onChange({ funds: { ...funds, paid } })} />
        {balance && <output className="span-2">{labels.free} · {formatAmount(balance.free)} {funds.currency}</output>}
      </div>}
    </div>
    <div className="span-2 stack-sm card-flat">
      <Switch label={labels.thresholds} checked={!!amounts} onChange={(on) => onChange({ amounts: on ? { mode: 'all', items: [{ ...NEW_RULE }] } : null })} />
      {amounts && <>
        <SelectField label={labels.thresholds} value={amounts.mode} onChange={(mode) => onChange({ amounts: { ...amounts, mode: mode === 'any' ? 'any' : 'all' } })}
          options={[{ value: 'all', label: e.requiresAll }, { value: 'any', label: e.requiresAny }]} error={errorOf('amounts')} />
        <RowList items={amounts.items} onChange={(items) => onChange({ amounts: { ...amounts, items } })} make={() => ({ ...NEW_RULE })}
          addLabel={m.nav.add} removeLabel={m.common.remove} max={128} render={(rule, set) => {
            const node = plan.nodes[plan.uidToId[rule.source] ?? ''];
            const options: { value: AmountRule['metric']; label: string }[] = [];
            if (node?.quantity) options.push({ value: 'collected', label: labels.collected });
            if (node?.funds) options.push({ value: 'free', label: labels.free }, { value: 'reserved', label: labels.reserved }, { value: 'paid', label: labels.paid });
            return <div className="form-grid">
              <SelectField label={e.requires} value={rule.source} onChange={(source) => set(chooseSource(rule, source))}
                options={[{ value: '', label: m.common.none }, ...sources]} />
              <SelectField label={labels.thresholds} value={rule.metric} options={options} onChange={(raw) => {
                const metric = options.find((option) => option.value === raw)?.value;
                const unit = metric === 'collected' ? node?.quantity?.unit : node?.funds?.currency;
                if (metric && unit) set({ ...rule, metric, unit });
              }} />
              <ExactAmount label={labels.minimum} value={rule.minimum} unit={rule.unit} onChange={(minimum) => set({ ...rule, minimum })} />
            </div>;
          }} />
      </>}
    </div>
    {affected && <p className="callout span-2" role="status">{labels.affected}</p>}
  </>;
}
