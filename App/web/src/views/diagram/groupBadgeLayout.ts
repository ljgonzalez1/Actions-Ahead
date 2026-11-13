import type { GroupFrame } from '@plan/core';

export interface GroupBadgePlacement {
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  caption: string;
}

/**
 * SVG group captions are positioned in the same world coordinates as the group frames.
 * The old 44px hit rectangles overlapped in nested hierarchies, obscuring other group
 * controls. Keep compact hit targets separate, and reserve horizontal strips as labels
 * are positioned from top to bottom so captions cannot overlap one another.
 *
 * The bucket index makes this O(n * labelWidth/bucketWidth), rather than O(n²) for
 * large hierarchies. No layout graph geometry or dependencies are modified.
 */
export function placeGroupBadges(frames: readonly GroupFrame[], labels: readonly string[], rem: number): GroupBadgePlacement[] {
  const scale = Number.isFinite(rem) && rem > 0 ? rem / 16 : 1;
  const height = 20 * scale;
  const gap = 6 * scale;
  const xPad = 6 * scale;
  const cell = 32 * scale;
  const fontSize = 12 * scale;
  const placements: GroupBadgePlacement[] = new Array(frames.length);
  const bottoms = new Map<number, number>();
  const order = frames.map((_, i) => i).sort((a, b) => frames[a]!.y - frames[b]!.y || frames[a]!.x - frames[b]!.x || a - b);

  for (const index of order) {
    const frame = frames[index]!;
    const original = labels[index] ?? frame.name;
    const available = Math.max(32 * scale, Math.min(320 * scale, frame.width - 2 * xPad));
    // The approximation errs wide so the rendered SVG text is always inside the pill.
    const maxChars = Math.max(1, Math.floor((available - 14 * scale) / (8 * scale)));
    const chars = [...original];
    const caption = chars.length > maxChars ? `${chars.slice(0, Math.max(0, maxChars - 1)).join('')}…` : original;
    const width = Math.min(available, Math.max(32 * scale, (caption.length * 8 + 14) * scale));
    const x = frame.x + xPad;
    const firstCell = Math.floor(x / cell);
    const lastCell = Math.floor((x + width - Number.EPSILON) / cell);
    let y = frame.y + 2 * scale;
    for (let bucket = firstCell; bucket <= lastCell; bucket++) {
      const bottom = bottoms.get(bucket);
      if (bottom !== undefined) y = Math.max(y, bottom + gap);
    }
    for (let bucket = firstCell; bucket <= lastCell; bucket++) bottoms.set(bucket, y + height);
    placements[index] = { x, y, width, height, fontSize, caption };
  }
  return placements;
}
