import { ACK, ASSISTANT_FLOW, TAB_LIMITS } from '@plan/config';
import type { EditResponse, IntentResponse, PlanChangeResponse, PlanResponse, SyncResponse, TabsResponse, UploadPreviewResponse } from '@plan/core';
import type { FastifyRequest } from 'fastify';
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Deadline, deadlineFor } from '../src/services/ack.ts';
import { chain } from '../src/services/changes.ts';
import { ADMIN, ANA, codeOf, profile, startApp, uid, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let ana: Client;
beforeAll(async () => {
  t = await startApp();
  ana = await t.login(ANA);
});
afterAll(async () => t.close());

const day = (offsetDays: number): string => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

const U = {
  plan: uid('planprueba'),
  salud: uid('tabsalud'),
  trabajo: uid('tabtrabajo'),
  doc: uid('lineadocumentos'),
  med: uid('lineamedica'),
  pasaporte: uid('pasopasaporte'),
  visa: uid('pasovisa'),
  entrega: uid('pasoentrega'),
  examen: uid('pasoexamen'),
};

/** A plan with two tabs, priorities, progress and a step that is late (its date passed 4 days ago) */
const YAML = `format: 0.8.3
plan:
  uid: "${U.plan}"
  title: Plan de prueba
  start: "${day(-30)}"
tabs:
  - { uid: "${U.salud}", id: SALUD, name: Salud, icon: heart-pulse }
  - { uid: "${U.trabajo}", id: TRABAJO, name: Trabajo, icon: briefcase }
lines:
  - uid: "${U.doc}"
    id: DOC
    name: Documentos
    priority: high
    tabs: [TRABAJO]
    goal: ENTREGA
    steps:
      - { uid: "${U.pasaporte}", id: PASAPORTE, title: Renovar el pasaporte, state: done }
      - { uid: "${U.visa}", id: VISA, title: Pedir la visa, requires: PASAPORTE, date: "${day(-4)}" }
      - { uid: "${U.entrega}", id: ENTREGA, type: milestone, title: Documentos listos, requires: VISA }
  - uid: "${U.med}"
    id: MED
    name: Chequeo médico
    priority: low
    tabs: [SALUD, TRABAJO]
    steps:
      - { uid: "${U.examen}", id: EXAMEN, title: Hacerse los exámenes, tags: [salud] }
`;

async function upload(c: Client, text: string): Promise<PlanChangeResponse> {
  const p = await c.ok<UploadPreviewResponse>(c.post('/api/plan/upload/preview', { text }));
  return c.ok<PlanChangeResponse>(c.post('/api/plan/upload/apply', { text, token: p.token }));
}

describe('the plan of a new account', () => {
  it('starts empty, with the head of its change log', async () => {
    const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    expect(p.rev).toBe(1);
    expect(p.document.lines).toEqual([]);
    expect(p.tabs).toEqual([]);
    expect(p.seq).toBe(0);
    expect(p.storage).toMatchObject({ used: 0 });
  });
});

describe('YAML files', () => {
  it('previews an upload: what changes, how much, and a token to apply it', async () => {
    const p = await ana.ok<UploadPreviewResponse>(ana.post('/api/plan/upload/preview', { text: YAML }));
    expect(p.mode).toBe('full');
    expect(p.stats).toEqual({ lines: 2, steps: 4, tabs: 2 });
    const codes = p.summary.items.map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(['tab-new', 'line-new']));
    // v0.8.3: the token names a staged proposal (id + HMAC), bound to account, plan, revision and digest
    expect(p.token).toMatch(/^[A-Za-z0-9_-]{16,64}\.[A-Za-z0-9_-]+$/);
    expect(p.filesLost).toBe(0);
  });

  it('applies it: tabs and progress go to their own tables, not into the stored plan', async () => {
    const r = await upload(ana, YAML);
    expect(r.rev).toBe(2);
    const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    expect(p.document.tabs).toBeUndefined();
    expect(p.document.lines.flatMap((l) => l.steps).every((s) => s.state === undefined)).toBe(true);
    expect(p.document.lines.map((l) => l.tabs)).toEqual([undefined, undefined]);
    expect(p.tabs.map((x) => x.name)).toEqual(['Salud', 'Trabajo']);
    expect(p.lineTabs[U.doc]).toEqual([U.trabajo]);
    expect([...(p.lineTabs[U.med] ?? [])].sort()).toEqual([U.salud, U.trabajo].sort());
    expect(p.nodes[U.pasaporte]).toMatchObject({ checked: true, version: 1 });
    expect(p.document.lines[0]?.priority).toBe('high');
  });

  it('downloads it back with tabs, priorities, tags and progress, in English keys', async () => {
    const r = await ana.get('/api/plan/yaml');
    expect(r.headers['content-type']).toMatch(/application\/yaml/);
    // v0.8.3 (owner's request): one complete file named plan.YYYY-MM-DD_HH.MM.yaml
    expect(String(r.headers['content-disposition'])).toMatch(/attachment; filename="plan\.\d{4}-\d{2}-\d{2}_\d{2}\.\d{2}\.yaml"/);
    const text = r.body;
    expect(text).toMatch(/^format: 0\.8\.3$/m);
    expect(text).toMatch(/^tabs:$/m);
    expect(text).toMatch(/name: Salud/);
    expect(text).toMatch(/priority: high/);
    expect(text).toMatch(/tabs: \[\s*SALUD, TRABAJO\s*\]|tabs:\s*\n\s*- SALUD\s*\n\s*- TRABAJO/);
    expect(text).toMatch(/state: done|done: true/);
    expect(text).toMatch(/tags:/);
    // Never the files: they belong to the database
    expect(text).not.toMatch(/attachments|thumbnail|webp/i);
  });

  it('rejects a file whose structure is not written in English, and says why', async () => {
    const spanish = YAML.replace('title: Hacerse los exámenes', 'título: Hacerse los exámenes').replace('state: done', 'state: hecho').replace('priority: low', 'priority: baja');
    const r = await ana.post('/api/plan/upload/preview', { text: spanish });
    expect(r.statusCode).toBe(422);
    expect(codeOf(r)).toBe('plan-invalid');
    const body = r.json() as { error: { issues: Array<{ code: string; severity: string; params: Record<string, string> }>; llm: string } };
    const codes = body.error.issues.map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(['key-not-canonical', 'value-not-canonical', 'format-english']));
    const key = body.error.issues.find((i) => i.code === 'key-not-canonical');
    expect(key?.params).toMatchObject({ key: 'título', expected: 'title' });
    expect(body.error.llm.length).toBeGreaterThan(20);
    // A wrong value of a closed list is an error too, with the allowed values
    const bad = await ana.post('/api/plan/upload/preview', { text: YAML.replace('priority: high', 'priority: urgentísima') });
    const issues = (bad.json() as { error: { issues: Array<{ code: string; params: Record<string, string> }> } }).error.issues;
    expect(issues.find((i) => i.code === 'value-not-allowed')?.params['allowed']).toMatch(/very_high, high, normal, low/);
  });

  it('applies only what was previewed', async () => {
    const p = await ana.ok<UploadPreviewResponse>(ana.post('/api/plan/upload/preview', { text: YAML }));
    const other = YAML.replace('Plan de prueba', 'Otro plan');
    const r = await ana.post('/api/plan/upload/apply', { text: other, token: p.token });
    expect(r.statusCode).toBe(400);
    expect(codeOf(r)).toBe('upload-token');
  });

  it('reports a tab that a line names but the file does not define', async () => {
    const r = await ana.post('/api/plan/upload/preview', { text: YAML.replace('tabs: [TRABAJO]', 'tabs: [VIAJES]') });
    const issues = (r.json() as { error: { issues: Array<{ code: string }> } }).error.issues;
    expect(issues.map((i) => i.code)).toContain('tab-unknown');
  });
});

describe('progress', () => {
  it('checks a step and detects a change made on another device (versions)', async () => {
    const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    const v = p.nodes[U.examen]?.version ?? 0;
    const r = await ana.ok<IntentResponse>(ana.post('/api/state/intent', { version: v, intent: { type: 'toggle', nodeId: U.examen } }));
    expect(r.msg.code).toBe('done');
    expect(r.records[U.examen]).toMatchObject({ checked: true, version: v + 1 });
    const stale = await ana.post('/api/state/intent', { version: v, intent: { type: 'toggle', nodeId: U.examen } });
    expect(stale.statusCode).toBe(409);
    expect(codeOf(stale)).toBe('state-conflict');
  });

  it('asks for confirmation before checking a step that is overdue, then reopens the line', async () => {
    const first = await ana.ok<IntentResponse>(ana.post('/api/state/intent', { version: 0, intent: { type: 'toggle', nodeId: U.visa } }));
    expect(first.needsLateConfirm).toBe(true);
    expect(first.msg.code).toBe('late-confirm');
    expect(first.records).toEqual({});
    const ok = await ana.ok<IntentResponse>(ana.post('/api/state/intent', { version: 0, intent: { type: 'toggle', nodeId: U.visa, confirmLate: true } }));
    expect(ok.msg.code).toBe('done-late');
    expect(ok.records[U.visa]).toMatchObject({ checked: true });
    const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    expect(p.nodes[U.visa]?.checked).toBe(true);
  });

  it('refuses unknown steps and malformed intents', async () => {
    expect(codeOf(await ana.post('/api/state/intent', { version: 0, intent: { type: 'toggle', nodeId: uid('nada') } }))).toBe('step-not-found');
    expect(codeOf(await ana.post('/api/state/intent', { version: 0, intent: { type: 'explode', nodeId: U.visa } }))).toBe('invalid-body');
    expect(codeOf(await ana.post('/api/state/intent', { intent: { type: 'toggle', nodeId: U.visa } }))).toBe('invalid-body');
  });

  it('remembers collapsed lines with their own versions', async () => {
    const r = await ana.ok<{ seq: number }>(ana.put(`/api/lines/${U.med}/state`, { collapsed: true }));
    expect(r.seq).toBeGreaterThan(0);
    const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    expect(p.lines[U.med]).toMatchObject({ collapsed: true, version: 1 });
  });
});

describe('edits from several devices', () => {
  it('merges edits that touch different things and rejects the ones that collide', async () => {
    const tablet = await t.login(ANA);
    const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    const a = await ana.ok<EditResponse>(ana.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'step.update', uid: U.examen, set: { title: 'Exámenes de sangre' } }] }));
    expect(a.rev).toBe(p.rev + 1);
    expect(a.merged).toBe(false);
    // The tablet still has the old revision: another step merges, the same step collides
    const b = await tablet.ok<EditResponse>(tablet.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'step.update', uid: U.entrega, set: { title: 'Todo listo' } }] }));
    expect(b.merged).toBe(true);
    const c = await tablet.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'step.update', uid: U.examen, set: { description: 'En ayunas' } }] });
    expect(c.statusCode).toBe(409);
    expect(codeOf(c)).toBe('plan-conflict');
  });

  it('creates lines in tabs and steps with the uids the client chose', async () => {
    const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    const line = uid('lineagimnasio');
    const step = uid('pasoinscribirse');
    const r = await ana.ok<EditResponse>(
      ana.post('/api/plan/edit', {
        rev: p.rev,
        ops: [
          { op: 'line.create', uid: line, line: { name: 'Gimnasio', priority: 'low' } },
          { op: 'step.create', uid: step, line, step: { title: 'Inscribirse', tags: ['salud'] } },
        ],
        lineTabs: { [line]: [U.salud] },
      }),
    );
    expect(r.uidMap).toEqual({});
    const after = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    expect(after.lineTabs[line]).toEqual([U.salud]);
    expect(after.document.lines.find((l) => l.uid === line)?.steps[0]?.uid).toBe(step);
  });

  it('rejects edits that leave the plan inconsistent', async () => {
    const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    const r = await ana.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'step.update', uid: U.visa, set: { requires: 'NO_EXISTE' } }] });
    expect(r.statusCode).toBe(422);
    expect(codeOf(r)).toBe('plan-invalid');
  });

  it('deletes an archived line with its steps', async () => {
    const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    const gym = p.document.lines.find((l) => l.name === 'Gimnasio');
    const arch = await ana.ok<EditResponse>(ana.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'line.update', uid: gym?.uid, set: { archived: true } }] }));
    await ana.ok(ana.post('/api/plan/edit', { rev: arch.rev, ops: [{ op: 'line.delete', uid: gym?.uid, steps: 'delete', detach: true }] }));
    const after = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    expect(after.document.lines.some((l) => l.name === 'Gimnasio')).toBe(false);
    expect(after.lineTabs[gym?.uid ?? '']).toBeUndefined();
  });
});

describe('synchronization', () => {
  it('sends only what changed since the head a device knows', async () => {
    const laptop = await t.login(ANA);
    const p = await laptop.ok<PlanResponse>(laptop.get('/api/plan'));
    const same = await laptop.ok<SyncResponse>(laptop.get(`/api/sync?seq=${p.seq}&hash=${p.seqHash}`));
    expect(same).toMatchObject({ reset: false, changes: [] });
    await ana.ok(ana.put(`/api/lines/${U.doc}/state`, { collapsed: true }));
    await ana.ok(ana.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'plan.update', set: { subtitle: 'Para el viaje' } }] }));
    const d = await laptop.ok<SyncResponse>(laptop.get(`/api/sync?seq=${p.seq}&hash=${p.seqHash}`));
    if (d.reset) throw new Error('unexpected reset');
    expect(d.changes.map((c) => c.kind)).toEqual(['lines', 'plan']);
    expect(d.changes[1]).toMatchObject({ kind: 'plan', reason: 'edit' });
    expect(d.seq).toBe(p.seq + 2);
  });

  it('asks for a full reload when the head is unknown (another history, or too old)', async () => {
    const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    expect((await ana.ok<SyncResponse>(ana.get(`/api/sync?seq=${p.seq}&hash=nope`))).reset).toBe(true);
    expect((await ana.ok<SyncResponse>(ana.get(`/api/sync?seq=${p.seq + 50}&hash=${p.seqHash}`))).reset).toBe(true);
    expect((await ana.ok<SyncResponse>(ana.get('/api/sync?seq=-4'))).reset).toBe(true);
  });

  it('chains the hashes of the change log (each head depends on the previous one)', async () => {
    const me = await t.deps.accounts.byUsername(ANA.username);
    const rows = await t.db.kysely.selectFrom('changes').select(['seq', 'hash', 'kind', 'payload']).where('user_id', '=', me?.id ?? 0).orderBy('seq').execute();
    expect(rows.length).toBeGreaterThan(3);
    for (let i = 1; i < rows.length; i++) {
      const prev = rows[i - 1];
      const row = rows[i];
      if (!prev || !row || Number(row.seq) !== Number(prev.seq) + 1) continue;
      expect(row.hash).toBe(chain(prev.hash, Number(row.seq), row.kind, row.payload));
    }
  });
});

describe('tabs', () => {
  it('creates, renames, orders, assigns and deletes tabs', async () => {
    const a = await ana.ok<TabsResponse>(ana.post('/api/tabs', { name: 'Viajes', icon: 'plane' }));
    const viajes = a.tabs.find((x) => x.name === 'Viajes');
    expect(viajes).toBeDefined();
    const renamed = await ana.ok<TabsResponse>(ana.patch(`/api/tabs/${viajes?.uid}`, { name: 'Viajes 2027', color: 'teal' }));
    expect(renamed.tabs.find((x) => x.uid === viajes?.uid)?.name).toBe('Viajes 2027');
    const order = [viajes?.uid, U.trabajo, U.salud];
    const ordered = await ana.ok<TabsResponse>(ana.put('/api/tabs/order', { order }));
    expect(ordered.tabs.map((x) => x.uid)).toEqual(order);
    const assigned = await ana.ok<TabsResponse>(ana.put(`/api/lines/${U.doc}/tabs`, { tabs: [viajes?.uid, U.trabajo] }));
    expect([...(assigned.lineTabs[U.doc] ?? [])].sort()).toEqual([viajes?.uid, U.trabajo].sort());
    const gone = await ana.ok<TabsResponse>(ana.del(`/api/tabs/${viajes?.uid}`));
    expect(gone.tabs.some((x) => x.uid === viajes?.uid)).toBe(false);
    expect(gone.lineTabs[U.doc]).toEqual([U.trabajo]);
  });

  it('checks names and unknown tabs', async () => {
    expect(codeOf(await ana.post('/api/tabs', { name: '   ' }))).toBe('tab-invalid');
    expect(codeOf(await ana.post('/api/tabs', { name: 'x'.repeat(TAB_LIMITS.name + 1) }))).toBe('tab-invalid');
    expect(codeOf(await ana.patch(`/api/tabs/${uid('nada')}`, { name: 'Nada' }))).toBe('tab-not-found');
    expect(codeOf(await ana.del(`/api/tabs/${uid('nada')}`))).toBe('tab-not-found');
  });
});

describe('backup', () => {
  it('restores the plan an upload replaced (and the restore can be undone the same way)', async () => {
    const before = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    await upload(ana, YAML.replace('Plan de prueba', 'Plan reemplazado'));
    expect((await ana.ok<PlanResponse>(ana.get('/api/plan'))).document.plan.title).toBe('Plan reemplazado');
    await ana.ok(ana.post('/api/plan/restore'));
    const back = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    expect(back.document.plan.title).toBe(before.document.plan.title);
    expect(back.document.plan.subtitle).toBe('Para el viaje');
  });
});

describe('confirmation times', () => {
  it('never lets a change commit after its deadline', () => {
    expect(() => new Deadline(Date.now() - 1).check()).toThrow(/could not be confirmed in time/);
    expect(() => new Deadline(Date.now() + 5000).check()).not.toThrow();
  });

  it('takes the time the client waits (never more than the configured one), minus a margin', () => {
    const req = (h: Record<string, string>) => ({ headers: h }) as unknown as FastifyRequest;
    const now = Date.now();
    const asked = deadlineFor(req({ 'x-ack-timeout': '1500' }), t.cfg, 'minor').at - now;
    expect(asked).toBeGreaterThan(1500 - ACK.serverMarginMs - 50);
    expect(asked).toBeLessThanOrEqual(1500 - ACK.serverMarginMs + 50);
    const capped = deadlineFor(req({ 'x-ack-timeout': '999999' }), t.cfg, 'minor').at - now;
    expect(capped).toBeLessThanOrEqual(t.cfg.ack.minorMs);
    const major = deadlineFor(req({}), t.cfg, 'major').at - now;
    expect(major).toBeGreaterThan(t.cfg.ack.minorMs);
  });
});

describe('the document for assistants', () => {
  it('has its instructions in English and the request in the language the person works in, with the plan inside when updating', async () => {
    const admin = await t.login(ADMIN);
    await admin.ok(admin.post('/api/admin/users', { username: 'lucia', password: 'lucia-pass', ...profile('lucia') }));
    const lucia = await t.login({ username: 'lucia', password: 'lucia-pass' });
    await lucia.ok(lucia.put('/api/me/locale', { locale: 'es_CL' }));
    await upload(lucia, YAML);
    const r = await lucia.post('/api/docs/assistant', { mode: 'update', request: 'Agregar una línea para el gimnasio con tres pasos.', structure: 'Una pestaña Deporte', stamp: '2026-11-07_09.45' });
    expect(r.statusCode).toBe(200);
    expect(String(r.headers['content-disposition'])).toMatch(/assistant-update-\d{4}-\d{2}-\d{2}\.docx/);
    const files = unzipSync(new Uint8Array(r.rawPayload));
    const xml = strFromU8(files['word/document.xml'] ?? new Uint8Array());
    // v0.8.3: Part 0 in the language of the person, Part C delimited in English (only it authorizes changes)
    expect(xml).toMatch(/PARTE 0 · PARA TI/);
    expect(xml).toMatch(/PART C · THE REQUEST/);
    expect(xml).toMatch(/Agregar una línea para el gimnasio/);
    expect(xml).toMatch(/Una pestaña Deporte/);
    expect(xml).toMatch(/plan\.2026-11-07_09\.45\.yaml/);
    expect(codeOf(await lucia.post('/api/docs/assistant', { mode: 'update', request: 'x', structure: 'y'.repeat(ASSISTANT_FLOW.structureMax + 1) }))).toBe('invalid-body');
    expect(xml).toMatch(/Documentos/);
    expect(xml).toMatch(/format: 0\.8\.3/);
    const en = await ana.post('/api/docs/assistant', { mode: 'create', request: 'A plan to move to another city.' });
    const enXml = strFromU8(unzipSync(new Uint8Array(en.rawPayload))['word/document.xml'] ?? new Uint8Array());
    expect(enXml).toMatch(/PART 0/);
    expect(codeOf(await ana.post('/api/docs/assistant', { mode: 'rewrite', request: 'x' }))).toBe('invalid-body');
  });
});
