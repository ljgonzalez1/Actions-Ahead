import { SECOND_MS } from './units.ts';

/**
 * Tunables of the flows area (v0.8.3): the AI flow, the YAML importer and exporter, the drafts of the
 * assistant document.
 */

export const ASSISTANT_FLOW = {
  /** AP2_DOC_BORRADORES: a draft is sent this long after the last keystroke */
  draftSaveDebounceMs: 1200,
  /** A draft that could not be sent (no connection, a server error) is tried again after this long */
  draftRetryMs: 8 * SECOND_MS,
  /** Longest request for the assistant (characters, after cleaning); the server checks the same limit */
  requestMax: 1_000_000,
  /** Longest optional structure request of an edit (Part C.2); the server checks the same limit */
  structureMax: 500_000,
} as const;

export const YAML_IMPORT = {
  /** AP2_CAMBIOS_EXTENDER: the compact preview lists this many changes; with more, «View all» opens the whole list */
  compactChanges: 8,
  /** Height of one row of the whole change list (px) and the rows drawn above and below the visible ones */
  changeRowPx: 48,
  changeOverscanRows: 6,
  /** AP2_YAML_ERROR_MODAL: problems shown at first, and how many more each «View more» shows */
  issuesShown: 8,
  issuesStep: 40,
  /** Name given to pasted YAML (AP2_DOC_GUARDAR_YAML: the same name the guide suggests) */
  pastedName: 'tasks.yaml',
} as const;
