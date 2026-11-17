import { BACKUP, EXAMPLE_LANGUAGES, FILES, SERVER } from '@plan/config';
import { newUid } from '@plan/core';
import { loadPlanText } from '@plan/core/file';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { log, openDatabase } from '../bootstrap.ts';
import { loadConfig } from '../config/env.ts';
import { BackupWorker } from '../backup/worker.ts';
import { connect, describeDb, waitForDb } from '../db/connection.ts';
import { migrateDown } from '../db/migrator.ts';
import { exportAll, importAll, type DumpFile } from '../db/portable.ts';
import { buildExamplePrompt } from '../docs/examplePrompts.ts';
import { buildApp } from '../http/app.ts';
import { gatewayKey, initInstance } from '../services/init.ts';
import { createAlertMail } from '../services/mail/adminAlerts.ts';
import { ensureSecretsKeyFile } from '../services/mail/secrets.ts';
import { Mailer } from '../services/mailer.ts';
import { S3Store } from '../services/storage/s3.ts';
import { createServices, startMaintenance, waitForStore } from '../wiring.ts';

/** The passwords of the .env that ships with the project start like this */
const EXAMPLE_PASSWORD_PREFIX = 'change-this';
const DEFAULT_UIDS = 5;
const UIDS_MAX = 1000;

async function serve(): Promise<void> {
  const cfg = loadConfig();
  for (const w of cfg.warnings) log.warn(w);
  // Behind the gateway (compose.yml) nothing starts without its key: no request could be checked
  if (cfg.gatewayRequired && !gatewayKey(cfg)) throw new Error(`There is no gateway key: set GATEWAY_SECRET in .env or let «migrate» write ${cfg.gatewayKeyFile}`);
  const db = await openDatabase(cfg);
  const deps = await createServices(cfg, db, log);
  deps.locales.init();
  // Files need the storage, the rest does not: the API starts anyway and says so. The self-check
  // (write, read, delete a probe) also finds out what the store supports (REQ_S3_CONFIG)
  void waitForStore(deps.attachments.objectStore, log).catch((e: unknown) => log.warn(`The file storage is not usable right now: files cannot be added or opened until it answers (S3_ENDPOINT): ${e instanceof Error ? e.message : String(e)}`));
  await deps.push.start();
  // E-mails waiting in the outbox (REQ_MAIL_ACCOUNTS): every instance sends its share
  deps.outbox.start();
  deps.ipStats.start();
  const stopMaintenance = startMaintenance(deps);
  if (!deps.gatewayKey) log.warn('No gateway key: requests are not checked (set GATEWAY_SECRET or run «migrate» with the shared volume)');
  // Nothing may fail unseen: exceptions and rejections nobody handled are critical (logged, e-mailed)
  process.on('unhandledRejection', (e) => void deps.errorReports.report(e, 'critical', { source: 'process', extra: { kind: 'unhandledRejection' } }));
  process.on('uncaughtException', (e) => {
    void deps.errorReports.report(e, 'critical', { source: 'process', extra: { kind: 'uncaughtException' } }).finally(() => setTimeout(() => process.exit(1), SERVER.crashExitDelayMs).unref());
  });
  const app = buildApp(deps);
  await app.listen({ host: cfg.host, port: cfg.port });
  log.info(`API ${cfg.version} listening on ${cfg.host}:${cfg.port} (database: ${db.describe})`);
  let closing = false;
  const stop = async (signal: string) => {
    if (closing) return;
    closing = true;
    log.info(`${signal}: finishing the requests in flight`);
    const force = setTimeout(() => process.exit(0), SERVER.shutdownGraceMs);
    force.unref();
    stopMaintenance();
    deps.push.stop();
    deps.outbox.stop();
    await app.close().catch(() => undefined);
    await deps.ipStats.stop();
    await deps.worker.stop();
    await deps.pgBackup.close();
    await db.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('SIGINT', () => void stop('SIGINT'));
}

async function migrate(): Promise<void> {
  const cfg = loadConfig();
  for (const w of cfg.warnings) log.warn(w);
  // The key of stored secrets (the SMTP password), written once when .env leaves SECRETS_KEY empty
  if (!cfg.secrets.key) ensureSecretsKeyFile(cfg.secrets.keyFile, log);
  const db = await openDatabase(cfg, { migrate: true });
  const deps = await createServices(cfg, db, log);
  await initInstance(cfg, db, log, deps.accounts);
  await db.close();
  log.info('The database is ready');
  try {
    await waitForStore(deps.attachments.objectStore, log);
  } catch (e) {
    throw new Error(`The file storage is not usable: ${e instanceof Error ? e.message : String(e)}. Check S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY and S3_SECRET_KEY in .env (with the bundled «s3» service they must be the same for both services).`);
  }
  if (deps.attachments.objectStore.kind === 's3') log.info(`The file storage is ready (bucket «${cfg.s3?.bucket}»)`);
  await deps.worker.stop();
  const examples: [string, string | undefined][] = [
    ['ADMIN_PASSWORD', cfg.admin.password],
    ['INITIAL_USER_PASSWORD', cfg.initialUser?.password],
    ['DB_PASSWORD', cfg.db.password],
    ['S3_SECRET_KEY', cfg.s3?.secretKey],
  ];
  for (const [name, value] of examples) {
    if (value?.startsWith(EXAMPLE_PASSWORD_PREFIX)) log.warn(`${name} still has the example value of .env: change it and restart`);
  }
}

/** The prompt.docx of every example, in every language folder (data/examples/<es|en|pt>/<example>) */
async function docs(folder?: string): Promise<void> {
  const cfg = loadConfig();
  const root = folder ?? join(cfg.dataDir, FILES.examplesDir);
  for (const lang of EXAMPLE_LANGUAGES) {
    const dir = join(root, lang);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      const yamlFile = join(dir, name, 'tasks.yaml');
      if (!existsSync(yamlFile)) continue;
      const prompt = await buildExamplePrompt(name, readFileSync(yamlFile, 'utf8'), lang);
      if (!prompt) continue;
      writeFileSync(join(dir, name, 'prompt.docx'), prompt.data);
      log.info(`Written ${join(lang, name, 'prompt.docx')} (${prompt.mode}, ${prompt.data.length} bytes)`);
    }
  }
}

function check(file?: string): void {
  if (!file) throw new Error('Usage: check <tasks.yaml>');
  const r = loadPlanText(readFileSync(file, 'utf8'));
  for (const i of r.issues) console.log(`${i.line ?? '-'}:${i.col ?? '-'} ${i.severity} ${i.code} ${JSON.stringify(i.params)}`);
  console.log(r.ok ? 'OK' : 'REJECTED');
  if (!r.ok) process.exitCode = 1;
}

/**
 * mail:status [--sign-in] — the mail settings of the administration panel (REQ_MAIL_PANEL): whether
 * sending is enabled, the server, the sender, the revision and whether it is verified, and the outbox
 * by state. With --sign-in it also signs in to the SMTP server (nothing is sent). The password is
 * never printed. E-mail is configured and tested from the panel (Save, Test, Verify).
 */
async function mailStatus(flag?: string): Promise<void> {
  const cfg = loadConfig();
  const db = await openDatabase(cfg);
  const deps = await createServices(cfg, db, log);
  try {
    const v = await deps.mailSettings.view();
    console.log(`Mail: ${v.status}${v.enabled ? '' : ' (sending is off in the administration)'}`);
    console.log(`Server: ${v.security === 'tls' ? 'smtps' : 'smtp'}://${v.authUser ? `${v.authUser}@` : ''}${v.host}:${v.port} (${v.security}), password ${v.passwordSet ? 'stored (encrypted)' : 'not set'}`);
    console.log(`Sender: ${v.fromName ? `${v.fromName} <${v.fromAddress}>` : v.fromAddress || '(not set)'}${v.senderHint === 'not-no-reply' ? ' — not a no-reply address' : ''}`);
    console.log(`Revision ${v.revision}: ${v.verified ? `verified ${v.verifiedAt ?? ''} (code sent to ${v.verifiedTo ?? '?'})` : 'not verified (send a test from the administration)'}`);
    console.log(`Key for stored secrets: ${v.secretsKey ? 'available' : `missing (SECRETS_KEY or ${cfg.secrets.keyFile})`}`);
    const counts = await db.kysely.selectFrom('mail_outbox').select(['status', (eb) => eb.fn.countAll<number>().as('n')]).groupBy('status').execute();
    console.log(`Outbox: ${counts.map((c) => `${c.status} ${c.n}`).join(', ') || 'empty'}`);
    if (flag === '--sign-in') {
      const row = await deps.mailSettings.row();
      const r = await new Mailer().verify(deps.mailSettings.smtpOf(row));
      console.log(r.ok ? 'Sign-in to the mail server: OK' : `Sign-in to the mail server: FAILED (${r.error ?? ''})`);
      if (!r.ok) process.exitCode = 1;
    }
  } finally {
    await deps.worker.stop();
    await db.close();
  }
}

/** storage:check — the self-check of the file storage (write, read and delete a probe) and what it supports */
async function storageCheck(): Promise<void> {
  const cfg = loadConfig();
  const db = await openDatabase(cfg);
  const deps = await createServices(cfg, db, log);
  try {
    const store = deps.attachments.objectStore;
    const where = store.describe();
    console.log(`Storage: ${store.kind}${where.endpoint ? ` ${where.endpoint}` : ''}${where.bucket ? `, bucket «${where.bucket}»` : ''}${where.prefix ? `, prefix «${where.prefix}»` : ''}${where.pathStyle === null ? '' : where.pathStyle ? ', path style' : ', virtual-host style'}`);
    const report = await store.ensureReady();
    console.log(`Self-check: ${report.steps.join(' → ') || 'nothing to check (memory)'}`);
    console.log(`Conditional writes (If-None-Match): ${report.capabilities.conditionalWrite ? 'yes' : 'no'} · conditional deletes (If-Match): ${report.capabilities.conditionalDelete ? 'yes' : 'no'}`);
    const s = await deps.storage.summary();
    console.log(`Catalog: ${Object.entries(s.states).map(([k, v]) => `${k} ${v.count}`).join(', ')} · deletions pending ${s.deletions.pending}, failed ${s.deletions.failed}`);
  } catch (e) {
    console.log(`Self-check FAILED: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  } finally {
    await deps.worker.stop();
    await db.close();
  }
}

/**
 * backup — the backup worker (REQ_BACKUP_SYNC): its own container with this image, like «migrate».
 * It copies the committed changes of the main database to the backup PostgreSQL (BACKUP_*) and
 * carries out what the administrator asks in the panel (turn on/off, clone again, restore). Without
 * BACKUP_* it says so and ends (exit code 0: nothing to do, no restart loop).
 */
async function backupWorker(): Promise<void> {
  const cfg = loadConfig();
  if (!cfg.backup) {
    log.warn('The backup is not configured (BACKUP_DB_HOST and BACKUP_DATABASE_URL are empty): the backup worker has nothing to do and ends');
    return;
  }
  const main = await openDatabase(cfg);
  const backupDb = connect(cfg.backup.db);
  await waitForDb(backupDb, log.info);
  // The alerts go through the mail of the administration (settings verified, the admin's own e-mail, the outbox)
  const alerts = createAlertMail(cfg, main, log);
  const worker = new BackupWorker({
    main,
    backup: backupDb,
    cfg: cfg.backup,
    log,
    sender: alerts.sender,
    store: cfg.s3 ? new S3Store(cfg.s3) : null,
    heartbeatFile: BACKUP.heartbeatFile,
  });
  worker.start();
  log.info(`Backup worker ${worker.id} running: ${main.describe} → ${describeDb(cfg.backup.db)} (idle interval ${cfg.backup.debounceMs} ms${cfg.backup.maxWaitMs ? `, cap ${cfg.backup.maxWaitMs} ms` : ''})`);
  let closing = false;
  const stop = async (signal: string) => {
    if (closing) return;
    closing = true;
    log.info(`${signal}: the backup worker stops at a consistent point`);
    const force = setTimeout(() => process.exit(0), SERVER.shutdownGraceMs);
    force.unref();
    await worker.stop();
    alerts.outbox.stop();
    await alerts.outbox.settle().catch(() => undefined);
    await backupDb.close().catch(() => undefined);
    await main.close().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('SIGINT', () => void stop('SIGINT'));
}

/** The commands of «node server.mjs», with what each one does (help, -h, --help) */
export const COMMANDS: ReadonlyArray<readonly [string, string]> = [
  ['serve', 'the HTTP API (the default; several instances run behind the gateway)'],
  ['migrate', 'schema, secrets, administrator, first user and the key of the gateway (once, before serve)'],
  ['backup', 'the backup worker: copies every committed change to the backup PostgreSQL'],
  ['check <file>', 'checks a plan file (tasks.yaml) and prints its problems'],
  ['docs [folder]', 'rewrites the prompt.docx of the examples'],
  ['uid [n]', 'prints n new identifiers (uids) for a plan file'],
  ['mail:status [--sign-in]', 'the e-mail settings and the outbox; --sign-in also signs in to the mail server'],
  ['storage:check', 'the self-check of the S3 storage (write, read, delete a probe) and its catalog'],
  ['db:export', 'writes every table as JSON to stdout'],
  ['db:import [file|-]', 'loads a db:export dump into an empty database'],
  ['db:rollback', 'undoes the last migration'],
  ['help', 'this list'],
];

export function usage(): string {
  const width = Math.max(...COMMANDS.map(([c]) => c.length));
  return ['Usage: node server.mjs [command]', '', ...COMMANDS.map(([c, d]) => `  ${c.padEnd(width)}  ${d}`)].join('\n');
}

export async function runCommand(args: string[]): Promise<void> {
  const [cmd = 'serve', arg] = args;
  switch (cmd) {
    case 'help':
    case '-h':
    case '--help':
      console.log(usage());
      return;
    case 'serve':
      return serve();
    case 'migrate':
      return migrate();
    case 'docs':
      return docs(arg);
    case 'check':
      return check(arg);
    case 'uid': {
      const n = Math.min(UIDS_MAX, Math.max(1, Number.parseInt(arg ?? String(DEFAULT_UIDS), 10) || DEFAULT_UIDS));
      for (let i = 0; i < n; i++) console.log(newUid());
      return;
    }
    case 'db:rollback': {
      const cfg = loadConfig();
      const db = await openDatabase(cfg, { wait: false });
      for (const m of await migrateDown(db)) log.info(`Migration undone: ${m}`);
      await db.close();
      return;
    }
    case 'db:export': {
      const cfg = loadConfig();
      const db = await openDatabase(cfg);
      const dump = await exportAll(db);
      process.stdout.write(JSON.stringify(dump));
      // stdout is the dump: the reminder goes to stderr
      if (dump.files) process.stderr.write(`\n${dump.files}\n`);
      await db.close();
      return;
    }
    case 'db:import': {
      const cfg = loadConfig();
      const db = await openDatabase(cfg);
      const text = arg && arg !== '-' ? readFileSync(arg, 'utf8') : readFileSync(0, 'utf8');
      const counts = await importAll(db, JSON.parse(text) as DumpFile);
      for (const [t, n] of Object.entries(counts)) log.info(`${t}: ${n} rows`);
      await db.close();
      return;
    }
    case 'mail:status':
      return mailStatus(arg);
    case 'storage:check':
      return storageCheck();
    case 'backup':
      return backupWorker();
    default:
      throw new Error(`Unknown command «${cmd}»\n${usage()}`);
  }
}
