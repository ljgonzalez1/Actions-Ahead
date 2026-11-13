import { OFFLINE_REPLAY_LIMIT_MS, type AssistantDraft, type PlanResponse } from '@plan/core';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ANA, codeOf, startApp, type TestApp } from './helpers.ts';

let app: TestApp;
const route = '/api/docs/assistant/draft';
beforeAll(async () => { app = await startApp(); });
afterAll(async () => app.close());

describe('assistant drafts', () => {
  it('keeps the literal text across sessions and rejects an older version', async () => {
    const first = await app.login(ANA);
    const second = await app.login(ANA);
    const literal = '  Cambia el título a Café & Té.\n\n\n\nUID original.  ';
    const body = { mode: 'create', request: literal, revision: null };
    const saved = await first.ok<AssistantDraft>(first.put(route, body));
    expect(saved.request).toBe(literal);
    expect(await second.ok<AssistantDraft>(second.get(`${route}?mode=create`))).toEqual(saved);
    expect((await second.put(route, { ...body, request: 'older version' })).statusCode).toBe(409);
    expect(await first.ok<AssistantDraft>(first.get(`${route}?mode=create`))).toEqual(saved);
    expect((await app.client().get(`${route}?mode=create`)).statusCode).toBe(401);
  });

  it('binds an update draft to its plan and applies the six-hour boundary to automatic writes', async () => {
    const client = await app.login(ANA);
    const plan = await client.ok<PlanResponse>(client.get(`/api/plan?device=${randomUUID()}`));
    const { offlineAnchor: anchor } = plan;
    if (!anchor) throw new Error('Expected an authenticated offline anchor');
    const planUid = plan.document.plan.uid;
    const body = { mode: 'update', planUid, revision: null, request: 'Move a step', offline: { anchor, seq: plan.seq, hash: plan.seqHash } };
    expect(codeOf(await client.put(route, { ...body, planUid: 'X'.repeat(64) }))).toBe('plan-conflict');
    const query = `${route}?mode=update&planUid=${planUid}`;
    try {
      vi.setSystemTime(anchor.at + OFFLINE_REPLAY_LIMIT_MS + 1);
      expect(codeOf(await client.put(route, body))).toBe('state-conflict');
      expect((await client.ok<AssistantDraft>(client.get(query))).revision).toBeNull();
      vi.setSystemTime(anchor.at + OFFLINE_REPLAY_LIMIT_MS);
      expect((await client.ok<AssistantDraft>(client.put(route, body))).request).toBe(body.request);
    } finally {
      vi.useRealTimers();
    }
  });
});
