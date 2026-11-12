import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { REQUEST_MAX } from '../src/services/docs.ts';
import { ANA, codeOf, startApp, type Client, type TestApp } from './helpers.ts';
let t: TestApp; let user: Client;
beforeAll(async () => { t = await startApp(); user = await t.login(ANA); });
afterAll(async () => t.close());
describe('11.1: HTTP assistant DOCX and draft endpoint enforce the same 100,000-character limit', () => {
  it('a 100,000-character request is accepted by the real HTTP-to-Word pipeline', async () => {
    expect(REQUEST_MAX).toBe(100_000);
    const request = '🐶'.repeat(100_000);
    const response = await user.post('/api/docs/assistant', { mode: 'create', request });
    expect(response.statusCode, response.body.slice(0, 200)).toBe(200);
    const xml = strFromU8(unzipSync(new Uint8Array(response.rawPayload))['word/document.xml']!);
    expect(xml).toContain(request);
  });
  it('the same request is not truncated when persisted as an assistant draft', async () => {
    const request = '🐶'.repeat(100_000);
    const response = await user.post('/api/docs/draft', { mode: 'create', planUid: '', request, structure: '', baseVersion: 0 });
    expect(response.statusCode, response.body.slice(0, 200)).toBe(200);
    const saved = await user.ok<{ draft: { request: string } }>(user.get('/api/docs/draft?mode=create&planUid='));
    expect(saved.draft.request).toBe(request);
  });
  it('100,001 characters are rejected rather than silently truncated in DOCX generation', async () => {
    const response = await user.post('/api/docs/assistant', { mode: 'create', request: 'a'.repeat(100_001) });
    expect(response.statusCode).toBe(400);
    expect(codeOf(response)).toBe('invalid-body');
  });
  it('100,001 characters are rejected in the persisted assistant draft as well', async () => {
    const response = await user.post('/api/docs/draft', { mode: 'create', planUid: '', request: 'x'.repeat(100_001), structure: '', baseVersion: 1 });
    expect(response.statusCode).toBe(400);
    expect(codeOf(response)).toBe('invalid-body');
  });

  it('uses the same 10,000-code-point limit for structural changes in DOCX and drafts', async () => {
    const { document } = await user.ok<{ document: { plan: { uid: string } } }>(user.get('/api/plan'));
    const request = 'Cambiar la fecha de una tarea';
    const structure = '𐐷'.repeat(10_000);
    const generated = await user.post('/api/docs/assistant', { mode: 'update', request, structure });
    expect(generated.statusCode).toBe(200);
    expect(strFromU8(unzipSync(new Uint8Array(generated.rawPayload))['word/document.xml']!)).toContain(structure);
    const draft = { mode: 'update', planUid: document.plan.uid, request, structure, baseVersion: 0 };
    await user.ok(user.post('/api/docs/draft', draft));
    const rejectedDoc = await user.post('/api/docs/assistant', { mode: 'update', request, structure: structure + 'x' });
    const rejectedDraft = await user.post('/api/docs/draft', { ...draft, baseVersion: 1, structure: structure + 'x' });
    for (const response of [rejectedDoc, rejectedDraft]) {
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code: 'invalid-body', params: { field: 'structure', max: 10_000 } } });
    }
    const saved = await user.ok<{ draft: { structure: string; revision: number } }>(user.get(`/api/docs/draft?mode=update&planUid=${draft.planUid}`));
    expect(saved.draft).toMatchObject({ structure, revision: 1 });
  });
});
