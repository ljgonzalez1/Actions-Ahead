import type { PlanLane } from '@plan/core';

/**
 * Line colors in OKLCH. The lightness depends on the theme (--line-l and --line-c-mul in the
 * CSS) to keep the contrast in light and dark. Hue and chroma come from the plan.
 */

const safeId = (id: string): string => id.replace(/[^\w-]/g, '_');
const HUE_DECIMALS = 1;
const CHROMA_DECIMALS = 3;

export function laneVar(laneId: string): string {
  return `var(--line-${safeId(laneId)})`;
}

/** Style sheet with one variable per line */
export function laneStyleSheet(lanes: readonly PlanLane[]): string {
  return lanes
    .map((l) => `:root{--line-${safeId(l.id)}:oklch(var(--line-l) calc(${l.chroma.toFixed(CHROMA_DECIMALS)} * var(--line-c-mul)) ${l.hue.toFixed(HUE_DECIMALS)});}`)
    .join('\n');
}

/** Typed inline CSS variables */
export function cssVars(vars: Record<string, string | number>): React.CSSProperties {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(vars)) out[`--${k}`] = String(v);
  return out as React.CSSProperties;
}

/** A hue as an OKLCH color for swatches (fixed lightness, readable in both themes) */
export const swatch = (hue: number, chroma: number): string => `oklch(0.66 ${chroma} ${hue})`;
