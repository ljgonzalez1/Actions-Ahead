import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/i18n/index.ts', () => ({
  t: () => ({
    issues: { 'missing-step': ({ step }: { step: string }) => `Unknown step ${step}` },
    upload: { at: ({ line, col }: { line: number; col: number }) => `${line}:${col}` },
  }),
}));
vi.mock('../src/app/store.ts', () => ({ getState: () => ({ data: null }) }));
vi.mock('../src/app/plan.ts', () => ({ planOf: () => ({ nodes: { TASK_A: { title: 'Visible task title' } } }) }));

import { isBlocking, issueText, issueWhere, issuesAsText } from '../src/lib/issues.ts';

describe('human-readable, localized validation problems', () => {
  it('shows the visible step title, or a fallback for unavailable keys', () => {
    expect(issueText({ code: 'missing-step', params: { step: 'TASK_A' } } as never)).toBe('Unknown step Visible task title');
    expect(issueText({ code: 'missing-step', params: { step: 'UNKNOWN' } } as never)).toBe('Unknown step UNKNOWN');
    expect(issueText({ code: 'new-issue', params: {} } as never)).toBe('new-issue');
  });

  it('keeps source coordinates and separates blocking findings from warnings', () => {
    expect(issueWhere({ line: 17, col: 6 } as never)).toBe('17:6');
    expect(issueWhere({ line: 2 } as never)).toBe('2:1');
    expect(issueWhere({} as never)).toBe('');
    expect(isBlocking({ severity: 'fatal' } as never)).toBe(true);
    expect(isBlocking({ severity: 'error' } as never)).toBe(true);
    expect(isBlocking({ severity: 'warning' } as never)).toBe(false);
  });

  it('formats a bounded list with coordinates and stable machine-readable codes', () => {
    const text = issuesAsText([{ code: 'missing-step', params: { step: 'TASK_A' }, severity: 'error', line: 4, col: 2 }] as never);
    expect(text).toContain('Visible task title');
    expect(text).toContain('4:2');
    expect(text).toContain('missing-step');
  });
});
