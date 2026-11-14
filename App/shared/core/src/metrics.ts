/** Exact, replayable quantitative progress. No monetary or measured amount is represented as a JS float. */
export type DecimalText = string;
export type Outcome = 'success' | 'failure' | 'pending';
export interface QuotaOpportunity { id: string; label: string; period?: string }
export interface QuotaPeriod { id: string; start: string; end: string }
export interface QuotaSpec { required: number; time_zone: string; opportunities: QuotaOpportunity[]; periods: QuotaPeriod[] }
export interface PartialSpec { required: DecimalText; unit: string; decimals: number; thresholds: DecimalText[] }
export interface FxSource { from: string; rate: DecimalText; date: string; rounding: 'half-up' }
export interface FundSpec { id: string; currency: string; available: DecimalText; decimals: number; fx?: FxSource }
export interface MoneySpec { fund: string; currency: string; required: DecimalText; min: DecimalText; max: DecimalText; step: DecimalText }
export interface QuotaEvent { id: string; period: string; opportunity: string; outcome: Outcome; at: string; reason?: string }
export interface QuotaClosure { period: string; at: string; successes: number; failures: number; impossible: boolean; reached: boolean; revision: number }
export interface QuotaRecord { events: QuotaEvent[]; closures: QuotaClosure[] }
export interface Contribution { id: string; amount: DecimalText; at: string }
export interface PartialEvent { id: string; contribution: string; previous: DecimalText | null; amount: DecimalText | null; at: string; reason?: string }
export interface PartialRecord { contributions: Contribution[]; events: PartialEvent[] }
export type MoneyAction = 'reserve' | 'release' | 'pay' | 'refund';
export interface MoneyEvent { id: string; action: MoneyAction; amount: DecimalText; at: string; reason?: string }
export interface MoneyRecord { reserved: DecimalText; paid: DecimalText; events: MoneyEvent[] }
export interface MetricsRecord { quota?: QuotaRecord; partial?: PartialRecord; money?: MoneyRecord }
export interface QuotaSummary { period: string; successes: number; failures: number; pending: number; missing: number; reached: boolean; impossible: boolean; closed: boolean; revision: number }
export interface PartialSummary { acquired: DecimalText; required: DecimalText; missing: DecimalText; percent: number; reached: boolean; thresholds: Record<string, boolean> }
export interface MoneySummary { available: DecimalText; reserved: DecimalText; paid: DecimalText; required: DecimalText; missing: DecimalText; reached: boolean }
export interface MetricSummary { quota?: QuotaSummary; periods?: QuotaSummary[]; partial?: PartialSummary; money?: MoneySummary; completed: boolean; impossible: boolean }

const DECIMAL = /^(?:0|[1-9]\d{0,29})(?:\.\d{1,12})?$/;
const KEY = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const CURRENCY = /^[A-Z]{3}$/;
const safeDate = (date: string): number => {
  const v = Date.parse(date);
  const [year, month, day] = date.slice(0, 10).split('-').map(Number);
  const validCalendarDay = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1)).toISOString().slice(0, 10) === date.slice(0, 10);
  if (!validCalendarDay || !Number.isFinite(v) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(date)) throw new Error('Expected an ISO instant with UTC offset');
  return v;
};

export function decimalUnits(value: DecimalText, decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 6 || !DECIMAL.test(value)) throw new Error('Invalid non-negative exact decimal');
  const [whole, fraction = ''] = value.split('.');
  if (fraction.length > decimals && /[1-9]/.test(fraction.slice(decimals))) throw new Error('Decimal exceeds allowed precision');
  const digits = (fraction.slice(0, decimals)).padEnd(decimals, '0');
  const result = BigInt(whole ?? '0') * (10n ** BigInt(decimals)) + BigInt(digits || '0');
  if (result > 10n ** 30n) throw new Error('Decimal exceeds allowed range');
  return result;
}

export function unitsText(n: bigint, decimals: number): DecimalText {
  const factor = 10n ** BigInt(decimals);
  const sign = n < 0n ? '-' : '';
  const abs = n < 0n ? -n : n;
  const frac = decimals ? `.${String(abs % factor).padStart(decimals, '0').replace(/0+$/, '')}` : '';
  return `${sign}${abs / factor}${frac === '.' ? '' : frac}`;
}

export function validCurrency(currency: string): boolean {
  if (!CURRENCY.test(currency)) return false;
  try { return Intl.supportedValuesOf('currency').includes(currency); } catch { return false; }
}

/** Dates are instants, while an IANA zone controls their local calendar interpretation. */
export function validateQuotaSpec(spec: QuotaSpec): void {
  if (!Number.isSafeInteger(spec.required) || spec.required < 1 || spec.opportunities.length === 0 || spec.opportunities.length > 4096 || spec.periods.length > 256) throw new Error('quota.required must be >= 1 and opportunities must be bounded');
  try { new Intl.DateTimeFormat('en', { timeZone: spec.time_zone }).format(new Date()); } catch { throw new Error('Invalid IANA time zone'); }
  const periods = spec.periods.length ? spec.periods : [{ id: 'default', start: '1970-01-01T00:00:00Z', end: '9999-01-01T00:00:00Z' }];
  const ids = new Set<string>();
  let previous = -Infinity;
  for (const p of periods) {
    if (!KEY.test(p.id) || ids.has(p.id)) throw new Error('Invalid or duplicate quota period');
    const from = safeDate(p.start), until = safeDate(p.end);
    // A boundary with an arbitrary offset can silently shift a local-day period. Check
    // both instants against the stated IANA zone, including DST transitions.
    for (const boundary of spec.periods.length ? [p.start, p.end] : []) {
      const label = new Intl.DateTimeFormat('en-US', { timeZone: spec.time_zone, timeZoneName: 'longOffset' })
        .formatToParts(new Date(boundary)).find((part) => part.type === 'timeZoneName')?.value ?? '';
      const digits = /^GMT(?:([+-])(\d{1,2}):(\d{2}))?$/.exec(label);
      const zoneMinutes = digits ? (digits[1] === '-' ? -1 : 1) * (Number(digits[2] ?? 0) * 60 + Number(digits[3] ?? 0)) : NaN;
      const raw = /([+-])(\d{2}):(\d{2})$/.exec(boundary);
      const explicitMinutes = raw ? (raw[1] === '-' ? -1 : 1) * (Number(raw[2]) * 60 + Number(raw[3])) : 0;
      if (zoneMinutes !== explicitMinutes) throw new Error('Period boundary offset differs from its IANA time zone');
    }
    if (from >= until || from < previous) throw new Error('Quota periods must be non-overlapping half-open intervals');
    previous = until;
    ids.add(p.id);
  }
  const opportunities = new Set<string>();
  const counts = new Map<string, number>();
  for (const o of spec.opportunities) {
    const p = o.period ?? (periods.length === 1 ? periods[0]!.id : '');
    if (!KEY.test(o.id) || !p || !ids.has(p) || !o.label.trim() || opportunities.has(`${p}:${o.id}`)) throw new Error('Invalid or duplicate quota opportunity');
    opportunities.add(`${p}:${o.id}`);
    counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  for (const p of periods) if ((counts.get(p.id) ?? 0) < spec.required) throw new Error('quota must satisfy 1 <= required <= opportunities in each period');
}

export function validatePartialSpec(spec: PartialSpec): void {
  if (!spec.unit.trim() || spec.unit.length > 32) throw new Error('Invalid quantity unit');
  const required = decimalUnits(spec.required, spec.decimals);
  if (required <= 0n || spec.thresholds.length > 32) throw new Error('Invalid quantity target');
  for (const t of spec.thresholds) if (decimalUnits(t, spec.decimals) <= 0n || decimalUnits(t, spec.decimals) > required) throw new Error('Quantity thresholds must be within the total');
  if (new Set(spec.thresholds.map((x) => decimalUnits(x, spec.decimals).toString())).size !== spec.thresholds.length) throw new Error('Duplicate quantity threshold');
}

export function validateFund(spec: FundSpec): void {
  if (!KEY.test(spec.id) || !validCurrency(spec.currency) || spec.decimals < 0 || spec.decimals > 3 || !Number.isInteger(spec.decimals)) throw new Error('Invalid monetary fund');
  decimalUnits(spec.available, spec.decimals);
  if (spec.fx) {
    if (!validCurrency(spec.fx.from) || spec.fx.from === spec.currency || decimalUnits(spec.fx.rate, 6) <= 0n || !/^\d{4}-\d\d-\d\d$/.test(spec.fx.date) || !Number.isFinite(Date.parse(spec.fx.date)) || new Date(spec.fx.date).toISOString().slice(0, 10) !== spec.fx.date || spec.fx.rounding !== 'half-up') throw new Error('Invalid documented FX rate');
  }
}

export function validateMoneySpec(spec: MoneySpec, funds: readonly FundSpec[]): void {
  const fund = funds.find((x) => x.id === spec.fund);
  if (!fund || fund.currency !== spec.currency) throw new Error('Unknown fund or currency mismatch');
  const required = decimalUnits(spec.required, fund.decimals);
  const min = decimalUnits(spec.min, fund.decimals);
  const max = decimalUnits(spec.max, fund.decimals);
  const step = decimalUnits(spec.step, fund.decimals);
  if (required <= 0n || max < min || step <= 0n || required > max) throw new Error('Invalid money objective or slider bounds');
}

/** Explicit conversion. No implicit mixing of currencies. Rate and date are attached to the fund. */
export function convertedUnits(sourceAmount: string, sourceDecimals: number, rate: string, targetDecimals: number): bigint {
  const n = decimalUnits(sourceAmount, sourceDecimals) * decimalUnits(rate, 6) * (10n ** BigInt(targetDecimals));
  const denominator = 10n ** BigInt(sourceDecimals + 6);
  return (n * 2n + denominator) / (2n * denominator); // half up, non-negative
}

export function quotaPeriods(spec: QuotaSpec): QuotaPeriod[] {
  return spec.periods.length ? spec.periods : [{ id: 'default', start: '1970-01-01T00:00:00Z', end: '9999-01-01T00:00:00Z' }];
}

export function quotaSummary(spec: QuotaSpec, record: QuotaRecord | undefined, now: Date): QuotaSummary[] {
  return quotaPeriods(spec).map((p) => {
    const active = spec.opportunities.filter((o) => (o.period ?? p.id) === p.id && (spec.periods.length <= 1 || o.period === p.id));
    const state = new Map<string, Outcome>();
    for (const e of record?.events ?? []) if (e.period === p.id) state.set(e.opportunity, e.outcome);
    const successes = active.filter((x) => state.get(x.id) === 'success').length;
    const failures = active.filter((x) => state.get(x.id) === 'failure').length;
    const pending = active.length - successes - failures;
    const reached = successes >= spec.required;
    const ended = now.getTime() >= Date.parse(p.end);
    const impossible = !reached && (successes + (ended ? 0 : pending) < spec.required);
    return { period: p.id, successes, failures, pending, missing: Math.max(0, spec.required - successes), reached, impossible, closed: (record?.closures ?? []).some((c) => c.period === p.id), revision: (record?.closures ?? []).filter((c) => c.period === p.id).length };
  });
}

export function partialSummary(spec: PartialSpec, record: PartialRecord | undefined): PartialSummary {
  const collected = (record?.contributions ?? []).reduce((a, e) => a + decimalUnits(e.amount, spec.decimals), 0n);
  const required = decimalUnits(spec.required, spec.decimals);
  return {
    acquired: unitsText(collected, spec.decimals), required: spec.required,
    missing: unitsText(collected >= required ? 0n : required - collected, spec.decimals),
    percent: Math.min(100, Number(collected * 10000n / required) / 100), reached: collected >= required,
    thresholds: Object.fromEntries(spec.thresholds.map((t) => [t, collected >= decimalUnits(t, spec.decimals)])),
  };
}

export function moneyTotals(record: MoneyRecord | undefined, decimals: number): { reserved: bigint; paid: bigint } {
  return { reserved: decimalUnits(record?.reserved ?? '0', decimals), paid: decimalUnits(record?.paid ?? '0', decimals) };
}

/** Global capacity is enforced by the API while holding the per-account PostgreSQL lock. */
export function fundBalances(funds: readonly FundSpec[], nodes: Readonly<Record<string, { money?: MoneySpec | null }>>, state: Readonly<Record<string, { metrics?: MetricsRecord } | undefined>>): Record<string, string> {
  const used = new Map<string, bigint>(funds.map((f) => [f.id, 0n]));
  for (const [id, node] of Object.entries(nodes)) {
    if (!node.money) continue;
    const fund = funds.find((f) => f.id === node.money?.fund);
    if (!fund) throw new Error('Unknown monetary fund');
    const totals = moneyTotals(state[id]?.metrics?.money, fund.decimals);
    used.set(fund.id, (used.get(fund.id) ?? 0n) + totals.reserved + totals.paid);
  }
  return Object.fromEntries(funds.map((f) => [f.id, unitsText(decimalUnits(f.available, f.decimals) - (used.get(f.id) ?? 0n), f.decimals)]));
}

export function metricSummary(node: { quota?: QuotaSpec | null; partial?: PartialSpec | null; money?: MoneySpec | null }, record: { metrics?: MetricsRecord }, funds: readonly FundSpec[], balance: Record<string, string>, now: Date): MetricSummary | null {
  if (!node.quota && !node.partial && !node.money) return null;
  const result: MetricSummary = { completed: true, impossible: false };
  if (node.quota) {
    const periods = quotaSummary(node.quota, record.metrics?.quota, now);
    const current = quotaPeriods(node.quota).findIndex((p) => now.getTime() >= Date.parse(p.start) && now.getTime() < Date.parse(p.end));
    // A later active period supersedes an earlier one; expired periods remain inspectable.
    const q = periods[current] ?? (now.getTime() < Date.parse(quotaPeriods(node.quota)[0]!.start) ? periods[0] : periods[periods.length - 1]);
    if (q) { result.periods = periods; result.quota = q; result.completed &&= q.reached; result.impossible ||= q.impossible; }
  }
  if (node.partial) { result.partial = partialSummary(node.partial, record.metrics?.partial); result.completed &&= result.partial.reached; }
  if (node.money) {
    const fund = funds.find((x) => x.id === node.money!.fund);
    if (fund) {
      const { reserved, paid } = moneyTotals(record.metrics?.money, fund.decimals);
      const required = decimalUnits(node.money.required, fund.decimals);
      result.money = { available: balance[node.money.fund] ?? '0', reserved: unitsText(reserved, fund.decimals), paid: unitsText(paid, fund.decimals), required: node.money.required, missing: unitsText(paid >= required ? 0n : required - paid, fund.decimals), reached: paid >= required };
      result.completed &&= result.money.reached;
    }
  }
  return result;
}

/** Append-only audit trail for corrections: past events are never silently overwritten. */
export function updateQuota(spec: QuotaSpec, prev: QuotaRecord | undefined, command: { id: string; period: string; opportunity?: string; outcome?: Outcome; reason?: string; close?: boolean }, now: Date): QuotaRecord {
  const events = [...(prev?.events ?? [])], closures = [...(prev?.closures ?? [])];
  const period = quotaPeriods(spec).find((p) => p.id === command.period);
  if (!period) throw new Error('Unknown quota period');
  if (command.close) {
    if (now.getTime() < Date.parse(period.end)) throw new Error('Period is still open');
    if (closures.some((c) => c.period === period.id)) return { events, closures };
    const summary = quotaSummary(spec, { events, closures }, now).find((s) => s.period === period.id)!;
    closures.push({ period: period.id, at: now.toISOString(), successes: summary.successes, failures: summary.failures, impossible: summary.impossible, reached: summary.reached, revision: 1 });
  } else {
    if (!spec.opportunities.some((o) => o.id === command.opportunity && (o.period ?? period.id) === period.id && (spec.periods.length <= 1 || o.period === period.id))) throw new Error('Unknown quota opportunity');
    if (!command.outcome || !['success', 'failure', 'pending'].includes(command.outcome)) throw new Error('Invalid opportunity outcome');
    if (events.some((e) => e.id === command.id)) return { events, closures };
    if (events.some((e) => e.period === period.id && e.opportunity === command.opportunity) && !command.reason?.trim()) throw new Error('Correcting an opportunity requires a reason');
    if (now.getTime() < Date.parse(period.start) && !command.reason) throw new Error('Opportunity is in a future period');
    if ((closures.some((c) => c.period === period.id) || now.getTime() >= Date.parse(period.end)) && !command.reason?.trim()) throw new Error('Historical correction requires a reason');
    events.push({ id: command.id, period: period.id, opportunity: command.opportunity!, outcome: command.outcome, at: now.toISOString(), ...(command.reason ? { reason: command.reason } : {}) });
    if (closures.some((c) => c.period === period.id)) {
      const summary = quotaSummary(spec, { events, closures }, now).find((s) => s.period === period.id)!;
      closures.push({ period: period.id, at: now.toISOString(), successes: summary.successes, failures: summary.failures, impossible: summary.impossible, reached: summary.reached, revision: closures.filter((c) => c.period === period.id).length + 1 });
    }
  }
  if (events.length > 32768 || closures.length > 2048) throw new Error('Quota history limit exceeded');
  return { events, closures };
}

export function updatePartial(spec: PartialSpec, prev: PartialRecord | undefined, command: { id: string; contribution: string; amount: string | null; reason?: string }, now: Date): PartialRecord {
  const contributions = [...(prev?.contributions ?? [])], events = [...(prev?.events ?? [])];
  if (events.some((x) => x.id === command.id)) return { contributions, events };
  if (!KEY.test(command.contribution)) throw new Error('Invalid contribution ID');
  if (command.amount !== null && decimalUnits(command.amount, spec.decimals) <= 0n) throw new Error('Contribution must be positive');
  const existing = contributions.findIndex((c) => c.id === command.contribution);
  const previous = existing < 0 ? null : contributions[existing]!.amount;
  if (previous !== null && !command.reason?.trim()) throw new Error('Correcting a contribution requires a reason');
  if (command.amount === null) {
    if (existing < 0) throw new Error('Unknown contribution');
    contributions.splice(existing, 1);
  } else if (existing < 0) contributions.push({ id: command.contribution, amount: command.amount, at: now.toISOString() });
  else contributions[existing] = { id: command.contribution, amount: command.amount, at: now.toISOString() };
  events.push({ id: command.id, contribution: command.contribution, previous, amount: command.amount, at: now.toISOString(), ...(command.reason ? { reason: command.reason } : {}) });
  if (contributions.length > 4096 || events.length > 32768) throw new Error('Quantity history limit exceeded');
  return { contributions, events };
}

export function updateMoney(spec: MoneySpec, fund: FundSpec, prev: MoneyRecord | undefined, command: { id: string; action: MoneyAction; amount: string; reason?: string }, now: Date): MoneyRecord {
  if (spec.fund !== fund.id || spec.currency !== fund.currency) throw new Error('Fund or currency does not match the monetary objective');
  const events = [...(prev?.events ?? [])];
  if (events.some((x) => x.id === command.id)) return { reserved: prev?.reserved ?? '0', paid: prev?.paid ?? '0', events };
  const amount = decimalUnits(command.amount, fund.decimals);
  if (amount <= 0n) throw new Error('Monetary changes must be positive');
  let { reserved, paid } = moneyTotals(prev, fund.decimals);
  if (command.action === 'reserve') reserved += amount;
  else if (command.action === 'pay') {
    if (amount > reserved) throw new Error('Confirmed payment exceeds the reserved amount');
    reserved -= amount;
    paid += amount;
  } else if (command.action === 'refund') {
    if (amount > paid || !command.reason?.trim()) throw new Error('A refund requires a reason and cannot exceed confirmed payments');
    paid -= amount;
  } else throw new Error('Unknown monetary action');
  events.push({ id: command.id, action: command.action, amount: command.amount, at: now.toISOString(), ...(command.reason ? { reason: command.reason } : {}) });
  if (events.length > 32768) throw new Error('Monetary history limit exceeded');
  return { reserved: unitsText(reserved, fund.decimals), paid: unitsText(paid, fund.decimals), events };
}

export function releaseMoney(fund: FundSpec, prev: MoneyRecord | undefined, command: { id: string; amount: string; reason: string }, now: Date): MoneyRecord {
  const events = [...(prev?.events ?? [])];
  if (events.some((x) => x.id === command.id)) return { reserved: prev?.reserved ?? '0', paid: prev?.paid ?? '0', events };
  const amount = decimalUnits(command.amount, fund.decimals);
  const { reserved, paid } = moneyTotals(prev, fund.decimals);
  if (!command.reason.trim() || amount <= 0n || amount > reserved) throw new Error('Cannot release more than the reserved amount without a reason');
  events.push({ id: command.id, action: 'release', amount: command.amount, at: now.toISOString(), reason: command.reason });
  return { reserved: unitsText(reserved - amount, fund.decimals), paid: unitsText(paid, fund.decimals), events };
}

/** Detect negative or double-allocated funds for any write, import, or edit. */
export function assertFunds(funds: readonly FundSpec[], nodes: Readonly<Record<string, { money?: MoneySpec | null }>>, state: Readonly<Record<string, { metrics?: MetricsRecord } | undefined>>): void {
  for (const [id, left] of Object.entries(fundBalances(funds, nodes, state))) if (left.startsWith('-')) throw new Error(`Insufficient available balance in fund ${id}`);
}


/** Verify full, bounded, replayable histories before accepting a YAML import. */
export function assertMetricsRecord(
  node: { quota?: QuotaSpec | null; partial?: PartialSpec | null; money?: MoneySpec | null },
  record: MetricsRecord,
  funds: readonly FundSpec[],
): void {
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('Invalid quantitative progress record');
  if (record.quota && !node.quota || record.partial && !node.partial || record.money && !node.money) throw new Error('Progress type does not match the step');
  if (Object.keys(record).some((key) => !['quota', 'partial', 'money'].includes(key))) throw new Error('Unknown progress field');
  const unique = (events: Array<{ id: string; at: string }>, limit: number) => {
    if (!Array.isArray(events) || events.length > limit) throw new Error('Invalid or excessive progress history');
    const ids = new Set<string>();
    for (const e of events) {
      if (typeof e?.id !== 'string' || !KEY.test(e.id) || ids.has(e.id) || typeof e.at !== 'string') throw new Error('Duplicate or invalid progress event');
      safeDate(e.at); ids.add(e.id);
    }
  };
  if (record.quota && node.quota) {
    const q = record.quota;
    unique(q.events, 32768);
    if (!Array.isArray(q.closures) || q.closures.length > 2048) throw new Error('Invalid quota closures');
    const periods = quotaPeriods(node.quota);
    const past = new Set<string>();
    for (const e of q.events) {
      const p = periods.find((x) => x.id === e.period);
      if (!p || !node.quota.opportunities.some((o) => o.id === e.opportunity && (o.period ?? p.id) === p.id) || !['success', 'failure', 'pending'].includes(e.outcome)) throw new Error('Invalid quota event');
      const key = `${e.period}:${e.opportunity}`;
      if ((past.has(key) || safeDate(e.at) >= Date.parse(p.end)) && !e.reason?.trim()) throw new Error('Historical quota change must have a reason');
      past.add(key);
    }
    const revisions = new Map<string, number>();
    for (const c of q.closures) {
      const p = periods.find((x) => x.id === c.period);
      if (!p || safeDate(c.at) < Date.parse(p.end) || c.revision !== (revisions.get(p.id) ?? 0) + 1 || !Number.isSafeInteger(c.successes) || !Number.isSafeInteger(c.failures) || typeof c.reached !== 'boolean' || typeof c.impossible !== 'boolean') throw new Error('Invalid historical period closure');
      revisions.set(p.id, c.revision);
    }
    for (const p of periods) {
      const final = q.closures.filter((c) => c.period === p.id).at(-1);
      if (final) {
        const state = quotaSummary(node.quota, q, new Date(final.at)).find((x) => x.period === p.id)!;
        if (final.successes !== state.successes || final.failures !== state.failures || final.reached !== state.reached || final.impossible !== state.impossible) throw new Error('Quota closure does not reflect recorded outcomes');
      }
    }
  }
  if (record.partial && node.partial) {
    const r = record.partial;
    unique(r.events, 32768);
    if (!Array.isArray(r.contributions) || r.contributions.length > 4096) throw new Error('Invalid contributions');
    const amounts = new Map<string, string>();
    for (const e of r.events) {
      if (!KEY.test(e.contribution) || e.previous !== (amounts.get(e.contribution) ?? null) || (amounts.has(e.contribution) && !e.reason?.trim())) throw new Error('Invalid contribution history');
      if (e.amount === null) {
        if (!amounts.has(e.contribution)) throw new Error('Invalid contribution removal');
        amounts.delete(e.contribution);
      } else {
        if (decimalUnits(e.amount, node.partial.decimals) <= 0n) throw new Error('Invalid contribution amount');
        amounts.set(e.contribution, e.amount);
      }
    }
    if (amounts.size !== r.contributions.length || new Set(r.contributions.map((c) => c.id)).size !== amounts.size) throw new Error('Contribution history does not match current amounts');
    for (const c of r.contributions) if (amounts.get(c.id) !== c.amount || typeof c.at !== 'string') throw new Error('Corrupted contribution amount');
  }
  if (record.money && node.money) {
    const f = funds.find((x) => x.id === node.money!.fund);
    if (!f) throw new Error('Unknown monetary fund');
    const r = record.money;
    unique(r.events, 32768);
    let reserved = 0n, paid = 0n;
    for (const e of r.events) {
      const n = decimalUnits(e.amount, f.decimals);
      if (n <= 0n) throw new Error('Invalid money movement');
      if (e.action === 'reserve') reserved += n;
      else if (e.action === 'release') { if (n > reserved || !e.reason?.trim()) throw new Error('Invalid fund release'); reserved -= n; }
      else if (e.action === 'pay') { if (n > reserved) throw new Error('Payment was never reserved'); reserved -= n; paid += n; }
      else if (e.action === 'refund') { if (n > paid || !e.reason?.trim()) throw new Error('Invalid refund'); paid -= n; }
      else throw new Error('Unknown money event');
    }
    const actual = moneyTotals(r, f.decimals);
    if (reserved !== actual.reserved || paid !== actual.paid) throw new Error('Monetary balance does not match immutable journal');
  }
}


/** Completion instant for the *current* quantitative period. Never reuse an older period's date. */
export function metricCompletionAt(node: { quota?: QuotaSpec | null; partial?: PartialSpec | null; money?: MoneySpec | null }, metrics: MetricsRecord | undefined, now: Date, funds: readonly FundSpec[]): string | null {
  if (node.quota) {
    const ps = quotaSummary(node.quota, metrics?.quota, now);
    const periods = quotaPeriods(node.quota);
    const index = periods.findIndex((p) => now.getTime() >= Date.parse(p.start) && now.getTime() < Date.parse(p.end));
    const p = periods[index < 0 ? (now.getTime() < Date.parse(periods[0]!.start) ? 0 : periods.length - 1) : index];
    const summary = ps.find((x) => x.period === p?.id);
    if (!p || !summary?.reached) return null;
    const latest = new Map<string, QuotaEvent>();
    for (const e of metrics?.quota?.events ?? []) if (e.period === p.id) latest.set(e.opportunity, e);
    const successes = [...latest.values()].filter((e) => e.outcome === 'success').map((e) => e.at).sort();
    return successes[node.quota.required - 1] ?? null;
  }
  if (node.partial) {
    if (!partialSummary(node.partial, metrics?.partial).reached) return null;
    return [...(metrics?.partial?.contributions ?? [])].map((c) => c.at).sort().at(-1) ?? null;
  }
  if (node.money) {
    const fund = funds.find((f) => f.id === node.money!.fund);
    if (!fund) return null;
    const target = decimalUnits(node.money.required, fund.decimals);
    let paid = 0n, reaching: string | null = null;
    for (const e of metrics?.money?.events ?? []) {
      const n = decimalUnits(e.amount, fund.decimals);
      if (e.action === 'pay') paid += n;
      if (e.action === 'refund') paid -= n;
      if (paid >= target && !reaching) reaching = e.at;
      if (paid < target) reaching = null;
    }
    return reaching;
  }
  return null;
}
