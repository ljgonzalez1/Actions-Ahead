import { ErrorReports } from './services/errorReports.ts';
import { AUDIT_LOG, MAINTENANCE_EVERY_MS, NETWORK_SETTINGS, STORAGE, STORAGE_CATALOG, SYNC } from '@plan/config';
import type { Log } from './bootstrap.ts';
import type { ServerConfig } from './config/env.ts';
import type { Db } from './db/connection.ts';
import { getSetting, randomToken, setSettingOnce } from './db/util.ts';
import type { AppDeps } from './http/context.ts';
import { Accounts, SETTING_JWT } from './services/accounts.ts';
import { Attachments } from './services/attachments/service.ts';
import { ThumbWorker } from './services/attachments/thumbs.ts';
import { Audit } from './services/audit.ts';
import { BackupService } from './backup/service.ts';
import { pruneChanges } from './services/changes.ts';
import { Docs } from './services/docs.ts';
import { gatewayKey } from './services/init.ts';
import { IpStats } from './services/ipStats.ts';
import { LocaleService } from './services/localeService.ts';
import { MaintenanceGate } from './services/maintenance.ts';
import { Notifications } from './services/notifications.ts';
import { Ops } from './services/ops.ts';
import { Plans } from './services/plans.ts';
import { AccountMail } from './services/accountMail.ts';
import { Avatars } from './services/avatars.ts';
import { AdminMessages } from './services/mail/messages.ts';
import { MailOutbox } from './services/mail/outbox.ts';
import { readSecretsKey, SecretBox } from './services/mail/secrets.ts';
import { MailSettings } from './services/mail/settings.ts';
import { Mailer, type TransportFactory } from './services/mailer.ts';
import { Notes } from './services/notes.ts';
import { PasswordRecovery } from './services/passwordRecovery.ts';
import { Shares } from './services/shares.ts';
import { StorageCatalog } from './services/storage/catalog.ts';
import { MemoryStore, type ObjectStore } from './services/storage/objectStore.ts';
import { StoragePurge } from './services/storage/purge.ts';
import { S3Store, StorageError } from './services/storage/s3.ts';
import { Trim } from './services/trim.ts';
import { Transitions } from './services/transitions.ts';
import { TimerJobs } from './services/timers.ts';
import { Proposals } from './services/proposals.ts';
import { Search } from './services/search.ts';
import { Drafts } from './services/drafts.ts';
import { Reminders } from './services/reminders.ts';
import { Devices } from './services/devices.ts';
import { ApiIdentity, INSTANCE_UID_BYTES, SETTING_INSTANCE } from './services/apiIdentity.ts';
import { NetworkSettings } from './services/network.ts';
import { SyncAnchors } from './services/syncAnchor.ts';

/** Builds every service once (the HTTP server, the commands and the tests use the same wiring) */
/** The object store of the files: S3 (production), or memory in development without S3 settings and in the tests */
export function createStore(cfg: ServerConfig, log: Log): ObjectStore {
  if (cfg.s3) return new S3Store({ ...cfg.s3 });
  log.warn('No S3 settings: the files are kept in memory and are lost when the API stops (development only)');
  return new MemoryStore();
}

/**
 * Waits until the file storage works: the bucket exists (it is created when missing) and an object
 * can be written, read and deleted. The bundled «s3» service may still be starting; wrong keys stop
 * at once (waiting would not fix them).
 */
export async function waitForStore(store: ObjectStore, log: Log): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      const report = await store.ensureReady();
      if (attempt > 1) log.info('The file storage is ready');
      if (store.kind === 's3') log.info(`File storage self-check (${report.steps.join(', ')}): conditional writes ${report.capabilities.conditionalWrite ? 'on' : 'off'}, conditional deletes ${report.capabilities.conditionalDelete ? 'on' : 'off'}`);
      return;
    } catch (e) {
      const final = (e instanceof StorageError && e.code === 'denied') || attempt >= STORAGE.readyAttempts;
      if (final) throw e;
      if (attempt === 1 || attempt % 5 === 0) log.warn(`The file storage is not ready yet (${e instanceof Error ? e.message : String(e)}); trying again…`);
      await new Promise((r) => setTimeout(r, STORAGE.readyRetryMs));
    }
  }
}

export interface ServiceOptions {
  fontDir?: string;
  store?: ObjectStore;
  /** SMTP transport of the tests (a local server); production builds one from the mail settings */
  transport?: TransportFactory;
  /** The clock of the services of this area (tests move it) */
  now?: () => number;
  /** The backup PostgreSQL (REQ_BACKUP_*); absent: built from cfg.backup */
  backupDb?: Db;
}

export async function createServices(cfg: ServerConfig, db: Db, log: Log, opts: ServiceOptions = {}): Promise<AppDeps & { worker: ThumbWorker }> {
  const audit = new Audit(db, cfg.activityLog);
  const accounts = new Accounts(cfg, db, log, audit);
  const now = opts.now ?? Date.now;
  // E-mail (REQ_MAIL_*): configured in the administration; the SMTP password is encrypted with a key outside the database
  const box = new SecretBox(readSecretsKey(cfg.secrets));
  if (!box.available) log.warn(`No key for stored secrets (SECRETS_KEY or ${cfg.secrets.keyFile}): the SMTP password cannot be saved in the mail panel`);
  const mailSettings = new MailSettings(db, box, log, audit, now);
  const outbox = new MailOutbox(db, mailSettings, new Mailer(opts.transport), log, now);
  const mail = new AccountMail(outbox, mailSettings, { publicUrl: cfg.publicUrl });
  accounts.mail = mail;
  accounts.outbox = outbox;
  accounts.mailReady = async () => (await mailSettings.readiness()).ready;
  // No readable YAML copies per replica (no data/tasks.<user>.yaml nor data/trash/): the
  // state lives in PostgreSQL (and its backup database) and the files in S3
  const plans = new Plans(cfg, db, audit);
  // The jobs of the timers follow every write of a plan, in its transaction (REQ_TIMERS_AUTO)
  const timers = new TimerJobs(db, plans, log, now);
  plans.addWriteHook(timers.hook);
  // The search documents follow every write of the document or of the tabs (REQ_SEARCH_INDEX)
  const search = new Search(db, plans);
  plans.addWriteHook(search.hook);
  const store = opts.store ?? createStore(cfg, log);
  // The catalog of stored objects (REQ_S3_REFERENCES): every upload, reference and deletion goes through it
  const storage = new StorageCatalog(db, store, log, now);
  const worker = new ThumbWorker(log, opts.fontDir);
  // The PostgreSQL backup (REQ_BACKUP_*) protects the objects a restorable copy still points to: the
  // purge of unreferenced objects asks it right before deleting (fail-closed, REQ_S3_TRIM)
  const pgBackup = new BackupService(cfg, db, log, audit, opts.backupDb ? { backupDb: opts.backupDb } : {});
  storage.registerRetentionProvider({
    name: 'pg-backup',
    retainedKeys: async (_store, keys) => {
      const needed = await pgBackup.retention.listObjectKeysNeededByBackup();
      return new Set(keys.filter((k) => needed.has(k)));
    },
  });
  const attachments = new Attachments(cfg, db, log, storage, worker, audit, plans);
  const avatars = new Avatars(db, storage, log, audit, now);
  accounts.avatars = avatars;
  plans.attachments = attachments;
  // The catalog for private re-imports (staged deliveries are set below, with the secret)
  plans.catalog = storage;
  const secret = cfg.jwtSecret ?? (await getSetting(db.kysely, SETTING_JWT)) ?? cfg.version;
  // Staged deliveries between preview and apply, signed with the session secret (shared by every replica)
  plans.proposals = new Proposals(db, secret, now);
  const locales = new LocaleService(cfg.ipCountryFile, log);
  // Offline: the anchors are signed with a key derived from the session secret (shared by every replica)
  const devices = new Devices(db);
  const anchors = new SyncAnchors(db, devices, async () => secret);
  const push = new Notifications(db, cfg, plans, log);
  // One reminder job per occurrence follows every write (REQ_RECURRENCE_NOTIFY)
  const reminders = new Reminders(db, plans, push, log, now);
  plans.addWriteHook(reminders.hook);
  // The network lists of the administration on top of .env (REQ_NETWORK_PANEL)
  const network = new NetworkSettings(db, cfg, log, audit);
  await network.refresh();
  return {
    cfg,
    db,
    log,
    accounts,
    plans,
    attachments,
    audit,
    ipStats: new IpStats(db, log),
    push,
    docs: new Docs(plans, { maxSteps: cfg.maxSteps, maxUploadBytes: cfg.maxUploadBytes }),
    trim: new Trim(db, storage, audit, secret),
    locales,
    ops: new Ops(db),
    shares: new Shares(db, plans, audit, cfg.publicUrl),
    notes: new Notes(db),
    devices,
    anchors,
    gatewayKey: gatewayKey(cfg),
    identity: new ApiIdentity(() => setSettingOnce(db.kysely, SETTING_INSTANCE, randomToken(INSTANCE_UID_BYTES)), secret, now),
    network,
    pgBackup,
    maintenance: new MaintenanceGate(db),
    worker,
    storage,
    purge: new StoragePurge(db, storage, audit, secret),
    avatars,
    mailSettings,
    outbox,
    mail,
    messages: new AdminMessages(db, mailSettings, mail, outbox, audit),
    recovery: new PasswordRecovery(db, accounts, mailSettings, mail, outbox, cfg.publicUrl, log, audit, now),
    errorReports: new ErrorReports(cfg, db, mail, log, { now, kick: () => outbox.kick() }),
    transitions: new Transitions(db, plans, audit),
    timers,
    search,
    drafts: new Drafts(db, plans),
    reminders,
  };
}

/**
 * Sends an alert of the administration to the administrator's own e-mail (REQ_ADMIN_PROFILE), only
 * when sending is enabled and verified, once per `key` across every instance and restart (for
 * example the backup service: «backup-stuck:<since>:<6-hour window>»). Never throws.
 */
export async function sendAdminAlert(deps: Pick<AppDeps, 'db' | 'mail' | 'log'>, key: string, alert: { subject: string; text: string }): Promise<{ queued: boolean; reason: string }> {
  try {
    return await deps.mail.adminAlert(deps.db.kysely, key, alert);
  } catch (e) {
    deps.log.warn(`Admin alert «${key.slice(0, 60)}» not queued: ${e instanceof Error ? e.message : String(e)}`);
    return { queued: false, reason: 'error' };
  }
}

/** Periodic housekeeping of an API instance (every instance may run it: it is idempotent) */
export function startMaintenance(deps: AppDeps): () => void {
  const timers = [
    setInterval(() => void pruneChanges(deps.db).catch((e) => deps.log.warn(`Change log not pruned: ${String(e)}`)), SYNC.pruneEveryMs),
    setInterval(() => void deps.audit.prune().catch(() => undefined), AUDIT_LOG.pruneEveryMs),
    // The network lists saved by the administration on another replica (REQ_NETWORK_PANEL)
    setInterval(() => void deps.network.refresh(), NETWORK_SETTINGS.refreshMs),
    setInterval(() => void deps.ops.prune().catch((e) => deps.log.warn(`Results of changes not pruned: ${String(e)}`)), SYNC.pruneEveryMs),
    setInterval(() => void deps.ipStats.flush(), MAINTENANCE_EVERY_MS),
    // Services: catalog reconciliation, pending deletions, expired pictures of requests, old logs
    setInterval(() => void deps.storage.reconcile().catch((e) => deps.log.warn(`Storage catalog not reconciled: ${String(e)}`)), STORAGE_CATALOG.reconcileEveryMs),
    setInterval(() => void deps.storage.processDeletions().catch((e) => deps.log.warn(`Pending deletions not run: ${String(e)}`)), STORAGE_CATALOG.deletionRetryEveryMs),
    setInterval(() => void deps.avatars.cleanExpiredRegistrations().catch((e) => deps.log.warn(`Pictures of requests not cleaned: ${String(e)}`)), STORAGE_CATALOG.deletionRetryEveryMs),
    setInterval(() => void Promise.all([deps.storage.pruneLog(), deps.purge.pruneRuns(), deps.outbox.prune()]).catch(() => undefined), MAINTENANCE_EVERY_MS),
    // API platform: finished timer jobs, expired proposals
    setInterval(() => void Promise.all([deps.timers.prune(), deps.plans.proposals.prune(), pruneReminders(deps)]).catch(() => undefined), MAINTENANCE_EVERY_MS),
  ];
  for (const t of timers) t.unref();
  // Timers completed by the server on every replica (claims make it safe, REQ_TIMERS_AUTO)
  const stopTimers = deps.timers.start();
  const stopReminders = deps.reminders.start();
  return () => {
    timers.forEach(clearInterval);
    stopTimers();
    stopReminders();
  };
}

/** Reminders sent or withdrawn long ago are pruned (kept as history a month) */
async function pruneReminders(deps: AppDeps): Promise<void> {
  const cutoff = new Date(Date.now() - 30 * 86_400_000).toISOString();
  await deps.db.kysely.deleteFrom('reminder_jobs').where('status', 'in', ['sent', 'cancelled', 'failed', 'skipped']).where('updated_at', '<', cutoff).execute();
}
