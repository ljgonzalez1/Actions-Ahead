import { FORMAT_VERSION, PLATFORM } from '@plan/config';
import type { DraftResponse, NoteInfo, NoteResponse, NotesResponse, PlanResponse, SearchResponse, ShareInfo, SharesResponse, UploadChangesResponse, UploadPreviewResponse } from '@plan/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, ANA, codeOf, startApp, uid, type Client, type TestApp } from './helpers.ts';

/**
 * Server area · the routes of the wave-2 contract (docs//contracts/server-api.md) through the HTTP
 * API: one complete YAML download and the private export with its re-import (owner's request
 * «Shared links, notes, YAML and Word»), the share history, the notes archive, search
 * (REQ_SEARCH_INDEX), drafts (REQ_DOC_DRAFTS), deletions confirmed by uid
 * (REQ_UPDATE_NO_DELETE) and assistant proposals (REQ_DOCX_VALIDATE_CHANGES).
 */

let t: TestApp;
let ana: Client;
let bea: Client;
beforeAll(async () => {
  t = await startApp();
  ana = await t.login(ANA);
  const admin = await t.login(ADMIN);
  await admin.ok(admin.post('/api/admin/users', { username: 'bea', password: 'Bea-pass-12345' }));
  bea = await t.login({ username: 'bea', password: 'Bea-pass-12345' });
});
afterAll(async () => t.close());

const U = {
  plan: uid('routesplan'),
  house: uid('tabhouse'),
  pap: uid('linepaperwork'),
  home: uid('linehome'),
  pas: uid('steppassport'),
  vis: uid('stepvisa'),
  paint: uid('steppaint'),
  furn: uid('stepfurniture'),
};

const YAML = `format: ${FORMAT_VERSION}
plan:
  uid: "${U.plan}"
  title: Routes plan
  start: 2026-11-01
tabs:
  - { uid: "${U.house}", id: HOUSE, name: House }
lines:
  - uid: "${U.pap}"
    id: PAP
    name: Paperwork
    steps:
      - { uid: "${U.pas}", id: PAS, title: Renew the passport, tags: [Documents], description: "Bring the ID card and a recent photo" }
      - { uid: "${U.vis}", id: VIS, title: Ask for the visa, requires: PAS }
  - uid: "${U.home}"
    id: HOM
    name: Home
    tabs: [HOUSE]
    steps:
      - { uid: "${U.paint}", id: PIN, title: Paint the living room, tags: [home] }
      - { uid: "${U.furn}", id: MUE, title: Arrange the furniture }
`;

async function preview(c: Client, body: Record<string, unknown>) {
  return c.ok<UploadPreviewResponse>(c.post('/api/plan/upload/preview', body));
}
async function upload(c: Client, text: string, route: 'replace' | 'modify' = 'replace', extra: Record<string, unknown> = {}) {
  const p = await preview(c, { files: [{ name: 'tasks.yaml', text }], route, ...extra });
  return c.ok<{ rev: number; private?: { added: unknown[]; updated: unknown[]; unchanged: unknown[]; rejected: Array<{ kind: string; id: string; code: string }> } }>(
    c.post('/api/plan/upload/apply', { token: p.token, confirmations: ['replace-plan', 'lose-content'], deletions: (p.deletions ?? []).map((d) => d.uid), ...(p.manifest?.source === 'assistant' ? { approve: p.manifest.digest } : {}) }),
  );
}
const plan = (c: Client = ana) => c.ok<PlanResponse>(c.get('/api/plan'));

/** A multipart/form-data body like a browser sends (File objects and fields) */
function multipart(parts: Array<{ name: string; filename?: string; data: string | Buffer }>): { body: Buffer; type: string } {
  const boundary = '----PlanFormBoundary7MA4YWxkTrZu0gW';
  const chunks: Buffer[] = [];
  for (const p of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"${p.filename !== undefined ? `; filename="${p.filename}"` : ''}\r\n${p.filename !== undefined ? 'Content-Type: application/x-yaml\r\n' : ''}\r\n`, 'utf8'));
    chunks.push(Buffer.isBuffer(p.data) ? p.data : Buffer.from(p.data, 'utf8'));
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), type: `multipart/form-data; boundary=${boundary}` };
}

beforeAll(async () => {
  await upload(ana, YAML);
});

describe('GET /api/plan/yaml · one complete file, and the private export', () => {
  it('downloads the whole plan in one file named plan.YYYY-MM-DD_HH.MM.yaml (stamp or zone of the person)', async () => {
    const r = await ana.get('/api/plan/yaml?stamp=2026-11-09_21.05');
    expect(r.statusCode).toBe(200);
    expect(String(r.headers['content-disposition'])).toContain('filename="plan.2026-11-09_21.05.yaml"');
    expect(String(r.headers['content-type'])).toContain('application/yaml');
    expect(r.body).toContain(`format: ${FORMAT_VERSION}`);
    expect(r.body).toContain(U.pas);
    expect(r.body).not.toContain('private:');
    // A malformed stamp is ignored (the server names it), never echoed into the header
    const z = await ana.get('/api/plan/yaml?stamp=../../x&tz=America/Santiago');
    expect(String(z.headers['content-disposition'])).toMatch(/filename="plan\.\d{4}-\d{2}-\d{2}_\d{2}\.\d{2}\.yaml"/);
  });

  it('the private export carries share history and notes; re-importing it never duplicates nor reactivates', async () => {
    const active = await ana.ok<{ share: ShareInfo }>(ana.post('/api/shares', { tabs: [U.house], label: 'For the family' }));
    const later = await ana.ok<{ share: ShareInfo }>(ana.post('/api/shares', { tabs: ['*'], label: 'All' }));
    const n1 = await ana.ok<NoteResponse>(ana.post('/api/notes', { body: 'Call the bank' }));
    const n2 = await ana.ok<NoteResponse>(ana.post('/api/notes', { body: 'Idea archivada' }));
    await ana.ok(ana.post(`/api/notes/${n2.note.uid}/archive`, {}));
    const r = await ana.get('/api/plan/yaml?private=1');
    expect(r.body).toContain('private:');
    expect(r.body).toContain(active.share.token);
    expect(r.body).toContain('Idea archivada');
    const exported = r.body;
    // After the export: one link is revoked and one note deleted
    await ana.ok(ana.post(`/api/shares/${later.share.id}/revoke`, {}));
    await ana.ok(ana.del(`/api/notes/${n1.note.uid}`));
    const res = await upload(ana, exported, 'modify');
    expect(res.private?.rejected ?? []).toEqual([]);
    const shares = (await ana.ok<SharesResponse>(ana.get('/api/shares'))).shares;
    expect(shares.filter((s) => s.token === later.share.token)).toHaveLength(1);
    // Revoked after the export: it stays revoked (never active again)
    expect(shares.find((s) => s.token === later.share.token)?.status).toBe('revoked');
    expect(shares.find((s) => s.token === active.share.token)?.status).toBe('active');
    // The deleted note comes back with its identity and text; the archived one stays archived
    const notes = (await ana.ok<NotesResponse>(ana.get('/api/notes'))).notes;
    expect(notes.find((n) => n.uid === n1.note.uid)?.body).toBe('Call the bank');
    const archived = (await ana.ok<NotesResponse>(ana.get('/api/notes?archived=1'))).notes;
    expect(archived.map((n) => n.uid)).toContain(n2.note.uid);
    // Twice: nothing new
    const before = shares.length;
    await upload(ana, exported, 'modify');
    expect((await ana.ok<SharesResponse>(ana.get('/api/shares'))).shares).toHaveLength(before);
    expect((await ana.ok<NotesResponse>(ana.get('/api/notes'))).notes.filter((n) => n.uid === n1.note.uid)).toHaveLength(1);
  });

  it('another account cannot take over links or notes through an imported private file', async () => {
    const exported = (await ana.get('/api/plan/yaml?private=1')).body;
    const other = exported.replace(new RegExp(U.plan, 'g'), uid('planbea'));
    const res = await upload(bea, other, 'replace');
    expect((res.private?.rejected ?? []).length).toBeGreaterThan(0);
    expect((res.private?.rejected ?? []).every((x) => x.code === 'private-duplicate' || x.code.startsWith('private-'))).toBe(true);
    expect((await bea.ok<SharesResponse>(bea.get('/api/shares'))).shares).toHaveLength(0);
    expect((await bea.ok<NotesResponse>(bea.get('/api/notes'))).notes).toHaveLength(0);
  });
});

describe('shares · history of active, expired and revoked links', () => {
  it('lists every link with its status and url, and never deletes one', async () => {
    const s = await ana.ok<{ share: ShareInfo }>(ana.post('/api/shares', { tabs: [U.house] }));
    expect(s.share.status).toBe('active');
    const revoked = await ana.ok<{ share: ShareInfo }>(ana.post(`/api/shares/${s.share.id}/revoke`, {}));
    expect(revoked.share.status).toBe('revoked');
    expect((await ana.del(`/api/shares/${s.share.id}`)).statusCode).toBe(404);
    const list = (await ana.ok<SharesResponse>(ana.get('/api/shares'))).shares;
    expect(list.every((x) => x.status === 'active' || x.status === 'expired' || x.status === 'revoked')).toBe(true);
    expect(list.find((x) => x.id === s.share.id)?.status).toBe('revoked');
    // Newest first
    const created = list.map((x) => x.createdAt);
    expect([...created].sort().reverse()).toEqual(created);
  });
});

describe('notes · archive and restore keep the text and the identity', () => {
  it('archives, lists apart, restores; idempotent; unknown and foreign notes are 404', async () => {
    const n = await ana.ok<NoteResponse>(ana.post('/api/notes', { body: 'Buy white paint\nwith a roller' }));
    const a = await ana.ok<NoteResponse>(ana.post(`/api/notes/${n.note.uid}/archive`, {}));
    expect(a.note).toMatchObject({ uid: n.note.uid, body: n.note.body });
    expect(a.note.archivedAt).toBeTruthy();
    const again = await ana.ok<NoteResponse>(ana.post(`/api/notes/${n.note.uid}/archive`, {}));
    expect(again.note.archivedAt).toBe(a.note.archivedAt);
    expect((await ana.ok<NotesResponse>(ana.get('/api/notes'))).notes.map((x: NoteInfo) => x.uid)).not.toContain(n.note.uid);
    expect((await ana.ok<NotesResponse>(ana.get('/api/notes?archived=1'))).notes.map((x: NoteInfo) => x.uid)).toContain(n.note.uid);
    const r = await ana.ok<NoteResponse>(ana.post(`/api/notes/${n.note.uid}/restore`, {}));
    expect(r.note).toMatchObject({ uid: n.note.uid, body: n.note.body, archivedAt: null, createdAt: n.note.createdAt });
    expect(codeOf(await bea.post(`/api/notes/${n.note.uid}/archive`, {}))).toBe('note-not-found');
    expect(codeOf(await ana.post(`/api/notes/${uid('nobody')}/restore`, {}))).toBe('note-not-found');
  });
});

describe('REQ_SEARCH_INDEX · search by every field, accent- and case-insensitive, scoped and paged', () => {
  const search = (c: Client, qs: string) => c.ok<SearchResponse>(c.get(`/api/search?${qs}`));

  it('finds by title, line, tag, tab, description and attachment name, without accents or case', async () => {
    expect((await search(ana, 'q=PASSPORT')).results.map((r) => r.uid)).toEqual([U.pas]);
    const byLine = await search(ana, 'q=paperwork');
    expect(byLine.results.map((r) => r.uid).sort()).toEqual([U.pas, U.vis].sort());
    expect(byLine.results[0]?.matched.field).toBe('line');
    expect((await search(ana, 'q=documents')).results[0]).toMatchObject({ uid: U.pas, matched: { field: 'tags', text: 'Documents' } });
    expect((await search(ana, 'q=phóto')).results[0]).toMatchObject({ uid: U.pas, matched: { field: 'description' } });
    const tab = await search(ana, `tab=${U.house}`);
    expect(tab.results.map((r) => r.uid).sort()).toEqual([U.furn, U.paint].sort());
    expect(tab.results[0]?.tabUids).toEqual([U.house]);
    expect((await search(ana, 'q=living&tag=home')).results.map((r) => r.uid)).toEqual([U.paint]);
    expect((await search(ana, `q=visa&line=${U.home}`)).results).toHaveLength(0);
    // An attachment of the step: found by its visible name (and not any more once removed)
    const up = await ana.send('POST', `/api/steps/${U.furn}/attachments`, Buffer.from('list of furniture'), { 'content-type': 'text/plain', 'x-file-name': encodeURIComponent('Inventory_Sofá.txt') });
    expect(up.statusCode).toBe(200);
    const hit = await search(ana, 'q=sofa inventory');
    expect(hit.results[0]).toMatchObject({ uid: U.furn, matched: { field: 'attachment', attachmentName: 'Inventory_Sofá.txt' } });
    const att = (up.json() as { attachment: { uid: string } }).attachment.uid;
    await ana.ok(ana.del(`/api/attachments/${att}`));
    expect((await search(ana, 'q=inventory')).results).toHaveLength(0);
  });

  it('follows the edits (rename, delete) and never shows another account', async () => {
    const p = await plan();
    await ana.ok(ana.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'step.update', uid: U.paint, set: { title: 'Paint the kitchen' } }] }));
    expect((await search(ana, 'q=kitchen')).results.map((r) => r.uid)).toEqual([U.paint]);
    expect((await search(ana, 'q=living')).results).toHaveLength(0);
    expect((await search(bea, 'q=kitchen')).results).toHaveLength(0);
  });

  it('pages with an opaque cursor; a cursor of another query is refused; an empty query is refused', async () => {
    const p = await plan();
    const ops = Array.from({ length: 60 }, (_, i) => ({ op: 'step.create', line: U.home, step: { id: `BOX${i}`, title: `Box number ${i}` } }));
    await ana.ok(ana.post('/api/plan/edit', { rev: p.rev, ops }));
    const first = await search(ana, 'q=box');
    expect(first.results).toHaveLength(50);
    expect(first.next).not.toBeNull();
    const second = await search(ana, `q=box&cursor=${first.next}`);
    expect(second.results).toHaveLength(10);
    expect(second.next).toBeNull();
    expect(new Set([...first.results, ...second.results].map((r) => r.uid)).size).toBe(60);
    expect(codeOf(await ana.get(`/api/search?q=passport&cursor=${first.next}`))).toBe('invalid-body');
    expect(codeOf(await ana.get('/api/search?q=%20'))).toBe('invalid-body');
    expect(codeOf(await ana.get('/api/search?line=short'))).toBe('invalid-body');
  });
});

describe('REQ_DOC_DRAFTS · drafts per account, flow and plan, never overwritten by an older version', () => {
  it('saves with revisions, refuses an older base, accepts a lost-answer retry, keeps accounts apart', async () => {
    expect((await ana.ok<DraftResponse>(ana.get('/api/drafts/create'))).draft).toBeNull();
    const a = await ana.ok<DraftResponse>(ana.put('/api/drafts/create', { text: 'I want to organise the move 📦', baseRevision: null }));
    expect(a.draft).toMatchObject({ flow: 'create', planUid: null, revision: 1, text: 'I want to organise the move 📦' });
    const b = await ana.ok<DraftResponse>(ana.put('/api/drafts/create', { text: 'I want to organise the move and the work', baseRevision: 1 }));
    expect(b.draft?.revision).toBe(2);
    // A slow device still on revision 1
    const old = await ana.put('/api/drafts/create', { text: 'Something else', baseRevision: 1 });
    expect(old.statusCode).toBe(409);
    expect(codeOf(old)).toBe('draft-conflict');
    expect((old.json() as { error: { params: { revision: number } } }).error.params.revision).toBe(2);
    // The same text again (the answer was lost): accepted, nothing changes
    expect((await ana.ok<DraftResponse>(ana.put('/api/drafts/create', { text: 'I want to organise the move and the work', baseRevision: 1 }))).draft?.revision).toBe(2);
    expect((await ana.ok<DraftResponse>(ana.get('/api/drafts/create'))).draft?.text).toBe('I want to organise the move and the work');
    expect((await bea.ok<DraftResponse>(bea.get('/api/drafts/create'))).draft).toBeNull();
    // The update draft belongs to the current plan
    const u = await ana.ok<DraftResponse>(ana.put('/api/drafts/update', { text: 'Add the visa', baseRevision: null }));
    expect(u.draft?.planUid).toBe(U.plan);
    // Written for this plan: saved; written for a plan replaced since (or any other one): refused, never filed here
    expect((await ana.ok<DraftResponse>(ana.put('/api/drafts/update', { text: 'Add the visa and the insurance', baseRevision: 1, planUid: U.plan }))).draft?.revision).toBe(2);
    const other = await ana.put('/api/drafts/update', { text: 'Text of another plan', baseRevision: 2, planUid: 'x'.repeat(64) });
    expect(other.statusCode).toBe(409);
    expect(codeOf(other)).toBe('draft-plan-changed');
    expect((await ana.ok<DraftResponse>(ana.get('/api/drafts/update'))).draft?.text).toBe('Add the visa and the insurance');
    expect(codeOf(await ana.put('/api/drafts/update', { text: 'x', baseRevision: 2, planUid: 7 }))).toBe('invalid-body');
    expect(codeOf(await ana.put('/api/drafts/other', { text: 'x', baseRevision: null }))).toBe('invalid-body');
    expect(codeOf(await ana.put('/api/drafts/create', { text: 5, baseRevision: 2 }))).toBe('invalid-body');
    expect((await ana.put('/api/drafts/create', { text: 'x'.repeat(PLATFORM.drafts.textMax + 1), baseRevision: 2 })).statusCode).toBe(413);
  });

  it('a draft written by another account is refused, never filed under the account signed in', async () => {
    const anaUid = (await ana.ok<{ user: { uid: string } }>(ana.get('/api/auth/me'))).user.uid;
    const beaUid = (await bea.ok<{ user: { uid: string } }>(bea.get('/api/auth/me'))).user.uid;
    const before = (await bea.ok<DraftResponse>(bea.get('/api/drafts/create'))).draft;
    // A device that switched from Ana to Bea sends a text Ana wrote: Bea's session refuses it
    const crossed = await bea.put('/api/drafts/create', { text: 'Private text of Ana', baseRevision: before?.revision ?? null, accountUid: anaUid });
    expect(crossed.statusCode).toBe(409);
    expect(codeOf(crossed)).toBe('draft-account-changed');
    expect((await bea.ok<DraftResponse>(bea.get('/api/drafts/create'))).draft?.text ?? null).toBe(before?.text ?? null);
    expect((await ana.ok<DraftResponse>(ana.get('/api/drafts/create'))).draft?.text).not.toBe('Private text of Ana');
    // The account that wrote it is the one signed in: saved as always (the field never chooses another account)
    const own = await bea.ok<DraftResponse>(bea.put('/api/drafts/create', { text: 'Text of Bea', baseRevision: before?.revision ?? null, accountUid: beaUid }));
    expect(own.draft?.text).toBe('Text of Bea');
    expect(codeOf(await bea.put('/api/drafts/create', { text: 'x', baseRevision: own.draft?.revision ?? null, accountUid: 7 }))).toBe('invalid-body');
  });
});

describe('REQ_UPDATE_NO_DELETE · deletions are confirmed one by one', () => {
  it('an explicit delete is listed with its consequences and refused until its uid is confirmed', async () => {
    const before = await plan();
    const text = `format: ${FORMAT_VERSION}\nmode: update\ndelete:\n  - { uid: "${U.vis}", kind: step, id: VIS }\nlines:\n  - uid: "${U.pap}"\n    id: PAP\n    name: Paperwork\n    steps:\n      - { uid: "${U.pas}", id: PAS, title: Renew the valid passport }\n`;
    const p = await preview(ana, { files: [{ name: 'cambios.yaml', text }], route: 'modify' });
    expect(p.deletions?.map((d) => d.uid)).toEqual([U.vis]);
    expect(p.manifest?.items.find((i) => i.uid === U.vis)).toMatchObject({ op: 'delete', kind: 'step', title: 'Ask for the visa' });
    const none = await ana.post('/api/plan/upload/apply', { token: p.token });
    expect(codeOf(none)).toBe('delete-unconfirmed');
    expect((await plan()).rev).toBe(before.rev);
    const ok = await ana.post('/api/plan/upload/apply', { token: p.token, deletions: [U.vis] });
    expect(ok.statusCode).toBe(200);
    const after = await plan();
    expect(after.document.lines.flatMap((l) => l.steps).map((s) => s.uid)).not.toContain(U.vis);
    // What the file did not mention is kept
    expect(after.document.lines.flatMap((l) => l.steps).map((s) => s.uid)).toContain(U.furn);
    // A token is used once
    expect(codeOf(await ana.post('/api/plan/upload/apply', { token: p.token, deletions: [U.vis] }))).toBe('upload-token');
  });

  it('a whole file of the same plan that leaves an element out lists it as a deletion too', async () => {
    const exported = (await ana.get('/api/plan/yaml')).body;
    const without = exported.replace(/\n {6}- uid: "?stepfurniture[x]*"?[\s\S]*?(?=\n {6}- uid:|\n {2}- uid:|\n[a-z]|$)/, '');
    expect(without).not.toContain(U.furn);
    const p = await preview(ana, { files: [{ name: 'tasks.yaml', text: without }], route: 'modify' });
    expect(p.deletions?.map((d) => d.uid)).toContain(U.furn);
    expect(codeOf(await ana.post('/api/plan/upload/apply', { token: p.token }))).toBe('delete-unconfirmed');
  });

  it('pages through every change of a large preview', async () => {
    const p = await preview(ana, { files: [{ name: 'tasks.yaml', text: YAML.replace('Routes plan', 'Routes plan 2') }], route: 'replace' });
    const page = await ana.ok<UploadChangesResponse>(ana.get(`/api/plan/upload/changes?token=${encodeURIComponent(p.token)}&offset=0&limit=2`));
    expect(page.total).toBe(p.manifest?.total);
    expect(page.items).toHaveLength(2);
    expect(codeOf(await ana.get(`/api/plan/upload/changes?token=x.y`))).toBe('upload-token');
    expect(codeOf(await bea.get(`/api/plan/upload/changes?token=${encodeURIComponent(p.token)}`))).toBe('upload-token');
  });
});

describe('REQ_DOCX_VALIDATE_CHANGES · an assistant YAML is a proposal bound to what was approved', () => {
  const proposal = (title: string) => `format: ${FORMAT_VERSION}\nmode: update\nlines:\n  - uid: "${U.home}"\n    id: HOM\n    name: Home\n    steps:\n      - { uid: "${U.paint}", id: PIN, title: ${title} }\n`;

  it('needs the approval of the exact manifest; a changed byte, another revision or another plan leave the plan intact', async () => {
    const base = await plan();
    const p = await preview(ana, { files: [{ name: 'tasks.yaml', text: proposal('Paint the kitchen white') }], route: 'modify', source: 'assistant' });
    expect(p.manifest?.source).toBe('assistant');
    expect(p.manifest?.items).toEqual([expect.objectContaining({ uid: U.paint, op: 'update', fields: ['title'] })]);
    expect(codeOf(await ana.post('/api/plan/upload/apply', { token: p.token }))).toBe('proposal-changed');
    expect(codeOf(await ana.post('/api/plan/upload/apply', { token: p.token, approve: 'f'.repeat(64) }))).toBe('proposal-changed');
    // One byte changed after the approval (the file sent again)
    expect(codeOf(await ana.post('/api/plan/upload/apply', { token: p.token, approve: p.manifest?.digest, files: [{ name: 'tasks.yaml', text: proposal('Paint the kitchen whitE') }], intent: 'modify' }))).toBe('upload-token');
    expect((await plan()).rev).toBe(base.rev);
    // Another change of the plan in between: the proposal was made on another revision
    await ana.ok(ana.post('/api/plan/edit', { rev: base.rev, ops: [{ op: 'step.update', uid: U.pas, set: { title: 'Renew the passport now' } }] }));
    const stale = await ana.post('/api/plan/upload/apply', { token: p.token, approve: p.manifest?.digest });
    expect(codeOf(stale)).toBe('upload-token');
    const now = await plan();
    expect(now.document.lines.flatMap((l) => l.steps).find((s) => s.uid === U.paint)?.title).toBe('Paint the kitchen');
    // Approved on the current revision: applied once
    const q = await preview(ana, { files: [{ name: 'tasks.yaml', text: proposal('Paint the kitchen white') }], route: 'modify', source: 'assistant' });
    expect((await ana.post('/api/plan/upload/apply', { token: q.token, approve: q.manifest?.digest })).statusCode).toBe(200);
    expect((await plan()).document.lines.flatMap((l) => l.steps).find((s) => s.uid === U.paint)?.title).toBe('Paint the kitchen white');
  });

  it('refuses a proposal that touches the owner\'s records or another plan', async () => {
    const base = await plan();
    const priv = `${proposal('X')}private:\n  notes:\n    - { uid: "${uid('badnote')}", body: "injected", created_at: "2026-11-01T10:00:00Z", updated_at: "2026-11-01T10:00:00Z" }\n`;
    const r = await ana.post('/api/plan/upload/preview', { files: [{ name: 'tasks.yaml', text: priv }], route: 'modify', source: 'assistant' });
    expect(codeOf(r)).toBe('proposal-scope');
    const otherPlan = YAML.replace(U.plan, uid('otherplan'));
    const o = await ana.post('/api/plan/upload/preview', { files: [{ name: 'tasks.yaml', text: otherPlan }], route: 'modify', source: 'assistant' });
    expect(['upload-intent', 'proposal-scope']).toContain(codeOf(o));
    expect((await plan()).rev).toBe(base.rev);
  });
});

describe('POST /api/plan/upload/preview · multipart/form-data', () => {
  // Another account: previews are limited per account (RATE_LIMITS.yamlUploads)
  let cami: Client;
  beforeAll(async () => {
    const admin = await t.login(ADMIN);
    await admin.ok(admin.post('/api/admin/users', { username: 'cami', password: 'Cami-pass-12345' }));
    cami = await t.login({ username: 'cami', password: 'Cami-pass-12345' });
  });

  it('takes file parts (.yaml.txt normalized, parts in any order) and the route field', async () => {
    const m = multipart([
      { name: 'route', data: 'modify' },
      { name: 'file', filename: 'Tasks.YAML.txt', data: YAML.replace('Routes plan', 'Routes plan (multipart)') },
    ]);
    const r = await cami.send('POST', '/api/plan/upload/preview', m.body, { 'content-type': m.type });
    expect(r.statusCode).toBe(200);
    const p = r.json() as UploadPreviewResponse;
    // Only the last «.txt» goes (the rest of the name is kept as it was)
    expect(p.files).toEqual(['Tasks.YAML']);
    expect(p.intent).toBe('modify');
    expect(p.bytes).toBe(Buffer.byteLength(YAML.replace('Routes plan', 'Routes plan (multipart)')));
  });

  it('takes a pasted text field as one file, and refuses text together with files', async () => {
    const m = multipart([
      { name: 'route', data: 'modify' },
      { name: 'text', data: YAML },
    ]);
    const r = await cami.send('POST', '/api/plan/upload/preview', m.body, { 'content-type': m.type });
    expect(r.statusCode).toBe(200);
    expect((r.json() as UploadPreviewResponse).files).toEqual(['tasks.yaml']);
    const both = multipart([
      { name: 'text', data: YAML },
      { name: 'file', filename: 'tasks.yaml', data: YAML },
    ]);
    expect(codeOf(await cami.send('POST', '/api/plan/upload/preview', both.body, { 'content-type': both.type }))).toBe('invalid-body');
  });

  it('takes a plain .txt saved with a notepad (the content decides), and refuses other extensions, colliding names and a broken body', async () => {
    const txt = multipart([{ name: 'file', filename: 'file.txt', data: YAML }]);
    const fromNotepad = await cami.send('POST', '/api/plan/upload/preview', txt.body, { 'content-type': txt.type });
    expect(fromNotepad.statusCode).toBe(200);
    expect((fromNotepad.json() as UploadPreviewResponse).files).toEqual(['file.yaml']);
    const docx = multipart([{ name: 'file', filename: 'notes.docx', data: YAML }]);
    expect(codeOf(await cami.send('POST', '/api/plan/upload/preview', docx.body, { 'content-type': docx.type }))).toBe('upload-extension');
    const clash = multipart([
      { name: 'file', filename: 'plan.part1.yaml', data: YAML },
      { name: 'file', filename: 'PLAN.PART1.yaml.txt', data: YAML },
    ]);
    expect(codeOf(await cami.send('POST', '/api/plan/upload/preview', clash.body, { 'content-type': clash.type }))).toBe('upload-name-collision');
    const broken = await cami.send('POST', '/api/plan/upload/preview', Buffer.from('--x\r\nno headers'), { 'content-type': 'multipart/form-data; boundary=x' });
    expect(codeOf(broken)).toBe('invalid-body');
  });
});
