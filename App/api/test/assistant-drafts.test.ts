import type { AssistantDraftResponse } from '@plan/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, ANA, codeOf, profile, startApp, type Client, type TestApp } from './helpers.ts';

/** AP2_DOC_BORRADORES: a saved AI request belongs to the account, mode and plan revision. */
let app: TestApp;
let ana: Client;

beforeAll(async () => {
  app = await startApp();
  ana = await app.login(ANA);
});
afterAll(async () => app.close());

const getDraft = async (client: Client, mode: 'create' | 'update', planUid = '') =>
  (await client.ok<AssistantDraftResponse>(client.get(`/api/docs/draft?mode=${mode}&planUid=${planUid}`))).draft;

const saveDraft = async (client: Client, mode: 'create' | 'update', planUid: string, request: string, structure: string, baseVersion: number) =>
  client.post('/api/docs/draft', { mode, planUid, request, structure, baseVersion });

describe('assistant request drafts', () => {
  it('saves exact text and restores each mode independently', async () => {
    const plan = await app.db.kysely.selectFrom('plans').select('uid').where('user_id', '=', (await app.db.kysely.selectFrom('users').select('id').where('username', '=', ANA.username).executeTakeFirstOrThrow()).id).executeTakeFirstOrThrow();
    const newPlan = await getDraft(ana, 'create');
    expect(newPlan.revision).toBe(0);
    expect(newPlan.request).toBe('');
    const request = 'Paso inicial:\n\tGestionar una cita.\u00a0\nSegunda línea\u202f';
    const saved = (await ana.ok<AssistantDraftResponse>(saveDraft(ana, 'create', '', request, '', 0))).draft;
    expect(saved.revision).toBe(1);
    expect(saved.request).toBe(request);
    expect(await getDraft(ana, 'create')).toMatchObject(saved);
    const edit = (await ana.ok<AssistantDraftResponse>(saveDraft(ana, 'update', plan.uid, 'Cambiar una tarea', 'Mover una línea', 0))).draft;
    expect(edit.structure).toBe('Mover una línea');
    expect((await getDraft(ana, 'update', plan.uid)).request).toBe('Cambiar una tarea');
    expect((await getDraft(ana, 'create')).request).toBe(request);
    // A retried idempotent save returns the same revision.
    const replay = (await ana.ok<AssistantDraftResponse>(saveDraft(ana, 'create', '', request, '', 0))).draft;
    expect(replay.revision).toBe(1);
  });

  it('rejects an old base revision without destroying the confirmed request', async () => {
    const first = await getDraft(ana, 'create');
    const newOne = (await ana.ok<AssistantDraftResponse>(saveDraft(ana, 'create', '', 'Desde otro dispositivo', '', first.revision))).draft;
    const rejected = await saveDraft(ana, 'create', '', 'Edición desactualizada', '', first.revision);
    expect(rejected.statusCode).toBe(409);
    expect(codeOf(rejected)).toBe('draft-changed');
    expect((await getDraft(ana, 'create')).request).toBe('Desde otro dispositivo');
    expect((await getDraft(ana, 'create')).revision).toBe(newOne.revision);
  });

  it('isolates accounts and rejects invalid scopes and oversized drafts', async () => {
    const admin = await app.login(ADMIN);
    await admin.ok(admin.post('/api/admin/users', { username: 'draft-berta', password: 'Berta-p4ss-w0rd', ...profile(20) }));
    const berta = await app.login({ username: 'draft-berta', password: 'Berta-p4ss-w0rd' });
    expect((await getDraft(berta, 'create')).revision).toBe(0);
    expect((await getDraft(berta, 'create')).request).toBe('');
    const oldPlan = await app.db.kysely.selectFrom('plans').select('uid').where('user_id', '=', (await app.db.kysely.selectFrom('users').select('id').where('username', '=', ANA.username).executeTakeFirstOrThrow()).id).executeTakeFirstOrThrow();
    expect(codeOf(await berta.get(`/api/docs/draft?mode=update&planUid=${oldPlan.uid}`))).toBe('plan-conflict');
    const oversized = await saveDraft(berta, 'create', '', '🐶'.repeat(100_001), '', 0);
    expect(oversized.statusCode).toBe(400);
    expect(codeOf(oversized)).toBe('invalid-body');
    expect((await getDraft(berta, 'create')).revision).toBe(0);
    expect(codeOf(await saveDraft(berta, 'create', '', 'x', 'not allowed', 0))).toBe('invalid-body');
    expect(codeOf(await saveDraft(berta, 'update', '', 'x', '', 0))).toBe('invalid-body');
    // Removing an account removes its independent request drafts.
    await berta.ok<AssistantDraftResponse>(saveDraft(berta, 'create', '', 'private text', '', 0));
    const users = await admin.ok<{ users: Array<{ id: number; username: string }> }>(admin.get('/api/admin/users'));
    const id = users.users.find((u) => u.username === 'draft-berta')?.id;
    expect(id).toBeDefined();
    await admin.ok(admin.send('DELETE', `/api/admin/users/${id}`));
    expect(await app.db.kysely.selectFrom('assistant_drafts').select('request').where('request', '=', 'private text').execute()).toEqual([]);
  });
});
