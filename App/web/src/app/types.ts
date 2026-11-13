import type { CalendarGroup, HourCyclePref, SettingsFolder, SetupStep, TextSize, UiSize } from '@plan/config';
import type {
  AdminUser,
  ApiErrorCode,
  AttachmentMeta,
  AuditEntry,
  BackupInfo,
  CompiledPlan,
  Evaluation,
  IpRow,
  Issue,
  IssueParams,
  PlanDefinition,
  OfflineAnchor,
  PublicConfig,
  SessionUser,
  StorageUsage,
  TabInfo,
  TrimPreview,
  UploadFileBody,
  UploadPreviewResponse,
  VersionedLineState,
  VersionedRecord,
} from '@plan/core';
import type { PlanDocument } from '@plan/core/file';
import type { DiagramPreferences } from './diagramPreferences.ts';
import type { NodeSearch } from './nodeIndex.ts';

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
  tab?: string | null;
  kanban?: boolean;
  advancedEditor?: boolean;
  diagram?: DiagramPreferences;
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

/** What an editor edits; `tab` opens it at a section (the files of a line, from its menu) */
export type EditorTarget = { kind: 'step'; uid: string; tab?: 'files' } | { kind: 'line'; uid: string; tab?: 'files' } | { kind: 'plan' };

export type Dialog =
  | { kind: 'error'; title: string; error: ErrorInfo }
  | { kind: 'confirm'; title: string; message: string; confirm: string; danger?: boolean; onConfirm: () => void | Promise<void> }
  | { kind: 'conflict' }
  | { kind: 'offline-review' }
  | { kind: 'late'; nodeId: string; title: string; since: string; reason: 'late' | 'deadline' }
  | { kind: 'correction'; uid: string; target: import('@plan/core').CorrectionTarget }
  | { kind: 'archive'; lineUid: string; name: string }
  /** The files chosen, shown before they are sent (APP_YAML_ADJUNTOS) */
  | { kind: 'yamlFiles'; route: PlanRoute; files: File[]; problem?: ErrorInfo }
  /** What an upload would change, and its confirmation (two for a replacement of a plan with content) */
  | { kind: 'upload'; route: PlanRoute; files: UploadFileBody[]; preview: UploadPreviewResponse; problem?: ErrorInfo }
  /** The two routes of a whole plan; `via` tells which entry opened it (an assistant or YAML) */
  | { kind: 'routes'; via: 'ai' | 'yaml' }
  /** The document for an assistant, for one route */
  | { kind: 'assistant'; route: PlanRoute }
  | { kind: 'input'; nodeId: string }
  | { kind: 'language'; first: boolean }
  /** The text and interface sizes of both kinds of screen, with previews (first: a step of a new account) */
  | { kind: 'sizes'; first: boolean }
  /** The tour of the app (first: it opened by itself for a new account) */
  | { kind: 'tutorial'; first: boolean }
  | { kind: 'password' }
  | { kind: 'profile'; required: boolean }
  | { kind: 'install' }
  | { kind: 'issues' }
  | { kind: 'viewer'; uid: string; list: string[] }
  | { kind: 'wizard'; mode: 'step' | 'line'; line: string | null; date?: string; time?: string; connection?: import('@plan/core/edit').ConnectionRef }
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
  ips: IpRow[] | null;
  trim: TrimPreview | null;
  loading: boolean;
}

export interface AppState {
  /** starting → (splash) → ready */
  boot: 'starting' | 'ready';
  signingOut: boolean;
  choosingTab: boolean;
  config: PublicConfig | null;
  /** undefined = not known yet; null = signed out */
  session: SessionUser | null | undefined;
  /** Connection with the API */
  conn: 'live' | 'offline' | 'checking';
  offlineSavedAt: number | null;
  offlineCacheProblem: import('./offline.ts').OfflineCacheProblem | null;
  offlineAnchor: OfflineAnchor | null;
  offlineCount: number;
  offlineReview: boolean;
  offlineProjection: Record<string, VersionedRecord>;
  offlineBaseData: PlanData | null;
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
  search: (NodeSearch & { planUid: string }) | null;
  /** Selected step (key) and whether its sheet is open */
  selected: string | null;
  multiSelection: string[];
  sheetOpen: boolean;
  /** Section the sheet was opened from (its list): the sheet offers to go back to it (APP_VOLVER) */
  sheetFrom: Section | null;
  focus: { id: string; zoom: boolean; seq: number; reveal?: boolean } | null;
  dialog: Dialog | null;
  editor: EditorTarget | null;
  snack: Snack | null;
  nowMs: number;
  fitSeq: number;
  pushEnabled: boolean;
  pushUpdating: boolean;
  installPrompt: boolean;
  installedApp: boolean;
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
