import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** Portable, authenticated encryption for persisted SMTP authentication credentials. */
export function smtpKey(raw: string | null | undefined): Buffer | null {
  if (!raw) return null;
  if (!/^[0-9a-fA-F]{64}$/.test(raw)) throw new Error('SMTP_SETTINGS_KEY must contain exactly 64 hexadecimal characters (32 random bytes)');
  return Buffer.from(raw, 'hex');
}

export function encryptSmtpCredentials(key: Buffer, credentials: { username: string; password: string }): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from('action-plan.smtp.credentials.v1'));
  const bytes = Buffer.concat([cipher.update(JSON.stringify(credentials), 'utf8'), cipher.final()]);
  return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${bytes.toString('base64url')}`;
}

export function decryptSmtpCredentials(key: Buffer, encrypted: string): { username: string; password: string } {
  const [version, iv, tag, payload, extra] = encrypted.split('.');
  if (version !== 'v1' || !iv || !tag || !payload || extra) throw new Error('Invalid encrypted SMTP credentials');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  decipher.setAAD(Buffer.from('action-plan.smtp.credentials.v1'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(payload, 'base64url')), decipher.final()]).toString('utf8')) as { username: string; password: string };
}

