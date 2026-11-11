import { COLOR_ALIASES, GOAL_COLOR, isGoalHue, LINE_CHROMA_GRAY, NAMED_COLORS, type ColorName } from '@plan/config';
import { hash32 } from '../uid.ts';

/** Line colors: hue (0–360), "#rrggbb" or a name → OKLCH hue + chroma */

/** Chroma accepted from a hex color (very pale or very saturated colors are clamped) */
const HEX_CHROMA_MIN = LINE_CHROMA_GRAY;
const HEX_CHROMA_MAX = 0.25;
const FULL_TURN = 360;
const HALF_TURN = 180;

export function hexToOklch(hex: string): { l: number; c: number; h: number } | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m || !m[1]) return null;
  const full = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  // sRGB → linear → OKLab (Björn Ottosson's matrices)
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = Number.parseInt(full.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const mm = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * mm - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * mm + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * mm - 0.808675766 * s;
  const h = (Math.atan2(B, A) * HALF_TURN) / Math.PI;
  return { l: L, c: Math.sqrt(A * A + B * B), h: (h + FULL_TURN) % FULL_TURN };
}

export function colorName(v: string): ColorName | null {
  const s = v.trim().toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
  const word = s.split(/[\s_-]+/)[0] ?? '';
  for (const k of [s, word]) {
    if (k in NAMED_COLORS) return k as ColorName;
    const alias = COLOR_ALIASES[k];
    if (alias) return alias;
  }
  return null;
}

export function colorFrom(v: unknown): { hue: number; chroma?: number } | null {
  if (typeof v === 'number' && v >= 0 && v <= FULL_TURN) return { hue: v };
  if (typeof v !== 'string') return null;
  const name = colorName(v);
  if (name) return { ...NAMED_COLORS[name] };
  const s = v.trim();
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    return n >= 0 && n <= FULL_TURN ? { hue: n } : null;
  }
  const o = hexToOklch(s);
  if (!o) return null;
  return { hue: Math.round(o.h), chroma: Math.min(HEX_CHROMA_MAX, Math.max(HEX_CHROMA_MIN, o.c)) };
}

/** Automatic hues are spread over this many steps so two lines are rarely almost equal */
const AUTO_HUE_STEPS = 24;

/**
 * Automatic hue of a line from its uid (stable: does not change when the line is renamed). The
 * steps that fall in the colour of goals take the opposite hue instead (APP_COLOR_OBJETIVO).
 */
export function autoHue(seed: string): number {
  const hue = (hash32(seed) % AUTO_HUE_STEPS) * (FULL_TURN / AUTO_HUE_STEPS);
  return isGoalHue(hue) ? (hue + HALF_TURN) % FULL_TURN : hue;
}

export { GOAL_COLOR };
