/**
 * Geometry of the diagram, in rem (multiplied by the user's root font size).
 */

export interface LayoutMetrics {
  /** Card widths by kind */
  cardW: number;
  startW: number;
  noteW: number;
  junctionW: number;
  junctionH: number;
  /** Card padding and text rows */
  padX: number;
  padTop: number;
  headerH: number;
  headerGap: number;
  lineH: number;
  noteLineH: number;
  chipGap: number;
  chipH: number;
  padBottom: number;
  /** Vertical gaps between stations in a column (card, mixed, routing dummy) */
  gapCard: number;
  gapMixed: number;
  gapDummy: number;
  dummyW: number;
  /** Column (line) spacing */
  colPad: number;
  colGap: number;
  loopPad: number;
  rowGap: number;
  /** Width of the routing channel between columns */
  channel: number;
  labelBand: number;
  headerBand: number;
  corner: number;
  topPad: number;
  bottomPad: number;
  /** Diameter of a station of a collapsed line */
  dot: number;
  /** Padding of a collapsed column */
  collapsedPad: number;
  /** Distance between parallel tracks (ports of a station, channels, routing tracks, loop returns) */
  trackGap: number;
  /** Ports keep this distance from the corners of a station */
  portMargin: number;
  /** Tracks entering a station by a side run this far from it */
  sideClear: number;
  /** Description lines under the title */
  descLineH: number;
  descMaxLines: number;
  descGap: number;
  /** Space above a thumbnail */
  thumbGap: number;
  /** Height of the start station */
  startH: number;
}

export const DEFAULT_METRICS: LayoutMetrics = {
  cardW: 11.5,
  startW: 12,
  noteW: 9.5,
  junctionW: 3,
  junctionH: 1.6,
  padX: 0.75,
  padTop: 0.55,
  headerH: 1.15,
  headerGap: 0.3,
  lineH: 1.2,
  noteLineH: 1.1,
  chipGap: 0.4,
  chipH: 1.3,
  padBottom: 0.65,
  gapCard: 1.6,
  gapMixed: 0.85,
  gapDummy: 0.27,
  dummyW: 0.35,
  colPad: 1.2,
  colGap: 1.8,
  loopPad: 1.7,
  rowGap: 1.75,
  channel: 0.62,
  labelBand: 1.6,
  headerBand: 3,
  corner: 0.75,
  topPad: 1,
  bottomPad: 2,
  dot: 1.25,
  collapsedPad: 0.55,
  trackGap: 0.62,
  portMargin: 0.95,
  sideClear: 0.7,
  descLineH: 1.02,
  descMaxLines: 3,
  descGap: 0.15,
  thumbGap: 0.45,
  startH: 3.1,
};

/** Text roles used to measure the text of the cards (size in rem, CSS weight and style) */
export const TEXT_ROLES = {
  label: { size: 0.8125, weight: 560, style: 'normal' },
  desc: { size: 0.71875, weight: 400, style: 'normal' },
  note: { size: 0.75, weight: 400, style: 'italic' },
  start: { size: 0.9375, weight: 750, style: 'normal' },
  /** Labels of the tracks (options of decisions): the same as DIAGRAM_TEXT.edgeLabel */
  edge: { size: 0.6875, weight: 700, style: 'normal' },
} as const;

export type TextRole = keyof typeof TEXT_ROLES;

/** Text of the diagram decorations (size in rem, CSS weight) */
export const DIAGRAM_TEXT = {
  edgeLabel: { size: 0.6875, weight: 700 },
  laneCode: { size: 0.75, weight: 800 },
  laneName: { size: 0.8125, weight: 700 },
  laneCount: { size: 0.75, weight: 600 },
} as const;

/** Proportions of small diagram marks, relative to the rem size */
export const MARKS = {
  stubCap: 0.32,
  join: 0.42,
  joinDot: 0.16,
  edgeLabelMaxRem: 9,
  edgeLabelPad: 0.9,
  bandOverlap: 0.7,
  laneHeadButtonRem: 1.9,
} as const;

/** Drawing of the stations (rem, unless stated) */
export const STATION_DRAW = {
  /** A station is drawn as a dot when its line is collapsed beyond this factor, or narrower than dotMinW */
  dotCollapse: 0.6,
  dotMinW: 2.2,
  /** Ring of a dot (px) */
  dotRing: 1.5,
  /** Inner mark of a failed dot (share of its radius) */
  failedDot: 0.45,
  decisionCorner: 0.8,
  docFold: 0.9,
  docCorner: 0.75,
  pillRadius: 1.6,
  noteRadius: 0.5,
  cardRadius: 0.875,
  /** Selection ring around the card (px) and its corner (rem) */
  ringGap: 5,
  ringRadius: 1.1,
  statusIcon: 1.15,
  /** Line badge in the card header */
  badgeMinW: 1.6,
  badgePad: 0.8,
  kindGap: 0.4,
  /** Chip at the bottom of the card */
  chipPad: 0.9,
  chipTextPad: 0.45,
  chipRadius: 0.45,
  /** «Next» / «Soon» flag on the corner */
  flagW: 5.2,
  flagH: 1.3,
  flagLift: 0.75,
  /** Live dot and clock of the start card */
  liveDotR: 0.28,
  liveDotX: 0.35,
  clockX: 0.9,
  /** Baseline of a text row, as a share of its height */
  baseline: 0.74,
  /** Path coordinates are rounded to tenths */
  round: 10,
} as const;

/** Header of a line in the diagram (rem) */
export const LANE_HEAD = {
  height: 1.8,
  button: 1.6,
  /** Inset of the header from the lane box */
  insetX: 0.6,
  insetY: 0.4,
  /** Icon inside a round button, as a share of its size */
  iconShare: 0.7,
  /** The line key is cut to this many characters */
  codeMax: 6,
  codeMinW: 1.6,
  codePad: 0.8,
  codeInset: 0.25,
  gap: 0.5,
  statusIcon: 1.1,
  attentionR: 0.28,
  /** A name narrower than this is not drawn */
  nameMinW: 2,
  /** Room needed besides the key for the two buttons to show */
  buttonsRoom: 3,
  /** Gap between a collapsed lane's button and the lane edges */
  collapsedInset: 0.3,
  collapsedTop: 0.35,
} as const;

/** Lane boxes: corner and the glow of a completed line (rem; glow offset in px) */
export const LANE_BOX = { radius: 1.25, glowRadius: 1.35, glowOffset: 3, glowRepeat: 3 } as const;

/** Step numbers shown at the left of the diagram (rem) */
export const STEP_RULER = { size: 1.6, inset: 0.35 } as const;

/** Class styles of the Mermaid export (fill, text and border colors of each kind of step) */
export const MERMAID_STYLE = {
  decision: 'fill:#fef3c7,color:#92400e,stroke:#d97706',
  waiting: 'fill:#dbeafe,color:#1e40af,stroke:#2563eb',
  done: 'fill:#dcfce7,color:#166534,stroke:#16a34a',
  junction: 'fill:#334155,color:#ffffff,stroke:#334155',
  deadline: 'fill:#fee2e2,color:#991b1b,stroke:#dc2626',
} as const;

/**
 * Fine tuning of the diagram layout. Factors are fractions (0–1) unless stated; lengths are rem.
 * «Collapsed» scales are what a measure becomes when its line is fully collapsed.
 */
export const LAYOUT_TUNING = {
  /** Wrapped texts kept in memory (the diagram is recomputed while animating) */
  wrapCacheMax: 4000,
  /** A word longer than the card is cut, but never into pieces shorter than this */
  wrapMinChars: 4,
  /** Collapsed stations of notes are smaller dots than the others */
  noteDotScale: 0.7,
  collapsedDummyScale: 0.5,
  collapsedGapScale: 0.4,
  collapsedHeaderScale: 0.75,
  collapsedRowScale: 0.55,
  /** Share of the loop padding that a collapsed column gives up */
  collapsedLoopPadShrink: 0.6,
  /** A station counts as collapsed (no labels into it) beyond this collapse factor */
  collapsedThreshold: 0.5,
  /** How far (in card widths) a crossing edge leans to one side of its column */
  sideBiasCards: 2.5,
  /** Weight of the neighbours' median against a station's own position when smoothing */
  medianWeight: 2,
  /** Where the return of a loop runs, as a share of the loop padding from the column edge */
  loopReturnInset: 0.55,
  /** Minimum horizontal distance (rem) between two routes sharing a channel */
  channelSeparation: 0.6,
  /** Position of the first channel inside the gap between two rows (share of the row gap) */
  channelOffset: 0.55,
  /** Distance (rem) kept between a branch label and the station below it */
  branchLabelInset: 0.7,
  /**
   * Stations grow to hold their tracks: every track that leaves or arrives gets its own port, and
   * the options of decisions that arrive get the room of their label, so labels never overlap.
   * A card grows up to this many card widths (beyond it, tracks go round its sides).
   */
  growMaxCards: 3,
  /** Space between two labels side by side, and between stacked labels (rem) */
  labelGap: 0.3,
  /** Height of a label pill, to separate labels that would overlap (rem), and how many heights one may move */
  labelH: 1.15,
  labelMaxShift: 3,
  /** Where a loop return enters its head station: inset from the edge and maximum offset (rem) */
  loopHeadInset: 0.9,
  loopHeadMax: 2.2,
  /** Length (rem) of the stub drawn for an edge that comes from an archived line */
  stubLength: 1.4,
  /** Lane boxes: inset above the header band, padding below the last row, header offset (rem) */
  laneBoxTopInset: 0.3,
  laneBoxBottomPad: 0.9,
  laneHeaderOffset: 1.15,
  /** Path coordinates are rounded to this many decimals */
  pathDecimals: 1,
  /** Passes that try to put every long track on one straight lane */
  straightenPasses: 3,
} as const;
