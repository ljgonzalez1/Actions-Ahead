import { SECRETS } from '@plan/config';
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Log } from '../../bootstrap.ts';

/**
 * Secrets kept in the database (the SMTP password of the mail panel, AP2_CORREO_PANEL) are encrypted
 * with AES-256-GCM under a key that never lives in the database: SECRETS_KEY in .env, or the file
 * SECRETS_KEY_FILE that «migrate» writes once in a volume only the backend services mount. A copy
 * of the database alone never reveals them.
 *
 * Stored form: «v1.<key id>.<iv>.<tag>.<ciphertext>» (base64url). The key id (a fingerprint of the
 * key, not the key) tells when a secret was written with another key: it cannot be read and the panel
 * asks for it again instead of failing at the first e-mail.
 */

const VERSION = 'v1';
const IV_BYTES = 12;
const KEY_ID_CHARS = 12;

export class SecretsKeyMissing extends Error {
  override name = 'SecretsKeyMissing';
}

export class SecretUnreadable extends Error {
  override name = 'SecretUnreadable';
}

export class SecretBox {
  private readonly key: Buffer | null;
  readonly keyId: string | null;

  /** `material`: the configured key (null: secrets cannot be stored) */
  constructor(material: string | null) {
    if (!material) {
      this.key = null;
      this.keyId = null;
      return;
    }
    this.key = Buffer.from(hkdfSync('sha256', Buffer.from(material, 'utf8'), Buffer.from('action-plan'), Buffer.from('stored-secrets/v1'), 32));
    this.keyId = createHash('sha256').update('action-plan secrets key id|').update(this.key).digest('base64url').slice(0, KEY_ID_CHARS);
  }

  get available(): boolean {
    return this.key !== null;
  }

  seal(plain: string): string {
    if (!this.key || !this.keyId) throw new SecretsKeyMissing('There is no key to encrypt secrets (SECRETS_KEY)');
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(`${VERSION}.${this.keyId}`));
    const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [VERSION, this.keyId, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
  }

  /** Whether a sealed value can be opened with this key (without opening it) */
  canOpen(sealed: string | null): boolean {
    if (!sealed) return true;
    return !!this.key && sealed.split('.')[1] === this.keyId;
  }

  open(sealed: string): string {
    if (!this.key) throw new SecretsKeyMissing('There is no key to read secrets (SECRETS_KEY)');
    const [version, keyId, iv, tag, ct] = sealed.split('.');
    if (version !== VERSION || !keyId || !iv || !tag || ct === undefined) throw new SecretUnreadable('The stored secret is not in a known format');
    if (keyId !== this.keyId) throw new SecretUnreadable('The stored secret was encrypted with another key');
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
      decipher.setAAD(Buffer.from(`${VERSION}.${keyId}`));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
    } catch {
      throw new SecretUnreadable('The stored secret cannot be decrypted');
    }
  }
}

/** The key material: SECRETS_KEY, or the content of SECRETS_KEY_FILE (null when neither has one) */
export function readSecretsKey(cfg: { key: string | null; keyFile: string }): string | null {
  if (cfg.key) return cfg.key;
  try {
    const k = readFileSync(cfg.keyFile, 'utf8').trim();
    return k.length >= SECRETS.keyMinLength ? k : null;
  } catch {
    return null;
  }
}

/** «migrate»: writes a random key file when SECRETS_KEY is empty and the file does not exist yet (never replaced) */
export function ensureSecretsKeyFile(file: string, log: Log): void {
  try {
    if (existsSync(file) && readFileSync(file, 'utf8').trim().length >= SECRETS.keyMinLength) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${randomBytes(SECRETS.generatedKeyBytes).toString('base64url')}\n`, { mode: 0o600, flag: 'wx' });
    log.info(`Key for stored secrets written to ${file} (keep a copy: without it the SMTP password must be entered again)`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return;
    log.warn(`Key for stored secrets not written (${e instanceof Error ? e.message : String(e)}): set SECRETS_KEY to store the SMTP password`);
  }
}
