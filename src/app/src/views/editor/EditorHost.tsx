import { useStore } from '../../app/store.ts';
import { closeEditor } from '../../app/ui.ts';
import { ErrorBoundary } from '../ui/ErrorBoundary.tsx';
import { GroupEditor } from './GroupEditor.tsx';
import { LineEditor } from './LineEditor.tsx';
import { NodeEditor } from './node/NodeEditor.tsx';
import { PlanEditor } from './PlanEditor.tsx';

/**
 * The editors (downloaded the first time one is opened). v0.8.3: steps are created and edited with the
 * one node editor (simple or advanced mode, per device), from any context (`openCreateNode`); boxes
 * have their own small editor; lines and the plan keep theirs.
 */
export default function EditorHost() {
  const target = useStore((s) => s.editor);
  const ready = useStore((s) => !!s.data);
  if (!target || !ready) return null;
  // An editor that fails closes itself and says so; nothing was saved
  return (
    <ErrorBoundary scope="window" onClose={closeEditor} resetKey={target}>
      {target.kind === 'step' ? (
        <NodeEditor key={target.uid} target={{ kind: 'edit', uid: target.uid, tab: target.tab }} onClose={closeEditor} />
      ) : target.kind === 'create' ? (
        <NodeEditor target={target} onClose={closeEditor} />
      ) : target.kind === 'group' ? (
        <GroupEditor key={target.uid ?? 'new'} uid={target.uid} parent={target.parent ?? null} />
      ) : target.kind === 'line' ? (
        <LineEditor key={target.uid} uid={target.uid} initialTab={target.tab} />
      ) : (
        <PlanEditor />
      )}
    </ErrorBoundary>
  );
}
