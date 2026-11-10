import { loadPlanText } from '@plan/core/file';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readPrivateBackup, restorePrivateBackup } from '../src/services/privatePlan.ts';
import { ANA, startApp, uid, type TestApp } from './helpers.ts';

/** A YAML cleaner is allowed to normalize its text, but not the signed private data. */
describe('private backup round-trip across YAML whitespace normalization', () => {
  let t: TestApp;
  beforeAll(async () => { t = await startApp(); });
  afterAll(async () => t.close());

  it('exports and reimports both nonbreaking space variants in the same account', async () => {
    const user = await t.deps.accounts.byUsername(ANA.username);
    if (!user) throw new Error('Expected test account');
    const noteUid = uid('nonbreakingspacenote');
    const body = 'Precio: 10\u00a0€ y 20\u202f€ · Cafe\u0301 "texto" 🐾';
    const now = new Date().toISOString();
    await t.db.kysely.insertInto('notes').values({ uid: noteUid, user_id: user.id, body, position: 1, created_at: now, updated_at: now, archived_at: null }).execute();

    const yaml = await t.deps.plans.yaml(user.id, [], true);
    expect(yaml).toMatch(/private_backup:/);
    const loaded = loadPlanText(yaml);
    expect(loaded.ok).toBe(true);
    expect(loaded.privateBackup).toBeDefined();
    const signed = loaded.privateBackup as { payload: string; signature: string };
    await expect(readPrivateBackup(t.db.kysely, user.id, { ...signed, payload: signed.payload + ' ' }, t.cfg.jwtSecret!))
      .rejects.toMatchObject({ code: 'invalid-body' });
    const data = await readPrivateBackup(t.db.kysely, user.id, loaded.privateBackup, t.cfg.jwtSecret!);
    // The backup signature uses the instance secret held by Plans; it may be
    // generated during startup rather than set directly by .env.
    expect(data?.notes.find((note) => note.uid === noteUid)?.body).toBe(body);

    await t.db.kysely.deleteFrom('notes').where('uid', '=', noteUid).execute();
    if (!data) throw new Error('Expected verified private backup');
    await t.db.kysely.transaction().execute((trx) => restorePrivateBackup(trx, user.id, data));
    const restored = await t.db.kysely.selectFrom('notes').select('body').where('uid', '=', noteUid).executeTakeFirst();
    expect(restored?.body).toBe(body);
  });
});
