import type { CompiledPlan, PlanNode } from '@plan/core';
import { openEditor } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { listStepBoxes } from '../editor/node/fields.tsx';

/**
 * REQ_SUBGOAL_EDITOR (sheet): the boxes that contain the step, from the outermost, each one a way to
 * its box editor (rename, move to another container with a preview, reorder, delete explicitly).
 */
export function BoxPath({ plan, node, readOnly }: { plan: CompiledPlan; node: PlanNode; readOnly: boolean }) {
  const { m } = useI18n();
  const boxes = listStepBoxes(plan, node.id);
  if (!boxes.length) return null;
  return (
    <nav className="box-path" aria-label={m.areas.editor.group.label}>
      <Icon name="folder" className="text-muted" />
      <ol>
        {boxes.map((k) => {
          const g = plan.groups?.[k];
          if (!g) return null;
          return (
            <li key={k}>
              {readOnly ? (
                <span>{g.name}</span>
              ) : (
                <button type="button" className="link-btn" onClick={() => openEditor({ kind: 'group', uid: g.uid })} aria-label={m.areas.editor.groupEditor.editNamed({ name: g.name })}>
                  {g.name}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
