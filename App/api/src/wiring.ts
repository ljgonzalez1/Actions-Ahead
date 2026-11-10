import { AUDIT_LOG, MAINTENANCE_EVERY_MS, STORAGE, SYNC } from '@plan/config';
import type { Log } from './bootstrap.ts';
import type { ServerConfig } from './config/env.ts';
import type { Db } from './db/connection.ts';
import { randomToken, setSettingOnce } from './db/util.ts';
import type { AppDeps } from './http/context.ts';
import { Accounts, SETTING_JWT } from './services/accounts.ts';
import { Attachments } from './services/attachments/service.ts';
import { ThumbWorker } from './services/attachments/thumbs.ts';
import { Audit } from './services/audit.ts';
import { Avatars } from './services/avatars.ts';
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
import { MailOutbox } from './services/mailOutbox.ts';
import { Notes } from './services/notes.ts';
import { Shares } from './services/shares.ts';
import { SmtpSettings } from './services/smtpSettings.ts';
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
  const store = opts.store ?? createStore(cfg, log);
  const avatars = new Avatars(db, store, log);
  const smtp = new SmtpSettings(db, cfg, log);
  const mailOutbox = new MailOutbox(db, smtp, log);
  const accounts = new Accounts(cfg, db, log, audit, avatars);
  accounts.mail = new AccountMail(smtp, mailOutbox, cfg.publicUrl, log);
  const backups = new BackupFiles(cfg.dataDir, log);
  const secret = cfg.jwtSecret ?? await setSettingOnce(db.kysely, db.dialect, SETTING_JWT, randomToken(48));
  const plans = new Plans(cfg, db, audit, backups, secret);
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
    smtp,
    mailOutbox,
    plans,
    attachments,
    audit,
    ipStats: new IpStats(db, log),
    push: new Notifications(db, cfg, plans, log),
    docs: new Docs(plans, { maxSteps: cfg.maxSteps, maxUploadBytes: cfg.maxUploadBytes }, db, secret),
    trim: new Trim(db, store, audit, secret),
    backups,
    locales,
    ops: new Ops(db),
    shares: new Shares(db, plans, audit),
    notes: new Notes(db),
    gatewayKey: gatewayKey(cfg),
    worker,
  };
}

/** Periodic housekeeping of an API instance (every instance may run it: it is idempotent) */
export function startMaintenance(deps: AppDeps): () => void {
  let timerCursor = 0;
  let runningTimers = false;
  const tick = async () => {
    if (runningTimers) return;
    runningTimers = true;
    try {
      const accounts = await deps.db.kysely.selectFrom('plans').select('user_id').where('has_timers', '=', true)
        .where('user_id', '>', timerCursor).orderBy('user_id').limit(100).execute();
      const now = new Date();
      for (const account of accounts) {
        timerCursor = account.user_id;
        await deps.plans.persistTimers(account.user_id, now).catch(() => deps.log.warn('Could not persist plan timers'));
      }
      if (accounts.length < 100) timerCursor = 0;
    } finally {
      runningTimers = false;
    }
  };
  const timers = [
    setInterval(() => deps.mailOutbox.start(), MAINTENANCE_EVERY_MS),
    setInterval(() => void deps.avatars.collect().catch(() => deps.log.warn('Could not clean up old profile photos')), MAINTENANCE_EVERY_MS),
    setInterval(() => void tick().catch(() => deps.log.warn('Could not scan plan timers')), 15_000),
    setInterval(() => void pruneChanges(deps.db).catch((e) => deps.log.warn(`Change log not pruned: ${String(e)}`)), SYNC.pruneEveryMs),
    setInterval(() => void deps.audit.prune().catch(() => undefined), AUDIT_LOG.pruneEveryMs),
    setInterval(() => void deps.ops.prune().catch((e) => deps.log.warn(`Results of changes not pruned: ${String(e)}`)), SYNC.pruneEveryMs),
    setInterval(() => void deps.plans.prunePreviews().catch(() => deps.log.warn('Upload previews not pruned')), SYNC.pruneEveryMs),
    setInterval(() => void deps.ipStats.flush(), MAINTENANCE_EVERY_MS),
  ];
  for (const t of timers) t.unref();
  return () => timers.forEach(clearInterval);
}
