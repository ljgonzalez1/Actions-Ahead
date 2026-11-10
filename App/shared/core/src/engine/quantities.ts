import type { Issue } from '../issues.ts';
import type { CompiledPlan, PlanDefinition, TaskDef } from '../model.ts';

export interface Quantity {
  unit: string;
  target: string;
  collected: string;
}

export interface Funds {
  currency: string;
  total: string;
  reserved?: string;
  paid?: string;
}

export interface AmountRule {
  source: string;
  metric: 'collected' | 'free' | 'reserved' | 'paid';
  unit: string;
  minimum: string;
}

export interface AmountRules {
  mode: 'all' | 'any';
  items: AmountRule[];
}

const PRECISION = 6;
const SCALE = 10n ** BigInt(PRECISION);

/** Exact, nonnegative decimal values. Currency conversion is an explicit external operation. */
export function parseAmount(raw: string | undefined): bigint | null {
  if (typeof raw !== 'string' || !/^(?:0|[1-9]\d{0,17})(?:\.\d{1,6})?$/.test(raw)) return null;
  const [whole, part = ''] = raw.split('.');
  return BigInt(whole!) * SCALE + BigInt(part.padEnd(PRECISION, '0'));
}

export function formatAmount(value: bigint): string {
  const whole = value / SCALE;
  const fraction = String(value % SCALE).padStart(PRECISION, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}

export function fundsBalances(funds: Funds): Record<'free' | 'reserved' | 'paid', bigint> | null {
  const total = parseAmount(funds.total);
  const reserved = parseAmount(funds.reserved ?? '0');
  const paid = parseAmount(funds.paid ?? '0');
  if (total === null || reserved === null || paid === null || reserved + paid > total) return null;
  return { free: total - reserved - paid, reserved, paid };
}

function valueOf(task: TaskDef | undefined, rule: AmountRule): bigint | null {
  if (rule.metric === 'collected') return task?.quantity?.unit === rule.unit ? parseAmount(task.quantity.collected) : null;
  const funds = task?.funds;
  if (!funds || funds.currency !== rule.unit) return null;
  return fundsBalances(funds)?.[rule.metric] ?? null;
}

export function validateAmounts(def: PlanDefinition): Issue[] {
  if (!def.tasks.some((task) => task.quantity || task.funds || task.amounts)) return [];
  const tasks = new Map(def.tasks.map((task) => [task.uid, task]));
  const issues: Issue[] = [];
  const issue = (task: TaskDef, field: string, value: string) => issues.push({
    code: 'value-not-allowed', severity: 'fatal', nodeId: task.id,
    path: [...(task.src ?? []), field], params: { field, value, step: task.id },
  });
  for (const task of def.tasks) {
    if (task.quantity) {
      const { unit, collected, target } = task.quantity;
      if (typeof unit !== 'string' || !unit.trim() || unit.length > 64 || parseAmount(collected) === null || (parseAmount(target) ?? 0n) <= 0n)
        issue(task, 'quantity', 'unit, positive target and collected amount');
    }
    if (task.funds) {
      const { currency } = task.funds;
      if (!/^[A-Z]{3}$/.test(currency) || valueOf(task, { source: task.uid, metric: 'free', unit: currency, minimum: '0' }) === null)
        issue(task, 'funds', 'currency, total, reserved and paid amounts');
    }
    if (task.amounts) {
      const { items, mode } = task.amounts;
      if (!Array.isArray(items) || !items.length || items.length > 128 || (mode !== 'all' && mode !== 'any')) {
        issue(task, 'amounts', '1–128 conditions in all or any mode');
        continue;
      }
      for (const rule of items) {
        if (!rule || (parseAmount(rule.minimum) ?? 0n) <= 0n || valueOf(tasks.get(rule.source), rule) === null)
          issue(task, 'amounts', 'valid source, unit and positive threshold');
      }
    }
  }
  return issues;
}

export interface QuantityProgress {
  unit: string;
  collected: string;
  target: string;
  percent: number;
}

export function quantityProgress(quantity: Quantity): QuantityProgress {
  const target = parseAmount(quantity.target) || 1n;
  const collected = parseAmount(quantity.collected) ?? 0n;
  const basis = collected >= target ? 10000n : collected * 10000n / target;
  return { ...quantity, percent: Number(basis) / 100 };
}

export function amountAvailability(plan: CompiledPlan, rules: AmountRules | undefined): { ready: boolean; waiting: string[] } {
  if (!rules) return { ready: true, waiting: [] };
  const waiting: string[] = [];
  let met = 0;
  for (const rule of rules.items) {
    const id = plan.uidToId[rule.source];
    const minimum = parseAmount(rule.minimum);
    const value = valueOf(id ? plan.nodes[id] : undefined, rule);
    if (minimum !== null && value !== null && value >= minimum) met++;
    else if (id) waiting.push(id);
  }
  const ready = rules.mode === 'all' ? met === rules.items.length : met > 0;
  return { ready, waiting: ready ? [] : [...new Set(waiting)] };
}
