import { describe, expect, it, vi } from 'vitest';
import { atom } from '@plan/core';
import { conditionText, kindIcon, statusIcon, titleOf } from '../src/lib/describe.ts';

vi.mock('../src/i18n/index.ts', () => ({ t: () => ({}) }));

describe('diagram symbols and requirement titles', () => {
  it('distinguishes task kinds without conflating decisions and milestones', () => {
    expect(kindIcon('wait')).toBe('hourglass');
    expect(kindIcon('decision')).toBe('callSplit');
    expect(kindIcon('cloud')).toBe('cloud');
    expect(kindIcon('doc')).toBe('description');
    expect(kindIcon('milestone')).toBe('flag');
    expect(kindIcon('note')).toBe('note');
    expect(kindIcon('task')).toBe('radio');
  });

  it('uses progress and blocking state before a task-kind symbol', () => {
    expect(statusIcon('task', { status: 'done' } as never)).toBe('checkCircle');
    expect(statusIcon('task', { status: 'failed' } as never)).toBe('dangerous');
    expect(statusIcon('task', { status: 'blocked' } as never)).toBe('error');
    expect(statusIcon('task', { status: 'excluded' } as never)).toBe('block');
    expect(statusIcon('task', { status: 'locked' } as never)).toBe('lock');
    expect(statusIcon('decision', { status: 'available' } as never)).toBe('callSplit');
  });

  it('uses human titles only for known dependency IDs, preserving unknown ones', () => {
    const plan = { nodes: { STEP_A: { title: 'A real title' } } } as never;
    expect(titleOf(plan, 'STEP_A')).toBe('A real title');
    expect(titleOf(plan, 'MISSING')).toBe('MISSING');
    const condition = conditionText(plan, { blockIf: atom('STEP_A') } as never);
    expect(condition).toContain('A real title');
  });
});
