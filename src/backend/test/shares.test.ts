import { SHARES } from '@plan/config';
import type { PlanChangeResponse, ShareHeadResponse, ShareInfo, SharesResponse, ShareViewResponse, UploadPreviewResponse } from '@plan/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newShareToken } from '../src/services/shares.ts';
import { ANA, codeOf, startApp, uid, type Client, type TestApp } from './helpers.ts';

/** APP_COMPARTIR, APP_LECTURA, APP_REVOCAR on the server */

let t: TestApp;
let ana: Client;
beforeAll(async () => {
  t = await startApp();
  ana = await t.login(ANA);
});
afterAll(async () => t.close());

const U = { plan: uid('planshare'), casa: uid('tabcasa'), salud: uid('tabsalud'), lc: uid('lineacasa'), ls: uid('lineasalud') };

const YAML = `format: 0.8.3
plan:
  uid: "${U.plan}"
  title: Mudanza
tabs:
  - { uid: "${U.casa}", id: CASA, name: Casa }
  - { uid: "${U.salud}", id: SALUD, name: Salud íntima }
lines:
  - uid: "${U.ls}"
    id: MED
    name: Tratamiento secreto
    tabs: [SALUD]
    steps:
      - { id: RESULTADO, title: Resultado del examen secreto, state: done }
  - uid: "${U.lc}"
    id: CAJ
    name: Cajas
    tabs: [CASA]
    steps:
      - { id: COMPRAR, title: Comprar cajas, requires: RESULTADO }
      - { id: EMBALAR, title: Embalar, requires: COMPRAR, date: RESULTADO.done + 3 d }
`;

async function upload(c: Client, text: string): Promise<PlanChangeResponse> {
  const p = await c.ok<UploadPreviewResponse>(c.post('/api/plan/upload/preview', { text }));
  return c.ok<PlanChangeResponse>(c.post('/api/plan/upload/apply', { text, token: p.token }));
}

describe('tokens', () => {
  it('are 16 lowercase letters and digits, drawn at random', () => {
    const many = new Set(Array.from({ length: 2000 }, () => newShareToken()));
    expect(many.size).toBe(2000);
    for (const tok of many) expect(tok).toMatch(/^[a-z0-9]{16}$/);
    // Every character of the alphabet appears (no bias that leaves some out)
    expect(new Set([...many].join('')).size).toBe(SHARES.tokenAlphabet.length);
  });
});

describe('shared links', () => {
  let share: ShareInfo;

  it('are created for some tabs, with a token of 16 characters', async () => {
    await upload(ana, YAML);
    expect(codeOf(await ana.post('/api/shares', { tabs: [] }))).toBe('share-invalid');
    expect(codeOf(await ana.post('/api/shares', { tabs: [uid('notab')] }))).toBe('share-invalid');
    expect(codeOf(await ana.post('/api/shares', { tabs: [U.casa], expiresAt: '2020-01-01T00:00:00Z' }))).toBe('share-invalid');
    const r = await ana.ok<{ share: ShareInfo }>(ana.post('/api/shares', { tabs: [U.casa], label: 'Para la familia' }));
    share = r.share;
    expect(share.token).toMatch(SHARES.tokenPattern);
    expect(share.tabs).toEqual([U.casa]);
    expect((await ana.ok<SharesResponse>(ana.get('/api/shares'))).shares.map((s) => s.id)).toContain(share.id);
  });

  it('show only the tabs chosen, without a session, and nothing of the other tabs', async () => {
    const anon = t.client('203.0.113.7');
    const r = await anon.send('GET', `/api/share/${share.token}`);
    expect(r.statusCode).toBe(200);
    const view = r.json() as ShareViewResponse;
    expect(view.tabs.map((x) => x.name)).toEqual(['Casa']);
    expect(view.document.lines.map((l) => l.name)).toEqual(['Cajas', '…']);
    for (const secret of ['Salud íntima', 'Tratamiento secreto', 'Resultado del examen', 'RESULTADO', U.salud, U.ls]) expect(r.body).not.toContain(secret);
    expect(r.body).not.toMatch(/\bMED\b/);
    // What depends on the hidden exam behaves as for the owner: available, and its date counted from
    // when the exam was done, through an anonymous step (the viewer works it out in its own time zone)
    expect(view.share).toMatchObject({ all: false, label: 'Para la familia' });
    expect(view.share.hiddenLine).not.toBeNull();
    const embalar = view.document.lines[0]?.steps.find((s) => s.id === 'EMBALAR');
    expect(embalar?.date).toMatch(/^EXT_\d+\.done \+ 3 d$/);
    const head = (await anon.send('GET', `/api/share/${share.token}/head`)).json() as ShareHeadResponse;
    expect(head.seq).toBe(view.seq);
  });

  it('follow the changes of the owner', async () => {
    const anon = t.client('203.0.113.8');
    const before = (await anon.send('GET', `/api/share/${share.token}/head`)).json() as ShareHeadResponse;
    const plan = await ana.ok<{ rev: number }>(ana.get('/api/plan'));
    await ana.ok(ana.post('/api/plan/edit', { rev: plan.rev, ops: [{ op: 'plan.update', set: { subtitle: 'Enero' } }] }));
    const after = (await anon.send('GET', `/api/share/${share.token}/head`)).json() as ShareHeadResponse;
    expect(after.seq).toBeGreaterThan(before.seq);
  });

  it('stop at once when revoked, and when they expire', async () => {
    const anon = t.client('203.0.113.9');
    await ana.ok(ana.post(`/api/shares/${share.id}/revoke`, {}));
    expect((await anon.send('GET', `/api/share/${share.token}`)).statusCode).toBe(410);
    expect((await anon.send('GET', `/api/share/${share.token}/head`)).statusCode).toBe(410);
    const soon = await ana.ok<{ share: ShareInfo }>(ana.post('/api/shares', { tabs: [U.casa], expiresAt: new Date(Date.now() + 60_000).toISOString() }));
    expect((await anon.send('GET', `/api/share/${soon.share.token}`)).statusCode).toBe(200);
    await t.db.kysely
      .updateTable('shares')
      .set({ expires_at: new Date(Date.now() - 1000).toISOString() })
      .where('id', '=', soon.share.id)
      .execute();
    expect(codeOf(await anon.send('GET', `/api/share/${soon.share.token}`))).toBe('share-gone');
    // Unknown or malformed tokens
    expect(codeOf(await anon.send('GET', '/api/share/abcdefghijklmnop'))).toBe('share-not-found');
    expect((await anon.send('GET', '/api/share/ABC')).statusCode).toBe(404);
    // v0.8.3 (owner's request «Compartidos»): links are never deleted from the history; revoked and expired ones stay listed
    expect((await ana.send('DELETE', `/api/shares/${soon.share.id}`)).statusCode).toBe(404);
    const list = (await ana.ok<SharesResponse>(ana.get('/api/shares'))).shares;
    expect(list.find((s) => s.id === soon.share.id)?.status).toBe('expired');
    expect(list.find((s) => s.id === share.id)?.status).toBe('revoked');
  });

  it('of the whole plan show every line', async () => {
    const r = await ana.ok<{ share: ShareInfo }>(ana.post('/api/shares', { tabs: ['*', U.casa] }));
    expect(r.share.tabs).toEqual(['*']);
    const view = (await t.client('203.0.113.10').send('GET', `/api/share/${r.share.token}`)).json() as ShareViewResponse;
    expect(view.share).toMatchObject({ all: true, hiddenLine: null });
    expect(view.document.lines).toHaveLength(2);
  });
});
