import { deliverBackupAlerts, monitorBackupHealth } from './services/backupAlertMail.ts';
import { AUDIT_LOG, MAINTENANCE_EVERY_MS, STORAGE, SYNC } from '@plan/config';
import type { Log } from './bootstrap.ts';
import type { ServerConfig } from './config/env.ts';
import type { Db } from './db/connection.ts';
import { randomToken, setSettingOnce } from './db/util.ts';
import type { AppDeps } from './http/context.ts';
import { Accounts, SETTING_JWT } from './services/accounts.ts';
import { Avatars } from './services/avatars.ts';
import { Attachments } from './services/attachments/service.ts';
import { ThumbWorker } from './services/attachments/thumbs.ts';
import { Audit } from './services/audit.ts';
import { BackupFiles } from './services/backups.ts';
import { pruneChanges } from './services/changes.ts';
import { Docs } from './services/docs.ts';
import { gatewayKey } from './services/init.ts';
import { IpStats } from './services/ipStats.ts';
import { LocaleService } from './services/localeService.ts';
import { Notifications } from './services/notifications.ts';
import { Ops } from './services/ops.ts';
import { Plans } from './services/plans.ts';
import { AccountMail } from './services/accountMail.ts';
import { Mailer } from './services/mailer.ts';
import { Notes } from './services/notes.ts';
import { AssistantDrafts } from './services/assistantDrafts.ts';
import { Shares } from './services/shares.ts';
import { MemoryStore, type ObjectStore } from './services/storage/objectStore.ts';
import { S3Store, StorageError } from './services/storage/s3.ts';
import { Trim } from './services/trim.ts';

/** Builds every service once (the HTTP server, the commands and the tests use the same wiring) */
/** The object store of the files: S3 (production), or memory in development without S3 settings and in the tests */
export function createStore(cfg: ServerConfig, log: Log): ObjectStore {
  if (cfg.s3) return new S3Store(cfg.s3);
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
      await store.ensureReady();
      if (attempt > 1) log.info('The file storage is ready');
      return;
    } catch (e) {
      const final = (e instanceof StorageError && e.code === 'denied') || attempt >= STORAGE.readyAttempts;
      if (final) throw e;
      if (attempt === 1 || attempt % 5 === 0) log.warn(`The file storage is not ready yet (${e instanceof Error ? e.message : String(e)}); trying again…`);
      await new Promise((r) => setTimeout(r, STORAGE.readyRetryMs));
    }
  }
}

export async function createServices(cfg: ServerConfig, db: Db, log: Log, opts: { fontDir?: string; store?: ObjectStore } = {}): Promise<AppDeps & { worker: ThumbWorker }> {
  const audit = new Audit(db);
  const accounts = new Accounts(cfg, db, log, audit);
  // E-mails about accounts through SMTP2Go (APP_CORREOS); off while SMTP_USERNAME is empty
  const mailer = new Mailer(cfg.mail, log);
  accounts.mail = new AccountMail(mailer, { publicUrl: cfg.publicUrl, adminEmail: cfg.mail?.adminEmail ?? null, siteName: cfg.mail?.fromName ?? null });
  if (mailer.enabled)
    void mailer.verify().then((r) => (r.ok ? log.info(`Mail: signed in to ${mailer.describe()}`) : log.warn(`Mail: cannot sign in to the mail server (${r.error ?? ''}); account e-mails will fail until it is fixed`)));
  else log.info('Mail: off (SMTP_USERNAME is empty): no account e-mails are sent');
  const backups = new BackupFiles(cfg.dataDir, log);
  const secret = cfg.jwtSecret ?? await setSettingOnce(db.kysely, db.dialect, SETTING_JWT, randomToken(48));
  const plans = new Plans(cfg, db, audit, backups, secret);
  const store = opts.store ?? createStore(cfg, log);
  const avatars = new Avatars(db, store, log);
  accounts.avatars = avatars;
  const worker = new ThumbWorker(log, opts.fontDir);
  const attachments = new Attachments(cfg, db, log, store, worker, audit, plans);
  plans.attachments = attachments;
  backups.source = async (userId) => {
    const u = await accounts.byId(userId);
    if (!u || u.role !== 'user') return null;
    return { username: u.username, yaml: await plans.yaml(userId, [`Backup of «${u.username}» written by Action Plan (the database is the source of truth)`]) };
  };
  const locales = new LocaleService(cfg.ipCountryFile, log);
  return {
    cfg,
    db,
    log,
    accounts,
    avatars,
    plans,
    attachments,
    audit,
    ipStats: new IpStats(db, log),
    push: new Notifications(db, cfg, plans, log),
    docs: new Docs(plans, { maxSteps: cfg.maxSteps, maxUploadBytes: cfg.maxUploadBytes }),
    trim: new Trim(db, store, audit, secret),
    backups,
    locales,
    ops: new Ops(db),
    shares: new Shares(db, plans, audit),
    notes: new Notes(db),
    assistantDrafts: new AssistantDrafts(db),
    gatewayKey: gatewayKey(cfg),
    worker,
  };
}

/** Periodic housekeeping of an API instance (every instance may run it: it is idempotent) */
export function startMaintenance(deps: AppDeps): () => void {
  const backupMailer = new Mailer(deps.cfg.mail, deps.log);
  const timers = [
    setInterval(() => void pruneChanges(deps.db).catch((e) => deps.log.warn(`Change log not pruned: ${String(e)}`)), SYNC.pruneEveryMs),
    setInterval(() => void deps.audit.prune().catch(() => undefined), AUDIT_LOG.pruneEveryMs),
    setInterval(() => void deps.ops.prune().catch((e) => deps.log.warn(`Results of changes not pruned: ${String(e)}`)), SYNC.pruneEveryMs),
    setInterval(() => void deps.ipStats.flush(), MAINTENANCE_EVERY_MS),
    setInterval(() => void deps.accounts.expireRequests().catch((e) => deps.log.warn(`Pending request expiry failed: ${String(e)}`)), 60 * 60 * 1000),
    setInterval(() => void deps.avatars.pruneOrphans().catch((e) => deps.log.warn(`Avatar orphan cleanup failed: ${String(e)}`)), 60 * 60 * 1000),
    setInterval(() => {
      void monitorBackupHealth(deps.db, new Date(), Number(process.env['BACKUP_MAX_DELAY_S'] ?? 300))
        .then(() => deliverBackupAlerts(deps.db, deps.cfg, deps.log, backupMailer))
        .catch((e) => deps.log.warn(`Backup monitor check failed: ${e instanceof Error ? e.message : String(e)}`));
    }, MAINTENANCE_EVERY_MS),
  ];
  for (const t of timers) t.unref();
  return () => timers.forEach(clearInterval);
}
