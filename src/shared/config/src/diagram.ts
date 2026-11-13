/**
 * Tunables of the diagram area: keyboard commands and the key map, context menus and the long
 * press, selection of several steps, staged drawing, the spatial index, labels when zoomed out,
 * neighbours of a step and navigation by uid.
 */

/** REQ_SHORTCUTS_CTRL: the key map shown while Ctrl is held alone (desktop only) */
export const KEY_MAP = {
  /** Wait before showing it: shorter than this is the start of a shortcut, not a request for help (ms) */
  holdDelayMs: 650,
  /** The pointer may tremble this much without cancelling it (px) */
  moveTolerancePx: 4,
} as const;

/** REQ_MENU_LONG_PRESS: a still finger opens the menu of the place it touches */
export const LONG_PRESS = {
  /** Time the finger must stay (ms) */
  delayMs: 520,
  /** Movement that turns the press into a drag and cancels it (px) */
  tolerancePx: 10,
  /** After a long press opened a menu, the browser's own contextmenu/click of that gesture is ignored for (ms) */
  swallowMs: 700,
} as const;

/** REQ_MENU_*: hit test of the context menus */
export const CONTEXT_MENU = {
  /** Distance to a track that still counts as on it (screen px) */
  edgeTolerancePx: 9,
} as const;

/** REQ_SCALE_RENDER: uniform grid used to find what is on screen */
export const SPATIAL_INDEX = {
  /** Side of a cell (px of the diagram at zoom 1) */
  cellPx: 512,
  /** A track whose box covers more cells than this is kept in a list checked on every query */
  maxCellsPerItem: 256,
} as const;

/**
 * REQ_RENDER_PHASES: the order a big diagram is drawn in, each stage once its data is ready. Plans
 * with fewer stations are drawn in one go (staging has a cost too).
 */
export const RENDER_PHASES = {
  order: ['lanes', 'groups', 'boxes', 'edges', 'titles', 'texts', 'thumbs'] as const,
  /** Stations from which the diagram is drawn in stages */
  minNodes: 400,
  /** Time given to each stage before yielding to the browser (ms): input stays responsive */
  sliceMs: 12,
} as const;
export type RenderPhase = (typeof RENDER_PHASES.order)[number];

/**
 * REQ_TYPOGRAPHY_ZOOM: labels when zoomed out. The appearance thresholds (below which a text is not
 * drawn) are separate from how sharp it is drawn (weight, halo, text rendering).
 */
export const LABEL_ZOOM = {
  /** Below this zoom the station shows one big title instead of its content */
  bigTitleZoom: 0.32,
  /** Below this zoom no text is drawn at all (it would be specks overlapping each other) */
  hideTextZoom: 0.14,
  /** Largest size of the big title in the diagram (rem) */
  maxRem: 3.2,
  /** Lines of the big title at most */
  bigTitleLines: 2,
} as const;

/** Owner's request: the circle of a step completes it; its touch area is larger than the icon (share of the icon's size, as a radius) */
export const CHECK_CIRCLE = {
  hitScale: 1.25,
} as const;

/** REQ_GRAPH_NEIGHBORS: neighbours in the sheet of a step */
export const NEIGHBOURS = {
  /** From this many neighbours on, a filter is shown */
  filterFrom: 8,
} as const;

/** REQ_NAVIGATE_ON_CREATE: navigation by uid */
export const NAVIGATION = {
  /** Places kept to go back to */
  backDepth: 12,
  /** After a request, the view follows the step while the layout still moves (a line expanding, a batch) (ms) */
  followMs: 1600,
} as const;

/** REQ_ORDER_CRITERIA: criteria to order the lines of the diagram (per device) */
export const LANE_ORDERS = ['plan', 'priority', 'name', 'manual'] as const;
export type LaneOrder = (typeof LANE_ORDERS)[number];
