import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env.ts';

const BASE = { ADMIN_USERNAME: 'operator', ADMIN_PASSWORD: 'Operator-pass-123', IP_COUNTRY_FILE: '' };

describe('configuration variants without a frontend dependency', () => {
  it('configures a remote PostgreSQL URL and TLS without changing local defaults', () => {
    const remote = loadConfig({ ...BASE, DATABASE_URL: 'postgresql://user:pw@db.example.net:5432/plan', DB_SSL: 'require' });
    expect(remote.db.client).toBe('postgres');
    expect(remote.db.url).toContain('db.example.net');
    expect(remote.db.ssl).toBe('require');
    const local = loadConfig(BASE);
    expect(local.db.url).toBeNull();
  });
  it('accepts an external S3-compatible endpoint with no embedded S3 container', () => {
    const cfg = loadConfig({ ...BASE, S3_ENDPOINT: 'https://objects.example.net', S3_BUCKET: 'action-plan', S3_ACCESS_KEY: 'test-access', S3_SECRET_KEY: 'test-secret', S3_REGION: 'auto' });
    expect(cfg.s3?.endpoint).toBe('https://objects.example.net');
    expect(cfg.s3?.region).toBe('auto');
    expect(loadConfig(BASE).s3).toBeNull(); // development-only fallback
  });
  it('rejects invalid database client, CORS origin and incomplete external S3 credentials', () => {
    expect(() => loadConfig({ ...BASE, DB_CLIENT: 'mysql' })).toThrow();
    expect(() => loadConfig({ ...BASE, CORS_ORIGINS: 'external-client.example' })).toThrow();
    expect(() => loadConfig({ ...BASE, S3_ENDPOINT: 'https://objects.example.net' })).toThrow();
  });
  it('supports separate API/frontend origins without wildcard credentials', () => {
    const cfg = loadConfig({ ...BASE, CORS_ORIGINS: 'https://app.example.net,https://admin.example.net', PUBLIC_URL: 'https://api.example.net' });
    expect(cfg.corsOrigins).toEqual(['https://app.example.net', 'https://admin.example.net']);
    expect(cfg.publicUrl).toBe('https://api.example.net');
  });
  it('preserves the configured upload maxima exactly', () => {
    const cfg = loadConfig({ ...BASE, PLAN_STEPS_MAX: '1048576', MAX_UPLOAD_BYTES: '67108864' });
    expect(cfg.maxSteps).toBe(1_048_576);
    expect(cfg.maxUploadBytes).toBe(67_108_864);
  });
});
