/** Pure navigation rules shared by guided creation and editing. The draft itself lives in
 * stepDraft.ts and does not change when the presentation mode changes. */
export interface EditorStage {
  id: string;
  errors?: number;
}
export interface EditorPosition { tab: string; review: boolean }

export function nextEditorPosition(stages: readonly EditorStage[], at: EditorPosition, checking: boolean): EditorPosition {
  if (at.review || checking) return at;
  const index = stages.findIndex((stage) => stage.id === at.tab);
  if (index < 0 || (stages[index]?.errors ?? 0) > 0) return at;
  return index + 1 === stages.length ? { ...at, review: true } : { tab: stages[index + 1]!.id, review: false };
}
export function previousEditorPosition(stages: readonly EditorStage[], at: EditorPosition): EditorPosition {
  if (at.review) return { ...at, review: false };
  const index = stages.findIndex((stage) => stage.id === at.tab);
  return index > 0 ? { tab: stages[index - 1]!.id, review: false } : at;
}
export function canSaveEditor(args: { busy: boolean; checking: boolean; blocking: number; draftErrors: number; dirty: boolean; mode: 'simple' | 'advanced'; review: boolean }): boolean {
  return !args.busy && !args.checking && args.blocking === 0 && args.draftErrors === 0 && args.dirty && (args.mode === 'advanced' || args.review);
}
