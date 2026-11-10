import { useEffect, useState } from 'react';

export const DIAGRAM_STAGES = ['structure', 'tracks', 'titles', 'text', 'thumbnails'] as const;
export type DiagramStage = (typeof DIAGRAM_STAGES)[number];
const last = DIAGRAM_STAGES.length - 1;

/** Add one set of layers per frame. A tab or plan change cancels the previous schedule. */
export function useDiagramStage(scope: string, staged: boolean): number {
  const [render, setRender] = useState<{ scope: string; stage: number } | null>(null);
  useEffect(() => {
    if (!staged) return;
    const start = performance.now();
    let frame = 0;
    let stage = 0;
    const next = () => {
      const painted = DIAGRAM_STAGES[stage];
      performance.measure(`action-plan:diagram:${painted}`, { start, end: performance.now() });
      if (stage >= last) return;
      setRender({ scope, stage: ++stage });
      frame = requestAnimationFrame(next);
    };
    frame = requestAnimationFrame(next);
    return () => cancelAnimationFrame(frame);
  }, [scope, staged]);
  return staged ? render?.scope === scope ? render.stage : 0 : last;
}
