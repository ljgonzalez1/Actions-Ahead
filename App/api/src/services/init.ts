import { JWT_SECRET_MIN, SERVER } from '@plan/config';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import webpush from 'web-push';
import type { Log } from '../bootstrap.ts';
import type { ServerConfig } from '../config/env.ts';
import type { Db } from '../db/connection.ts';
import { getSetting, randomToken, setSettingOnce } from '../db/util.ts';
import { SETTING_JWT, type Accounts } from './accounts.ts';
import { SETTING_VAPID_PRIVATE, SETTING_VAPID_PUBLIC } from './notifications.ts';

/**
 * Everything an instance needs before serving, done once by the «migrate» command (the one-shot
 * service of compose) so that several API instances never race to create it:
 *  · the session secret and the VAPID keys (when .env leaves them empty),
 *  · the key the gateway sends with every request (when GATEWAY_SECRET is empty), in a file of a
 *    volume shared with the gateway,
 *  · the administrator and the first user from .env.
 */
export async function initInstance(cfg: ServerConfig, db: Db, log: Log, accounts: Accounts): Promise<void> {
  if (!cfg.jwtSecret) {
    const had = await getSetting(db.kysely, SETTING_JWT);
    await setSettingOnce(db.kysely, db.dialect, SETTING_JWT, randomToken(JWT_SECRET_MIN + 16));
    if (!had) log.info('Session secret generated (kept in the database)');
  }
  if (!cfg.vapid.publicKey || !cfg.vapid.privateKey) {
    if (!(await getSetting(db.kysely, SETTING_VAPID_PUBLIC)) || !(await getSetting(db.kysely, SETTING_VAPID_PRIVATE))) {
      const k = webpush.generateVAPIDKeys();
      await setSettingOnce(db.kysely, db.dialect, SETTING_VAPID_PUBLIC, k.publicKey);
      await setSettingOnce(db.kysely, db.dialect, SETTING_VAPID_PRIVATE, k.privateKey);
      log.info('VAPID keys generated for notifications (kept in the database)');
    }
  }
  if (!cfg.gatewaySecret) ensureGatewayKey(cfg.gatewayKeyFile, log);
  await accounts.syncFromEnv();
}

/** Writes a random gateway key when the shared file does not exist yet */
export function ensureGatewayKey(file: string, log: Log): void {
  try {
    if (existsSync(file) && readFileSync(file, 'utf8').trim().length >= JWT_SECRET_MIN) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${randomToken(SERVER.gatewayKeyBytes)}\n`, { mode: 0o600 });
    log.info(`Gateway key written to ${file}`);
  } catch (e) {
    log.warn(`Gateway key not written (${e instanceof Error ? e.message : String(e)}): requests will not be checked`);
  }
}

/** The key the gateway sends: from .env, or from the shared file (null: not checked) */
export function gatewayKey(cfg: ServerConfig): string | null {
  if (cfg.gatewaySecret) return cfg.gatewaySecret;
  try {
    const k = readFileSync(cfg.gatewayKeyFile, 'utf8').trim();
    return k.length >= JWT_SECRET_MIN ? k : null;
  } catch {
    return null;
  }
}
