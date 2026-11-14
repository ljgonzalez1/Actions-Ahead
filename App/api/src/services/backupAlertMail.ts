import { createHmac, randomInt, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { sql } from 'kysely';
import type { ServerConfig } from '../config/env.ts';
import type { Db } from '../db/connection.ts';
import { getSetting, setSetting } from '../db/util.ts';
import type { Log } from '../bootstrap.ts';
import { badRequest, unavailable } from './errors.ts';
import { Mailer } from './mailer.ts';

const CHALLENGE_KEY = 'backup_mail_challenge';
const VERIFIED_KEY = 'backup_mail_verified';
const CHALLENGE_LIFETIME_MS = 10 * 60_000;
const ALERT_INTERVAL_MS = 6 * 60 * 60_000;

interface Challenge {
  salt: string;
  hash: string;
  expiresAt: number;
  remainingAttempts: number;
  fingerprint: string;
}

function fingerprint(cfg: ServerConfig): string | null {
  if (!cfg.mail?.adminEmail) return null;
  const mail = cfg.mail;
  // A changing SMTP password, sender or target invalidates verification.
  const key = cfg.s3?.secretKey ?? cfg.gatewaySecret ?? mail.password;
  return createHmac('sha256', key).update(JSON.stringify([mail.host,mail.port,mail.security,mail.username,mail.password,mail.from,mail.adminEmail])).digest('hex');
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Sends a verification code to the configured admin mail address, never in the HTTP answer. */
export async function requestBackupMailVerification(db: Db, cfg: ServerConfig, log: Log, mailer = new Mailer(cfg.mail, log)): Promise<void> {
  const fp = fingerprint(cfg);
  const to = cfg.mail?.adminEmail;
  if (!fp || !to) throw unavailable('unavailable', 'SMTP and ADMIN_EMAIL must be configured');
  const code = String(randomInt(0, 100_000_000)).padStart(8, '0');
  const salt = randomBytes(24).toString('hex');
  const value: Challenge = { salt, hash: scryptSync(code,salt,32).toString('hex'), expiresAt: Date.now()+CHALLENGE_LIFETIME_MS, remainingAttempts: 5, fingerprint: fp };
  await setSetting(db.kysely, db.dialect, CHALLENGE_KEY, JSON.stringify(value));
  await setSetting(db.kysely, db.dialect, VERIFIED_KEY, '');
  // Do not hold the HTTP request beyond the gateway's response-idle timeout.
  // The UI reports that the code was requested, not that SMTP accepted it.
  mailer.send({ to, subject: 'Action Plan · Verify backup alerts', text: `Your backup alert verification code is ${code}. It expires in 10 minutes.`, html: `<p>Your backup alert verification code is <strong>${code}</strong>.</p><p>It expires in 10 minutes.</p>` }, 'backup-alert-verification');
}

/** One-time challenge, atomic attempt counter, current configuration binding. */
export async function confirmBackupMailVerification(db: Db, cfg: ServerConfig, code: unknown): Promise<void> {
  if (typeof code !== 'string' || !/^\d{8}$/.test(code)) throw badRequest('invalid-body', 'Enter the eight-digit verification code');
  const accepted = await db.kysely.transaction().execute(async (trx) => {
    const row = await trx.selectFrom('app_settings').select('value').where('key','=',CHALLENGE_KEY).forUpdate().executeTakeFirst();
    let challenge: Challenge | null = null;
    try { challenge = row ? JSON.parse(row.value) as Challenge : null; } catch { /* invalid/corrupt challenge */ }
    const fp = fingerprint(cfg);
    if (!challenge || !fp || challenge.fingerprint !== fp || Date.now()>=challenge.expiresAt || challenge.remainingAttempts<=0) return false;
    challenge.remainingAttempts--;
    await setSetting(trx, db.dialect, CHALLENGE_KEY, JSON.stringify(challenge));
    const hash = scryptSync(code,challenge.salt,32).toString('hex');
    if (!same(hash,challenge.hash)) return false;
    await setSetting(trx, db.dialect, VERIFIED_KEY, fp);
    await setSetting(trx, db.dialect, CHALLENGE_KEY, '');
    return true;
  });
  if (!accepted) throw badRequest('invalid-body', 'Invalid or expired verification code');
}

export async function backupMailVerified(db: Db, cfg: ServerConfig): Promise<boolean> {
  const fp = fingerprint(cfg);
  return !!fp && same(fp, (await getSetting(db.kysely, VERIFIED_KEY)) ?? '');
}

/** Detect a dead worker even when it cannot write its own error status. */
export async function monitorBackupHealth(db: Db, now = new Date(), maxDelaySeconds = 300): Promise<void> {
  try {
    const rows = await sql<{ enabled: boolean; state: string; last_success_at: Date | null; first_unreplicated: Date | null }>`
      select b.enabled,b.state,b.last_success_at,
      (select min(a.recorded_at) from public.backup_activity a
         where a.recorded_at > coalesce(b.last_success_at, '-infinity'::timestamptz)) as first_unreplicated
      from public.backup_control b where singleton=true`.execute(db.kysely);
    const row = rows.rows[0];
    if (!row?.enabled || !row.first_unreplicated) return;
    const first = new Date(row.first_unreplicated).getTime();
    if (!Number.isFinite(first) || now.getTime()-first < Math.max(1,maxDelaySeconds)*1000) return;
    await sql`update public.backup_control set state='delayed',stalled_since=coalesce(stalled_since,${new Date(first).toISOString()}::timestamptz),
      error_code='replica-not-current',changed_at=clock_timestamp()
      where singleton=true and enabled=true and state not in ('disabled','disabling')
      and exists (select 1 from public.backup_activity a
                  where a.recorded_at>coalesce(backup_control.last_success_at,'-infinity'::timestamptz)
                  and a.recorded_at<=${new Date(first).toISOString()}::timestamptz)`.execute(db.kysely);
  } catch (e) {
    if (typeof e==='object' && e!==null && 'code' in e && e.code==='42P01') return;
    throw e;
  }
}

/** At most one SMTP attempt per persistent six-hour window, even across API replicas. */
export async function deliverBackupAlerts(db: Db, cfg: ServerConfig, log: Log, mailer: Mailer, now = new Date()): Promise<void> {
  if (!mailer.enabled || !cfg.mail?.adminEmail || !(await backupMailVerified(db,cfg))) return;
  let row: { state: string; enabled: boolean; stalled_since: Date | null; last_success_at: Date | null } | undefined;
  try {
    const query = await sql<{ state: string; enabled: boolean; stalled_since: Date | null; last_success_at: Date | null }>`
      select state,enabled,stalled_since,last_success_at from public.backup_control where singleton=true`.execute(db.kysely);
    row = query.rows[0];
  } catch (e) {
    if (typeof e==='object' && e!==null && 'code' in e && e.code==='42P01') return;
    throw e;
  }
  if (!row?.enabled || !row.stalled_since || !['error','delayed'].includes(row.state)) return;
  const started = new Date(row.stalled_since).getTime();
  const elapsed = now.getTime()-started;
  if (!Number.isFinite(started) || elapsed<ALERT_INTERVAL_MS) return;
  const total = Math.floor(elapsed/ALERT_INTERVAL_MS);
  const episode = String(started);
  // Only the current interval is claimable: never burst historical emails after downtime.
  for (const intervalNumber of [total]) {
    // The claim is committed BEFORE contacting SMTP. This chooses at-most-once
    // attempts, since SMTP cannot distinguish a lost acceptance response from failure.
    const claimed = await sql<{ episode: string }>`insert into public.backup_alert_claims(episode,interval_number)
      values (${episode},${intervalNumber}) on conflict do nothing returning episode`.execute(db.kysely);
    if (!claimed.rows.length) continue;
    const message = {
      to: cfg.mail.adminEmail,
      subject: 'Action Plan · PostgreSQL backup needs attention',
      text: `The PostgreSQL backup has been stalled since ${new Date(started).toISOString()}. Alert interval: ${intervalNumber}. Last confirmed backup: ${row.last_success_at ? new Date(row.last_success_at).toISOString() : 'none'}. Inspect backup worker logs and the admin dashboard.`,
      html: `<p>The PostgreSQL backup has stalled.</p><p>Inspect the administration dashboard and backup worker logs.</p>`,
    };
    const result = await mailer.deliver(message, 'backup-stalled');
    await sql`update public.backup_alert_claims set result=${result.ok ? 'sent' : 'delivery-uncertain'} where episode=${episode} and interval_number=${intervalNumber}`.execute(db.kysely);
    if (!result.ok) log.warn('Backup alert delivery failed; possible SMTP ambiguity prevents automatic duplicate delivery');
  }
}
