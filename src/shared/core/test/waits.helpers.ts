import { loadPlanText } from '../src/file/index.ts';
import type { CompiledPlan } from '../src/index.ts';
import { describeIssues, planWith } from './helpers.ts';

/** A local date and time («2026-11-10 15:00» or «2026-11-10»), as the plan reads them */
export function local(s: string): Date {
  const [d, t] = s.split(' ');
  const [y, m, day] = (d ?? '').split('-').map(Number);
  const [h, min] = (t ?? '00:00').split(':').map(Number);
  return new Date(y ?? 0, (m ?? 1) - 1, day ?? 1, h ?? 0, min ?? 0);
}

/** A compiled plan from the YAML of its lines (it must load without errors) */
export function fixtureFree(lines: string): CompiledPlan {
  const r = loadPlanText(planWith(lines), { now: local('2026-11-05 12:00') });
  if (!r.plan) throw new Error(describeIssues(r));
  return r.plan;
}
