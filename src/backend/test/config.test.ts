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
    expect(loadConfig({ NODE_ENV: 'development', DATA_DIR: '/tmp/x', IP_COUNTRY_FILE: '' } as NodeJS.ProcessEnv).admin.username).toBe('admin');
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
    expect(load({ DB_CLIENT: 'postgresql' }).db.client).toBe('postgres');
    expect(load({ DATABASE_URL: 'postgres://u:p@h/db' }).db.client).toBe('postgres');
    expect(load({ DB_SSL: 'aws-rds' }).db.ssl).toBe('aws-rds');
    expect(fails({ ...BASE, DB_CLIENT: 'oracle' })).toMatch(/DB_CLIENT/);
  });

  it('refuses the engines retired in v8 before accepting requests, saying what to change (AP2_POSTGRES)', () => {
    for (const engine of ['mysql', 'mariadb', 'sqlite', 'aurora-mysql']) expect(fails({ ...BASE, DB_CLIENT: engine })).toMatch(/no longer supported: Action Plan 8 only runs on PostgreSQL/);
    expect(fails({ ...BASE, DATABASE_URL: 'mysql://u:p@h/db' })).toMatch(/DATABASE_URL must start with postgres/);
    expect(fails({ ...BASE, DATABASE_URL: 'mariadb://u:p@h/db' })).toMatch(/DATABASE_URL/);
    expect(fails({ ...BASE, DB_SSL: 'maybe' })).toMatch(/DB_SSL/);
    expect(fails({ ...BASE, JWT_SECRET: 'short' })).toMatch(/JWT_SECRET/);
    expect(fails({ ...BASE, PUBLIC_APP_URL: 'plan.example.com' })).toMatch(/PUBLIC_APP_URL/);
    expect(load({ SESSION_DAYS: '9999' }).sessionDays).toBe(365);
  });

  it('reads the limits of plans: 64 MiB of YAML in bytes and 1 048 576 steps (AP2_LIMITE_YAML, AP2_LIMITE_NODOS)', () => {
    // v8 deliberately changes the unit: MAX_UPLOAD_BYTES in bytes (v7's MAX_UPLOAD_KB of 1000 B is gone)
    const d = load({});
    expect(d.maxUploadBytes).toBe(67_108_864);
    expect(d.transportMaxBytes).toBe(134_217_728);
    expect(d.maxSteps).toBe(1_048_576);
    const c = load({ MAX_UPLOAD_BYTES: '32000000', PLAN_STEPS_MAX: '5000', GATEWAY_BODY_MAX: '256m' });
    expect(c.maxUploadBytes).toBe(32_000_000);
    expect(c.transportMaxBytes).toBe(256 * 1024 * 1024);
    expect(c.maxSteps).toBe(5000);
    // The old variable means nothing any more
    expect(load({ MAX_UPLOAD_KB: '16' }).maxUploadBytes).toBe(67_108_864);
    // Out of bounds: kept inside them
    expect(load({ MAX_UPLOAD_BYTES: '1' }).maxUploadBytes).toBe(16_000);
    expect(load({ MAX_UPLOAD_BYTES: '99999999999' }).maxUploadBytes).toBe(536_870_912);
    expect(load({ GATEWAY_BODY_MAX: 'mucho' }).transportMaxBytes).toBe(134_217_728);
    expect(load({ PLAN_STEPS_MAX: '0' }).maxSteps).toBe(1);
    expect(load({ STORAGE_QUOTA_MB: '99999999999' }).quota.bytes).toBe(16_777_216 * 1024 ** 2);
  });

  it('reads confirmation times, storage, registration, CORS and the gateway', () => {
    const d = load({});
    // AP2_TIMEOUT_AUMENTAR: v7 2 s and 30 s × 1.3
    expect(d.ack).toEqual({ minorMs: 2600, majorMs: 39000 });
    expect(d.quota.bytes).toBe(10 * 1024 ** 3);
    expect(d.quota.warnBytes).toBe(9 * 1024 ** 3);
    expect(d.registration).toBe(true);
    // v8: PASSWORD_RESET_ENABLED and the SMTP_* settings are gone (the mail panel decides, AP2_CORREO_PANEL)
    expect('passwordReset' in d).toBe(false);
    expect('mail' in d).toBe(false);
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
      // AP2_TIMEOUT_AUMENTAR: v7 30 s × 1.3 (S3_TIMEOUT_S unset)
      timeoutMs: 39_000,
      // AP2_S3_CONFIG: the self-check finds out whether the store honours conditional writes and deletes
      conditional: 'auto',
    });
    expect(load({ ...S3, S3_CONDITIONAL_WRITES: 'off' }).s3?.conditional).toBe('off');
    expect(load({ ...S3, S3_CONDITIONAL_WRITES: 'true' }).s3?.conditional).toBe('on');
    expect(fails({ ...BASE, ...S3, S3_CONDITIONAL_WRITES: 'sometimes' })).toMatch(/S3_CONDITIONAL_WRITES/);
    // An AWS endpoint with the virtual-host style, a MinIO or R2 endpoint with the path style
    expect(load({ ...S3, S3_ENDPOINT: 'https://s3.eu-west-1.amazonaws.com', S3_REGION: 'eu-west-1', S3_FORCE_PATH_STYLE: 'false' }).s3).toMatchObject({ endpoint: 'https://s3.eu-west-1.amazonaws.com', region: 'eu-west-1', forcePathStyle: false });
    expect(load({ ...S3, S3_ENDPOINT: 'https://0123456789abcdef.r2.cloudflarestorage.com', S3_REGION: 'auto' }).s3).toMatchObject({ region: 'auto', forcePathStyle: true });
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
