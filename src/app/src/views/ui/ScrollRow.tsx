import { MOTION } from '@plan/config';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';
import { useI18n } from '../../i18n/index.ts';
import { reducedMotion } from '../../lib/platform.ts';
import { LottieIcon } from './LottieIcon.tsx';

/**
 * A bar that may not fit (tabs, chips, the steps of the wizard, the rail): when part of it is
 * hidden, an arrow at that side scrolls it (REQ_ARROWS), and its scroll bar stays visible
 * (REQ_SCROLLBARS). The arrows are for pointers; keyboards and screen readers reach every item
 * as before (focus scrolls it into view). Their chevron is an animation (REQ_LOTTIES): one chevron,
 * turned for each side, that nudges towards the hidden part when it appears (now and then), when
 * the pointer reaches it and when it is pressed. With `elastic` (the tabs, REQ_ANIMATE_TABS) the bar
 * gives a little when it is pushed past its ends, and springs back.
 */

/** Share of the visible size that an arrow scrolls */
const PAGE = 0.8;
/** Pixels of slack before an edge counts as hidden (rounding of zoomed screens) */
const SLACK = 2;

/** The nudge of the chevron (frames of the «chevron» animation) */
const NUDGE = [0, 42] as const;
/** When a chevron last nudged by itself (all the bars share it: a hint now and then, never a show) */
let lastNudge = -Infinity;

/** How far the edge gives for a push of `d` px past it: little, and less and less (never past edgeStretchPx) */
export function edgeStretch(d: number): number {
  return Math.sign(d) * MOTION.edgeStretchPx * (1 - Math.exp((-Math.abs(d) * MOTION.edgeResistance) / MOTION.edgeStretchPx));
}

interface Props extends Omit<HTMLAttributes<HTMLElement>, 'children'> {
  axis?: 'x' | 'y';
  /** The bar gives a little past its ends (touch and wheel) and springs back */
  elastic?: boolean;
  /** Element that scrolls (a list keeps its semantics) */
  as?: 'div' | 'ol' | 'ul' | 'nav';
  /** Class of the outer box (the inner one, the one that scrolls, takes `className`) */
  outerClassName?: string;
  children: ReactNode;
}

export const ScrollRow = forwardRef<HTMLElement, Props>(function ScrollRow({ axis = 'x', as: Tag = 'div', elastic = false, outerClassName = '', className = '', children, ...rest }, ref) {
  const { m } = useI18n();
  const inner = useRef<HTMLElement>(null);
  useImperativeHandle(ref, () => inner.current as HTMLElement);
  const [edges, setEdges] = useState({ start: false, end: false });

  const measure = useCallback(() => {
    const el = inner.current;
    if (!el) return;
    const pos = axis === 'x' ? Math.abs(el.scrollLeft) : el.scrollTop;
    const size = axis === 'x' ? el.clientWidth : el.clientHeight;
    const full = axis === 'x' ? el.scrollWidth : el.scrollHeight;
    // Right-to-left rows scroll with negative positions: the start is always where the row begins
    const start = pos > SLACK;
    const end = pos + size < full - SLACK;
    setEdges((e) => (e.start === start && e.end === end ? e : { start, end }));
  }, [axis]);

  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    const watch = () => {
      ro.disconnect();
      ro.observe(el);
      for (const c of el.children) ro.observe(c);
    };
    watch();
    // Items added or removed change what fits
    const mo = new MutationObserver(() => {
      watch();
      measure();
    });
    mo.observe(el, { childList: true });
    el.addEventListener('scroll', measure, { passive: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
      el.removeEventListener('scroll', measure);
    };
  }, [measure]);

  // The chevrons: a nudge when one appears (at most once every chevronNudgeEveryMs for the whole page)
  const [nudge, setNudge] = useState({ start: 0, end: 0 });
  const bump = (side: 'start' | 'end') => setNudge((n) => ({ ...n, [side]: n[side] + 1 }));
  const [autoNudge, setAutoNudge] = useState<'start' | 'end' | null>(null);
  useEffect(() => {
    const side = edges.end ? 'end' : edges.start ? 'start' : null;
    if (!side || performance.now() - lastNudge < MOTION.chevronNudgeEveryMs) return;
    lastNudge = performance.now();
    setAutoNudge(side);
  }, [edges.start, edges.end]);

  // Elastic ends: the bar follows a push past its end a little (less and less), then springs back
  useEffect(() => {
    const el = inner.current;
    if (!elastic || !el || reducedMotion()) return;
    let pull = 0;
    let last: number | null = null;
    let wheelTimer = 0;
    const metrics = () => {
      const rtl = axis === 'x' && getComputedStyle(el).direction === 'rtl';
      const pos = axis === 'x' ? Math.abs(el.scrollLeft) : el.scrollTop;
      const size = axis === 'x' ? el.clientWidth : el.clientHeight;
      const full = axis === 'x' ? el.scrollWidth : el.scrollHeight;
      return { rtl, atStart: pos <= SLACK, atEnd: pos + size >= full - SLACK };
    };
    const show = (animate: boolean) => {
      const d = edgeStretch(pull);
      el.style.transition = animate ? `translate ${MOTION.edgeReturnMs}ms var(--ease-spring)` : 'none';
      el.style.translate = Math.abs(d) < 0.25 ? '' : axis === 'x' ? `${d.toFixed(2)}px 0` : `0 ${d.toFixed(2)}px`;
    };
    const release = () => {
      last = null;
      if (!pull) return;
      pull = 0;
      show(true);
    };
    /** A push of `dd` px (positive: towards the end of the content, as a finger dragging it back) */
    const push = (dd: number) => {
      const { atStart, atEnd } = metrics();
      if (pull === 0 && !((dd > 0 && atStart) || (dd < 0 && atEnd))) return;
      // Going back towards rest never crosses it
      pull = pull !== 0 && Math.sign(pull + dd) !== Math.sign(pull) ? 0 : pull + dd;
      show(false);
    };
    const coord = (t: Touch) => (axis === 'x' ? t.clientX : t.clientY);
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      last = e.touches.length === 1 && t ? coord(t) : null;
    };
    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (last === null || !t) return;
      const c = coord(t);
      const dd = (c - last) * (metrics().rtl ? -1 : 1);
      last = c;
      push(dd);
    };
    const onWheel = (e: WheelEvent) => {
      const raw = axis === 'x' ? (e.shiftKey ? e.deltaY : e.deltaX) : e.deltaY;
      if (!raw) return;
      // The wheel scrolls the content: pushing it «down» shows the end, so the bar gives the other way
      push(-raw * (e.deltaMode === 1 ? 16 : 1) * (metrics().rtl ? -1 : 1));
      clearTimeout(wheelTimer);
      wheelTimer = window.setTimeout(release, MOTION.edgeWheelIdleMs);
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: true });
    el.addEventListener('touchend', release, { passive: true });
    el.addEventListener('touchcancel', release, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: true });
    return () => {
      clearTimeout(wheelTimer);
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', release);
      el.removeEventListener('touchcancel', release);
      el.removeEventListener('wheel', onWheel);
      el.style.translate = '';
      el.style.transition = '';
    };
  }, [elastic, axis]);

  const page = (dir: -1 | 1) => {
    const el = inner.current;
    if (!el) return;
    const rtl = axis === 'x' && getComputedStyle(el).direction === 'rtl';
    const by = (axis === 'x' ? el.clientWidth : el.clientHeight) * PAGE * dir * (rtl ? -1 : 1);
    el.scrollBy(axis === 'x' ? { left: by, behavior: 'smooth' } : { top: by, behavior: 'smooth' });
  };

  const arrow = (side: 'start' | 'end') => (
    <button
      type="button"
      className={`scroll-arrow scroll-arrow-${axis} scroll-arrow-${side}`}
      // Only for pointers: the items themselves stay reachable with the keyboard
      tabIndex={-1}
      aria-hidden="true"
      title={side === 'start' ? m.common.scrollBack : m.common.scrollMore}
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') bump(side);
      }}
      onClick={() => {
        bump(side);
        page(side === 'start' ? -1 : 1);
      }}
    >
      {/* One chevron (pointing right), turned towards the hidden part */}
      <LottieIcon name="chevron" icon="chevronRight" segment={NUDGE} play={nudge[side]} playOnReady={autoNudge === side} rotate={axis === 'x' ? (side === 'start' ? 180 : 0) : side === 'start' ? 270 : 90} />
    </button>
  );

  return (
    <div className={`scroll-row scroll-row-${axis} ${elastic ? 'scroll-row-elastic' : ''} ${edges.start ? 'has-before' : ''} ${edges.end ? 'has-after' : ''} ${outerClassName}`}>
      {edges.start && arrow('start')}
      <Tag ref={inner as React.RefObject<never>} className={`scroll-row-inner ${className}`} {...rest}>
        {children}
      </Tag>
      {edges.end && arrow('end')}
    </div>
  );
});
