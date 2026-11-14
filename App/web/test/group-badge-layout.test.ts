import { describe, expect, it } from 'vitest';
import type { GroupFrame } from '@plan/core';
import { placeGroupBadges } from '../src/views/diagram/groupBadgeLayout.ts';

const group = (uid: string, x: number, y: number, width = 220): GroupFrame => ({
  uid, name: uid, parent: null, line: 'example', depth: 0, x, y, width, height: 130,
});

const collides = (a: { x: number; y: number; width: number; height: number }, b: typeof a): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

describe('diagram group badges', () => {
  it('keeps densely nested group controls separate', () => {
    const frames = Array.from({ length: 75 }, (_, i) => group(`group-${i}`, 10 + (i % 2) * 5, 10 + i * 12));
    const badges = placeGroupBadges(frames, frames.map((f) => `▾ ${f.name} · 0/1`), 16);
    for (let i = 0; i < badges.length; i++) for (let j = i + 1; j < badges.length; j++) {
      expect(collides(badges[i]!, badges[j]!)).toBe(false);
    }
  });

  it('truncates labels within the group width without losing Unicode code points', () => {
    const [badge] = placeGroupBadges([group('x', 0, 0, 88)], ['▾ Cámara 🐟 de Nácar · 0/85'], 16);
    expect(badge!.width).toBeLessThanOrEqual(88);
    expect(badge!.caption.endsWith('…')).toBe(true);
    expect(badge!.caption.includes('\ufffd')).toBe(false);
  });

  it('keeps independent lanes at their original vertical anchors', () => {
    const [a, b] = placeGroupBadges([group('a', 0, 50), group('b', 700, 50)], ['▾ a', '▾ b'], 16);
    expect(a!.y).toBe(b!.y);
  });
});
