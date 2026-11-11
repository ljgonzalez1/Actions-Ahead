import { UI_TIMING } from '@plan/config';
import type { CompiledPlan, LaneFactor, LineState } from '@plan/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { reducedMotion } from '../../lib/platform.ts';

/**
 * Animation of the lines: collapse/expand (collapse 0 ↔ 1) and archive/unarchive (vanish 0 ↔ 1).
 * Every frame recomputes the diagram with intermediate factors, so the stations shrink, the
 * columns narrow and the tracks stay connected all the time.
 */

const DURATION = UI_TIMING.laneAnimationMs;
/** Cubic ease-in-out */
const ease = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
/** A vanish factor this close to 1 counts as hidden */
const HIDDEN_AT = 0.999;

type Factors = Record<string, LaneFactor>;

function targetsOf(plan: CompiledPlan, lines: Readonly<Record<string, LineState | undefined>>): Factors {
  const out: Factors = {};
  for (const l of plan.lanes) {
    if (l.synthetic) continue;
    const st = lines[l.uid];
    out[l.id] = { collapse: st?.collapsed ? 1 : 0, vanish: l.archived ? 1 : 0 };
  }
  return out;
}

const same = (a: Factors, b: Factors): boolean => {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => a[k]?.collapse === b[k]?.collapse && a[k]?.vanish === b[k]?.vanish);
};

export function useLaneFactors(plan: CompiledPlan, lines: Readonly<Record<string, LineState | undefined>>): { factors: Factors; hidden: ReadonlySet<string>; animating: boolean } {
  const targets = useMemo(() => targetsOf(plan, lines), [plan, lines]);
  const [factors, setFactors] = useState<Factors>(targets);
  const current = useRef<Factors>(targets);
  const raf = useRef<number | null>(null);
  const [animating, setAnimating] = useState(false);
  const planRef = useRef(plan);

  useEffect(() => {
    // Another plan (not another revision of the same one): no animation
    if (planRef.current.uid !== plan.uid) {
      planRef.current = plan;
      if (raf.current !== null) cancelAnimationFrame(raf.current);
      current.current = targets;
      setFactors(targets);
      setAnimating(false);
      return;
    }
    if (same(current.current, targets)) return;
    if (reducedMotion()) {
      current.current = targets;
      setFactors(targets);
      return;
    }
    const from = { ...current.current };
    const start = performance.now();
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    setAnimating(true);
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / DURATION);
      const e = ease(p);
      const next: Factors = {};
      for (const [id, to] of Object.entries(targets)) {
        const f = from[id] ?? to;
        next[id] = { collapse: f.collapse + (to.collapse - f.collapse) * e, vanish: f.vanish + (to.vanish - f.vanish) * e };
      }
      current.current = next;
      setFactors(next);
      if (p < 1) raf.current = requestAnimationFrame(step);
      else {
        raf.current = null;
        current.current = targets;
        setFactors(targets);
        setAnimating(false);
      }
    };
    raf.current = requestAnimationFrame(step);
  }, [targets, plan]);

  useEffect(
    () => () => {
      if (raf.current !== null) cancelAnimationFrame(raf.current);
    },
    [],
  );

  const hidden = useMemo(() => new Set(Object.entries(factors).filter(([, f]) => f.vanish >= HIDDEN_AT).map(([id]) => id)), [factors]);
  return { factors, hidden, animating };
}
