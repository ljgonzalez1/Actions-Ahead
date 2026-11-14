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

export { issueField } from './issueField.ts';
