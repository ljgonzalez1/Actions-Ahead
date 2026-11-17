import type { IntentResponse, PlanChangeResponse, PlanResponse, UploadPreviewResponse } from '@plan/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ANA, codeOf, startApp, uid, type Client, type TestApp } from './helpers.ts';
import { FORMAT_VERSION } from '@plan/config';

/** REQ_CHECKLIST on the server: progress of the items in node_state, declared progress of files */

let t: TestApp;
let ana: Client;
beforeAll(async () => {
  t = await startApp();
  ana = await t.login(ANA);
});
afterAll(async () => t.close());

const U = { plan: uid('planlista'), line: uid('linemoving'), pack: uid('steppack'), done: uid('milestoneready') };

const YAML = `format: ${FORMAT_VERSION}
plan:
  uid: "${U.plan}"
  title: Moving
lines:
  - uid: "${U.line}"
    id: MUD
    name: Moving
    goal: READY
    steps:
      - uid: "${U.pack}"
        id: EMBALAR
        title: Embalar
        checklist:
          - { id: cocina, text: Kitchen, done: true }
          - id: dorm
            text: Bedroom
            items:
              - { id: ropa, text: Clothes }
              - { id: libros, text: Books }
      - { uid: "${U.done}", id: READY, type: milestone, title: All ready, requires: EMBALAR }
`;

async function upload(c: Client, text: string): Promise<PlanChangeResponse> {
  const p = await c.ok<UploadPreviewResponse>(c.post('/api/plan/upload/preview', { text }));
  return c.ok<PlanChangeResponse>(c.post('/api/plan/upload/apply', { text, token: p.token }));
}

const version = async () => (await ana.ok<PlanResponse>(ana.get('/api/plan'))).nodes[U.pack]?.version ?? 0;
const tick = async (item: string, done: boolean) => ana.ok<IntentResponse>(ana.post('/api/state/intent', { version: await version(), intent: { type: 'checklist', nodeId: U.pack, item, done } }));

describe('checklists', () => {
  it('take the progress a file declares, and keep the list in the plan without it', async () => {
    await upload(ana, YAML);
    const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    expect(p.nodes[U.pack]?.checklist).toEqual(['cocina']);
    const step = p.document.lines[0]?.steps[0];
    expect(step?.checklist?.map((i) => (typeof i === 'string' ? i : i.text))).toEqual(['Kitchen', 'Bedroom']);
    expect(JSON.stringify(step?.checklist)).not.toContain('done');
    // The downloaded file carries it back
    expect((await ana.get('/api/plan/yaml')).body).toMatch(/id: cocina[\s\S]*done: true/);
  });

  it('save ticks one by one, and refuse completing the step while items are left', async () => {
    const refused = await ana.ok<IntentResponse>(ana.post('/api/state/intent', { version: await version(), intent: { type: 'check', nodeId: U.pack } }));
    expect(refused.msg).toMatchObject({ code: 'checklist-pending', params: { n: 2 } });
    expect(refused.records).toEqual({});
    // An item with sub-items ticks them all
    const r = await tick('dorm', true);
    expect(r.msg.code).toBe('checklist-saved');
    expect([...(r.records[U.pack]?.checklist ?? [])].sort()).toEqual(['cocina', 'libros', 'ropa']);
    const back = await tick('libros', false);
    expect([...(back.records[U.pack]?.checklist ?? [])].sort()).toEqual(['cocina', 'ropa']);
    await tick('libros', true);
    const done = await ana.ok<IntentResponse>(ana.post('/api/state/intent', { version: await version(), intent: { type: 'check', nodeId: U.pack } }));
    expect(done.records[U.pack]).toMatchObject({ checked: true });
    // A done step keeps its list
    expect((await tick('ropa', false)).msg.code).toBe('checklist-locked');
  });

  it('reject malformed items', async () => {
    const v = await version();
    for (const item of ['', 'a b', 'x'.repeat(25), '<b>', 7]) expect(codeOf(await ana.post('/api/state/intent', { version: v, intent: { type: 'checklist', nodeId: U.pack, item, done: true } }))).toBe('invalid-body');
    expect(codeOf(await ana.post('/api/state/intent', { version: v, intent: { type: 'checklist', nodeId: U.pack, item: 'ropa', done: 'yes' } }))).toBe('invalid-body');
  });
});
