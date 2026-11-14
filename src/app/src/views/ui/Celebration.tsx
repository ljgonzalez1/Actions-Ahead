import { CONFETTI } from '@plan/config';
import { useEffect, useRef } from 'react';
import { useEvaluation, usePlan } from '../../app/plan.ts';
import { endCelebration } from '../../app/progress.ts';
import { useStore } from '../../app/store.ts';
import { useI18n } from '../../i18n/index.ts';
import { reducedMotion } from '../../lib/platform.ts';
import { Icon } from './Icon.tsx';

/**
 * Streamers and confetti when a line is completed. Drawn on a canvas over everything (it never
 * takes taps). With «reduce motion» only the banner shows.
 */

interface Paper {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vrot: number;
  w: number;
  h: number;
  color: string;
  phase: number;
}

interface Streamer {
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
  phase: number;
  trail: Array<{ x: number; y: number }>;
}

const FRAME_MS = 1000 / 60;
const FADE_SHARE = 0.25;
const TRAIL_POINTS = 18;
const STREAMER_WIDTH = 3.2;
const SWAY = 0.35;
const FLUTTER = 0.12;
const SPIN = 0.2;
/** Cannons at the bottom corners shoot up and inwards (radians from the vertical) */
const CANNON_SPREAD = 0.55;
const CANNON_LEAN = 0.32;
/** Share of the papers that fall from the top instead */
const RAIN_SHARE = 0.3;
const TOP_SPEED = 2;

const rand = (a: number, b: number): number => a + Math.random() * (b - a);
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(Math.random() * xs.length)] as T;

function shoot(fromLeft: boolean, w: number, h: number): { x: number; y: number; vx: number; vy: number } {
  const angle = (fromLeft ? 1 : -1) * (CANNON_LEAN + rand(-CANNON_SPREAD / 2, CANNON_SPREAD / 2));
  const speed = rand(CONFETTI.speedMin, CONFETTI.speedMax) * Math.max(1, h / 900);
  return { x: fromLeft ? 0 : w, y: h, vx: Math.sin(angle) * speed, vy: -Math.cos(angle) * speed * 1.35 };
}

export function Celebration() {
  const { m } = useI18n();
  const c = useStore((s) => s.celebrate);
  const plan = usePlan();
  const ev = useEvaluation();
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!c) return;
    if (reducedMotion()) {
      const t = window.setTimeout(endCelebration, CONFETTI.durationMs);
      return () => clearTimeout(t);
    }
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = window.innerWidth;
    const H = window.innerHeight;
    el.width = W * dpr;
    el.height = H * dpr;
    ctx.scale(dpr, dpr);

    const lineColors = c.lines
      .map((id) => plan?.lanes.find((l) => l.id === id))
      .filter((l) => !!l)
      .map((l) => `oklch(0.7 ${Math.max(0.12, l.chroma)} ${l.hue})`);
    const colors = [...lineColors, ...lineColors, ...CONFETTI.palette];
    const papers: Paper[] = [];
    for (let i = 0; i < CONFETTI.pieces; i++) {
      const rain = i < CONFETTI.pieces * RAIN_SHARE;
      const s = rain ? { x: rand(0, W), y: rand(-H * 0.3, 0), vx: rand(-1, 1), vy: rand(0, TOP_SPEED) } : shoot(i % 2 === 0, W, H);
      papers.push({ ...s, rot: rand(0, Math.PI), vrot: rand(-SPIN, SPIN), w: rand(CONFETTI.pieceMin, CONFETTI.pieceMax), h: rand(CONFETTI.pieceMin, CONFETTI.pieceMax) * 0.6, color: pick(colors), phase: rand(0, Math.PI * 2) });
    }
    const streamers: Streamer[] = [];
    for (let i = 0; i < CONFETTI.streamers; i++) {
      const s = shoot(i % 2 === 0, W, H);
      streamers.push({ ...s, color: pick(colors), phase: rand(0, Math.PI * 2), trail: [] });
    }

    const start = performance.now();
    let last = start;
    let raf = 0;
    const frame = (now: number) => {
      const dt = Math.min(3, (now - last) / FRAME_MS);
      last = now;
      const t = now - start;
      const life = t / CONFETTI.durationMs;
      ctx.clearRect(0, 0, W, H);
      ctx.globalAlpha = life > 1 - FADE_SHARE ? Math.max(0, (1 - life) / FADE_SHARE) : 1;
      for (const p of papers) {
        p.vy += CONFETTI.gravity * dt * 0.5;
        p.vx *= CONFETTI.drag ** dt;
        p.vy *= CONFETTI.drag ** dt;
        p.phase += FLUTTER * dt;
        p.x += (p.vx + Math.sin(p.phase) * SWAY) * dt;
        p.y += p.vy * dt;
        p.rot += p.vrot * dt;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.scale(1, Math.cos(p.phase));
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }
      ctx.lineWidth = STREAMER_WIDTH;
      ctx.lineCap = 'round';
      for (const s of streamers) {
        s.vy += CONFETTI.gravity * dt * 0.42;
        s.vx *= CONFETTI.drag ** dt;
        s.vy *= CONFETTI.drag ** dt;
        s.phase += FLUTTER * 1.6 * dt;
        s.x += (s.vx + Math.sin(s.phase) * SWAY * 4) * dt;
        s.y += s.vy * dt;
        s.trail.push({ x: s.x, y: s.y });
        if (s.trail.length > TRAIL_POINTS) s.trail.shift();
        const pts = s.trail;
        const first = pts[0];
        if (!first || pts.length < 3) continue;
        ctx.strokeStyle = s.color;
        ctx.beginPath();
        ctx.moveTo(first.x, first.y);
        for (let i = 1; i < pts.length - 1; i++) {
          const a = pts[i] as { x: number; y: number };
          const b = pts[i + 1] as { x: number; y: number };
          ctx.quadraticCurveTo(a.x, a.y, (a.x + b.x) / 2, (a.y + b.y) / 2);
        }
        ctx.stroke();
      }
      if (life < 1) raf = requestAnimationFrame(frame);
      else endCelebration();
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c?.id]);

  if (!c) return null;
  const names = c.lines.map((id) => plan?.lanes.find((l) => l.id === id)?.name ?? id);
  const text = ev?.planCompleted ? m.celebrate.planCompleted : names.map((name) => m.celebrate.lineCompleted({ name })).join(' · ');
  return (
    <div className="celebrate-layer" aria-hidden="true">
      <canvas ref={canvas} className="celebrate-canvas" />
      <div className="celebrate-banner pop-in">
        <Icon name="celebration" />
        <span>{text}</span>
      </div>
    </div>
  );
}
