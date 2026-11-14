/**
 * Plan format, engine rules and limits.
 */

/** Version written in every tasks.yaml («format: 8»). Older formats are not read */
export const FORMAT_VERSION = 8;

/** Reserved key and line of the implicit start node the compiler adds to every plan */
export const START_KEY = 'START';
export const START_LANE = '__start';

/* ───────────── Engine rules ───────────── */

/** A dated step that nobody marks becomes «failed» this many hours after its date (or its end) */
export const FAIL_GRACE_HOURS = 48;
/**
 * Checking a step of a line that already failed (more than FAIL_GRACE_HOURS after the latest of
 * its start and end dates) asks for confirmation; confirming reopens the line from that step.
 */
export const LATE_CHECK_HOURS = FAIL_GRACE_HOURS;
/** Steps that happen or expire within this many hours pulse in the diagram */
export const UPCOMING_HOURS = 48;
/** Reminders are sent this many hours before every relevant date (push and in-app) */
export const NOTIFY_OFFSETS_HOURS = [48, 24, 12, 6, 3] as const;
/** Reference hour for all-day dates (so nobody is notified at 3 a.m.) */
export const ALL_DAY_NOTIFY_HOUR = 9;
/** ISO weekdays counted as business days unless the plan says otherwise (1 = Monday … 7 = Sunday) */
export const DEFAULT_WORKDAYS = [1, 2, 3, 4, 5] as const;
/** Upper bound of date constraints followed when looking for impossible dates (keeps analysis fast) */
export const ANALYSIS_MAX_CONSTRAINTS = 24;
/** Upper bound of the business-day loop when adding business days (avoids infinite loops with odd holiday lists) */
export const BUSINESS_DAY_SEARCH_LIMIT = 3660;

/* ───────────── Plans delivered in several files ───────────── */

/**
 * APP_YAML_PARTES: a plan of `splitAt` steps or more (inclusive; every entry under «steps»)
 * is written by the assistant as «<name>.part1.yaml», «<name>.part2.yaml»… (each part a complete
 * YAML with matching `part` and `end_part` metadata). An upload takes at most `max` files; their total size
 * counts against MAX_UPLOAD_BYTES (it is one plan), and the limit of steps applies to the combination.
 */
export const YAML_PARTS = { splitAt: 10_001, declarationsPerFile: 16_384, max: 256 } as const;

/** Unicode code points allowed in each assistant request field after cleaning it. */
export const ASSISTANT_TEXT_LIMITS = { request: 100_000, structure: 10_000 } as const;

/**
 * Replacing a plan that has content needs both confirmations (APP_REEMPLAZO_DOBLE_CONFIRMACION):
 * the person confirms that the whole plan is replaced, and then that its content and its
 * attachments will probably be lost. An empty plan (or a new account) needs none.
 */
export const REPLACE_CONFIRMATIONS = ['replace-plan', 'lose-content'] as const;
export type ReplaceConfirmation = (typeof REPLACE_CONFIRMATIONS)[number];
export const REMOVE_LINES_CONFIRMATION = 'remove-lines' as const;
export type UploadConfirmation = ReplaceConfirmation | typeof REMOVE_LINES_CONFIRMATION;

/* ───────────── Lines ───────────── */

/** Priority of a line, from the most to the least important (YAML values, always English) */
export const PRIORITIES = ['very_high', 'high', 'normal', 'low'] as const;
export const LINE_PRIORITIES = [...PRIORITIES, 'secondary', 'optional'] as const;
export type LinePriority = (typeof LINE_PRIORITIES)[number];
export const DEFAULT_LINE_PRIORITY: LinePriority = 'normal';
export const PRIORITY_WINDOW_HOURS: Readonly<Record<LinePriority, number>> = { very_high: 168, high: 48, normal: 24, low: 6, secondary: 6, optional: 6 };

/* ───────────── Tabs ───────────── */

/**
 * Tabs group lines by topic («Health», «Work»…). The main tab is implicit and always shows every
 * line; the others show their lines and mark the dependencies that jump to another tab.
 * A line may belong to any number of tabs.
 */
export const TAB_LIMITS = {
  /** v7: 40 → 100 (plans of up to a million steps are organized in more topics) */
  tabs: 100,
  /** v7: 40 → 60 (names in languages with long words; the chip shortens what does not fit) */
  name: 60,
  /** Key used in tasks.yaml to refer to a tab (same rules as a line key, a bit longer) */
  keyPattern: /^[A-Z][A-Z0-9_]*$/,
  /** v7: 24 → 32 */
  keyMax: 32,
} as const;

/** Icons offered for tabs (Font Awesome names, solid style) */
export const TAB_ICONS = [
  'house', 'heart-pulse', 'briefcase', 'graduation-cap', 'plane', 'sack-dollar', 'people-group', 'dumbbell',
  'book', 'car', 'paw', 'seedling', 'palette', 'music', 'utensils', 'screwdriver-wrench', 'baby', 'scale-balanced',
  'file-contract', 'star',
] as const;
export type TabIcon = (typeof TAB_ICONS)[number];

/* ───────────── Size limits (per plan) ───────────── */

/**
 * Default number of steps of a plan, counting the instances created by «repeat». The API reads its
 * own value from PLAN_STEPS_MAX (.env) and gives it to the browser in /api/config: this is only the
 * default (and the value of tools without a server). Independent of the size of the YAML file.
 */
export const PLAN_STEPS_DEFAULT = 1_048_576;

/**
 * Limits of the content of a plan. v7 raised them (see the README, «Limits»): every value keeps its
 * format, and the counts are per plan unless they say otherwise.
 */
export const PLAN_LIMITS = {
  /** v7: 200 → 1000 */
  lines: 1000,
  /** Including the instances created by «repeat» (v7: 3000 → PLAN_STEPS_DEFAULT, see PLAN_STEPS_MAX) */
  steps: PLAN_STEPS_DEFAULT,
  /** Instances of one series (v7: 100 → 1000, a daily series of almost three years) */
  repeatTimes: 1000,
  /** v7: 200 → 300 */
  title: 300,
  /** v7: 300 → 400 */
  label: 400,
  /** Descriptions are Markdown (v7: 10 000 → 100 000) */
  description: 100_000,
  /** Per step (v7: 20 → 50) */
  tags: 50,
  /** v7: 40 → 60 */
  tag: 60,
  /** Per step (v7: 20 → 50) */
  links: 50,
  /** Per step (v7: 20 → 50) */
  contacts: 50,
  /** An e-mail address can have 254 characters, plus a name (v7: 200 → 320) */
  contact: 320,
  /** Signed links of storage services are often longer than 2000 (v7: 2000 → 8192) */
  url: 8192,
  /** Per decision (v7: 30 → 100) */
  options: 100,
  /** v7: 120 → 200 */
  option: 200,
  /** v7: 500 → 1000 */
  address: 1000,
  /** v7: 200 → 2000 */
  timeline: 2000,
  /** v7: 300 → 1000 */
  timelineText: 1000,
  /** Some ten years of holidays of several regions (v7: 400 → 4000) */
  holidays: 4000,
  /** Requirement expressions longer than this are rejected (v7: 2000 → 65 536: a thousand keys joined) */
  expression: 65_536,
  /** Edit operations accepted in a single request (v7: 200 → 2000) */
  opsPerRequest: 2000,
  /** Items of a checklist of a step, every level counted (v7, new) */
  checklistItems: 500,
  /** Text of an item of a checklist (v7, new) */
  checklistText: 500,
  /** Levels of a checklist (an item, its sub-items, theirs…) (v7, new) */
  checklistDepth: 4,
} as const;

/** Progress (checking steps, choosing options) received from the network */
export const PROGRESS_LIMITS = {
  /** Progress operations accepted in a single request (v7: 300 → 3000) */
  opsPerRequest: 3000,
  /** Highest loop iteration stored for a step (v7: 10 000 → 100 000) */
  maxIteration: 100_000,
  /** Longest value of a step: a date such as «2026-11-04 10:30». Kept: its format has 16 characters */
  value: 25,
  /** Identifier of a browser tab (to skip its own live updates). Kept: a UUID has 36 characters */
  clientId: 64,
} as const;

/** Issues listed in a rejection (the rest are summarized as «and N more») */
export const MAX_ISSUES_SHOWN = 40;
/** Items listed per kind in a change summary */
export const SUMMARY_MAX_PER_KIND = 12;
/** Suggestions for unknown keys: edit distance allowed according to the key length */
export const TYPO_DISTANCE = [
  { minLength: 12, distance: 2 },
  { minLength: 6, distance: 1 },
] as const;

/** «Did you mean…?» suggestions allow one edit per this many characters of the unknown word */
export const SUGGEST_DISTANCE_RATIO = 3;

/* ───────────── Line colors (OKLCH) ───────────── */

/** Default chroma of a line color (the lightness depends on the theme, see the client CSS) */
export const LINE_CHROMA = 0.15;
/** Chroma of «neutral» colors (gray, brown) */
export const LINE_CHROMA_MUTED = 0.08;
export const LINE_CHROMA_GRAY = 0.02;
/** Hue used by the synthetic start line */
export const START_LINE_HUE = 250;

/**
 * The colour of goals (APP_COLOR_OBJETIVO): a vivid green (#0fa968, OKLCH hue 157; #2fe394 in the
 * dark theme) that belongs to goals only. No line may use a hue closer than `band` degrees to it
 * (gray lines excepted): automatic hues skip it, and a colour chosen in it is moved just outside
 * (with a warning) so a goal is never mistaken for a line.
 */
export const GOAL_COLOR = { hex: '#0fa968', hue: 157, band: 15 } as const;

/** The hue falls in the colour of goals (and is not gray) */
export function isGoalHue(hue: number, chroma: number = LINE_CHROMA): boolean {
  if (chroma <= LINE_CHROMA_GRAY) return false;
  const d = Math.abs((((hue - GOAL_COLOR.hue) % 360) + 540) % 360 - 180);
  return d < GOAL_COLOR.band;
}

/** A hue moved out of the colour of goals (to the nearest side), or the same hue */
export function outsideGoalHue(hue: number, chroma: number = LINE_CHROMA): number {
  if (!isGoalHue(hue, chroma)) return hue;
  const delta = ((hue - GOAL_COLOR.hue + 540) % 360) - 180;
  return (GOAL_COLOR.hue + (delta < 0 ? -GOAL_COLOR.band : GOAL_COLOR.band) + 360) % 360;
}

/**
 * Named colors accepted in «color:» (English names; a few other languages are accepted as aliases)
 * and offered in the line editor. hue in degrees (0–360).
 */
export const NAMED_COLORS = {
  red: { hue: 25 },
  orange: { hue: 55 },
  amber: { hue: 75 },
  yellow: { hue: 95 },
  lime: { hue: 125 },
  // v7: green 145 → 135 and emerald 160 → 140 (157 ± 15 is the colour of goals)
  green: { hue: 135 },
  emerald: { hue: 140 },
  teal: { hue: 185 },
  cyan: { hue: 205 },
  sky: { hue: 225 },
  blue: { hue: 255 },
  indigo: { hue: 275 },
  violet: { hue: 295 },
  purple: { hue: 310 },
  magenta: { hue: 330 },
  pink: { hue: 350 },
  brown: { hue: 50, chroma: LINE_CHROMA_MUTED },
  gray: { hue: 260, chroma: LINE_CHROMA_GRAY },
} as const satisfies Record<string, { hue: number; chroma?: number }>;

export type ColorName = keyof typeof NAMED_COLORS;

/** Aliases of color names in other languages (keys without accents) */
export const COLOR_ALIASES: Readonly<Record<string, ColorName>> = {
  grey: 'gray', silver: 'gray', black: 'gray', white: 'gray', gold: 'amber', aqua: 'teal', turquoise: 'teal', lilac: 'violet', fuchsia: 'magenta', rose: 'pink', maroon: 'brown',
  rojo: 'red', naranjo: 'orange', naranja: 'orange', ambar: 'amber', amarillo: 'yellow', lima: 'lime', verde: 'green', esmeralda: 'emerald', turquesa: 'teal', cian: 'cyan',
  celeste: 'sky', azul: 'blue', indigo: 'indigo', violeta: 'violet', morado: 'purple', purpura: 'purple', magenta: 'magenta', rosado: 'pink', rosa: 'pink', cafe: 'brown',
  marron: 'brown', gris: 'gray', dorado: 'amber', lila: 'violet', fucsia: 'magenta',
  rouge: 'red', jaune: 'yellow', vert: 'green', bleu: 'blue',
  vermelho: 'red', laranja: 'orange', amarelo: 'yellow', roxo: 'purple', cinza: 'gray',
  rosso: 'red', arancione: 'orange', giallo: 'yellow', blu: 'blue', viola: 'violet', grigio: 'gray',
};

/** Hues offered by the color picker of the line editor and Settings */
export const HUE_CHOICES: ReadonlyArray<{ color: ColorName; hue: number }> = [
  { color: 'red', hue: 25 },
  { color: 'orange', hue: 50 },
  { color: 'amber', hue: 75 },
  { color: 'lime', hue: 125 },
  { color: 'green', hue: 135 },
  { color: 'teal', hue: 185 },
  { color: 'sky', hue: 225 },
  { color: 'blue', hue: 260 },
  { color: 'indigo', hue: 280 },
  { color: 'violet', hue: 305 },
  { color: 'magenta', hue: 335 },
  { color: 'brown', hue: 60 },
];

/* ───────────── Notes of a person (APP_NOTAS) ───────────── */

/**
 * Plain-text notes of an account, apart from the plan: no plan, tab, line, step or date owns
 * them, so replacing or changing the plan never touches them.
 */
export const NOTES = {
  /** Notes an account keeps */
  maxPerUser: 200,
  /** Characters of one note (after cleaning) */
  bodyMax: 20_000,
} as const;
