import { ADMIN_MESSAGE, MAIL_SETTINGS } from '@plan/config';
import type { MailSettingsView, StorageDeletionEntry, StoragePurgeCandidate } from '@plan/core';
import { describe, expect, it } from 'vitest';
import {
  adminProfileProblems,
  adminProfileRequestOf,
  codeOf,
  mailFormDirty,
  mailFormOf,
  mailProblems,
  mailRequestOf,
  messageRequestOf,
  previewExpired,
  purgeGroups,
  retryableDeletions,
  sameMessage,
  senderHintOf,
  testAddressOf,
  withSmtp2GoDefaults,
  type MailForm,
} from '../src/lib/servicesForms.ts';

/**
 * The forms of the v0.8.3 services become the requests of the API, cleaned and checked like the server
 * does: AP2_CORREO_PANEL (mail settings, password kept/replaced/removed), AP2_CORREO_VERIFICAR
 * (test address, code), AP2_CORREO_MENSAJES, AP2_ADMIN_PERFIL and AP2_S3_RECORTAR (the preview).
 */

const view = (over: Partial<MailSettingsView> = {}): MailSettingsView => ({
  enabled: false,
  host: 'mail.smtp2go.com',
  port: 2525,
  security: 'starttls',
  authUser: 'plan-app',
  passwordSet: true,
  fromAddress: 'no-reply@example.com',
  fromName: 'Plan de acción',
  revision: 3,
  version: 7,
  updatedAt: null,
  status: 'unverified',
  verified: false,
  verifiedAt: null,
  verifiedTo: null,
  secretsKey: true,
  senderHint: 'ok',
  pendingTest: null,
  ...over,
});
const form = (over: Partial<MailForm> = {}): MailForm => ({ ...mailFormOf(view()), ...over });

describe('mail settings form (AP2_CORREO_PANEL)', () => {
  it('starts from what is saved, never with the password', () => {
    expect(mailFormOf(view())).toEqual({ enabled: false, host: 'mail.smtp2go.com', port: '2525', security: 'starttls', authUser: 'plan-app', passwordMode: 'keep', password: '', fromAddress: 'no-reply@example.com', fromName: 'Plan de acción' });
    expect(mailFormDirty(form(), view())).toBe(false);
  });

  it.each([
    ['0', 'range'],
    ['1', undefined],
    ['2525', undefined],
    ['65535', undefined],
    ['65536', 'range'],
    ['', 'required'],
    ['25a', 'range'],
    ['-1', 'range'],
    [' 587 ', undefined],
  ])('port «%s» → %s', (port, problem) => {
    expect(mailProblems(form({ port }), true).port).toBe(problem);
  });

  it.each([
    ['mail.smtp2go.com', undefined],
    ['SMTP.Example.COM', undefined],
    ['localhost', undefined],
    ['10.0.0.5', undefined],
    ['', 'required'],
    ['mail server.com', 'format'],
    ['-bad.example.com', 'format'],
    [`${'a'.repeat(250)}.com`, 'format'],
  ])('host «%s» → %s', (host, problem) => {
    expect(mailProblems(form({ host }), true).host).toBe(problem);
  });

  it('allows no encryption only towards this machine (the password would travel in clear)', () => {
    expect(mailProblems(form({ security: 'none', host: 'mail.smtp2go.com' }), true).security).toBe('plain');
    for (const host of MAIL_SETTINGS.plainHosts) expect(mailProblems(form({ security: 'none', host }), true).security).toBeUndefined();
    expect(mailProblems(form({ security: 'tls', port: '465' }), true).security).toBeUndefined();
  });

  it('keeps, replaces or removes the stored password, and never sends it when kept', () => {
    const v = view();
    expect(mailRequestOf(form(), v)).not.toHaveProperty('password');
    expect(mailRequestOf(form({ passwordMode: 'replace', password: 'n3w-s3cret' }), v)?.password).toBe('n3w-s3cret');
    // Replace without a new one is an error, not a silent removal
    expect(mailProblems(form({ passwordMode: 'replace', password: '' }), true).password).toBe('required');
    expect(mailRequestOf(form({ passwordMode: 'replace', password: '' }), v)).toBeNull();
    expect(mailRequestOf(form({ passwordMode: 'remove', password: 'ignored' }), v)?.password).toBe('');
    // Nothing stored yet: what is typed is the password; a user without one is asked for it
    const none = view({ passwordSet: false });
    expect(mailRequestOf(form({ password: 'first-one' }), none)?.password).toBe('first-one');
    expect(mailProblems(form({ password: '' }), false).password).toBe('required');
    expect(mailProblems(form({ password: '', authUser: '' }), false).password).toBeUndefined();
    expect(mailProblems(form({ passwordMode: 'replace', password: 'x'.repeat(MAIL_SETTINGS.passwordMax + 1) }), true).password).toBe('length');
  });

  it('cleans what is typed before sending (lowercase host, one-line sender name without quotes)', () => {
    const req = mailRequestOf(form({ host: '  MAIL.Example.com ', port: '587', fromName: ' Plan "de" <acción>\n', authUser: ' plan\u0007app ', fromAddress: ' No-Reply@Example.com ' }), view());
    expect(req).toEqual({ version: 7, enabled: false, host: 'mail.example.com', port: 587, security: 'starttls', authUser: 'plan app', fromAddress: 'No-Reply@Example.com', fromName: 'Plan de acción' });
  });

  it('refuses a missing or wrong sender and a sender name that is too long', () => {
    expect(mailProblems(form({ fromAddress: '' }), true).fromAddress).toBe('required');
    expect(mailProblems(form({ fromAddress: 'no-reply' }), true).fromAddress).toBe('format');
    expect(mailProblems(form({ fromName: 'x'.repeat(MAIL_SETTINGS.fromNameMax) }), true).fromName).toBeUndefined();
    expect(mailProblems(form({ fromName: 'x'.repeat(MAIL_SETTINGS.fromNameMax + 1) }), true).fromName).toBe('length');
  });

  it('knows when there is something to save (a test always uses the saved settings)', () => {
    const v = view();
    expect(mailFormDirty(form({ host: 'MAIL.SMTP2GO.COM' }), v)).toBe(false);
    expect(mailFormDirty(form({ port: '587' }), v)).toBe(true);
    expect(mailFormDirty(form({ enabled: true }), v)).toBe(true);
    expect(mailFormDirty(form({ passwordMode: 'replace' }), v)).toBe(false);
    expect(mailFormDirty(form({ passwordMode: 'replace', password: 'x' }), v)).toBe(true);
    expect(mailFormDirty(form({ passwordMode: 'remove' }), v)).toBe(true);
  });

  it('fills the SMTP2Go defaults', () => {
    expect(withSmtp2GoDefaults(form({ host: 'other', port: '25', security: 'tls' }))).toMatchObject({ host: 'mail.smtp2go.com', port: '2525', security: 'starttls' });
  });

  it.each([
    ['no-reply@example.com', 'ok'],
    ['noreply@example.com', 'ok'],
    ['No.Reply@example.com', 'ok'],
    ['do-not-reply@example.com', 'ok'],
    ['no-reply+plan@example.com', 'ok'],
    ['plan@example.com', 'not-no-reply'],
    ['replyno@example.com', 'not-no-reply'],
    ['', 'missing'],
    ['no-reply', 'missing'],
  ])('sender «%s» → %s', (address, hint) => {
    expect(senderHintOf(address)).toBe(hint);
  });
});

describe('test and verification (AP2_CORREO_VERIFICAR)', () => {
  it('accepts a real address only', () => {
    expect(testAddressOf(' jefa@example.com ')).toBe('jefa@example.com');
    expect(testAddressOf('jefa@')).toBeNull();
    expect(testAddressOf('')).toBeNull();
  });

  it('reads the code with its exact number of digits (pasted spaces and dashes are dropped)', () => {
    const n = MAIL_SETTINGS.code.digits;
    expect(codeOf('1'.repeat(n))).toBe('1'.repeat(n));
    expect(codeOf('123 456', 6)).toBe('123456');
    expect(codeOf('123-456', 6)).toBe('123456');
    expect(codeOf('12345', 6)).toBeNull();
    expect(codeOf('1234567', 6)).toBeNull();
    expect(codeOf('12a456', 6)).toBeNull();
  });
});

describe('messages to a user (AP2_CORREO_MENSAJES)', () => {
  it('needs a person, a subject and a text within their limits', () => {
    expect(messageRequestOf({ userId: 4, subject: '  Hola  ', body: 'Línea 1\r\nLínea 2\u0007' })).toEqual({ userId: 4, subject: 'Hola', body: 'Línea 1\nLínea 2' });
    expect(messageRequestOf({ userId: null, subject: 'a', body: 'b' })).toBeNull();
    expect(messageRequestOf({ userId: 0, subject: 'a', body: 'b' })).toBeNull();
    expect(messageRequestOf({ userId: 4, subject: '   ', body: 'b' })).toBeNull();
    expect(messageRequestOf({ userId: 4, subject: 'a', body: '\n\n' })).toBeNull();
    expect(messageRequestOf({ userId: 4, subject: 'a'.repeat(ADMIN_MESSAGE.subjectMax), body: 'b' })).not.toBeNull();
    expect(messageRequestOf({ userId: 4, subject: 'a'.repeat(ADMIN_MESSAGE.subjectMax + 1), body: 'b' })).toBeNull();
    expect(messageRequestOf({ userId: 4, subject: 'a', body: 'b'.repeat(ADMIN_MESSAGE.bodyMax) })).not.toBeNull();
    expect(messageRequestOf({ userId: 4, subject: 'a', body: 'b'.repeat(ADMIN_MESSAGE.bodyMax + 1) })).toBeNull();
  });

  it('asks for a new preview after any edit', () => {
    const a = { userId: 1, subject: 's', body: 'b' };
    expect(sameMessage(a, { ...a })).toBe(true);
    expect(sameMessage(a, { ...a, body: 'b!' })).toBe(false);
    expect(sameMessage(a, { ...a, userId: 2 })).toBe(false);
    expect(sameMessage(null, a)).toBe(false);
  });
});

describe('the administrator profile (AP2_ADMIN_PERFIL)', () => {
  it('lets every field stay empty but checks what is written (no birth date)', () => {
    expect(adminProfileProblems({ firstNames: '', lastNames: '', phone: '', email: '' })).toEqual({});
    expect(adminProfileRequestOf({ firstNames: '', lastNames: '', phone: '', email: '' })).toEqual({ firstNames: '', lastNames: '', phone: '', email: '' });
    expect(adminProfileProblems({ firstNames: 'Ana', lastNames: '', phone: '12', email: 'no-es-correo' })).toEqual({ phone: expect.any(String), email: 'format' });
    expect(adminProfileRequestOf({ firstNames: 'Ana', lastNames: '', phone: '', email: 'bad' })).toBeNull();
    expect(adminProfileRequestOf({ firstNames: ' Ana  María ', lastNames: 'Pérez', phone: '+56 9 1234 5678', email: 'jefa@example.com' })).toEqual({ firstNames: 'Ana María', lastNames: 'Pérez', phone: '+56 9 1234 5678', email: 'jefa@example.com' });
  });
});

describe('storage purge (AP2_S3_RECORTAR)', () => {
  const candidate = (reason: StoragePurgeCandidate['reason'], sizeBytes: number): StoragePurgeCandidate => ({
    ref: `o${sizeBytes}`,
    key: `users/u/documents/x-${sizeBytes}.zip`,
    kind: 'document',
    sizeBytes,
    owner: null,
    reason,
    since: '2026-11-01T00:00:00Z',
  });

  it('expires at its time (before, at and after)', () => {
    const at = Date.parse('2026-11-09T12:00:00Z');
    const p = { expiresAt: '2026-11-09T12:00:00Z' };
    expect(previewExpired(p, at - 1)).toBe(false);
    expect(previewExpired(p, at)).toBe(true);
    expect(previewExpired(p, at + 1)).toBe(true);
    expect(previewExpired({ expiresAt: 'not a date' }, at)).toBe(true);
  });

  it('groups the candidates by reason in a fixed order', () => {
    const groups = purgeGroups({ candidates: [candidate('stray', 5), candidate('unreferenced', 10), candidate('unreferenced', 20)] });
    expect(groups).toEqual([
      { reason: 'unreferenced', count: 2, bytes: 30 },
      { reason: 'stray', count: 1, bytes: 5 },
    ]);
    expect(purgeGroups({ candidates: [] })).toEqual([]);
  });

  it('retries only pending or failed deletions', () => {
    const entry = (status: StorageDeletionEntry['status']): StorageDeletionEntry => ({ id: 1, key: 'k', reason: 'purge', status, detail: null, attempts: 1, runId: null, createdAt: '', doneAt: null });
    expect(retryableDeletions([entry('deleted'), entry('skipped')])).toBe(0);
    expect(retryableDeletions([entry('pending'), entry('failed'), entry('deleted')])).toBe(2);
  });
});
