import { GOAL_COLOR, isGoalHue, NAMED_COLORS, HUE_CHOICES } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { autoHue, loadPlanText } from '../src/file/index.ts';
import { planWith } from './helpers.ts';

/** APP_COLOR_OBJETIVO: the green of goals is used by goals only */

describe('the colour of goals', () => {
  it('no automatic, named or offered colour of a line falls in it', () => {
    for (let i = 0; i < 2000; i++) expect(isGoalHue(autoHue(`line-${i}`))).toBe(false);
    for (const [name, c] of Object.entries(NAMED_COLORS)) expect(isGoalHue(c.hue, 'chroma' in c ? c.chroma : undefined), name).toBe(false);
    for (const c of HUE_CHOICES) expect(isGoalHue(c.hue), c.color).toBe(false);
  });

  it('a line written with it gets a nearby colour and a warning; gray lines are never moved', () => {
    const yaml = planWith(`  - { id: A, name: Uno, color: "${GOAL_COLOR.hex}", steps: [{ id: A1, title: Paso }] }
  - { id: B, name: Dos, color: 160, steps: [{ id: B1, title: Paso }] }
  - { id: C, name: Tres, color: gray, steps: [{ id: C1, title: Paso }] }
`);
    const r = loadPlanText(yaml, { now: new Date(2026, 10, 7) });
    expect(r.ok).toBe(true);
    const lanes = Object.fromEntries((r.plan?.lanes ?? []).map((l) => [l.id, l.hue]));
    expect(isGoalHue(lanes['A'] ?? 0)).toBe(false);
    expect(isGoalHue(lanes['B'] ?? 0)).toBe(false);
    expect(r.issues.filter((i) => i.code === 'color-reserved').map((i) => i.params['line'])).toEqual(['A', 'B']);
    expect(lanes['C']).toBe(NAMED_COLORS.gray.hue);
  });
});
