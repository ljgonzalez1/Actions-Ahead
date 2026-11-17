import { FORMAT_VERSION, NOTES } from '@plan/config';
import type { NoteResponse, NotesResponse, PlanChangeResponse, UploadPreviewResponse } from '@plan/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, ANA, codeOf, profile, startApp, type Client, type TestApp } from './helpers.ts';

/** REQ_NOTES: plain-text notes of each person, kept in their own table, apart from the plan */

let t: TestApp;
let ana: Client;
beforeAll(async () => {
  t = await startApp();
  ana = await t.login(ANA);
});
afterAll(async () => t.close());

const list = async (c: Client) => (await c.ok<NotesResponse>(c.get('/api/notes'))).notes;

describe('notes', () => {
  it('are created, listed newest first and saved with a POST of their text', async () => {
    expect(await list(ana)).toEqual([]);
    const a = (await ana.ok<NoteResponse>(ana.post('/api/notes', {}))).note;
    const b = (await ana.ok<NoteResponse>(ana.post('/api/notes', { body: 'Call the bank' }))).note;
    expect(a.body).toBe('');
    expect((await list(ana)).map((n) => n.uid)).toEqual([b.uid, a.uid]);
    // The floppy-disk button: the text, and the version it was read from
    const saved = (await ana.ok<NoteResponse>(ana.post(`/api/notes/${a.uid}`, { body: 'Buy boxes\n\n\tgrandes y chicas', base: a.updatedAt }))).note;
    expect(saved.body).toBe('Buy boxes\n\n\tgrandes y chicas');
    expect(saved.updatedAt > a.updatedAt).toBe(true);
    // Read again, as when the app is opened again
    expect((await list(ana)).find((n) => n.uid === a.uid)?.body).toBe('Buy boxes\n\n\tgrandes y chicas');
  });

  it('never overwrite in silence a note saved meanwhile elsewhere', async () => {
    const n = (await ana.ok<NoteResponse>(ana.post('/api/notes', { body: 'v1' }))).note;
    const other = (await ana.ok<NoteResponse>(ana.post(`/api/notes/${n.uid}`, { body: 'v2 (another device)', base: n.updatedAt }))).note;
    expect(other.body).toBe('v2 (another device)');
    // This device still has v1: its save is refused, the server keeps v2
    const r = await ana.post(`/api/notes/${n.uid}`, { body: 'v1 edited here', base: n.updatedAt });
    expect(r.statusCode).toBe(409);
    expect(codeOf(r)).toBe('note-changed');
    expect((await list(ana)).find((x) => x.uid === n.uid)?.body).toBe('v2 (another device)');
  });

  it('are cleaned, and refused when too long (never cut)', async () => {
    const n = (await ana.ok<NoteResponse>(ana.post('/api/notes', { body: 'a\r\nb\u0000c‮evil​  ' }))).note;
    expect(n.body).toBe('a\nbcevil');
    const long = await ana.post(`/api/notes/${n.uid}`, { body: 'x'.repeat(NOTES.bodyMax + 1) });
    expect(long.statusCode).toBe(413);
    expect(codeOf(long)).toBe('note-too-long');
    expect(codeOf(await ana.post(`/api/notes/${n.uid}`, { body: 42 }))).toBe('invalid-body');
    expect(codeOf(await ana.post('/api/notes/not-a-uid', { body: 'x' }))).toBe('invalid-body');
  });

  it('belong to each person only', async () => {
    const admin = await t.login(ADMIN);
    await admin.ok(admin.post('/api/admin/users', { username: 'berta', password: 'Berta-p4ss-w0rd', ...profile(7) }));
    const berta = await t.login({ username: 'berta', password: 'Berta-p4ss-w0rd' });
    const mine = (await list(ana))[0];
    expect(await list(berta)).toEqual([]);
    expect(codeOf(await berta.post(`/api/notes/${mine?.uid ?? ''}`, { body: 'hackeado' }))).toBe('note-not-found');
    expect(codeOf(await berta.send('DELETE', `/api/notes/${mine?.uid ?? ''}`))).toBe('note-not-found');
    expect((await list(ana))[0]?.body).toBe(mine?.body);
    // Deleting the account deletes its notes
    await berta.ok(berta.post('/api/notes', { body: 'note by Berta' }));
    const users = await admin.ok<{ users: Array<{ id: number; username: string }> }>(admin.get('/api/admin/users'));
    const id = users.users.find((u) => u.username === 'berta')?.id;
    await admin.ok(admin.send('DELETE', `/api/admin/users/${id ?? 0}`));
    const left = await t.db.kysely.selectFrom('notes').select('uid').where('body', '=', 'note by Berta').execute();
    expect(left).toEqual([]);
  });

  it('stay when the plan is replaced or changed', async () => {
    const before = await list(ana);
    const yaml = `format: ${FORMAT_VERSION}\nplan:\n  title: Another plan\nlines:\n  - id: X\n    name: X\n    steps:\n      - { id: A, title: A }\n`;
    const p = await ana.ok<UploadPreviewResponse>(ana.post('/api/plan/upload/preview', { text: yaml, intent: 'replace' }));
    await ana.ok<PlanChangeResponse>(ana.post('/api/plan/upload/apply', { text: yaml, token: p.token, intent: 'replace', confirm: true }));
    expect(await list(ana)).toEqual(before);
  });

  it('are deleted, and have a limit per account', async () => {
    const n = (await ana.ok<NoteResponse>(ana.post('/api/notes', { body: 'borrar' }))).note;
    expect((await ana.send('DELETE', `/api/notes/${n.uid}`)).statusCode).toBe(204);
    expect(codeOf(await ana.post(`/api/notes/${n.uid}`, { body: 'x' }))).toBe('note-not-found');
    // Up to the limit (rows written directly), then one more is refused
    const userId = (await t.db.kysely.selectFrom('users').select('id').where('username', '=', ANA.username).executeTakeFirstOrThrow()).id;
    const have = (await list(ana)).length;
    const now = new Date().toISOString();
    await t.db.kysely
      .insertInto('notes')
      .values(Array.from({ length: NOTES.maxPerUser - have }, (_, i) => ({ uid: `n${String(i).padStart(20, '0')}`, user_id: userId, body: `relleno ${i}`, position: 1000 + i, created_at: now, updated_at: now })))
      .execute();
    expect(codeOf(await ana.post('/api/notes', { body: 'one more' }))).toBe('note-limit');
  });
});
