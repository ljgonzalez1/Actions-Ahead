import { evaluatePlan, type PlanResponse } from '@plan/core';
import type { UploadPreviewResponse } from '@plan/core';
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { ANA, startApp, uid, type Client, type TestApp } from './helpers.ts';

const u = Object.fromEntries(['plan', 'line', 'quota', 'partial', 'moneyA', 'moneyB', 'and', 'or'].map((key) => [key, uid(`metrics-${key}`)])) as Record<string, string>;
const SOURCE = `format: 8
plan:
  uid: ${u.plan}
  title: Metas y cantidades
  start: '2026-11-01'
  funds:
    - id: travel
      currency: CLP
      available: '1000'
      decimals: 0
lines:
  - uid: ${u.line}
    id: TASKS
    name: Objetivos
    goal: AND_END
    steps:
      - uid: ${u.quota}
        id: QUOTA
        title: Dos de tres
        quota:
          required: 2
          time_zone: America/Santiago
          opportunities:
            - { id: attempt_1, label: Primera }
            - { id: attempt_2, label: Segunda }
            - { id: attempt_3, label: Tercera }
      - uid: ${u.partial}
        id: PARTIAL
        title: Aportes
        partial:
          required: '10'
          unit: entradas
          decimals: 0
          thresholds: ['5']
      - uid: ${u.moneyA}
        id: MONEY_A
        title: Pago A
        money: { fund: travel, currency: CLP, required: '600', min: '0', max: '2000', step: '1' }
      - uid: ${u.moneyB}
        id: MONEY_B
        title: Pago B
        money: { fund: travel, currency: CLP, required: '400', min: '0', max: '2000', step: '1' }
      - uid: ${u.and}
        id: AND_END
        title: Ambos umbrales
        requires:
          all:
            - { step: PARTIAL, at_least: '5' }
            - { step: MONEY_A, paid_at_least: '600' }
      - uid: ${u.or}
        id: OR_END
        title: Un umbral
        requires:
          any:
            - { step: PARTIAL, at_least: '5' }
            - { step: MONEY_A, paid_at_least: '600' }
`;

let app: TestApp;
let client: Client;
const snapshot = () => client.ok<PlanResponse>(client.get('/api/plan'));
const send = (node: string, version: number, intent: Record<string, unknown>) => client.post('/api/state/intent', { version, intent: { ...intent, nodeId: u[node] } });
const quota = (id: string, opportunity: string, outcome: string, version: number, reason?: string) => send('quota', version, { type: 'quota.result', id, period: 'default', opportunity, outcome, ...(reason ? { reason } : {}) });
const partial = (id: string, contribution: string, amount: string | null, version: number, reason?: string) => send('partial', version, { type: 'partial.update', id, contribution, amount, ...(reason ? { reason } : {}) });
const money = (node: string, action: string, id: string, amount: string, version: number, reason?: string) => send(node, version, { type: action, id, amount, confirm: true, ...(reason ? { reason } : {}) });

beforeEach(async () => {
  app = await startApp();
  client = await app.login(ANA);
  const preview = await client.ok<UploadPreviewResponse>(client.post('/api/plan/upload/preview', { text: SOURCE }));
  expect((await client.post('/api/plan/upload/apply', { text: SOURCE, token: preview.token })).statusCode).toBe(200);
});
afterEach(async () => app.close());

const status = async (nodeId: string) => {
  const snap = await snapshot();
  const { loadPlanDocument } = await import('@plan/core/file');
  const compiled = loadPlanDocument(snap.document, { now: new Date() });
  expect(compiled.plan).toBeTruthy();
  const byKey: Record<string, NonNullable<PlanResponse['nodes'][string]>> = {};
  for (const [key, record] of Object.entries(snap.nodes)) {
    const id = compiled.plan?.uidToId[key];
    if (id) byKey[id] = record;
  }
  return evaluatePlan(compiled.plan!, byKey, new Date()).nodes[nodeId]?.status;
};

describe('API / transactional quantitative progress', () => {
  it('records identified opportunities, rejects duplicates/corrections without reason and completes 2-of-3', async () => {
    expect((await quota('evt_1', 'attempt_1', 'success', 0)).statusCode).toBe(200);
    expect((await quota('evt_2', 'attempt_1', 'failure', 1)).statusCode).toBe(400);
    expect((await quota('evt_2', 'attempt_1', 'failure', 1, 'Verified result')).statusCode).toBe(200);
    expect((await quota('evt_3', 'attempt_2', 'success', 2)).statusCode).toBe(200);
    expect((await quota('evt_4', 'attempt_3', 'success', 3)).statusCode).toBe(200);
    const snap = await snapshot();
    expect(snap.nodes[u.quota!]?.metrics?.quota?.events).toHaveLength(4);
    expect(await status('QUOTA')).toBe('done');
  });
  it('supports partial AND/OR thresholds before the full target', async () => {
    expect(await status('AND_END')).toBe('locked');
    expect(await status('OR_END')).toBe('locked');
    expect((await partial('evt_a', 'purchase_one', '5', 0)).statusCode).toBe(200);
    expect(await status('OR_END')).toBe('available');
    expect(await status('PARTIAL')).not.toBe('done');
    expect(await status('AND_END')).toBe('locked');
    expect((await money('moneyA', 'money.set', 'evt_b', '700', 0)).statusCode).toBe(200);
    expect(await status('AND_END')).toBe('locked'); // reserved is not paid
    expect((await money('moneyA', 'money.pay', 'evt_c', '600', 1)).statusCode).toBe(200);
    expect(await status('AND_END')).toBe('available');
    expect((await partial('evt_d', 'purchase_one', null, 1, 'Cancelled duplicate')).statusCode).toBe(200);
    expect(await status('OR_END')).toBe('available'); // paid threshold still enough
  });
  it('serializes competing reservations and prevents double allocation', async () => {
    const [a, b] = await Promise.all([
      money('moneyA', 'money.set', 'reserve_a', '700', 0),
      money('moneyB', 'money.set', 'reserve_b', '700', 0),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    const snap = await snapshot();
    const reserved = Number(snap.nodes[u.moneyA!]?.metrics?.money?.reserved ?? 0) + Number(snap.nodes[u.moneyB!]?.metrics?.money?.reserved ?? 0);
    expect(reserved).toBe(700);
  });
  it('exports and reimports event journals, rejecting tampered money history', async () => {
    await client.ok(money('moneyA', 'money.set', 'reservation_1', '700', 0));
    await client.ok(money('moneyA', 'money.pay', 'payment_1', '300', 1));
    const exported = await client.get('/api/plan/yaml');
    expect(exported.statusCode).toBe(200);
    expect(exported.body).toContain('metrics:');
    expect(exported.body).toContain('payment_1');
    const original = await snapshot();
    const tampered = exported.body.replace(/(paid:\s*['"]?)300(?=['"]?\s*(?:\r?\n|$))/, (_match: string, prefix: string) => `${prefix}900`);
    expect(tampered).not.toBe(exported.body);
    const preview = await client.post('/api/plan/upload/preview', { text: tampered });
    expect(preview.statusCode).toBeGreaterThanOrEqual(400);
    expect((await snapshot()).nodes[u.moneyA!]?.metrics?.money?.paid).toBe(original.nodes[u.moneyA!]?.metrics?.money?.paid);
  });
});
