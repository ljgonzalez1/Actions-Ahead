import { SHARES } from '@plan/config';
import type { ShareInfo, SharesResponse } from '@plan/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newShareToken } from '../src/services/shares.ts';
import { nowIso } from '../src/db/util.ts';
import { ANA, codeOf, startApp, type Client, type TestApp } from './helpers.ts';

/** Historical revocations and expiry must not exhaust the active shared-link quota. */
describe('active shared-link quota', () => {
  let t: TestApp;
  let ana: Client;
  let owner: { id: number; username: string };

  beforeEach(async () => {
    t = await startApp();
    ana = await t.login(ANA);
    const account = await t.deps.accounts.byUsername(ANA.username);
    if (!account) throw new Error('The test account is missing');
    owner = { id: account.id, username: account.username };
  });
  afterEach(async () => t.close());

  it('keeps 100 revoked links without preventing a new one', async () => {
    const old: ShareInfo[] = [];
    for (let i = 0; i < SHARES.maxPerUser; i++) {
      old.push(await t.deps.shares.create(owner, { tabs: [SHARES.allTabs] }, '127.0.0.1'));
    }
    const full = await ana.post('/api/shares', { tabs: [SHARES.allTabs] });
    expect(codeOf(full)).toBe('share-limit');

    for (const share of old) await t.deps.shares.revoke(owner, share.id, '127.0.0.1');

    const history = await ana.ok<SharesResponse>(ana.get('/api/shares'));
    expect(history.shares).toHaveLength(SHARES.maxPerUser);
    expect(history.shares.every((share) => share.revokedAt !== null)).toBe(true);
    expect((await t.client().get(`/api/share/${old[0]!.token}/head`)).statusCode).toBe(410);

    const fresh = await ana.ok<{ share: ShareInfo }>(ana.post('/api/shares', { tabs: [SHARES.allTabs] }));
    expect(fresh.share.revokedAt).toBeNull();
    expect((await ana.ok<SharesResponse>(ana.get('/api/shares'))).shares).toHaveLength(SHARES.maxPerUser + 1);
    expect((await t.client().get(`/api/share/${fresh.share.token}/head`)).statusCode).toBe(200);
  }, 120_000);

  it('excludes expired links while still enforcing the limit on usable links', async () => {
    // Fill all usable slots in one query to verify the expiry boundary independently.
    const count = SHARES.maxPerUser;
    const expiry = new Date(Date.now() + 60 * 60_000).toISOString();
    const records = Array.from({ length: count }, (_, i) => ({
      user_id: owner.id,
      token: newShareToken(),
      label: 'quota-expiry-test',
      tabs: JSON.stringify([SHARES.allTabs]),
      created_at: nowIso(),
      expires_at: expiry,
      revoked_at: null,
      last_seen_at: null,
    }));
    await t.db.kysely.insertInto('shares').values(records).execute();

    expect(codeOf(await ana.post('/api/shares', { tabs: [SHARES.allTabs] }))).toBe('share-limit');
    await t.db.kysely.updateTable('shares')
      .set({ expires_at: new Date(Date.now() - 1000).toISOString() })
      .where('user_id', '=', owner.id)
      .where('label', '=', 'quota-expiry-test')
      .execute();

    const fresh = await ana.ok<{ share: ShareInfo }>(ana.post('/api/shares', { tabs: [SHARES.allTabs] }));
    expect(fresh.share.revokedAt).toBeNull();
    expect((await t.client().get(`/api/share/${records[0]!.token}/head`)).statusCode).toBe(410);
    const history = await ana.ok<SharesResponse>(ana.get('/api/shares'));
    expect(history.shares).toHaveLength(SHARES.maxPerUser + 1);
  });
});
