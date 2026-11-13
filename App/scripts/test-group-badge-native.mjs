import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { placeGroupBadges } from '../web/src/views/diagram/groupBadgeLayout.ts';

const frame = (id, x, y, width = 240) => ({ uid: id, parent: null, line: 'line', name: `Grupo ${id}`, depth: 0, x, y, width, height: 120 });
const intersects = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test('nested and adjacent group controls never overlap, even if frames share the same location', () => {
  const frames = Array.from({ length: 200 }, (_, i) => frame(String(i), 20 + (i % 3) * 8, 30 + Math.floor(i / 4) * 4));
  const badges = placeGroupBadges(frames, frames.map(f => `▾ ${f.name} · 0/10`), 16);
  assert.equal(badges.length, frames.length);
  for (let i = 0; i < badges.length; i++) {
    assert.ok(badges[i].width > 0 && badges[i].height > 0);
    for (let j = i + 1; j < badges.length; j++) {
      assert.equal(intersects(badges[i], badges[j]), false, `badges ${i} and ${j} overlap`);
    }
  }
});

test('separated lanes do not unnecessarily push each other down', () => {
  const f = [frame('a', 0, 20), frame('b', 800, 20)];
  const positions = placeGroupBadges(f, ['▾ a', '▾ b'], 16);
  assert.equal(positions[0].y, positions[1].y);
});

test('badges follow text scale and truncate long Unicode names without erasing the accessible full label', () => {
  const f = [frame('a', 20, 30, 90)];
  const name = '▾ Corazón 🐟 de la montaña extremadamente largo';
  const [normal] = placeGroupBadges(f, [name], 16);
  const [large] = placeGroupBadges(f, [name], 24);
  assert.ok(normal.caption.endsWith('…'));
  assert.ok(normal.caption.length < name.length);
  assert.ok(normal.width <= 90);
  assert.equal(large.fontSize, 18);
  assert.equal(large.height, 30);
});

test('group SVG styles use real light/dark tokens rather than a pale fallback', () => {
  const css = readFileSync(new URL('../web/src/styles/index.css', import.meta.url), 'utf8');
  const view = readFileSync(new URL('../web/src/views/diagram/GroupFrames.tsx', import.meta.url), 'utf8');
  const diagram = readFileSync(new URL('../web/src/views/diagram/Diagram.tsx', import.meta.url), 'utf8');
  assert.match(css, /\.diagram-group-pill\s*\{[^}]*fill:\s*var\(--md-surface-high\)/);
  assert.match(css, /\.diagram-group-caption\s*\{[^}]*fill:\s*var\(--md-on-surface\)/);
  assert.doesNotMatch(css, /--md-surface-container-high/);
  assert.match(view, /placeGroupBadges\(/);
  assert.match(view, /badge\.height\s*\+\s*4/);
  assert.match(diagram, /<GroupControls[^>]*rem=\{layout\.rem\}/);
});
