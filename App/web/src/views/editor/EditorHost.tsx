import { useStore } from '../../app/store.ts';
import { closeEditor } from '../../app/ui.ts';
import { ErrorBoundary } from '../ui/ErrorBoundary.tsx';
import { LineEditor } from './LineEditor.tsx';
import { PlanEditor } from './PlanEditor.tsx';
import { StepEditor } from './StepEditor.tsx';

/**
 * The editors (downloaded the first time one is opened). New steps and lines use the
 * same EditorShell, typed drafts and edit pipeline as existing entries.
 */
export default function EditorHost() {
  const target = useStore((s) => s.editor);
  const ready = useStore((s) => !!s.data);
  if (!target || !ready) return null;
  // An editor that fails closes itself and says so; nothing was saved
  return (
    <ErrorBoundary scope="window" onClose={closeEditor} resetKey={target}>
      {target.kind === 'step' ? <StepEditor key={target.uid} uid={target.uid} /> : target.kind === 'line' ? <LineEditor key={target.uid} uid={target.uid} initialTab={target.tab} /> : <PlanEditor />}
    </ErrorBoundary>
  );
}
