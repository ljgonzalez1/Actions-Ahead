/**
 * AP2_DOC_SUGERENCIAS (UI): one suggestion of the flow and the language, chosen at random each time
 * the request box opens, shown only as the placeholder of the empty box. It is never written into
 * the draft, the request nor the Word: the box's value is only what the person types.
 */

export type SuggestionFlow = 'create' | 'update';

/** A random entry of the list (null for an empty list); `random` is replaceable in tests */
export function pickSuggestion(list: readonly string[], random: () => number = Math.random): string | null {
  if (!list.length) return null;
  const r = random();
  const i = Math.min(list.length - 1, Math.max(0, Math.floor((Number.isFinite(r) ? r : 0) * list.length)));
  return list[i] ?? null;
}

/**
 * The suggestions of a flow in the current language. The 20 + 20 texts per language belong to the
 * documents area (`m.areas.docx.suggestions.create|update`); until they exist, the box keeps its
 * own example as the only suggestion.
 */
export function suggestionsOf(messages: { areas: { docx: object }; docs: { createPlaceholder: string; tasksPlaceholder: string } }, flow: SuggestionFlow): readonly string[] {
  const docx = messages.areas.docx as { suggestions?: Partial<Record<SuggestionFlow, unknown>> };
  const list = docx.suggestions?.[flow];
  if (Array.isArray(list)) {
    const texts = list.filter((s): s is string => typeof s === 'string' && s.trim().length > 0);
    if (texts.length) return texts;
  }
  return [flow === 'create' ? messages.docs.createPlaceholder : messages.docs.tasksPlaceholder];
}
