import type { ApiIdentity } from '../services/apiIdentity.ts';
import type { NetworkSettings } from '../services/network.ts';
import type { Log } from '../bootstrap.ts';
import type { ServerConfig } from '../config/env.ts';
import type { Db } from '../db/connection.ts';
import type { BackupService } from '../backup/service.ts';
import type { Accounts, UserRow } from '../services/accounts.ts';
import type { Attachments } from '../services/attachments/service.ts';
import type { Audit } from '../services/audit.ts';
import type { Docs } from '../services/docs.ts';
import type { IpStats } from '../services/ipStats.ts';
import type { LocaleService } from '../services/localeService.ts';
import type { MaintenanceGate } from '../services/maintenance.ts';
import type { Notifications } from '../services/notifications.ts';
import type { Ops } from '../services/ops.ts';
import type { Notes } from '../services/notes.ts';
import type { Shares } from '../services/shares.ts';
import type { Plans } from '../services/plans.ts';
import type { Transitions } from '../services/transitions.ts';
import type { TimerJobs } from '../services/timers.ts';
import type { Search } from '../services/search.ts';
import type { Drafts } from '../services/drafts.ts';
import type { Reminders } from '../services/reminders.ts';
import type { Trim } from '../services/trim.ts';
import type { Devices } from '../services/devices.ts';
import type { SyncAnchors } from '../services/syncAnchor.ts';
import type { AccountMail } from '../services/accountMail.ts';
import type { Avatars } from '../services/avatars.ts';
import type { AdminMessages } from '../services/mail/messages.ts';
import type { MailOutbox } from '../services/mail/outbox.ts';
import type { MailSettings } from '../services/mail/settings.ts';
import type { ErrorReports } from '../services/errorReports.ts';
import type { PasswordRecovery } from '../services/passwordRecovery.ts';
import type { StorageCatalog } from '../services/storage/catalog.ts';
import type { StoragePurge } from '../services/storage/purge.ts';

/** What the routes need (built once at start-up) */
export interface AppDeps {
  cfg: ServerConfig;
  db: Db;
  log: Log;
  accounts: Accounts;
  plans: Plans;
  attachments: Attachments;
  audit: Audit;
  ipStats: IpStats;
  push: Notifications;
  docs: Docs;
  trim: Trim;
  locales: LocaleService;
  /** Changes that can be asked about (X-Op-Id) */
  ops: Ops;
  /** Read-only links to some tabs (REQ_SHARE) */
  shares: Shares;
  notes: Notes;
  /** Devices of the accounts and their view preferences (REQ_DEVICE_UUID) */
  devices: Devices;
  /** Anchors of the six-hour rule and the reconciliation hello (REQ_OFFLINE_SYNC) */
  anchors: SyncAnchors;
  /** Key the gateway sends with every request (null: not checked) */
  gatewayKey: string | null;
  /** Who this API is: its identity, the proofs and the media keys (REQ_API_CHAIN) */
  identity: ApiIdentity;
  /** The network lists in force:.env and the administration (REQ_NETWORK_PANEL) */
  network: NetworkSettings;
  /** The PostgreSQL backup panel (REQ_BACKUP_*) and its retention list for the S3 purge */
  pgBackup: BackupService;
  /** Write barrier of a restore, shared by every replica (REQ_BACKUP_RESTORE) */
  maintenance: MaintenanceGate;
  /** Services: the catalog of stored objects and its purge (REQ_S3_*) */
  storage: StorageCatalog;
  purge: StoragePurge;
  /** Profile pictures (REQ_AVATAR_*) */
  avatars: Avatars;
  /** Mail settings of the panel, the outbox and the e-mails of the app (REQ_MAIL_*) */
  mailSettings: MailSettings;
  outbox: MailOutbox;
  mail: AccountMail;
  messages: AdminMessages;
  /** Password recovery by e-mail (REQ_RECOVER_PASSWORD) */
  recovery: PasswordRecovery;
  /** Errors: always logged; the important and critical ones e-mailed to the administrator (ERROR_REPORTS) */
  errorReports: ErrorReports;
  /** Forced states and timer actions with their audit (REQ_FORCE_STATE, REQ_TIMERS_FORCE) */
  transitions: Transitions;
  /** Timers completed by the server, one durable job per cycle (REQ_TIMERS_AUTO) */
  timers: TimerJobs;
  /** Search documents of the steps (REQ_SEARCH_INDEX) */
  search: Search;
  /** Drafts of the assistant document (REQ_DOC_DRAFTS) */
  drafts: Drafts;
  /** Reminders per occurrence, sent by Web Push (REQ_RECURRENCE_NOTIFY, REQ_PUSH_SEND) */
  reminders: Reminders;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Signed-in account (null on public routes without a session) */
    user: UserRow | null;
    /** Identifier of the change (X-Op-Id) on routes of changes; null otherwise */
    opId: string | null;
  }
  interface FastifyContextConfig {
    /** Route without a session */
    public?: boolean;
    /** Who may call the route (default: users; the administrator only manages accounts) */
    roles?: 'admin' | 'user' | 'any';
    /** A change that can be asked about with «X-Op-Id» (its writes go through withAccount) */
    op?: boolean;
    /**
     * A picture or file read by an address (<img>, a link): besides the session it accepts the short
     * key «?media=» of an app that talks to the API on another origin (REQ_API_CHAIN)
     */
    media?: boolean;
  }
}

/** The signed-in account of a route that requires one */
export function userOf(req: { user: UserRow | null }): UserRow {
  if (!req.user) throw new Error('Route without a session');
  return req.user;
}
