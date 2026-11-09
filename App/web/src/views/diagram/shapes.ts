import { STATION_DRAW as S } from '@plan/config';
import type { LayoutNode } from '@plan/core';

const r1 = (v: number): number => Math.round(v * S.round) / S.round;

/** Outline of a station of the given shape and size (also used, frame by frame, by the animations) */
export function bodyPath(shape: LayoutNode['shape'], w: number, h: number, R: number): string {
  switch (shape) {
    case 'decision': {
      const c = Math.min(S.decisionCorner * R, h / 3, w / 3);
      return `M${r1(c)},0 H${r1(w - c)} L${r1(w)},${r1(c)} V${r1(h - c)} L${r1(w - c)},${r1(h)} H${r1(c)} L0,${r1(h - c)} V${r1(c)} Z`;
    }
    case 'doc': {
      const f = Math.min(S.docFold * R, w / 3, h / 3);
      const q = Math.min(S.docCorner * R, w / 3, h / 3);
      return `M${r1(q)},0 H${r1(w - f)} L${r1(w)},${r1(f)} V${r1(h - q)} Q${r1(w)},${r1(h)} ${r1(w - q)},${r1(h)} H${r1(q)} Q0,${r1(h)} 0,${r1(h - q)} V${r1(q)} Q0,0 ${r1(q)},0 Z`;
    }
    default: {
      const wanted = shape === 'junction' || shape === 'start' ? h / 2 : shape === 'pill' || shape === 'cloud' ? S.pillRadius * R : shape === 'note' ? S.noteRadius * R : S.cardRadius * R;
      const rad = Math.max(0, Math.min(h / 2, w / 2, wanted));
      const a = r1(rad);
      return `M${a},0 H${r1(w - rad)} A${a},${a} 0 0 1 ${r1(w)},${a} V${r1(h - rad)} A${a},${a} 0 0 1 ${r1(w - rad)},${r1(h)} H${a} A${a},${a} 0 0 1 0,${r1(h - rad)} V${a} A${a},${a} 0 0 1 ${a},0 Z`;
    }
  }
}
