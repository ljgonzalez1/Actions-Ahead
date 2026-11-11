import { TEXT_MEASURE, TEXT_ROLES, type TextRole } from '@plan/config';

/** Text measuring with the real font (canvas): the diagram computes sizes before drawing */

export const FONT_STACK = `'Roboto Flex Variable', Roboto, 'Segoe UI', 'Noto Sans Devanagari', system-ui, -apple-system, sans-serif`;

let canvas: HTMLCanvasElement | null = null;
const ctx = (): CanvasRenderingContext2D | null => {
  canvas ??= document.createElement('canvas');
  return canvas.getContext('2d');
};

export function createMeasurer(rem: number): (text: string, role: TextRole) => number {
  const cache = new Map<string, number>();
  return (text, role) => {
    const key = `${role}|${text}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const r = TEXT_ROLES[role];
    const c = ctx();
    let w: number;
    if (c) {
      c.font = `${r.style} ${r.weight} ${r.size * rem}px ${FONT_STACK}`;
      w = c.measureText(text).width;
    } else w = text.length * r.size * rem * TEXT_MEASURE.fallbackCharEm;
    w *= TEXT_MEASURE.safety;
    cache.set(key, w);
    return w;
  };
}

const uiCache = new Map<string, number>();

/** Width of a short interface text (chips and labels of the diagram) */
export function measureUi(text: string, sizeRem: number, weight: number, rem: number): number {
  const key = `${sizeRem}|${weight}|${rem}|${text}`;
  const hit = uiCache.get(key);
  if (hit !== undefined) return hit;
  const c = ctx();
  let w = text.length * sizeRem * rem * TEXT_MEASURE.fallbackCharEm;
  if (c) {
    c.font = `${weight} ${sizeRem * rem}px ${FONT_STACK}`;
    w = c.measureText(text).width * TEXT_MEASURE.safety;
  }
  if (uiCache.size > TEXT_MEASURE.cacheMax) uiCache.clear();
  uiCache.set(key, w);
  return w;
}

/** Cuts a text with «…» so it fits `maxW` */
export function fitText(text: string, maxW: number, sizeRem: number, weight: number, rem: number): string {
  if (measureUi(text, sizeRem, weight, rem) <= maxW) return text;
  let t = text;
  while (t.length > 2 && measureUi(`${t}…`, sizeRem, weight, rem) > maxW) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}
