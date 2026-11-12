import { TIMEOUTS_MS } from './timeouts.ts';
import { MB, MIB, MINUTE_MS, SECOND_MS } from './units.ts';

/**
 * Browser tunables: timings, gestures, animations, offline storage and caches.
 */

export const UI_TIMING = {
  snackMs: 5200,
  snackErrorMs: 8000,
  /** Collapse / expand / archive animation of a line */
  laneAnimationMs: 420,
  /** Smooth camera moves (fit, focus a step) */
  cameraMs: 420,
  /** A press shorter than this (without moving) is a tap */
  tapMaxMs: 600,
  /** After a tap opens a sheet or a menu, the click the browser sends right after it is ignored there */
  ghostClickMs: 450,
  /** Delay before focusing a step opened from a link or a notification */
  focusDelayMs: 300,
  /** After an update, the page reloads at most this long after the splash shows */
  updateReloadMs: 4000,
  /** Writes to the browser database are grouped (at most one every…) */
  persistDebounceMs: 400,
  /** Debounce of the conflict check while editing a step */
  editorValidateDebounceMs: 250,
  /** Version check of the site (new build available) */
  versionCheckMs: 30 * MINUTE_MS,
  /**
   * Requests that read (not changes) give up after this long: a stalled connection never hangs the
   * screen (AP2_TIMEOUT_AUMENTAR: 20 s × 1.3 = 26 s)
   */
  requestTimeoutMs: TIMEOUTS_MS.clientRequest,
  /** GET /api/locale-hint before the first render (1.5 s × 1.3 = 1.95 s): without an answer the language is guessed from the device */
  localeHintTimeoutMs: TIMEOUTS_MS.clientLocaleHint,
  /** A new version of the service worker is downloaded and installed (10 s × 1.3 = 13 s) */
  serviceWorkerInstallTimeoutMs: TIMEOUTS_MS.clientServiceWorkerInstall,
} as const;

/** APP_LOTTIES, APP_ANIMAR_MENUS, APP_ANIMAR_TABS: small movements of the interface, kept discreet */
export const MOTION = {
  /** A menu leaves with a short fade and slide (ms) */
  menuExitMs: 140,
  /** The drawer of phones slides back out (ms) */
  drawerExitMs: 220,
  /** Elastic edge of a bar that does not fit: how far it gives at most (px), how stiff it is (0–1), and the time to spring back (ms) */
  edgeStretchPx: 14,
  edgeResistance: 0.35,
  edgeReturnMs: 280,
  /** The wheel stopped pushing past the edge for this long: the bar springs back (ms) */
  edgeWheelIdleMs: 120,
  /** The arrow of a bar that does not fit nudges when it appears, at most once every… (ms) */
  chevronNudgeEveryMs: 8000,
} as const;

/** Tooltips of the diagram (whole title and description): only after the mouse rests on a thing */
export const HOVER_TIP = {
  /** The pointer has to stay this long (relatively still) on a step or a line */
  delayMs: 1200,
  /** Moving more than this (px) from where the wait started starts the wait again */
  stillPx: 8,
} as const;

/** Errors nobody caught (see web/src/app/errors.ts) */
export const ERRORS = {
  /** The same error is shown once in this long */
  repeatQuietMs: 10 * SECOND_MS,
  /** At most one error message every… */
  minGapMs: 1500,
  /** Code of an older version that cannot be downloaded: the page reloads, at most once every… */
  chunkReloadEveryMs: MINUTE_MS,
  chunkReloadKey: 'ap:chunk-reload',
  /** The start gives up waiting after this long and offers to try again (20 s × 1.3 = 26 s) */
  bootWatchdogMs: TIMEOUTS_MS.clientBootWatchdog,
} as const;

export const ZOOM = {
  min: 0.12,
  max: 2.5,
  /** Lower bound relative to the «fit all» zoom */
  minOfFit: 0.9,
  /** Keyboard / button zoom factors */
  stepIn: 1.25,
  stepOut: 0.8,
  /** Wheel: zoom = exp(-delta × factor) */
  wheelFactor: 0.0022,
  /** Pixels per wheel «line» and «page» */
  wheelLinePx: 16,
  wheelPagePx: 400,
  /** Keyboard pan step (fraction of the viewport) */
  keyboardPan: 0.18,
  /** Below this zoom the diagram uses a lighter drawing (no small labels) */
  farLevel: 0.42,
  /** Below this zoom the row numbers are hidden */
  rowNumbersMin: 0.3,
  /** Zoom used to focus a step (minimum), and when the focus asks to zoom in */
  focus: 0.55,
  focusClose: 0.9,
  /** Margin kept around the content when panning (fraction of the viewport) */
  panMargin: 0.25,
} as const;

export const BREAKPOINTS = {
  /** Up to this width the phone layout is used (bottom navigation, sheets) */
  phoneMaxPx: 767,
  tabletMaxPx: 1023,
} as const;

/* ───────────── Text size and interface size ───────────── */

/** Steps of the text size a person can choose (Settings → Appearance), from smallest to largest */
export const TEXT_SIZE_STEPS = ['xs', 's', 'm', 'l', 'xl'] as const;
export type TextSize = (typeof TEXT_SIZE_STEPS)[number];
/** The interface size has five steps too, with the same names (APP_UI_MOVIL_CINCO, APP_UI_PC_CINCO) */
export const UI_SIZE_STEPS = TEXT_SIZE_STEPS;
export type UiSize = TextSize;
/** Phones (and short landscape screens: the compact layout) or computers and tablets */
export type InterfaceKind = 'phone' | 'desktop';

/** Five steps by kind of interface, each with its default; values are percents of the base size */
export type SizeScale = Readonly<Record<InterfaceKind, { default: TextSize; percent: Readonly<Record<TextSize, number>> }>>;

/**
 * Size of the text by kind of interface (each kind has its own five steps, chosen separately and
 * kept in the account). Values are percents of the base size of the browser, which already has the
 * person's own setting in it (browser text size, Android font scale). On iOS the base is the
 * Dynamic Type size, taken in proportion to its default (17 px ↔ 16 px), so a larger system text
 * still makes the text larger. The text size does not change the interface size, and the other way
 * round: the page's rem is the interface size and every font size is multiplied by --tx (the text
 * size over the interface size), so the text keeps the size chosen whatever the interface size.
 */
export const TEXT_SIZES: SizeScale = {
  phone: { default: 'm', percent: { xs: 81.25, s: 87.5, m: 93.75, l: 100, xl: 112.5 } },
  desktop: { default: 'm', percent: { xs: 75, s: 81.25, m: 87.5, l: 93.75, xl: 100 } },
};

/**
 * Size of the interface by kind (APP_UI_MOVIL_CINCO, APP_UI_PC_CINCO): bars, buttons, spacing and
 * icons, as a percent of the same base as the text. Computers start a little smaller than until
 * earlier, when text and interface shared one size of 87.5 % (APP_UI_ESCRITORIO: 81.25 % now); phones
 * keep 93.75 %. The diagram follows the text size only (its drawing is measured from the text).
 */
export const UI_SIZES: SizeScale = {
  phone: { default: 'm', percent: { xs: 81.25, s: 87.5, m: 93.75, l: 100, xl: 106.25 } },
  desktop: { default: 'm', percent: { xs: 68.75, s: 75, m: 81.25, l: 87.5, xl: 93.75 } },
};
/** Base size of browsers (100 %) and default Dynamic Type size of iOS (its «body» text) */
export const TEXT_BASE = { browserPx: 16, iosBodyPx: 17 } as const;

/**
 * Screens shown by the previews of the sizes (APP_PREVIAS_PANTALLA), in CSS pixels. The area the
 * app gets is the screen minus the bars of the system and of the browser:
 *  · phone: iPhone SE (the small one, 320 × 568 points) with Safari open: status bar 20, Safari's
 *    address bar 44 and its toolbar 44 (both shown, as when a page opens) → 320 × 460.
 *  · desktop: a PC of 1366 × 720 with Windows 11 (taskbar 48 at 100 % scale) and a maximised
 *    Chrome or Edge without the bookmarks bar (tabs and address bar ≈ 85) → 1366 × 587.
 * These heights are approximate (they change with versions and settings); change them here.
 */
export const SCREEN_PREVIEWS = {
  phone: { name: 'iPhone SE · Safari', screen: { w: 320, h: 568 }, top: [20, 44], bottom: [44] },
  desktop: { name: 'PC 1366 × 720', screen: { w: 1366, h: 720 }, top: [85], bottom: [48] },
} as const satisfies Readonly<Record<InterfaceKind, { name: string; screen: { w: number; h: number }; top: readonly number[]; bottom: readonly number[] }>>;

/** The area left to the app on a preview screen (CSS px) */
export function previewViewport(kind: InterfaceKind): { w: number; h: number } {
  const p = SCREEN_PREVIEWS[kind];
  const bars = [...p.top, ...p.bottom].reduce((a, b) => a + b, 0);
  return { w: p.screen.w, h: p.screen.h - bars };
}

/** 12 or 24 hours (APP_RELOJ): «auto» follows the device's own regional format */
export const HOUR_CYCLES = ['auto', 'h12', 'h23'] as const;
export type HourCyclePref = (typeof HOUR_CYCLES)[number];

/**
 * First steps of a new account, after the language (APP_ALTA_TEXTO, APP_ALTA_UI, APP_TUTORIAL): the
 * sizes of the text and of the interface, then the tutorial. Kept in the account, so a step left
 * half done comes back on the next visit; accounts without one are not asked.
 */
export const SETUP_STEPS = ['sizes', 'tutorial', 'done'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

export const LOGIN_CAROUSEL = {
  intervalMs: 6500,
  transitionMs: 1200,
  /** Slow zoom of the active photo («Ken Burns»), as a scale factor */
  kenBurnsScale: 1.08,
  /** Photos in public/login/: «<name>-l.webp» (landscape) and «<name>-p.webp» (portrait, phones) */
  photoDir: '/login/',
  photos: ['lines', 'fork', 'stars', 'dawn'],
  /** Swipe distance that changes the photo (px) */
  swipePx: 40,
} as const;

export const CONFETTI = {
  durationMs: 3600,
  pieces: 170,
  streamers: 16,
  gravity: 0.22,
  drag: 0.985,
  /** Initial speed range (px per frame) */
  speedMin: 7,
  speedMax: 15,
  /** Streamer length in px */
  streamerLength: 90,
  /** Paper sizes (px) */
  pieceMin: 6,
  pieceMax: 11,
  /** Number of colors taken from the completed line plus a festive palette */
  palette: ['#ff4d6d', '#ffd166', '#06d6a0', '#118ab2', '#9b5de5', '#f15bb5', '#fee440'],
} as const;

/** Offline storage (IndexedDB) and caches of the service worker */
export const OFFLINE = {
  idbName: 'action-plan',
  idbStore: 'kv',
  settingsKey: 'ap:settings',
  /** Same-origin assets cached on demand (code split chunks, fonts, viewers) */
  runtimeCacheMaxEntries: 120,
  /** Files kept on the device for quick viewing (least recently used are evicted): phones have little room */
  attachmentCacheMaxEntries: 40,
  attachmentCacheMaxBytes: 40 * MIB,
  /** Thumbnails kept on the device */
  thumbCacheMaxEntries: 400,
  /** Versioned cache names (old versions are deleted on update) */
  cachePrefix: 'action-plan',
  /** Opening a page: the network is waited for this long, then the kept copy is used (offline; 4 s × 1.3 = 5.2 s) */
  navigationTimeoutMs: TIMEOUTS_MS.clientNavigation,
} as const;

/** Diagram details */
export const DIAGRAM_UI = {
  /** Lanes narrower than this many rem show only the expand button */
  laneHeaderMinRem: 5,
  /** Collapse progress above which a lane shows only its expand button */
  laneHeaderCollapsed: 0.6,
  /** Width (in card widths) used to scale the start card on small screens */
  startCardScreens: 2.8,
  startCardMinScale: 0.6,
} as const;

/**
 * Background of each theme (also the color of the browser bar). Neither is pure white or pure
 * black: an off-white and a dark gray are easier on the eyes and keep colors vivid.
 */
export const THEME_COLORS = { light: '#f3f1ec', dark: '#1d1e22' } as const;

/** Text measuring with a canvas (the diagram computes sizes before drawing) */
export const TEXT_MEASURE = {
  /** Width of a character when no canvas is available, as a share of the font size */
  fallbackCharEm: 0.55,
  /** Margin for drawing differences between canvas and SVG */
  safety: 1.04,
  /** Measured texts kept in memory */
  cacheMax: 5000,
} as const;

/** Files chosen in the browser before they are sent */
export const CLIENT_FILES = {
  /**
   * Longest plan read in the browser before sending, the sum of every file of a split plan: 64 MB
   * (64 000 000 bytes). Only used until /api/config tells the value of the server (MAX_UPLOAD_KB)
   */
  yamlMaxBytes: 64 * MB,
  /** Downloads keep their object URL this long */
  objectUrlTtlMs: 30 * SECOND_MS,
} as const;

/** Assistant-friendly copy of rejected uploads: most problems listed */
export const ISSUE_LIST_MAX = 40;

/** Space taken by the floating parts of the screen (rem): the diagram keeps them clear */
export const SHELL = {
  topBar: 4.25,
  bottomNav: 4.25,
  sidePanel: 25,
  nodeSheet: 23,
  /** Laptops in landscape with little height use the compact layout too */
  compactMaxHeightPx: 520,
} as const;

/** The compact layout (phones, short landscape screens): bottom navigation, sheets, phone text sizes */
export const COMPACT_QUERY = `(max-width: ${BREAKPOINTS.phoneMaxPx}px), (max-height: ${SHELL.compactMaxHeightPx}px)`;

/** Diagram keyboard and gestures */
export const DIAGRAM_KEYS = {
  /** Keyboard pan step (px) */
  panStep: 90,
  /** Tap distance threshold before a press becomes a drag (px) */
  dragThresholdPx: 6,
  /** Arrow navigation: weight of the cross distance against the main direction */
  crossWeight: 2.2,
  /** Minimum padding kept when a step is scrolled into view (px) */
  visiblePad: 16,
  /** Smallest viewport area used to fit (px) */
  minFitArea: 80,
} as const;

/** Calendar layout */
export const CALENDAR_UI = {
  /** Events shown per day cell in the month grid before «+N more» */
  monthCellEvents: 3,
  /** Days listed below the week strip on phones */
  phoneListDays: 14,
  /** Days listed in the list mode of large screens */
  listDays: 45,
  /** Swipe distance that changes the week (px) */
  swipePx: 48,
} as const;

/**
 * Groups of the visibility filters of the calendar, in the order they are shown. Every event
 * belongs to one (or to none: context dates and notes, always shown). Hiding a group changes what
 * is shown, never the plan or its progress.
 */
export const CALENDAR_GROUPS = ['pending', 'active', 'overdue', 'done', 'blocked', 'cancelled', 'failed'] as const;
export type CalendarGroup = (typeof CALENDAR_GROUPS)[number];
export const isCalendarGroup = (v: unknown): v is CalendarGroup => typeof v === 'string' && (CALENDAR_GROUPS as readonly string[]).includes(v);

/** Lists of the side panel */
export const PANEL_UI = {
  /** Items of each group before «show more» */
  groupItems: 6,
  /** Activity entries loaded in the history */
  historyItems: 60,
} as const;

/** Admin screen */
export const ADMIN_UI = {
  /** Length of the passwords generated for new users */
  generatedPasswordLength: 14,
  /** Rows of the activity log and of the address table drawn at once («show more» adds as many) */
  pageRows: 100,
  /** Section of the administration remembered on this device */
  viewKey: 'ap:admin-view',
} as const;

/**
 * Start sequence (ms): the plain background is painted by the HTML itself, then the animation
 * (a Lottie drawn in a worker, so it stays fluid while the site loads underneath) plays its intro
 * and loops softly until the site is ready. Then: a short hold, a quick fade of the animation and a
 * fade of the background into the site, whose own animations start with that last fade.
 */
export const SPLASH = {
  /** Playback speed of the animation (1 = as drawn; lower is slower) */
  speed: 0.7,
  /** Pause once the animation ended its cycle and the site is ready */
  holdMs: 220,
  /** Quick and subtle fade of the animation */
  lottieFadeMs: 220,
  /** Fade of the background into the site */
  backgroundFadeMs: 460,
  /** After this long the site is shown even if something is still loading (20 s × 1.3 = 26 s) */
  maxWaitMs: TIMEOUTS_MS.clientSplash,
} as const;

/** Countdowns of the steps (D:HH:MM) are refreshed on every minute boundary */
export const TIMERS = {
  /** Countdowns longer than this many days show only the days */
  maxDaysDetailed: 99,
} as const;

/** Settings folders (collapsed or expanded, remembered per account) */
export const SETTINGS_FOLDERS = ['appearance', 'language', 'notifications', 'plan', 'shortcuts', 'files', 'apps', 'account', 'about'] as const;
export type SettingsFolder = (typeof SETTINGS_FOLDERS)[number];
/** Folders expanded the first time */
export const SETTINGS_OPEN_BY_DEFAULT: readonly SettingsFolder[] = ['appearance'];

/** Diagram rendering */
export const DIAGRAM_PERF = {
  /** Stations and tracks outside the visible area (plus this margin, in screens) are not drawn */
  cullMarginScreens: 0.6,
  /** Plans with fewer stations are always drawn whole (culling has a cost too) */
  cullMinNodes: 120,
  /**
   * AP2_CARGA_FLUIDA: archiving or bringing back a line animates through extra layouts of the whole
   * plan; from this many stations the new layout is shown at once (each extra layout of a plan with
   * thousands of steps would keep the page busy)
   */
  animateLayoutMaxNodes: 400,
  /**
   * AP2_CARGA_FLUIDA: from this many visible steps the layout is computed in slices of about
   * sliceLayoutMs, giving the browser a turn between them, so the page keeps answering (it never asks
   * to wait or to close the tab) while a plan with thousands of steps is laid out. Meanwhile the
   * diagram keeps its previous layout, or says that it is being prepared the first time.
   */
  sliceLayoutNodes: 300,
  sliceLayoutMs: 12,
  /** Below this zoom, stations are drawn as their outline only (their badge, icon and texts would be specks) */
  farTextZoom: 0.32,
  /**
   * APP_DIAGRAMA_RENDIMIENTO. During a gesture the SVG layers are not drawn again: the compositor
   * moves and scales them. Each layer is larger than the screen by this share of its width and
   * height on every side (room for the gesture before the layers must be drawn again).
   */
  stagePad: 0.2,
  /** The layers are drawn again (sharp) once a gesture has zoomed by more than this factor */
  stageMaxScale: 1.6,
  /** The layers are drawn again at the new view once it stopped changing for this long (ms) */
  settleMs: 140,
  /** Frames per second of the canvas effects (slow, small movements: more would only cost) */
  fxFps: 30,
  /** Above this average cost of a frame of the canvas effects (ms), they run at half rate */
  fxFrameBudgetMs: 6,
} as const;

/** Halos (pulses) of the steps that can be done, as the CSS animation «halo» draws them (rem, ms) */
export const HALO_FX = {
  plain: { widthRem: 0.25, durationMs: 2200, staticOpacity: 0.55 },
  next: { widthRem: 0.35, durationMs: 2200, staticOpacity: 0.9 },
  upcoming: { widthRem: 0.45, durationMs: 1400, staticOpacity: 0.55 },
  roadblock: { widthRem: 0.45, durationMs: 1600, staticOpacity: 0.55 },
  /** Opacity at the start of a pulse, growth at its end, and share of the period it lasts */
  peakOpacity: 0.75,
  growth: 0.12,
  fadeAt: 0.7,
  /** Easing of the pulse (the --ease-emph curve of the CSS) */
  ease: [0.2, 0, 0, 1],
} as const;
