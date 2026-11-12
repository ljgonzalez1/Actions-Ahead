import { DEVICES, EVENT_CATEGORIES, OFFLINE_SYNC, TAB_LIMITS, UID_PATTERN } from '@plan/config';

/**
 * View preferences of one device for one plan (AP2_VISTA_DISPOSITIVO, AP2_TABLERO_MOVIL_MEMORIA):
 * what this installation shows, apart from the content of the plan that every device shares.
 * Changing a tab or a view on a device never changes another device of the same account.
 *
 * The record is versioned on its own (account + plan + device) and checked field by field with
 * the same function in the browser (before sending) and in the API (on receipt). Unknown keys are
 * dropped; a value out of range falls back to its default, so a record written by a newer version
 * never breaks an older one.
 *
 * Adding a preference: add the key to `DevicePrefs`, its default to `DEVICE_PREFS_DEFAULT` and its
 * check to `CHECKS`; the client API (app/device.ts: getDevicePref / setDevicePref) picks it up.
 */

/** The views of a plan, in the order of the side bar: the Kanban and the board by line are two views (v0.8.3) */
export const DEVICE_VIEWS = ['diagram', 'kanban', 'board', 'calendar'] as const;
export type DeviceView = (typeof DEVICE_VIEWS)[number];
export const CALENDAR_MODES = ['month', 'week', 'list'] as const;
export type DeviceCalendarMode = (typeof CALENDAR_MODES)[number];
export const CALENDAR_SUMMARIES = ['full', 'real'] as const;
export type CalendarSummary = (typeof CALENDAR_SUMMARIES)[number];
/** Categories a stored «hide» list may name */
const HIDE_TOKENS: ReadonlySet<string> = new Set(EVENT_CATEGORIES);

/** Key of a plan tab in the maps below: «main» (every line) or the uid of the tab */
export const MAIN_TAB_KEY = 'main';

export interface DiagramCamera {
  /** Zoom factor */
  k: number;
  /** Translation of the camera (px of the diagram) */
  x: number;
  y: number;
}

/** The board by line (the «Tablero» view) */
export interface BoardMemory {
  /** Filter of the board by lines: «todo», «all», «done»… */
  filter?: string;
  /** Uid of the line (column) in view on phones */
  lane?: string;
}

/** The Kanban (its own view since v0.8.3) */
export interface KanbanMemory {
  /** Column of the Kanban in view on phones («todo», «doing», «done», «closed») */
  column?: string;
}

export interface CalendarMemory {
  mode?: DeviceCalendarMode;
  /** Day the calendar shows (YYYY-MM-DD, the device's calendar) */
  cursor?: string;
  /** Days of a custom range (list mode) */
  rangeDays?: number;
  /** v0.8.3 views (AP2_CALENDARIO_REAL): «full» (Completo) or «real» (Resumido real) */
  summary?: CalendarSummary;
  /** v0.8.3 views: categories of the classification the calendar hides on this device */
  hide?: string[];
}

export interface DevicePrefs {
  /** Open tab of the plan (null: the main tab, with every line) */
  tab: string | null;
  /** Main view */
  view: DeviceView;
  /** Camera of the diagram per plan tab (key: MAIN_TAB_KEY or the tab uid) */
  camera: Record<string, DiagramCamera>;
  /** Filter and line in view of the board by line, per plan tab */
  board: Record<string, BoardMemory>;
  /** Column of the Kanban in view on phones, per plan tab */
  kanban: Record<string, KanbanMemory>;
  calendar: CalendarMemory;
  /** Mode of the editors («simple», «advanced»…: a short token chosen by the editor) */
  editorMode: string | null;
  /** Ordering of the lines of the lists («priority», «name»…: a short token) */
  lineOrder: string | null;
  /** Side bar open (computers) */
  sidebarOpen: boolean | null;
  /** Section of the side panel that was open (a short token) */
  section: string | null;
}

export type DevicePrefKey = keyof DevicePrefs;

export const DEVICE_PREFS_DEFAULT: Readonly<DevicePrefs> = Object.freeze({
  tab: null,
  view: 'diagram',
  camera: {},
  board: {},
  kanban: {},
  calendar: {},
  editorMode: null,
  lineOrder: null,
  sidebarOpen: null,
  section: null,
});

/** A short token of a view (filters, modes, orderings, sections) */
const TOKEN = /^[a-z][a-zA-Z0-9-]{0,31}$/;
const ISO_DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
/** Entries of a per-tab map: every tab plus the main one */
const TAB_ENTRIES_MAX = TAB_LIMITS.tabs + 1;
const ZOOM_MIN = 0.01;
const ZOOM_MAX = 50;
const CAMERA_MAX = 1e7;
const RANGE_DAYS_MAX = 3660;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isTabKey = (k: string): boolean => k === MAIN_TAB_KEY || UID_PATTERN.test(k);
const finite = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const token = (v: unknown): string | null => (typeof v === 'string' && TOKEN.test(v) ? v : null);

function checkCamera(v: unknown): DiagramCamera | undefined {
  if (!isRecord(v) || !finite(v['k'], ZOOM_MIN, ZOOM_MAX) || !finite(v['x'], -CAMERA_MAX, CAMERA_MAX) || !finite(v['y'], -CAMERA_MAX, CAMERA_MAX)) return undefined;
  return { k: v['k'], x: v['x'], y: v['y'] };
}

function checkBoard(v: unknown): BoardMemory | undefined {
  if (!isRecord(v)) return undefined;
  const out: BoardMemory = {};
  const filter = token(v['filter']);
  if (filter) out.filter = filter;
  if (typeof v['lane'] === 'string' && UID_PATTERN.test(v['lane'])) out.lane = v['lane'];
  return out.filter || out.lane ? out : undefined;
}

function checkKanban(v: unknown): KanbanMemory | undefined {
  if (!isRecord(v)) return undefined;
  const column = token(v['column']);
  return column ? { column } : undefined;
}

/** A map keyed by plan tab, each value checked (bad entries are dropped) */
function checkTabMap<T>(v: unknown, check: (x: unknown) => T | undefined): Record<string, T> {
  const out: Record<string, T> = {};
  if (!isRecord(v)) return out;
  let n = 0;
  for (const [k, x] of Object.entries(v)) {
    if (n >= TAB_ENTRIES_MAX) break;
    if (FORBIDDEN_KEYS.has(k) || !isTabKey(k)) continue;
    const ok = check(x);
    if (ok === undefined) continue;
    out[k] = ok;
    n++;
  }
  return out;
}

function checkCalendar(v: unknown): CalendarMemory {
  const out: CalendarMemory = {};
  if (!isRecord(v)) return out;
  const mode = v['mode'];
  if (typeof mode === 'string' && (CALENDAR_MODES as readonly string[]).includes(mode)) out.mode = mode as DeviceCalendarMode;
  if (typeof v['cursor'] === 'string' && ISO_DAY.test(v['cursor'])) out.cursor = v['cursor'];
  if (finite(v['rangeDays'], 1, RANGE_DAYS_MAX) && Number.isInteger(v['rangeDays'])) out.rangeDays = v['rangeDays'];
  const summary = v['summary'];
  if (typeof summary === 'string' && (CALENDAR_SUMMARIES as readonly string[]).includes(summary)) out.summary = summary as CalendarSummary;
  if (Array.isArray(v['hide'])) out.hide = [...new Set(v['hide'].filter((x): x is string => typeof x === 'string' && HIDE_TOKENS.has(x)))];
  return out;
}

type Checks = { [K in DevicePrefKey]: (v: unknown) => DevicePrefs[K] | undefined };

const CHECKS: Checks = {
  tab: (v) => (v === null ? null : typeof v === 'string' && UID_PATTERN.test(v) ? v : undefined),
  view: (v) => (typeof v === 'string' && (DEVICE_VIEWS as readonly string[]).includes(v) ? (v as DeviceView) : undefined),
  camera: (v) => checkTabMap(v, checkCamera),
  board: (v) => checkTabMap(v, checkBoard),
  kanban: (v) => checkTabMap(v, checkKanban),
  calendar: (v) => checkCalendar(v),
  editorMode: (v) => (v === null ? null : (token(v) ?? undefined)),
  lineOrder: (v) => (v === null ? null : (token(v) ?? undefined)),
  sidebarOpen: (v) => (v === null || typeof v === 'boolean' ? v : undefined),
  section: (v) => (v === null ? null : (token(v) ?? undefined)),
};

export const DEVICE_PREF_KEYS = Object.keys(CHECKS) as DevicePrefKey[];

/** One value checked (undefined: not valid, the caller keeps what it had) */
export function checkDevicePref<K extends DevicePrefKey>(key: K, value: unknown): DevicePrefs[K] | undefined {
  return CHECKS[key](value);
}

/** Any input → valid preferences (every field present; unknown or bad values → their default) */
export function sanitizeDevicePrefs(raw: unknown, base: Readonly<DevicePrefs> = DEVICE_PREFS_DEFAULT): DevicePrefs {
  const out: DevicePrefs = { ...base, camera: { ...base.camera }, board: { ...base.board }, kanban: { ...base.kanban }, calendar: { ...base.calendar } };
  if (!isRecord(raw)) return out;
  for (const key of DEVICE_PREF_KEYS) {
    if (!(key in raw)) continue;
    const ok = CHECKS[key](raw[key]);
    if (ok !== undefined) (out as unknown as Record<string, unknown>)[key] = ok;
  }
  return out;
}

/** Size of a record as the API stores it (JSON text) */
export const devicePrefsBytes = (p: DevicePrefs): number => new TextEncoder().encode(JSON.stringify(p)).length;

/** Whether a record fits (DEVICE_PREFS_MAX_BYTES): a larger one is refused rather than cut */
export const devicePrefsFit = (p: DevicePrefs): boolean => devicePrefsBytes(p) <= OFFLINE_SYNC.devicePrefsMaxBytes;

/** A device identifier as crypto.randomUUID() makes it (lowercase v4) */
export const isDeviceUuid = (v: unknown): v is string => typeof v === 'string' && DEVICES.uuidPattern.test(v);
