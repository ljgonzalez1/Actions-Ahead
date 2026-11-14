import type { Log } from '../bootstrap.ts';
import type { AdminSmtp } from '../services/adminSmtp.ts';
import type { ServerConfig } from '../config/env.ts';
import type { Db } from '../db/connection.ts';
import type { Accounts, UserRow } from '../services/accounts.ts';
import type { Avatars } from '../services/avatars.ts';
import type { Attachments } from '../services/attachments/service.ts';
import type { Audit } from '../services/audit.ts';
import type { Avatars } from '../services/avatars.ts';
import type { BackupFiles } from '../services/backups.ts';
import type { Docs } from '../services/docs.ts';
import type { IpStats } from '../services/ipStats.ts';
import type { LocaleService } from '../services/localeService.ts';
import type { MailOutbox } from '../services/mailOutbox.ts';
import type { Notifications } from '../services/notifications.ts';
import type { Ops } from '../services/ops.ts';
import type { Notes } from '../services/notes.ts';
import type { AssistantDrafts } from '../services/assistantDrafts.ts';
import type { Shares } from '../services/shares.ts';
import type { SmtpSettings } from '../services/smtpSettings.ts';
import type { Plans } from '../services/plans.ts';
import type { Trim } from '../services/trim.ts';

/** What the routes need (built once at start-up) */
export interface AppDeps {
  cfg: ServerConfig;
  db: Db;
  smtp: AdminSmtp;
  log: Log;
  accounts: Accounts;
  avatars: Avatars;
  plans: Plans;
  attachments: Attachments;
  audit: Audit;
  ipStats: IpStats;
  push: Notifications;
  docs: Docs;
  trim: Trim;
  backups: BackupFiles;
  locales: LocaleService;
  /** Changes that can be asked about (X-Op-Id) */
  ops: Ops;
  /** Read-only links to some tabs (APP_COMPARTIR) */
  shares: Shares;
  notes: Notes;
  assistantDrafts: AssistantDrafts;
  /** Key the gateway sends with every request (null: not checked) */
  gatewayKey: string | null;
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
  }
}

/** The signed-in account of a route that requires one */
export function userOf(req: { user: UserRow | null }): UserRow {
  if (!req.user) throw new Error('Route without a session');
  return req.user;
}
