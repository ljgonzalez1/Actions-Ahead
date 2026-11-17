import { SECOND_MS } from './units.ts';

/**
 * Tunables of the flows area: the AI flow, the YAML importer and exporter, the drafts of the
 * assistant document.
 */

export const ASSISTANT_FLOW = {
  /** REQ_DOC_DRAFTS: a draft is sent this long after the last keystroke */
  draftSaveDebounceMs: 1200,
  /** A draft that could not be sent (no connection, a server error) is tried again after this long */
  draftRetryMs: 8 * SECOND_MS,
  /** Longest request for the assistant (characters, after cleaning); the server checks the same limit */
  requestMax: 1_000_000,
  /** Longest optional structure request of an edit (Part C.2); the server checks the same limit */
  structureMax: 500_000,
} as const;

export const YAML_IMPORT = {
  /** REQ_CHANGES_EXTEND: the compact preview lists this many changes; with more, «View all» opens the whole list */
  compactChanges: 8,
  /** Height of one row of the whole change list (px) and the rows drawn above and below the visible ones */
  changeRowPx: 48,
  changeOverscanRows: 6,
  /** REQ_YAML_ERROR_MODAL: problems shown at first, and how many more each «View more» shows */
  issuesShown: 8,
  issuesStep: 40,
  /** Name given to pasted YAML (REQ_DOC_SAVE_YAML: the same name the guide suggests) */
  pastedName: 'tasks.yaml',
} as const;
