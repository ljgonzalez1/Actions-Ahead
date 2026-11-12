import type { CalendarGroup, HourCyclePref, SettingsFolder, SetupStep, TextSize, UiSize } from '@plan/config';
import type { ActivityKeep, AdminUser, ApiErrorCode, AttachmentMeta, AuditEntry, BackupInfo, CompiledPlan, Evaluation, IpRow, Issue, IssueParams, PlanDefinition, PublicConfig, SessionUser, StorageUsage, TabInfo, TrimPreview, VersionedLineState, VersionedRecord } from '@plan/core';
import type { PlanDocument } from '@plan/core/file';

/** Replace the whole plan, or modify the current one (APP_RUTAS_REEMPLAZAR_MODIFICAR) */
export type PlanRoute = 'replace' | 'modify';

/** Application state. Views read it; the controllers in app/ change it. */

export type View = 'diagram' | 'board' | 'calendar';
/** Sections of the side bar (left) */
export type Section = 'next' | 'dates' | 'legend' | 'archive' | 'files' | 'notes' | 'settings';
export type Theme = 'system' | 'light' | 'dark';
export type CalendarMode = 'month' | 'week' | 'list';

/** Preferences: the account keeps them (every device); this device keeps a copy to paint at once */
export interface Prefs {
  theme: Theme;
  celebrate: boolean;
  calendarMode: CalendarMode;
  /** Groups of events the calendar hides (none by default) */
  calendarHide: CalendarGroup[];
  localReminders: boolean;
  /** Collapsed settings folders */
  folders: Partial<Record<SettingsFolder, boolean>>;
  /** Main view on phones */
  phoneView: View;
  /** Open tab (null = the main tab, with every line) */
  tab: string | null;
  /** Text size on phones and on computers/tablets (TEXT_SIZES) */
  textPhone: TextSize;
  textDesktop: TextSize;
  /** Interface size on phones and on computers/tablets (UI_SIZES), apart from the text size */
  uiPhone: UiSize;
  uiDesktop: UiSize;
  /** 12 or 24 hours («auto»: the device's own format) */
  hourCycle: HourCyclePref;
  /** First steps of the account still to do (null: none) */
  setup: SetupStep | null;
}

/** Preferences of this screen only */
export interface DeviceState {
  sidebarOpen: boolean;
  view: View;
}

export interface Snack {
  id: number;
  message: string;
  action?: { label: string; run: () => void };
  tone?: 'neutral' | 'error' | 'warn';
}

/** An error explained in layers: for people (localized by code), developers and assistants */
export interface ErrorInfo {
  code: ApiErrorCode | 'unknown';
  params: IssueParams;
  message: string;
  detail?: string;
  llm?: string;
  issues?: Issue[];
}

/**
 * v0.8.1 (editor area): a new step from any context — the calendar's «Crear evento», a menu, the board.
 * See `views/editor/createNode.ts` (`openCreateNode`).
 */
export interface CreateNodeRequest {
  /** Local day YYYY-MM-DD (month view: an all-day event on that day) */
  date?: string;
  /** Local time HH:MM (week and day views: the start of the slot) */
  time?: string;
  /** End of the selected slot or range (a range across midnight keeps both days) */
  endDate?: string;
  endTime?: string;
  allDay?: boolean;
  /** Duration of the slot in minutes (kept as the step's duration, never as a window) */
  durationMin?: number;
  /** IANA zone of the place it was opened from; converted to this device's wall time when different */
  zone?: string;
  /** The line the context identifies (null or absent: the form asks) */
  lineUid?: string | null;
  /** The tab open in that context (its lines are offered first) */
  tabUid?: string | null;
  /** The box (group) it goes into */
  groupUid?: string | null;
  title?: string;
  /** Where to come back after saving or closing */
  returnTo?: { view: View; onCreated?: (r: { uid: string; key: string | null; lineUid: string; queued: boolean }) => void; onClosed?: () => void };
}

/** What an editor edits; `tab` opens it at a section (the files of a line, from its menu) */
export type EditorTarget = { kind: 'step'; uid: string; tab?: 'files' | 'state' } | { kind: 'line'; uid: string; tab?: 'files' } | { kind: 'plan' } | { kind: 'create'; request: CreateNodeRequest } | { kind: 'group'; uid: string | null; parent?: string | null };

export type Dialog =
  | { kind: 'error'; title: string; error: ErrorInfo }
  | { kind: 'confirm'; title: string; message: string; confirm: string; danger?: boolean; onConfirm: () => void | Promise<void> }
  | { kind: 'conflict' }
  | { kind: 'late'; nodeId: string; title: string; since: string; reason: 'late' | 'deadline' }
  | { kind: 'archive'; lineUid: string; name: string }
  /**
   * v0.8.1 · the single AI flow (robot button of the side bar): edit or replace the plan, the request
   * with its draft, one Word document, and the import of the assistant's answer. `start` opens it on
   * a route (the empty plan's «create with an assistant»)
   */
  | { kind: 'ai'; start?: PlanRoute | null }
  /** v0.8.1 · the direct upload of YAML from Options (validated and previewed), on a route chosen inside */
  | { kind: 'yamlImport'; route?: PlanRoute | null }
  | { kind: 'input'; nodeId: string }
  | { kind: 'language'; first: boolean }
  /** The text and interface sizes of both kinds of screen, with previews (first: a step of a new account) */
  | { kind: 'sizes'; first: boolean }
  /** The tour of the app (first: it opened by itself for a new account) */
  | { kind: 'tutorial'; first: boolean }
  | { kind: 'password' }
  | { kind: 'profile'; required: boolean }
  /** The install guide; `reason`: why the browser's own window did not open (v0.8.1 AP2_PWA_PROMPT) */
  | { kind: 'install'; reason?: 'installed' | 'unavailable' | 'error' }
  | { kind: 'issues' }
  | { kind: 'viewer'; uid: string; list: string[] }
  | { kind: 'wizard'; mode: 'step' | 'line'; line: string | null }
  | { kind: 'tab'; uid: string | null }
  | { kind: 'lineTabs'; lineUid: string }
  | { kind: 'deleteStep'; uid: string }
  | { kind: 'deleteLine'; uid: string }
  | { kind: 'storage' }
  | { kind: 'reload' }
  /** Theme and text size (the administration, which has no settings panel) */
  | { kind: 'appearance' }
  /** The lines of a tab: any line can be added (archived ones at the end) */
  | { kind: 'tabLines'; tabUid: string }
  /** Read-only links to some tabs (APP_COMPARTIR); `tab`: the tab chosen to start with */
  | { kind: 'share'; tab: string | null };

export interface PlanMeta {
  rev: number;
  hash: string;
  updatedAt: string;
  planUid: string;
  backup: BackupInfo | null;
}

/** The plan as the client uses it (compiled from the stored document) */
export interface PlanData {
  document: PlanDocument;
  definition: PlanDefinition;
  plan: CompiledPlan;
  issues: Issue[];
}

export interface AdminState {
  users: AdminUser[];
  audit: AuditEntry[] | null;
  /** What the rolling log keeps (AP2_LOG_RODANTE) */
  auditKeep: ActivityKeep | null;
  ips: IpRow[] | null;
  trim: TrimPreview | null;
  loading: boolean;
}

/**
 * Why there is no plan on the screen at start (v0.8.1, section 3): the screen explains it and offers to
 * try again. first-visit: no copy on this device yet · evicted: the browser deleted the copy ·
 * corrupt: the copy cannot be read · incompatible: written by a newer version · unreachable /
 * captive: the server cannot be reached (or a network portal answers instead) · denied: the server
 * refuses this account · slow: nothing answered in time · storage: the device keeps nothing
 */
export type OfflineProblem = 'first-visit' | 'evicted' | 'corrupt' | 'incompatible' | 'unreachable' | 'captive' | 'denied' | 'slow';

/** Review of the queue: why it is not sent automatically (see app/offline/vault.ts ReviewReason) */
export type OfflineReview = 'stale' | 'missing-anchor' | 'invalid-anchor' | 'scope' | 'epoch' | 'clock' | 'account' | 'plan' | 'device' | 'version' | 'permission';

/** Working without a connection (AP2_OFFLINE_ABRIR, AP2_OFFLINE_COLA, AP2_OFFLINE_SINCRONIZAR) */
export interface OfflineState {
  /** Where the plan on the screen comes from: the server, or the copy kept on this device */
  source: 'server' | 'local' | null;
  /** When the server confirmed the copy on the screen (its clock) */
  copyAt: string | null;
  /** Changes saved on this device and not confirmed yet (this account and plan) */
  pending: number;
  /** idle · syncing (sending the queue) · waiting (it will try again) · conflict (the first one needs a decision) · review (not sent automatically) · elsewhere (another tab sends it) */
  queue: 'idle' | 'syncing' | 'waiting' | 'conflict' | 'review' | 'elsewhere';
  review: OfflineReview | null;
  /** Time without confirmed access measured by the server when the queue went to review (null: not verifiable) */
  reviewElapsedMs: number | null;
  problem: OfflineProblem | null;
  /** Uids of the steps with changes saved only on this device */
  localUids: Readonly<Record<string, true>>;
  /** ok · memory (nothing survives a reload) · quota (the device is full) */
  storage: 'ok' | 'memory' | 'quota';
  /** Bringing the plan up to date after the connection came back */
  refreshing: boolean;
}

export interface AppState {
  /** v0.8.1 · working without a connection */
  offline: OfflineState;
  /** starting → (splash) → ready */
  boot: 'starting' | 'ready';
  config: PublicConfig | null;
  /** undefined = not known yet; null = signed out */
  session: SessionUser | null | undefined;
  /** Connection with the API */
  conn: 'live' | 'offline' | 'checking';
  /** Small notice: no contact with the server for 30 s, or contact again (APP_AVISO_CONEXION) */
  connNotice: 'lost' | 'recovered' | null;
  meta: PlanMeta | null;
  data: PlanData | null;
  nodes: Record<string, VersionedRecord>;
  lines: Record<string, VersionedLineState>;
  tabs: TabInfo[];
  lineTabs: Record<string, string[]>;
  attachments: AttachmentMeta[];
  storage: StorageUsage | null;
  /** Head of the change log this client applied */
  head: { seq: number; hash: string } | null;
  /** Changes waiting for the server's confirmation (step uid → what) */
  busy: Record<string, 'check' | 'edit' | 'upload'>;
  /** A long change (YAML upload, restore…) in progress: the whole screen waits */
  working: string | null;
  prefs: Prefs;
  device: DeviceState;
  section: Section | null;
  /** Selected step (key) and whether its sheet is open */
  selected: string | null;
  sheetOpen: boolean;
  /** Section the sheet was opened from (its list): the sheet offers to go back to it (APP_VOLVER) */
  sheetFrom: Section | null;
  focus: { id: string; zoom: boolean; seq: number } | null;
  dialog: Dialog | null;
  editor: EditorTarget | null;
  snack: Snack | null;
  nowMs: number;
  fitSeq: number;
  pushEnabled: boolean;
  installPrompt: boolean;
  updateReady: boolean;
  celebrate: { id: number; lines: string[] } | null;
  admin: AdminState | null;
  /** A shared link is being viewed (read only, no session: APP_LECTURA) */
  share: ShareState | null;
}

/** The view of a shared link */
export interface ShareState {
  token: string;
  status: 'loading' | 'ready' | 'gone';
  label: string | null;
  expiresAt: string | null;
  /** The whole plan (main tab) or some tabs */
  all: boolean;
  /** Line of the anonymous steps that stand for what is outside the link (always hidden) */
  hiddenLine: string | null;
}

/** Derived data, memoized by the inputs (see app/plan.ts) */
export interface Derived {
  plan: CompiledPlan | null;
  ev: Evaluation | null;
}
