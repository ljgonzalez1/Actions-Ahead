import type { Issue } from '@plan/core';

/** Field of the form an issue is about (to show it next to that field) */
export function issueField(i: Issue): string | null {
  switch (i.code) {
    case 'date-after-deadline':
    case 'deadline-unreachable':
      return 'deadline';
    case 'date-before-not-before':
    case 'date-before-requirement':
    case 'range-reversed':
    case 'range-incomplete':
      return 'date';
    case 'window-impossible':
      return 'not_before';
    case 'due-after-deadline':
      return 'due';
    case 'expected-reversed':
      return 'expected';
    case 'cycle':
    case 'requires-self':
    case 'requires-note':
      return 'requires';
    case 'block-cycle':
      return 'blocked_if';
    case 'edit-key-taken':
    case 'id-fixed':
    case 'id-reserved':
      return 'id';
    case 'decision-no-options':
    case 'option-duplicate':
    case 'option-empty':
      return 'options';
    case 'input-range-reversed':
      return 'input';
    default: {
      const f = i.params['field'];
      if (typeof f === 'string') return f;
      const last = [...(i.path ?? [])].reverse().find((p) => typeof p === 'string');
      return typeof last === 'string' ? last : null;
    }
  }
}
