import { LANE_ORDERS, LINE_PRIORITIES, type LaneOrder } from '@plan/config';
import type { PlanLane } from '@plan/core';
import { readDevicePref, writeDevicePref } from '../../app/devicePrefsAdapter.ts';

/**
 * AP2_ORDEN_CRITERIO, AP2_ORDEN_FLECHAS: the order of the lines in the diagram, a preference of
 * this device (another device keeps its own). It only changes how the columns are drawn: uids, tabs,
 * progress and connections never change. Criteria: the plan's order (the document), priority (the
 * order of the schema: high, normal, secondary, optional), name (Intl.Collator of the interface
 * language, accents and case folded, numbers in numeric order), or a manual order moved with the
 * arrows. Ties keep the plan's order (stable).
 */

export interface LaneOrderPref {
  criterion: LaneOrder;
  /** Manual order: line uids, left to right (lines added later go at the end, removed ones are dropped) */
  manual: string[];
}

export const DEFAULT_LANE_ORDER: LaneOrderPref = { criterion: 'plan', manual: [] };

type Orderable = Pick<PlanLane, 'uid' | 'id' | 'name' | 'priority' | 'order' | 'synthetic'>;

/** The lines (uids) in the order to draw them */
export function orderLanes(lanes: readonly Orderable[], pref: LaneOrderPref, collator: Intl.Collator): string[] {
  const real = lanes.filter((l) => !l.synthetic);
  const planIndex = new Map(real.map((l, i) => [l.uid, i]));
  const byPlan = (a: Orderable, b: Orderable) => (planIndex.get(a.uid) ?? 0) - (planIndex.get(b.uid) ?? 0);
  switch (pref.criterion) {
    case 'priority': {
      const rank = (l: Orderable) => {
        const i = (LINE_PRIORITIES as readonly string[]).indexOf(l.priority);
        return i < 0 ? LINE_PRIORITIES.length : i;
      };
      return [...real].sort((a, b) => rank(a) - rank(b) || byPlan(a, b)).map((l) => l.uid);
    }
    case 'name':
      return [...real].sort((a, b) => collator.compare(a.name, b.name) || byPlan(a, b)).map((l) => l.uid);
    case 'manual':
      return reconcileManual(
        pref.manual,
        real.map((l) => l.uid),
      );
    default:
      return real.map((l) => l.uid);
  }
}

/** A manual order with the lines that exist now: unknown uids dropped, new lines at the end (in the plan's order) */
export function reconcileManual(manual: readonly string[], current: readonly string[]): string[] {
  const now = new Set(current);
  const kept = [...new Set(manual)].filter((u) => now.has(u));
  const seen = new Set(kept);
  return [...kept, ...current.filter((u) => !seen.has(u))];
}

/**
 * Moves line `uid` one place among the lines shown (`shown`: the ones of the open tab, in their
 * order now). The result is a manual order of every line: the hidden ones keep their places.
 * Null when it cannot move that way (first or last shown).
 */
export function moveLane(order: readonly string[], shown: readonly string[], uid: string, dir: -1 | 1): string[] | null {
  const i = shown.indexOf(uid);
  const other = shown[i + dir];
  if (i < 0 || !other) return null;
  const out = [...order];
  const a = out.indexOf(uid);
  const b = out.indexOf(other);
  if (a < 0 || b < 0) return null;
  out[a] = other;
  out[b] = uid;
  return out;
}

/** Whether a line shown can move left / right */
export function canMoveLane(shown: readonly string[], uid: string): { left: boolean; right: boolean } {
  const i = shown.indexOf(uid);
  return { left: i > 0, right: i >= 0 && i < shown.length - 1 };
}

/** The collator of the names (Intl.Collator of the interface language: «Álvaro» next to «Alvaro», «L2» before «L10») */
export const nameCollator = (tag: string): Intl.Collator => new Intl.Collator(tag, { sensitivity: 'base', numeric: true });

/* ───────────── Preference of this device ───────────── */

const key = (planUid: string) => `laneOrder:${planUid}`;

function parsePref(raw: unknown): LaneOrderPref | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { criterion?: unknown; manual?: unknown };
  const criterion = typeof r.criterion === 'string' && (LANE_ORDERS as readonly string[]).includes(r.criterion) ? (r.criterion as LaneOrder) : 'plan';
  const manual = Array.isArray(r.manual) ? r.manual.filter((u): u is string => typeof u === 'string' && /^[A-Za-z0-9]{64}$/.test(u)) : [];
  return { criterion, manual };
}

export const loadLaneOrder = (planUid: string): LaneOrderPref => readDevicePref(key(planUid), parsePref, DEFAULT_LANE_ORDER);
export const saveLaneOrder = (planUid: string, pref: LaneOrderPref): void => writeDevicePref(key(planUid), pref);
