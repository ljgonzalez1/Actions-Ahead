import { DIAGRAM_KEYS, DIAGRAM_PERF, LABEL_ZOOM, UI_TIMING, ZOOM } from '@plan/config';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { reducedMotion } from '../../lib/platform.ts';

/**
 * Pan and zoom of the diagram.
 *  · drag: move   · pinch / Ctrl + wheel: zoom   · wheel / trackpad: scroll
 *  · keyboard (in the diagram): Shift + arrows or WASD move, + and − zoom, 0 shows everything
 *
 * APP_DIAGRAMA_RENDIMIENTO. The drawing is in SVG layers; each one sits in a «stage» a little larger
 * than the screen (DIAGRAM_PERF.stagePad on every side). While the view changes, the stages are
 * moved and scaled with a CSS transform, which the compositor applies to what is already drawn
 * (on the GPU when there is one): the SVG is not styled, laid out or painted again on each frame,
 * however large the plan. The layers are drawn again at the current view («commit») when it stops
 * changing, when the stages would leave part of the screen empty, or when the zoom changed so much
 * that the drawing would look blurred. Without a compositor the browser paints the same transform
 * itself: slower, but the same picture.
 * Nothing here renders React: transforms are written straight to the DOM.
 */

export interface View {
  x: number;
  y: number;
  k: number;
}

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface PanZoomApi {
  /** The view on screen now */
  get(): View;
  /** The view the SVG layers are drawn at (the stages show them moved to the current one) */
  committed(): View;
  set(v: View, animate?: boolean): void;
  zoomBy(factor: number, cx?: number, cy?: number): void;
  centerOn(px: number, py: number, k?: number, animate?: boolean): void;
  fit(animate?: boolean): void;
  ensureVisible(px: number, py: number, w: number, h: number): void;
  /** Moves the view (keyboard) */
  panBy(dx: number, dy: number): void;
  /** Every frame the view changes */
  subscribe(fn: (v: View) => void): () => void;
  /** Every time the layers are drawn at a new view (called in that frame: a canvas can draw there too) */
  subscribeCommit(fn: (v: View) => void): () => void;
  /** Room of the stages beyond the screen (px) */
  pad(): StagePad;
}

/**
 * The elements moved: the one that receives the gestures (the screen) and the stages, with the
 * camera group of their SVG (a stage without one, the canvas of effects, draws itself on commit)
 */
export interface PanZoomLayers {
  root: React.RefObject<HTMLElement | null>;
  stages: ReadonlyArray<{ stage: React.RefObject<HTMLElement | null>; camera?: React.RefObject<SVGGElement | null> }>;
}

interface Options {
  width: number;
  height: number;
  insets: () => Insets;
  onTap: (target: Element | null, ev: PointerEvent) => void;
  minK?: number;
  maxK?: number;
}

/** Ease-out curve of the camera moves */
const EASE_POWER = 3;

/** Room of the stages beyond the screen (px) */
export interface StagePad {
  x: number;
  y: number;
}

/** The transform that shows layers drawn at view `c` as if drawn at view `v` (origin: the screen's corner) */
export function stageTransform(v: View, c: View): { s: number; dx: number; dy: number } {
  const s = v.k / c.k;
  return { s, dx: v.x - s * c.x, dy: v.y - s * c.y };
}

/**
 * Whether layers drawn at `c` (stages with `pad` px of room around a w × h screen) still cover the
 * whole screen at view `v` and are not scaled beyond `maxScale` (they would look blurred)
 */
export function stageCovers(v: View, c: View, w: number, h: number, pad: StagePad, maxScale: number): boolean {
  const { s, dx, dy } = stageTransform(v, c);
  if (!(s <= maxScale && s >= 1 / maxScale)) return false;
  return dx - s * pad.x <= 0.5 && dx + s * (w + pad.x) >= w - 0.5 && dy - s * pad.y <= 0.5 && dy + s * (h + pad.y) >= h - 0.5;
}

/** Room of the stages for a screen of w × h */
export const stagePadOf = (w: number, h: number): StagePad => ({ x: Math.round(w * DIAGRAM_PERF.stagePad), y: Math.round(h * DIAGRAM_PERF.stagePad) });

export function usePanZoom(layers: PanZoomLayers, opts: Options): PanZoomApi {
  const view = useRef<View>({ x: 0, y: 0, k: 1 });
  const drawn = useRef<View>({ x: 0, y: 0, k: 1 });
  const pad = useRef<StagePad>({ x: 0, y: 0 });
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const layersRef = useRef(layers);
  layersRef.current = layers;
  const listeners = useRef(new Set<(v: View) => void>());
  const commitListeners = useRef(new Set<(v: View) => void>());
  const anim = useRef<number | null>(null);
  const raf = useRef<number | null>(null);
  const settle = useRef<number | null>(null);

  // Size of the screen of the diagram, kept by a ResizeObserver (reading it on every frame would
  // make the browser lay the page out again whenever something changed)
  const size = useRef<{ w: number; h: number } | null>(null);
  const viewport = useCallback(() => {
    if (size.current) return size.current;
    const r = layersRef.current.root.current?.getBoundingClientRect();
    return { w: r?.width ?? window.innerWidth, h: r?.height ?? window.innerHeight };
  }, []);

  const limits = useCallback(() => {
    const { w, h } = viewport();
    const o = optsRef.current;
    const fitK = Math.min(w / Math.max(1, o.width), h / Math.max(1, o.height));
    return { min: Math.min(o.minK ?? ZOOM.min, fitK * ZOOM.minOfFit), max: o.maxK ?? ZOOM.max };
  }, [viewport]);

  const clamp = useCallback(
    (v: View): View => {
      const { w, h } = viewport();
      const o = optsRef.current;
      const { min, max } = limits();
      const k = Math.min(max, Math.max(min, v.k));
      const cw = o.width * k;
      const ch = o.height * k;
      const margin = ZOOM.panMargin;
      // A part of the map always stays visible
      const minX = Math.min(w * margin - cw, (w - cw) / 2);
      const maxX = Math.max(w * (1 - margin), (w - cw) / 2);
      const minY = Math.min(h * margin - ch, (h - ch) / 2);
      const maxY = Math.max(h * (1 - margin), (h - ch) / 2);
      return { k, x: Math.min(maxX, Math.max(minX, v.x)), y: Math.min(maxY, Math.max(minY, v.y)) };
    },
    [viewport, limits],
  );

  /** Draws the layers at the current view: their camera groups take it, the stages go back to rest */
  const commit = useCallback(() => {
    if (settle.current !== null) clearTimeout(settle.current);
    settle.current = null;
    // AP2_TIPOGRAFIA_ZOOM: the layers are drawn at whole pixels (texts are not blurred by a fraction of a pixel)
    const v = { ...view.current, x: Math.round(view.current.x), y: Math.round(view.current.y) };
    view.current = v;
    drawn.current = { ...v };
    const p = pad.current;
    const camera = `translate(${(v.x + p.x).toFixed(2)} ${(v.y + p.y).toFixed(2)}) scale(${v.k.toFixed(4)})`;
    for (const l of layersRef.current.stages) {
      l.camera?.current?.setAttribute('transform', camera);
      if (l.stage.current) l.stage.current.style.transform = '';
    }
    const root = layersRef.current.root.current;
    root?.classList.toggle('lod-far', v.k < ZOOM.farLevel);
    root?.classList.toggle('lod-min', v.k < DIAGRAM_PERF.farTextZoom);
    // Below this, even the big titles would be specks: no text at all (a separate threshold from their sharpness)
    root?.classList.toggle('lod-none', v.k < LABEL_ZOOM.hideTextZoom);
    for (const l of commitListeners.current) l(v);
  }, []);

  const apply = useCallback(
    (final = false) => {
      raf.current = null;
      const v = view.current;
      const { w, h } = viewport();
      if (final || !stageCovers(v, drawn.current, w, h, pad.current, DIAGRAM_PERF.stageMaxScale)) commit();
      else {
        const { s, dx, dy } = stageTransform(v, drawn.current);
        const t = `translate(${dx.toFixed(2)}px, ${dy.toFixed(2)}px) scale(${s.toFixed(5)})`;
        for (const l of layersRef.current.stages) if (l.stage.current) l.stage.current.style.transform = t;
        // Once the view rests, the layers are drawn at it (sharp, with what came into view)
        if (settle.current !== null) clearTimeout(settle.current);
        settle.current = window.setTimeout(() => {
          settle.current = null;
          requestAnimationFrame(() => commit());
        }, DIAGRAM_PERF.settleMs);
      }
      for (const l of listeners.current) l(v);
    },
    [viewport, commit],
  );

  const schedule = useCallback(() => {
    if (raf.current === null) raf.current = requestAnimationFrame(() => apply());
  }, [apply]);

  // The room of the stages follows the size of the screen
  useEffect(() => {
    const root = layersRef.current.root.current;
    if (!root) return;
    const update = () => {
      const r = root.getBoundingClientRect();
      size.current = r.width > 0 && r.height > 0 ? { w: r.width, h: r.height } : null;
      const p = stagePadOf(r.width, r.height);
      pad.current = p;
      for (const l of layersRef.current.stages) {
        const st = l.stage.current;
        if (!st) continue;
        st.style.inset = `${-p.y}px ${-p.x}px`;
        st.style.transformOrigin = `${p.x}px ${p.y}px`;
      }
      commit();
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(root);
    return () => ro.disconnect();
  }, [commit]);

  useEffect(
    () => () => {
      if (settle.current !== null) clearTimeout(settle.current);
      if (raf.current !== null) cancelAnimationFrame(raf.current);
      if (anim.current !== null) cancelAnimationFrame(anim.current);
    },
    [],
  );

  const setView = useCallback(
    (v: View, animate = false) => {
      const target = clamp(v);
      if (anim.current !== null) cancelAnimationFrame(anim.current);
      anim.current = null;
      if (!animate || reducedMotion()) {
        view.current = target;
        schedule();
        return;
      }
      const from = { ...view.current };
      const start = performance.now();
      const dur = UI_TIMING.cameraMs;
      const step = (t: number) => {
        const p = Math.min(1, (t - start) / dur);
        const e = 1 - Math.pow(1 - p, EASE_POWER);
        view.current = { x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e, k: from.k + (target.k - from.k) * e };
        // The last frame of a camera move draws the layers at the new view
        apply(p >= 1);
        anim.current = p < 1 ? requestAnimationFrame(step) : null;
      };
      anim.current = requestAnimationFrame(step);
    },
    [apply, clamp, schedule],
  );

  const zoomBy = useCallback(
    (factor: number, cx?: number, cy?: number) => {
      const { w, h } = viewport();
      const ins = optsRef.current.insets();
      const px = cx ?? ins.left + (w - ins.left - ins.right) / 2;
      const py = cy ?? ins.top + (h - ins.top - ins.bottom) / 2;
      const v = view.current;
      const { min, max } = limits();
      const k = Math.min(max, Math.max(min, v.k * factor));
      const r = k / v.k;
      setView({ k, x: px - (px - v.x) * r, y: py - (py - v.y) * r });
    },
    [limits, setView, viewport],
  );

  const centerOn = useCallback(
    (px: number, py: number, k?: number, animate = true) => {
      const { w, h } = viewport();
      const ins = optsRef.current.insets();
      const kk = k ?? view.current.k;
      const cx = ins.left + (w - ins.left - ins.right) / 2;
      const cy = ins.top + (h - ins.top - ins.bottom) / 2;
      setView({ k: kk, x: cx - px * kk, y: cy - py * kk }, animate);
    },
    [setView, viewport],
  );

  const fit = useCallback(
    (animate = true) => {
      const { w, h } = viewport();
      const o = optsRef.current;
      const ins = o.insets();
      const aw = Math.max(DIAGRAM_KEYS.minFitArea, w - ins.left - ins.right);
      const ah = Math.max(DIAGRAM_KEYS.minFitArea, h - ins.top - ins.bottom);
      const k = Math.min(aw / o.width, ah / o.height);
      setView({ k, x: ins.left + (aw - o.width * k) / 2, y: ins.top + (ah - o.height * k) / 2 }, animate);
    },
    [setView, viewport],
  );

  const ensureVisible = useCallback(
    (px: number, py: number, bw: number, bh: number) => {
      const { w, h } = viewport();
      const ins = optsRef.current.insets();
      const v = view.current;
      const sx1 = v.x + (px - bw / 2) * v.k;
      const sx2 = v.x + (px + bw / 2) * v.k;
      const sy1 = v.y + (py - bh / 2) * v.k;
      const sy2 = v.y + (py + bh / 2) * v.k;
      const pad = DIAGRAM_KEYS.visiblePad;
      if (sx1 < ins.left + pad || sx2 > w - ins.right - pad || sy1 < ins.top + pad || sy2 > h - ins.bottom - pad) centerOn(px, py);
    },
    [centerOn, viewport],
  );

  /* Gestures */
  useEffect(() => {
    const root = layersRef.current.root.current;
    if (!root) return;
    const pointers = new Map<number, { x: number; y: number }>();
    let start: { x: number; y: number; vx: number; vy: number; t: number; moved: boolean; target: Element | null } | null = null;
    let pinch: { d: number; cx: number; cy: number; v: View } | null = null;

    // Where the screen of the diagram is: read again at the start of each gesture and when its size
    // changes, not on every move
    let rect: DOMRect | null = null;
    const local = (e: PointerEvent | WheelEvent) => {
      rect ??= root.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };
    const ro = new ResizeObserver(() => {
      rect = null;
    });
    ro.observe(root);

    const down = (e: PointerEvent) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (pointers.size === 0) rect = null;
      const p = local(e);
      pointers.set(e.pointerId, p);
      if (pointers.size === 1) {
        start = { x: p.x, y: p.y, vx: view.current.x, vy: view.current.y, t: performance.now(), moved: false, target: e.target as Element | null };
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        if (a && b) pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, v: { ...view.current } };
        if (start) start.moved = true;
      }
    };
    const move = (e: PointerEvent) => {
      if (!pointers.has(e.pointerId)) return;
      const p = local(e);
      pointers.set(e.pointerId, p);
      if (pinch && pointers.size >= 2) {
        const [a, b] = [...pointers.values()];
        if (!a || !b) return;
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const cx = (a.x + b.x) / 2;
        const cy = (a.y + b.y) / 2;
        const { min, max } = limits();
        const k = Math.min(max, Math.max(min, pinch.v.k * (d / Math.max(1, pinch.d))));
        const r = k / pinch.v.k;
        view.current = clamp({ k, x: cx - (pinch.cx - pinch.v.x) * r, y: cy - (pinch.cy - pinch.v.y) * r });
        schedule();
        return;
      }
      if (!start) return;
      const dx = p.x - start.x;
      const dy = p.y - start.y;
      if (!start.moved && Math.hypot(dx, dy) > DIAGRAM_KEYS.dragThresholdPx) {
        start.moved = true;
        root.setPointerCapture(e.pointerId);
        root.classList.add('is-panning');
      }
      if (start.moved) {
        view.current = clamp({ k: view.current.k, x: start.vx + dx, y: start.vy + dy });
        schedule();
      }
    };
    const up = (e: PointerEvent) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      if (pointers.size === 0) {
        root.classList.remove('is-panning');
        // The gesture ended: the layers are drawn at the new view on the next frame
        if (start?.moved) requestAnimationFrame(() => commit());
        if (start && !start.moved && e.type === 'pointerup' && performance.now() - start.t < UI_TIMING.tapMaxMs) {
          // After the click the browser sends for this tap: what the tap opens (a sheet and its
          // backdrop) must not receive that click and close at once
          const target = start.target;
          window.setTimeout(() => optsRef.current.onTap(target, e), 0);
        }
        start = null;
      } else if (pointers.size === 1) {
        const [only] = [...pointers.values()];
        if (only) start = { x: only.x, y: only.y, vx: view.current.x, vy: view.current.y, t: 0, moved: true, target: null };
      }
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = local(e);
      const unit = e.deltaMode === 1 ? ZOOM.wheelLinePx : e.deltaMode === 2 ? ZOOM.wheelPagePx : 1;
      if (e.ctrlKey || e.metaKey) {
        zoomBy(Math.exp(-e.deltaY * unit * ZOOM.wheelFactor), p.x, p.y);
      } else {
        const dx = (e.shiftKey ? e.deltaY : e.deltaX) * unit;
        const dy = (e.shiftKey ? 0 : e.deltaY) * unit;
        view.current = clamp({ ...view.current, x: view.current.x - dx, y: view.current.y - dy });
        schedule();
      }
    };
    // Safari: trackpad pinch gestures
    const gesture = (e: Event) => e.preventDefault();

    root.addEventListener('pointerdown', down);
    root.addEventListener('pointermove', move);
    root.addEventListener('pointerup', up);
    root.addEventListener('pointercancel', up);
    root.addEventListener('wheel', wheel, { passive: false });
    root.addEventListener('gesturestart', gesture);
    return () => {
      ro.disconnect();
      root.removeEventListener('pointerdown', down);
      root.removeEventListener('pointermove', move);
      root.removeEventListener('pointerup', up);
      root.removeEventListener('pointercancel', up);
      root.removeEventListener('wheel', wheel);
      root.removeEventListener('gesturestart', gesture);
    };
  }, [clamp, limits, schedule, zoomBy, commit]);

  const panBy = useCallback(
    (dx: number, dy: number) => {
      const v = view.current;
      setView({ k: v.k, x: v.x + dx, y: v.y + dy }, true);
    },
    [setView],
  );

  return useMemo<PanZoomApi>(
    () => ({
      get: () => view.current,
      committed: () => drawn.current,
      set: setView,
      zoomBy,
      centerOn,
      fit,
      ensureVisible,
      panBy,
      subscribe: (fn) => {
        listeners.current.add(fn);
        return () => {
          listeners.current.delete(fn);
        };
      },
      subscribeCommit: (fn) => {
        commitListeners.current.add(fn);
        return () => {
          commitListeners.current.delete(fn);
        };
      },
      pad: () => pad.current,
    }),
    [setView, zoomBy, centerOn, fit, ensureVisible, panBy],
  );
}
