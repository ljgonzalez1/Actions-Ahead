/**
 * v0.8.1 tunables of the views area: the Kanban board (AP2_KANBAN_*), the calendar navigation and
 * «Crear evento» (section 4, AP2_REC_CALENDARIO, AP2_CALENDARIO_*), the search box (AP2_BUSCADOR_UI),
 * the tab chooser after a new sign-in (AP2_TABS_INICIO) and the boxes of the groups drawn in the
 * diagram (AP2_SUBOBJ_VISTA).
 */

/** AP2_KANBAN_VISTA: columns of the automatic board (no WIP limit anywhere: there is none to set) */
export const KANBAN_COLUMNS = ['todo', 'doing', 'done'] as const;
export type KanbanColumn = (typeof KANBAN_COLUMNS)[number];

/** Where the categories of the classification go on the board (the closed ones never count as done) */
export const KANBAN_CATEGORY_COLUMN = {
  todo: 'todo',
  waiting: 'todo',
  time_conflict: 'todo',
  doing: 'doing',
  done: 'done',
  failed: 'closed',
  cancelled: 'closed',
  off_route: 'closed',
} as const;

export const KANBAN = {
  /**
   * Cards drawn at once per column; «show more» (or scrolling to the end) adds as many again. Only
   * the drawing is windowed: the counters always count every card the filters keep.
   */
  windowCards: 60,
  /** A card moved by keyboard or menu waits this long for the server before the board says it is still working (ms) */
  slowMoveMs: 2600,
  /** Characters of the text filter of the board */
  filterMaxChars: 120,
} as const;

/** Section 4: navigation of the calendar */
export const CALENDAR_NAV = {
  /** Years offered by the «jump to a month» control around today (the field also accepts any date in range) */
  jumpYears: 30,
  /** Hour the week view scrolls to when it opens without a saved position */
  firstHour: 7,
  /** Default length of an event created on an hour slot (minutes) */
  slotMinutes: 60,
  /** Months around the visible one whose occurrences are computed ahead (a quick «next» shows them at once) */
  prefetchMonths: 1,
  /** Long press on a free cell (touch) opens «Crear evento» (ms); moving more than tolerancePx cancels it */
  longPressMs: 520,
  longPressTolerancePx: 10,
} as const;

/** AP2_BUSCADOR_UI: the search box */
export const SEARCH_UI = {
  /** Pause after the last key before a query is sent (ms) */
  debounceMs: 180,
  /** Characters of a query (longer text is cut, never sent whole) */
  queryMaxChars: 200,
  /** Results of the local index shown per page (the server pages its own) */
  pageSize: 40,
  /** Characters of the excerpt around the match */
  excerptChars: 90,
  /** The server answer waited for before the local index answers instead (ms) */
  serverTimeoutMs: 6500,
} as const;

/** AP2_SUBOBJ_VISTA: boxes of the groups (and sub-boxes) drawn in the diagram, in rem */
export const GROUP_BOXES = {
  /** Room between a box and what it contains, per level of boxes inside it */
  padRem: 0.32,
  /** Largest padding (deep trees stay inside the gap between two rows) */
  padMaxRem: 1.1,
  /** Height of the label strip on top of a box */
  labelRem: 1.15,
  /** Corner radius */
  radiusRem: 0.7,
} as const;
