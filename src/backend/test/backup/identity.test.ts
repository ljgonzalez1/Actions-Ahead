import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config/env.ts';
import { Accounts, type UserRow } from '../../src/services/accounts.ts';
import { ApiIdentity } from '../../src/services/apiIdentity.ts';
import { Audit } from '../../src/services/audit.ts';
import { quiet } from '../helpers.ts';
import { ADMIN_ACTOR, createHarness, type Harness } from './harness.ts';

// Two embedded databases per test: generous limits when the machine is busy
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/**
 * REQ_BACKUP_RESTORE · a restore never lets a credential of the discarded data in: no numeric id is
 * handed out twice, and every session and media key names its account by its stable uid and the
 * generation of the data (rotated by the restore), on every replica.
 */

const SECRET = 'restore-identity-secret-0123456789abcdef';
let h: Harness;
afterEach(async () => {
  await h?.close();
});

/** An API replica on the main database (its own caches) */
function replica(): { accounts: Accounts; identity: ApiIdentity } {
  const cfg = loadConfig({ NODE_ENV: 'test', ADMIN_USERNAME: 'boss', ADMIN_PASSWORD: 'Boss-pass-1234', IP_COUNTRY_FILE: '', DB_HOST: 'db', DB_NAME: 'plan', JWT_SECRET: SECRET } as NodeJS.ProcessEnv);
  // generationCacheMs 0: the test checks the generation on every request (a real replica trusts it for a second)
  const accounts = new Accounts(cfg, h.main, quiet, new Audit(h.main), { generationCacheMs: 0 });
  return { accounts, identity: new ApiIdentity(async () => 'db-uid', SECRET) };
}

async function createUser(username: string, uid: string): Promise<UserRow> {
  const at = h.clock.iso();
  await h.main.kysely.insertInto('users').values({ uid, username, username_key: username, password_hash: 'x', role: 'user', status: 'active', api_access: false, created_at: at, updated_at: at }).execute();
  const row = await replica().accounts.byUsername(username);
  if (!row) throw new Error('not created');
  return row;
}

async function restoreBackup(): Promise<void> {
  const st = await h.service.status();
  await h.service.restore(ADMIN_ACTOR, { point: { generation: st.generation, seq: st.lastCopy.seq }, acknowledgeLoss: true }, null);
  expect(await h.tick()).toMatchObject({ action: 'task', kind: 'restore', status: 'done' });
}

describe('REQ_BACKUP_RESTORE · credentials of the discarded data', () => {
  it('an account created after the point never lends its id, session or media key to the next account', async () => {
    h = await createHarness();
    await h.enable();
    await h.flush();
    const r1 = replica();
    // Carla signs up after the point, signs in, and her session is read by two replicas (cached there)
    const carla = await createUser('carla', 'C'.repeat(64));
    const session = (await r1.accounts.issueSession(carla)).token;
    const media = r1.identity.mediaToken(carla, await r1.accounts.authGeneration());
    const r2 = replica();
    expect((await r1.accounts.verify(session))?.uid).toBe(carla.uid);
    expect((await r2.accounts.verify(session))?.uid).toBe(carla.uid);
    await restoreBackup();
    // Dana signs up after the restore: never Carla's id
    const dana = await createUser('dana', 'D'.repeat(64));
    expect(dana.id).toBeGreaterThan(carla.id);
    // Carla's session and media key open nothing, on any replica (the one that had her cached too)
    for (const r of [r1, r2, replica()]) {
      expect(await r.accounts.verify(session)).toBeNull();
      const gen = await r.accounts.authGeneration();
      expect(r.identity.mediaValid(media, { ...dana, id: carla.id }, gen)).toBe(false);
      expect(r.identity.mediaValid(media, dana, gen)).toBe(false);
    }
    // Dana's own session and media key work
    const own = (await r1.accounts.issueSession(dana)).token;
    expect((await r2.accounts.verify(own))?.uid).toBe(dana.uid);
    expect(r2.identity.mediaValid(r2.identity.mediaToken(dana, await r2.accounts.authGeneration()), dana, await r2.accounts.authGeneration())).toBe(true);
  });

  it('a session revoked after the point (a new password) does not come back with the restored session version', async () => {
    h = await createHarness();
    await h.enable();
    await h.flush();
    const r = replica();
    const ana = await r.accounts.byUsername('ana');
    if (!ana) throw new Error('no ana');
    const stolen = (await r.accounts.issueSession(ana)).token;
    expect(await r.accounts.verify(stolen)).not.toBeNull();
    // Ana changes her password after the point: that session ends
    await h.main.kysely.updateTable('users').set({ token_version: ana.token_version + 1 }).where('id', '=', ana.id).execute();
    r.accounts.forget(ana.id);
    expect(await r.accounts.verify(stolen)).toBeNull();
    await restoreBackup();
    // The restored row has the old session version again: the session is still refused (another generation)
    expect((await r.accounts.byId(ana.id, true))?.token_version).toBe(ana.token_version);
    expect(await r.accounts.verify(stolen)).toBeNull();
    // Signing in again works
    const fresh = await r.accounts.byId(ana.id, true);
    if (!fresh) throw new Error('no ana');
    expect((await r.accounts.verify((await r.accounts.issueSession(fresh)).token))?.username).toBe('ana');
  });

  it('a session names its account by uid: the same numeric id with another uid is refused', async () => {
    h = await createHarness();
    const r = replica();
    const ana = await r.accounts.byUsername('ana');
    if (!ana) throw new Error('no ana');
    const token = (await r.accounts.issueSession(ana)).token;
    await h.main.kysely.updateTable('users').set({ uid: 'Z'.repeat(64) }).where('id', '=', ana.id).execute();
    r.accounts.forget(ana.id);
    expect(await r.accounts.verify(token)).toBeNull();
  });
});
