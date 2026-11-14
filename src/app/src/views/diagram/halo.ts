import { STATION_DRAW as S } from '@plan/config';
import type { LayoutNode, NodeEval, PlanNode } from '@plan/core';

/**
 * Which steps carry a halo (a pulse around them), shared by the SVG drawing of a station and by
 * the canvas that draws the halos when it can (fx.ts): both must agree on every step.
 */

export type HaloKind = 'plain' | 'next' | 'upcoming' | 'roadblock';

/** The stronger pulses: a failure that blocks the way, and a date that is today or tomorrow */
export function pulseOf(ne: NodeEval): 'roadblock' | 'upcoming' | null {
  if (ne.roadblock && ne.status === 'failed') return 'roadblock';
  if (ne.timing.upcoming && !ne.done && (ne.status === 'available' || ne.status === 'locked')) return 'upcoming';
  return null;
}

/** A station of a collapsed (narrow) line is drawn as a dot */
export const isDot = (geo: LayoutNode, R: number): boolean => geo.collapse > S.dotCollapse || geo.w < S.dotMinW * R;

/**
 * The halo of a station, if it has one: dots only pulse for the stronger reasons, junctions and the
 * start never; other steps when they can be done (not automatic ones) or for a stronger reason.
 */
export function haloOf(geo: LayoutNode, node: PlanNode, ne: NodeEval, suggested: boolean, R: number): HaloKind | null {
  const pulse = pulseOf(ne);
  if (isDot(geo, R)) return pulse;
  if (geo.shape === 'junction' || geo.shape === 'start') return null;
  if (pulse) return pulse;
  if (ne.status === 'available' && !node.auto) return suggested ? 'next' : 'plain';
  return null;
}
