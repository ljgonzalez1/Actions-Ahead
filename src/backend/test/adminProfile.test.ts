import type { SessionResponse } from '@plan/core';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config/env.ts';
import { ensureSecretsKeyFile, readSecretsKey, SecretBox, SecretUnreadable } from '../src/services/mail/secrets.ts';
import { ADMIN, ANA, codeOf, quiet, startApp, type Client, type TestApp } from './helpers.ts';

/** REQ_ADMIN_PROFILE, REQ_ADMIN_NO_TUTORIAL and the key of stored secrets (REQ_MAIL_PANEL) */

let t: TestApp;
let admin: Client;
let ana: Client;

beforeAll(async () => {
  t = await startApp();
  admin = await t.login(ADMIN);
  ana = await t.login(ANA);
});
afterAll(async () => t.close());

describe('REQ_ADMIN_PROFILE · the administrator edits its own profile', () => {
  it('saves names, phone and e-mail of the signed-in administrator, without changing its identity or role', async () => {
    const before = await admin.ok<SessionResponse>(admin.get('/api/auth/me'));
    const r = await admin.ok<SessionResponse>(admin.put('/api/admin/profile', { firstNames: 'Marta', lastNames: 'Rojas Díaz', phone: '+56 9 8765 4321', email: 'marta@example.com' }));
    expect(r.user).toMatchObject({ id: before.user.id, uid: before.user.uid, username: ADMIN.username, role: 'admin', profile: { firstNames: 'Marta', lastNames: 'Rojas Díaz', phone: '+56 9 8765 4321', email: 'marta@example.com' } });
    // Read again: kept
    expect((await admin.ok<SessionResponse>(admin.get('/api/auth/me'))).user.profile.email).toBe('marta@example.com');
    // Only the fields given change
    expect((await admin.ok<SessionResponse>(admin.put('/api/admin/profile', { phone: '+56 2 2345 6789' }))).user.profile).toMatchObject({ firstNames: 'Marta', phone: '+56 2 2345 6789' });
    // The address alerts go to is the saved one
    expect(await t.deps.mailSettings.adminAddress()).toMatchObject({ email: 'marta@example.com' });
  });

  it('validates like the profile of a user and refuses changing the identity or another account', async () => {
    const bad = await admin.put('/api/admin/profile', { email: 'is not an email' });
    expect(codeOf(bad)).toBe('profile-invalid');
    for (const field of ['username', 'role', 'id', 'userId']) {
      const r = await admin.put('/api/admin/profile', { firstNames: 'Other', [field]: field === 'role' ? 'user' : field === 'username' ? 'other' : 2 });
      expect(r.statusCode).toBe(403);
      expect(codeOf(r)).toBe('profile-identity');
    }
    // A user cannot use it, and the e-mail of another account is taken
    expect(codeOf(await ana.put('/api/admin/profile', { firstNames: 'Ana' }))).toBe('forbidden');
    await ana.ok(ana.put('/api/me/profile', { firstNames: 'Ana', lastNames: 'Pérez', birthDate: '1990-04-12', phone: '+56 9 1234 5678', email: 'ana@example.com' }));
    expect(codeOf(await admin.put('/api/admin/profile', { email: 'ANA@example.com' }))).toBe('email-taken');
    expect((await admin.ok<SessionResponse>(admin.get('/api/auth/me'))).user.role).toBe('admin');
  });
});

describe('REQ_ADMIN_NO_TUTORIAL · the administrator never gets tutorials or welcome steps', () => {
  it('first access, a chosen language and a reload: no first steps for the administrator; a user keeps its path', async () => {
    const first = await admin.ok<SessionResponse>(admin.get('/api/auth/me'));
    expect(first.user.prefs.setup).toBeUndefined();
    const lang = await admin.ok<SessionResponse>(admin.put('/api/me/locale', { locale: 'es_CL' }));
    expect(lang.user.prefs.setup).toBeUndefined();
    // Even a value written by an older screen is not given back to the administrator
    await admin.ok(admin.put('/api/me/prefs', { setup: 'tutorial' }));
    expect((await admin.ok<SessionResponse>(admin.get('/api/auth/me'))).user.prefs.setup).toBeUndefined();
    const reload = await t.login(ADMIN);
    expect((await reload.ok<SessionResponse>(reload.get('/api/auth/me'))).user.prefs.setup).toBeUndefined();
    // A new user starts its first steps after choosing a language
    await admin.ok(admin.post('/api/admin/users', { username: 'newbie', password: 'New-p4ss-w0rd' }));
    const newbie = await t.login({ username: 'newbie', password: 'New-p4ss-w0rd' });
    expect((await newbie.ok<SessionResponse>(newbie.get('/api/auth/me'))).user.prefs.setup).toBe('sizes');
    expect((await newbie.ok<SessionResponse>(newbie.put('/api/me/locale', { locale: 'pt_BR' }))).user.prefs.setup).toBe('sizes');
  });
});

describe('SECRETS_KEY · the key of the stored secrets lives outside the database', () => {
  const base = { NODE_ENV: 'test', ADMIN_USERNAME: 'boss', ADMIN_PASSWORD: 'Boss-pass-1234', JWT_SECRET: 'test-session-secret-0123456789-abcdefghijklmnopq', DATA_DIR: '/tmp', IP_COUNTRY_FILE: '' };

  it('reads SECRETS_KEY (at least 32 characters, no spaces) or the key file written once by «migrate»', () => {
    expect(loadConfig(base as NodeJS.ProcessEnv).secrets).toEqual({ key: null, keyFile: '/run/plan-secrets/key' });
    expect(loadConfig({ ...base, SECRETS_KEY: 'k'.repeat(32) } as NodeJS.ProcessEnv).secrets.key).toBe('k'.repeat(32));
    expect(() => loadConfig({ ...base, SECRETS_KEY: 'k'.repeat(31) } as NodeJS.ProcessEnv)).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, SECRETS_KEY: `${'k'.repeat(20)} ${'k'.repeat(20)}` } as NodeJS.ProcessEnv)).toThrow(/spaces/);
    // Has no mail settings in .env: SMTP_* and MAIL_FROM are ignored (the panel configures e-mail)
    expect('mail' in loadConfig({ ...base, SMTP_USERNAME: 'x', SMTP_PASSWORD: 'y', MAIL_FROM: 'a@b.c' } as NodeJS.ProcessEnv)).toBe(false);
    const dir = mkdtempSync(join(tmpdir(), 'plan-secrets-'));
    try {
      const file = join(dir, 'sub', 'key');
      expect(readSecretsKey({ key: null, keyFile: file })).toBeNull();
      ensureSecretsKeyFile(file, quiet);
      const written = readFileSync(file, 'utf8').trim();
      expect(written.length).toBeGreaterThanOrEqual(32);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      // Never replaced once written
      ensureSecretsKeyFile(file, quiet);
      expect(readFileSync(file, 'utf8').trim()).toBe(written);
      expect(readSecretsKey({ key: null, keyFile: file })).toBe(written);
      expect(readSecretsKey({ key: 'z'.repeat(40), keyFile: file })).toBe('z'.repeat(40));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('AES-256-GCM: opens what it sealed, refuses another key and any tampering', () => {
    const box = new SecretBox('a'.repeat(40));
    const sealed = box.seal('smtp-secret-pass');
    expect(sealed).toMatch(/^v1\.[A-Za-z0-9_-]{12}\./);
    expect(sealed).not.toContain('secret-pass');
    expect(box.open(sealed)).toBe('smtp-secret-pass');
    expect(box.seal('smtp-secret-pass')).not.toBe(sealed);
    expect(() => new SecretBox('b'.repeat(40)).open(sealed)).toThrow(SecretUnreadable);
    expect(new SecretBox('b'.repeat(40)).canOpen(sealed)).toBe(false);
    const parts = sealed.split('.');
    parts[4] = `${parts[4]?.slice(0, -2)}AA`;
    expect(() => box.open(parts.join('.'))).toThrow(SecretUnreadable);
    expect(() => new SecretBox(null).seal('x')).toThrow();
  });
});
