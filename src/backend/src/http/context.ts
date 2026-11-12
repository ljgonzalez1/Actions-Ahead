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
  /** Read-only links to some tabs (APP_COMPARTIR) */
  shares: Shares;
  notes: Notes;
  /** v0.8.3 · devices of the accounts and their view preferences (AP2_DISPOSITIVO_UUID) */
  devices: Devices;
  /** v0.8.3 · anchors of the six-hour rule and the reconciliation hello (AP2_OFFLINE_SINCRONIZAR) */
  anchors: SyncAnchors;
  /** Key the gateway sends with every request (null: not checked) */
  gatewayKey: string | null;
  /** v0.8.3 · who this API is: its identity, the proofs and the media keys (AP2_API_CADENA) */
  identity: ApiIdentity;
  /** v0.8.3 · the network lists in force: .env and the administration (AP2_RED_PANEL) */
  network: NetworkSettings;
  /** The PostgreSQL backup panel (AP2_BACKUP_*) and its retention list for the S3 purge */
  pgBackup: BackupService;
  /** Write barrier of a restore, shared by every replica (AP2_BACKUP_RESTAURAR) */
  maintenance: MaintenanceGate;
  /** v0.8.3 services: the catalog of stored objects and its purge (AP2_S3_*) */
  storage: StorageCatalog;
  purge: StoragePurge;
  /** Profile pictures (AP2_AVATAR_*) */
  avatars: Avatars;
  /** Mail settings of the panel, the outbox and the e-mails of the app (AP2_CORREO_*) */
  mailSettings: MailSettings;
  outbox: MailOutbox;
  mail: AccountMail;
  messages: AdminMessages;
  /** Password recovery by e-mail (AP2_RECUPERAR_CONTRASENA) */
  recovery: PasswordRecovery;
  /** v0.8.3 · forced states and timer actions with their audit (AP2_FORZAR_ESTADO, AP2_TIMERS_FORZAR) */
  transitions: Transitions;
  /** v0.8.3 · timers completed by the server, one durable job per cycle (AP2_TIMERS_AUTO) */
  timers: TimerJobs;
  /** v0.8.3 · search documents of the steps (AP2_BUSCADOR_INDICE) */
  search: Search;
  /** v0.8.3 · drafts of the assistant document (AP2_DOC_BORRADORES) */
  drafts: Drafts;
  /** v0.8.3 · reminders per occurrence, sent by Web Push (AP2_REC_NOTIFICAR, AP2_PUSH_ENVIAR) */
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
     * key «?media=» of an app that talks to the API on another origin (AP2_API_CADENA)
     */
    media?: boolean;
  }
}

/** The signed-in account of a route that requires one */
export function userOf(req: { user: UserRow | null }): UserRow {
  if (!req.user) throw new Error('Route without a session');
  return req.user;
}
