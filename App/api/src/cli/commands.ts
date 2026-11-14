import { FILES, SERVER } from '@plan/config';
import { newUid } from '@plan/core';
import { loadPlanText, minimalDocument, renderYaml } from '@plan/core/file';
import { isLocale } from '@plan/i18n';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { log, openDatabase } from '../bootstrap.ts';
import { loadConfig } from '../config/env.ts';
import { migrateDown } from '../db/migrator.ts';
import { exportAll, importAll, type DumpFile } from '../db/portable.ts';
import { buildAssistantDocx } from '../docs/assistant.ts';
import { SCENARIOS } from '../docs/scenarios.ts';
import { buildApp } from '../http/app.ts';
import { AccountMail } from '../services/accountMail.ts';
import { gatewayKey, initInstance } from '../services/init.ts';
import { Mailer } from '../services/mailer.ts';
import { createServices, startMaintenance, waitForStore } from '../wiring.ts';

/** The passwords of the .env that ships with the project start like this */
const EXAMPLE_PASSWORD_PREFIX = 'change-this';
const DEFAULT_UIDS = 5;
const UIDS_MAX = 1000;

async function serve(): Promise<void> {
  const cfg = loadConfig();
  // Behind the gateway (compose.yaml) nothing starts without its key: no request could be checked
  if (cfg.gatewayRequired && !gatewayKey(cfg)) throw new Error(`There is no gateway key: set GATEWAY_SECRET in .env or let «migrate» write ${cfg.gatewayKeyFile}`);
  const db = await openDatabase(cfg);
  const deps = await createServices(cfg, db, log);
  deps.locales.init();
  // Files need the storage, the rest does not: the API starts anyway and says so
  void deps.attachments.objectStore.reachable().then((ok) => {
    if (!ok) log.warn('The file storage cannot be reached right now: files cannot be added or opened until it answers (S3_ENDPOINT)');
  });
  await deps.push.start();
  deps.ipStats.start();
  const stopMaintenance = startMaintenance(deps);
  if (!deps.gatewayKey) log.warn('No gateway key: requests are not checked (set GATEWAY_SECRET or run «migrate» with the shared volume)');
  const app = buildApp(deps);
  await app.listen({ host: cfg.host, port: cfg.port });
  log.info(`API ${cfg.version} listening on ${cfg.host}:${cfg.port} (database: ${db.describe})`);
  let closing = false;
  const stop = async (signal: string) => {
    if (closing) return;
    closing = true;
    log.info(`${signal}: stopping HTTP requests and draining background work`);
    // Compose waits longer than this budget. If teardown exceeds it, surface a
    // failure instead of returning 0 while pending work is being discarded.
    const deadline = setTimeout(() => {
      log.error('Graceful API shutdown timed out');
      process.exit(1);
    }, SERVER.shutdownGraceMs);
    const errors: unknown[] = [];
    const close = async (name: string, action: () => Promise<unknown> | unknown): Promise<void> => {
      try { await action(); }
      catch (error) {
        errors.push(error);
        log.error(`API shutdown ${name} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    };
    await close('maintenance', () => stopMaintenance());
    await close('push', () => deps.push.stop());
    await close('HTTP', () => app.close());
    await close('IP statistics', () => deps.ipStats.stop());
    await close('backup flush', () => deps.backups.flushAll());
    await close('background worker', () => deps.worker.stop());
    await close('database', () => db.close());
    clearTimeout(deadline);
    if (!errors.length) log.info('API shutdown complete');
    process.exit(errors.length ? 1 : 0);
  };
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('SIGINT', () => void stop('SIGINT'));
}

async function migrate(): Promise<void> {
  const cfg = loadConfig();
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

async function docs(folder?: string): Promise<void> {
  const cfg = loadConfig();
  const root = folder ?? join(cfg.dataDir, FILES.examplesDir);
  for (const name of readdirSync(root)) {
    const request = SCENARIOS[name];
    const yamlFile = join(root, name, 'tasks.yaml');
    if (!request || !existsSync(yamlFile)) continue;
    const r = loadPlanText(readFileSync(yamlFile, 'utf8'));
    const title = r.document?.plan.title ?? name;
    const template = minimalDocument(title, new Date(`${r.document?.plan.start ?? '2026-11-04'}T12:00`));
    if (r.document) template.plan.uid = r.document.plan.uid;
    const today = template.plan.start ?? '2026-11-04';
    // The suggested file name carries the same day as the document (not the day it was generated)
    const data = await buildAssistantDocx({ mode: 'create', locale: 'es-CL', request, yaml: renderYaml(template), today, stamp: `${today}_09.00`, planTitle: title, appName: 'Action Plan' });
    writeFileSync(join(root, name, 'prompt.docx'), data);
    log.info(`Written ${join(name, 'prompt.docx')}`);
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
 * mail:check [address] [locale] — the mail server of .env (APP_SMTP_CONFIG): signs in to it and,
 * given an address, sends it a real test e-mail and prints the mail server's answer. The password
 * is never printed.
 */
async function mailCheck(to?: string, locale?: string): Promise<void> {
  const cfg = loadConfig();
  const mailer = new Mailer(cfg.mail, log);
  console.log(`Mail: ${mailer.describe()}`);
  const v = await mailer.verify();
  console.log(v.ok ? 'Sign-in to the mail server: OK' : `Sign-in to the mail server: FAILED (${v.error ?? ''})`);
  if (!v.ok) {
    process.exitCode = 1;
    return;
  }
  if (!to) {
    console.log('Give an address to send a test e-mail: mail:check someone@example.com');
    return;
  }
  const mail = new AccountMail(mailer, { publicUrl: cfg.publicUrl, adminEmail: cfg.mail?.adminEmail ?? null, siteName: cfg.mail?.fromName ?? null });
  const r = await mail.test(to, isLocale(locale) ? locale : null);
  console.log(r.ok ? `Test e-mail sent to ${to}: accepted by the mail server (${r.id ?? 'no id'})` : `Test e-mail to ${to}: NOT sent (${r.error ?? ''})`);
  if (!r.ok) process.exitCode = 1;
}

export async function runCommand(args: string[]): Promise<void> {
  const [cmd = 'serve', arg] = args;
  switch (cmd) {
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
    case 'mail:check':
      return mailCheck(arg, args[2]);
    default:
      throw new Error(`Unknown command «${cmd}»: use serve, migrate, check, docs, uid, mail:check, db:export, db:import or db:rollback`);
  }
}
