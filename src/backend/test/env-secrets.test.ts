import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, SECRET_FILE_VARIABLES, withFileSecrets } from '../src/config/env.ts';

/** AP2_REPLICAS (Swarm secrets): NAME_FILE=/run/secrets/name instead of NAME in the environment */
const dir = mkdtempSync(join(tmpdir(), 'ap-secrets-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const secret = (name: string, text: string): string => {
  const f = join(dir, name);
  writeFileSync(f, text);
  return f;
};
const BASE = { ADMIN_USERNAME: 'root', DATA_DIR: '/tmp/plan-test-data', IP_COUNTRY_FILE: '' };

describe('secrets from files (Docker secrets)', () => {
  it('reads NAME_FILE into NAME, without the final line break, and leaves process.env alone', () => {
    const env = { ADMIN_PASSWORD_FILE: secret('admin', 'Clave-de-prueba-1234\n'), DB_PASSWORD_FILE: secret('db', 'otra\r\n') };
    const out = withFileSecrets(env);
    expect(out['ADMIN_PASSWORD']).toBe('Clave-de-prueba-1234');
    expect(out['DB_PASSWORD']).toBe('otra');
    expect(env).not.toHaveProperty('ADMIN_PASSWORD');
    const cfg = loadConfig({ ...BASE, ...env } as NodeJS.ProcessEnv);
    expect(cfg.admin.password).toBe('Clave-de-prueba-1234');
    expect(cfg.db.password).toBe('otra');
  });

  it('covers every secret of the deployment', () => {
    for (const n of ['ADMIN_PASSWORD', 'INITIAL_USER_PASSWORD', 'JWT_SECRET', 'DB_PASSWORD', 'DATABASE_URL', 'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'GATEWAY_SECRET', 'VAPID_PRIVATE_KEY']) expect(SECRET_FILE_VARIABLES).toContain(n);
  });

  it('refuses both at once, a missing file and a file too large for a secret', () => {
    const both = () => withFileSecrets({ JWT_SECRET: 'x'.repeat(40), JWT_SECRET_FILE: secret('jwt', 'y'.repeat(40)) });
    expect(both).toThrow(ConfigError);
    expect(both).toThrow(/JWT_SECRET and JWT_SECRET_FILE are both set/);
    expect(() => withFileSecrets({ S3_SECRET_KEY_FILE: join(dir, 'missing') })).toThrow(/S3_SECRET_KEY_FILE=.*cannot be read/);
    expect(() => withFileSecrets({ DATABASE_URL_FILE: secret('huge', 'x'.repeat(17 * 1024)) })).toThrow(/too large/);
    // An empty NAME next to NAME_FILE is not «both»
    expect(withFileSecrets({ GATEWAY_SECRET: '', GATEWAY_SECRET_FILE: secret('gw', 'k'.repeat(40)) })['GATEWAY_SECRET']).toBe('k'.repeat(40));
  });
});
