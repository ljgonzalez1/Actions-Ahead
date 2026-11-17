import { useCallback, useEffect, useRef, useState } from 'react';
import { reducedMotion } from '../../lib/platform.ts';

/**
 * Something that leaves with a short animation (REQ_ANIMATE_MENUS): `leave()` marks it «closing»
 * (its CSS plays the way out) and calls `done` (which removes it) `ms` later. Without motion —
 * reduced motion, or before the start sequence lets the page move — it leaves at once.
 */
export function useLeave(done: () => void, ms: number): { closing: boolean; leave: () => void } {
  const [closing, setClosing] = useState(false);
  const timer = useRef<number | null>(null);
  const doneRef = useRef(done);
  doneRef.current = done;

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const leave = useCallback(() => {
    if (timer.current !== null) return;
    if (reducedMotion() || !document.documentElement.hasAttribute('data-motion')) {
      doneRef.current();
      return;
    }
    setClosing(true);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setClosing(false);
      doneRef.current();
    }, ms);
  }, [ms]);

  return { closing, leave };
}
