import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config/env.ts';
import { hostOf, isHostAllowed, parseAllowedHosts } from '../src/config/hosts.ts';
import { gatewayKey } from '../src/services/init.ts';

const BASE = { ADMIN_USERNAME: 'root', ADMIN_PASSWORD: 'any password works here', DATA_DIR: '/tmp/plan-test-data', IP_COUNTRY_FILE: '' };
const load = (env: Record<string, string>) => loadConfig({ ...BASE, ...env } as NodeJS.ProcessEnv);
const fails = (env: Record<string, string>): string => {
  try {
    loadConfig(env as NodeJS.ProcessEnv);
    return '';
  } catch (e) {
    expect(e).toBeInstanceOf(ConfigError);
    return (e as Error).message;
  }
};

describe('settings (.env)', () => {
  it('reads the accounts: the administrator is required in production', () => {
    expect(fails({ NODE_ENV: 'production', DATA_DIR: '/tmp/x' })).toMatch(/ADMIN_USERNAME and ADMIN_PASSWORD are required/);
    expect(fails({ NODE_ENV: 'development', DATA_DIR: '/tmp/x' })).toMatch(/ADMIN_USERNAME and ADMIN_PASSWORD are required/);
    const cfg = load({ INITIAL_USER_USERNAME: 'ana.maria', INITIAL_USER_PASSWORD: 'x' });
    expect(cfg.admin).toEqual({ username: 'root', password: 'any password works here' });
    expect(cfg.initialUser).toEqual({ username: 'ana.maria', password: 'x', profile: {} });
    expect(load({}).initialUser).toBeNull();
  });

  it('takes the optional profile of the initial user and checks it', () => {
    const cfg = load({
      INITIAL_USER_USERNAME: 'ana',
      INITIAL_USER_PASSWORD: 'x',
      INITIAL_USER_FIRST_NAMES: 'Ana María',
      INITIAL_USER_LAST_NAMES: 'Pérez Soto',
      INITIAL_USER_EMAIL: 'ana@example.com',
      INITIAL_USER_BIRTH_DATE: '1990-04-12',
    });
    expect(cfg.initialUser?.profile).toEqual({ firstNames: 'Ana María', lastNames: 'Pérez Soto', email: 'ana@example.com', birthDate: '1990-04-12' });
    expect(fails({ ...BASE, INITIAL_USER_USERNAME: 'ana', INITIAL_USER_PASSWORD: 'x', INITIAL_USER_EMAIL: 'not an email' })).toMatch(/INITIAL_USER_EMAIL/);
    expect(fails({ ...BASE, INITIAL_USER_USERNAME: 'ana', INITIAL_USER_PASSWORD: 'x', INITIAL_USER_BIRTH_DATE: '2990-01-01' })).toMatch(/INITIAL_USER_BIRTH_DATE/);
  });

  it('takes any typeable username (like the administrator), and rejects half-written accounts', () => {
    expect(load({ ADMIN_USERNAME: 'José Admin' }).admin.username).toBe('José Admin');
    expect(load({ INITIAL_USER_USERNAME: 'Ana María', INITIAL_USER_PASSWORD: '1' }).initialUser?.username).toBe('Ana María');
    expect(fails({ ...BASE, ADMIN_USERNAME: 'jos\u200bé' })).toMatch(/ADMIN_USERNAME=«jos\u200bé» is not valid/);
    expect(fails({ ...BASE, ADMIN_USERNAME: 'dos  espacios' })).toMatch(/is not valid/);
    expect(fails({ ...BASE, INITIAL_USER_USERNAME: 'ana' })).toMatch(/go together/);
    expect(fails({ ...BASE, INITIAL_USER_USERNAME: 'ROOT', INITIAL_USER_PASSWORD: 'x' })).toMatch(/must be different/);
  });

  it('checks the database, the secret and the public address', () => {
    expect(load({}).db).toMatchObject({ client: 'postgres', host: 'db', port: 5432, ssl: 'off' });
    expect(() => load({ DB_CLIENT: 'mariadb' })).toThrow(ConfigError);
    expect(() => load({ DATABASE_URL: 'mysql://u:p@h/db' })).toThrow(ConfigError);
    expect(load({ DB_SSL: 'aws-rds' }).db.ssl).toBe('aws-rds');
    expect(fails({ ...BASE, DB_CLIENT: 'oracle' })).toMatch(/DB_CLIENT/);
    expect(fails({ ...BASE, DB_SSL: 'maybe' })).toMatch(/DB_SSL/);
    expect(fails({ ...BASE, JWT_SECRET: 'short' })).toMatch(/JWT_SECRET/);
    expect(fails({ ...BASE, PUBLIC_URL: 'plan.example.com' })).toMatch(/PUBLIC_URL/);
    expect(load({ SESSION_DAYS: '9999' }).sessionDays).toBe(365);
  });

  it('reads the limits of plans: 64 MiB of YAML in bytes and 1 048 576 steps (APP_LIMITE_YAML, APP_LIMITE_NODOS)', () => {
    const d = load({});
    expect(d.maxUploadBytes).toBe(67_108_864);
    expect(d.maxSteps).toBe(1_048_576);
    const c = load({ MAX_UPLOAD_BYTES: '32000000', PLAN_STEPS_MAX: '5000' });
    expect(c.maxUploadBytes).toBe(32_000_000);
    expect(c.maxSteps).toBe(5000);
    // Out of bounds: kept inside them
    expect(load({ MAX_UPLOAD_BYTES: '1' }).maxUploadBytes).toBe(16_000);
    expect(load({ MAX_UPLOAD_BYTES: '99999999' }).maxUploadBytes).toBe(67_108_864);
    expect(load({ PLAN_STEPS_MAX: '0' }).maxSteps).toBe(1);
    expect(load({ STORAGE_QUOTA_MB: '99999999999' }).quota.bytes).toBe(16_777_216 * 1024 ** 2);
  });

  it('reads confirmation times, storage, registration, CORS and the gateway', () => {
    const d = load({});
    expect(d.ack).toEqual({ minorMs: 2600, majorMs: 39000 });
    expect(d.quota.bytes).toBe(10 * 1024 ** 3);
    expect(d.quota.warnBytes).toBe(9 * 1024 ** 3);
    expect(d.registration).toBe(true);
    expect(d.passwordReset).toBe(false);
    expect(d.corsOrigins).toBe('*');
    expect(d.s3).toBeNull();
    const c = load({ ACK_MINOR_MS: '3000', ACK_MAJOR_MS: '1000', STORAGE_QUOTA_MB: '100', STORAGE_WARN_MB: '500', CORS_ORIGINS: 'https://a.example, capacitor://localhost/', REGISTRATION_ENABLED: 'false' });
    expect(c.ack).toEqual({ minorMs: 3000, majorMs: 3000 });
    expect(c.quota).toEqual({ bytes: 100 * 1024 ** 2, warnBytes: 100 * 1024 ** 2 });
    expect(c.corsOrigins).toEqual(['https://a.example', 'capacitor://localhost']);
    expect(c.registration).toBe(false);
    expect(fails({ ...BASE, CORS_ORIGINS: 'not an origin' })).toMatch(/CORS_ORIGINS/);
    expect(fails({ ...BASE, GATEWAY_SECRET: 'short' })).toMatch(/GATEWAY_SECRET/);
  });

  it('the file storage (S3): the four settings go together, are checked, and are required in production', () => {
    const S3 = { S3_ENDPOINT: 'http://s3:8333/', S3_BUCKET: 'plan-files', S3_ACCESS_KEY: 'plan-access-key-123', S3_SECRET_KEY: 'plan-secret-key-0123456789abcdef' };
    expect(load(S3).s3).toEqual({
      endpoint: 'http://s3:8333',
      region: 'us-east-1',
      bucket: 'plan-files',
      accessKey: 'plan-access-key-123',
      secretKey: 'plan-secret-key-0123456789abcdef',
      forcePathStyle: true,
      prefix: '',
      timeoutMs: 39_000,
    });
    expect(load({ ...S3, S3_PREFIX: '/action-plan', S3_REGION: 'auto', S3_FORCE_PATH_STYLE: 'false', S3_TIMEOUT_S: '9999' }).s3).toMatchObject({ prefix: 'action-plan/', region: 'auto', forcePathStyle: false, timeoutMs: 300_000 });
    expect(fails({ ...BASE, S3_BUCKET: 'plan-files' })).toMatch(/S3_ENDPOINT, S3_ACCESS_KEY, S3_SECRET_KEY are missing/);
    expect(fails({ ...BASE, ...S3, S3_ENDPOINT: 's3:8333' })).toMatch(/S3_ENDPOINT/);
    expect(fails({ ...BASE, ...S3, S3_BUCKET: 'Plan_Files' })).toMatch(/S3_BUCKET/);
    expect(fails({ ...BASE, ...S3, S3_SECRET_KEY: 'with spaces inside' })).toMatch(/S3_SECRET_KEY/);
    expect(fails({ ...BASE, ...S3, S3_PREFIX: 'a b' })).toMatch(/S3_PREFIX/);
    expect(fails({ ...BASE, ...S3, S3_REGION: 'EU West' })).toMatch(/S3_REGION/);
    expect(fails({ ...BASE, NODE_ENV: 'production', GATEWAY_SECRET: 'x'.repeat(40), JWT_SECRET: 'y'.repeat(40) })).toMatch(/S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY and S3_SECRET_KEY are required/);
  });

  it('the gateway key: required only behind the gateway, read from .env or from the shared file', () => {
    expect(load({}).gatewayRequired).toBe(false);
    expect(load({ GATEWAY_REQUIRED: 'true' }).gatewayRequired).toBe(true);
    const missing = load({ GATEWAY_REQUIRED: 'true', GATEWAY_KEY_FILE: '/nonexistent/key' });
    expect(gatewayKey(missing)).toBeNull();
    const secret = 'k'.repeat(40);
    expect(gatewayKey(load({ GATEWAY_REQUIRED: 'true', GATEWAY_SECRET: secret }))).toBe(secret);
    expect(fails({ ...BASE, GATEWAY_SECRET: `${'k'.repeat(40)} !` })).toMatch(/GATEWAY_SECRET/);
  });

  it('uses defaults for blank or non-numeric values and clamps supported numeric overrides', () => {
    const defaults = load({});
    expect(load({ PORT: '', DB_PORT: 'wrong', SESSION_DAYS: ' ', OPS_POLL_MS: 'invalid' })).toMatchObject({
      port: defaults.port, sessionDays: defaults.sessionDays,
      db: { port: defaults.db.port }, ops: { pollMs: defaults.ops.pollMs },
    });
    expect(load({ PORT: '99999', DB_PORT: '-5', SESSION_DAYS: '0', SYNC_INTERVAL_S: '-1',
      ACK_MINOR_MS: '0', ACK_MAJOR_MS: '999999', OPS_FLEX_MS: '-100', OPS_POLL_MS: '1' })).toMatchObject({
      port: 65_535, sessionDays: 1, db: { port: 1 }, syncIntervalMs: 5_000,
      ack: { minorMs: 500, majorMs: 300_000 }, ops: { flexMs: 0, pollMs: 200 },
    });
    expect(load({ PORT: '38653', MAX_UPLOAD_BYTES: '67108863', SYNC_INTERVAL_S: '17', STORAGE_QUOTA_MB: '13', STORAGE_WARN_MB: '10' }))
      .toMatchObject({ port: 38653, maxUploadBytes: 67_108_863, syncIntervalMs: 17_000, quota: { bytes: 13 * 1024 ** 2, warnBytes: 10 * 1024 ** 2 } });
  });

  it('uses the explicit gateway key and the file-supplied SMTP password when both sources are set', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ap-qa-config-'));
    const file = join(dir, 'synthetic-secret');
    const fileSecret = 'f'.repeat(40);
    const explicit = 'e'.repeat(40);
    const mail = { SMTP_HOST: 'localhost', SMTP_SECURITY: 'none', SMTP_USERNAME: 'fixture', MAIL_FROM: 'qa@example.invalid' };
    try {
      writeFileSync(file, `${fileSecret}\n`, { mode: 0o600 });
      expect(gatewayKey(load({ GATEWAY_KEY_FILE: file }))).toBe(fileSecret);
      expect(gatewayKey(load({ GATEWAY_SECRET: explicit, GATEWAY_KEY_FILE: file }))).toBe(explicit);
      expect(load({ ...mail, SMTP_PASSWORD: explicit, SMTP_PASSWORD_FILE: file }).mail?.password).toBe(fileSecret);
      expect(() => load({ ...mail, SMTP_PASSWORD_FILE: join(dir, 'missing') })).toThrow(/SMTP_PASSWORD_FILE/);
      expect(() => load({ ...mail, SMTP_HOST: 'mail.example.invalid', SMTP_PASSWORD: explicit })).toThrow(/SMTP_SECURITY=none/);
      expect(load({ SMTP_USERNAME: ' ', SMTP_HOST: 'ignored.example.invalid' }).mail).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('allowed hosts', () => {
  it('0.0.0.0 (or an empty list) allows every address', () => {
    expect(parseAllowedHosts('0.0.0.0').any).toBe(true);
    expect(parseAllowedHosts('localhost, 0.0.0.0').any).toBe(true);
    expect(parseAllowedHosts('').any).toBe(true);
    expect(isHostAllowed(parseAllowedHosts('0.0.0.0'), 'anything.example')).toBe(true);
  });

  it('accepts only the listed domains and IPs, ignoring ports, case and schemes', () => {
    const a = parseAllowedHosts('localhost,192.168.1.5,https://Example.com:8443/,*.plan.org,[::1]');
    expect(isHostAllowed(a, 'localhost:8080')).toBe(true);
    expect(isHostAllowed(a, '192.168.1.5')).toBe(true);
    expect(isHostAllowed(a, 'EXAMPLE.com')).toBe(true);
    expect(isHostAllowed(a, 'team.plan.org')).toBe(true);
    expect(isHostAllowed(a, '[::1]:3000')).toBe(true);
    expect(isHostAllowed(a, 'plan.org')).toBe(false);
    expect(isHostAllowed(a, 'evil.com')).toBe(false);
    expect(isHostAllowed(a, 'example.com.evil.com')).toBe(false);
    expect(isHostAllowed(a, undefined)).toBe(false);
    expect(hostOf('Example.COM:8080')).toBe('example.com');
  });

  it('stops the start with a clear message when an entry is not a host', () => {
    expect(() => parseAllowedHosts('localhost,exa mple.com')).toThrow(/is not a domain or an IP address/);
    expect(fails({ ...BASE, ALLOWED_HOSTS: 'local host' })).toMatch(/ALLOWED_HOSTS/);
  });
});
