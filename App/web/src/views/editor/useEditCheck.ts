import { UI_TIMING } from '@plan/config';
import type { Issue } from '@plan/core';
import type { EditOp } from '@plan/core/edit';
import { useEffect, useRef, useState } from 'react';
import { checkEdit } from '../../app/editing.ts';
import { getState } from '../../app/store.ts';
import { isBlocking } from '../../lib/issues.ts';

const keyOf = (i: Issue): string => `${i.code}|${i.nodeId ?? ''}|${JSON.stringify(i.params)}`;

/**
 * Checks the edit while the user types (with a short pause): the same rules as the server.
 * Warnings the plan already had are not repeated; conflicts always show.
 */
export function useEditCheck(ops: EditOp[] | null): { issues: Issue[]; blocking: Issue[]; checking: boolean } {
  const [issues, setIssues] = useState<Issue[]>([]);
  const [checking, setChecking] = useState(false);
  const seq = useRef(0);
  const key = ops ? JSON.stringify(ops) : '';

  useEffect(() => {
    const n = ++seq.current;
    if (!ops) {
      setIssues([]);
      setChecking(false);
      return;
    }
    setChecking(true);
    const t = window.setTimeout(() => {
      void checkEdit(ops).then((list) => {
        if (n !== seq.current) return;
        const known = new Set((getState().data?.issues ?? []).map(keyOf));
        setIssues(list.filter((i) => isBlocking(i) || !known.has(keyOf(i))));
        setChecking(false);
      });
    }, UI_TIMING.editorValidateDebounceMs);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return { issues, blocking: issues.filter(isBlocking), checking };
}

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
    case 'group-parent-invalid':
    case 'group-cycle':
    case 'group-dependency-cycle':
      return 'group';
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
