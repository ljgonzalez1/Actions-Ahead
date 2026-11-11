import type { AttachmentUploadResponse, EditResponse, OpResponse, PlanResponse, ShareInfo } from '@plan/core';
import sharp from 'sharp';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ANA, codeOf, uid, type Client } from '../test/helpers.ts';
import { emptyDatabase, hasRealServices, migrateInstance, realConfig, REAL, sameSessionOn, startInstance, type Instance } from './harness.ts';

/**
 * AP2_TEST_ENTORNO / AP2_TEST_CI: the API on a REAL PostgreSQL and a REAL S3-compatible storage
 * (versitygw), started by test-docker/run.sh inside the test stage of the image.
 *  · AP2_INSTANCIA_NUEVA, AP2_POSTGRES: a new, empty instance is initialized by «migrate» (one
 *    initial migration), and a second run changes nothing.
 *  · AP2_REPLICAS: two API instances on the same database and storage: a session, a change with
 *    its identifier and a shared link work whichever instance answers; a change replayed on the
 *    other instance is never applied twice.
 *  · Files: a photo goes to the real S3 and comes back through the other instance.
 */

const LINE = uid('lineadocker');
const STEP = uid('pasodocker');

describe.skipIf(!hasRealServices)('real PostgreSQL and S3 (npm run test:docker)', () => {
  let a: Instance;
  let b: Instance;
  let anaA: Client;
  let anaB: Client;

  beforeAll(async () => {
    await emptyDatabase(REAL.pgUrl);
  });
  afterAll(async () => {
    await a?.close();
    await b?.close();
  });

  it('AP2_INSTANCIA_NUEVA: «migrate» initializes an empty PostgreSQL with the single initial migration, and can run again', async () => {
    const first = await migrateInstance(realConfig());
    expect(first).toEqual(['0001_v8_initial']);
    const again = await migrateInstance(realConfig());
    expect(again).toEqual(['0001_v8_initial']);
    a = await startInstance();
    const v = await sql<{ v: string }>`select current_setting('server_version_num') as v`.execute(a.db.kysely);
    expect(Number(v.rows[0]?.v)).toBeGreaterThanOrEqual(180_000);
    expect(a.db.describe).toMatch(/127\.0\.0\.1|postgres/);
  });

  it('health: database and storage up through the real services', async () => {
    b = await startInstance();
    for (const inst of [a, b]) {
      const r = await inst.app.inject({ method: 'GET', url: '/api/health' });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ ok: true, db: 'up', storage: 'up' });
    }
  });

  it('AP2_REPLICAS: a session made on one instance works on the other (shared state, nothing local)', async () => {
    anaA = await a.login(ANA);
    anaB = sameSessionOn(b, anaA);
    const me = await anaB.ok<{ user: { username: string } }>(anaB.get('/api/auth/me'));
    expect(me.user.username).toBe(ANA.username);
  });

  it('AP2_REPLICAS: a change made on A is seen by B; replayed on B with the same identifier it is not applied twice', async () => {
    const p = await anaA.ok<PlanResponse>(anaA.get('/api/plan'));
    const body = {
      rev: p.rev,
      ops: [
        { op: 'line.create', uid: LINE, line: { name: 'Trámites' } },
        { op: 'step.create', uid: STEP, line: LINE, step: { title: 'Renovar el carnet' } },
      ],
    };
    const id = 'docker-op-000000000001';
    const first = await anaA.post('/api/plan/edit', body, { 'x-op-id': id });
    expect(first.statusCode).toBe(200);
    const head = first.json() as EditResponse;
    // The result is kept in PostgreSQL: the other instance knows it
    const known = (await anaB.get(`/api/ops/${id}`)).json() as OpResponse;
    expect(known.op).toMatchObject({ id, status: 'done', httpStatus: 200 });
    const replay = await anaB.post('/api/plan/edit', body, { 'x-op-id': id });
    expect(replay.statusCode).toBe(200);
    expect(replay.headers['x-op-replay']).toBe('1');
    const plan = await anaB.ok<PlanResponse>(anaB.get('/api/plan'));
    expect(plan.seq).toBe(head.seq);
    expect(plan.rev).toBe(head.rev);
    const line = plan.document.lines.find((l) => l.uid === LINE);
    expect(line?.steps.filter((s) => s.uid === STEP)).toHaveLength(1);
    // One committed change in the log of the account for that identifier, whatever instance was asked
    const ops = await sql<{ n: number }>`select count(*)::int as n from operations where op_id = ${id}`.execute(b.db.kysely);
    expect(ops.rows[0]?.n).toBe(1);
  });

  it('files: a photo is stored in the real S3 by A and read back through B', async () => {
    const photo = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#3366cc' } })
      .png()
      .toBuffer();
    const r = await anaA.send('POST', `/api/steps/${STEP}/attachments`, photo, { 'content-type': 'image/png', 'x-file-name': encodeURIComponent('carnet.png') });
    expect(r.statusCode).toBe(200);
    const att = (r.json() as AttachmentUploadResponse).attachment;
    const back = await anaB.get(`/api/attachments/${att.uid}`);
    expect(back.statusCode).toBe(200);
    expect(back.rawPayload.length).toBeGreaterThan(0);
    const thumb = await anaB.get(`/api/attachments/${att.uid}/thumb`);
    expect(thumb.statusCode).toBe(200);
  });

  it('AP2_COMPARTIR_RUTA: a link made on A is read on B, and revoked on B it is gone (410) on A too', async () => {
    const created = await anaA.ok<{ share: ShareInfo }>(anaA.post('/api/shares', { tabs: ['*'] }));
    const anon = b.client();
    expect((await anon.get(`/api/share/${created.share.token}`)).statusCode).toBe(200);
    await anaB.ok(anaB.post(`/api/shares/${created.share.id}/revoke`, {}));
    const gone = await a.client().get(`/api/share/${created.share.token}`);
    expect(gone.statusCode).toBe(410);
    expect(codeOf(gone)).toBe('share-gone');
    expect((await a.client().get('/api/share/abcdefghij012345')).statusCode).toBe(404);
  });

  it('AP2_REPLICAS: when one instance stops, the other keeps answering the same session', async () => {
    await a.close();
    const plan = await anaB.ok<PlanResponse>(anaB.get('/api/plan'));
    expect(plan.document.lines.some((l) => l.uid === LINE)).toBe(true);
    a = await startInstance();
    const back = sameSessionOn(a, anaB);
    expect((await back.get('/api/auth/me')).statusCode).toBe(200);
  });
});
