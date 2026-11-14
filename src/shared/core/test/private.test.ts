import { NOTES } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { describeShareStatus, isSafeStorageKey, mergePrivateSections, readPrivateSections, renderPrivateSections, type PrivateSections } from '../src/file/private.ts';

/** Owner's request «Compartidos, notas, YAML y Word»: private sections of a full export */

const U = (c: string) => c.repeat(64);
const USER = U('u');
const STEP = U('s');
const LINE = U('l');
const NOW = Date.parse('2026-11-09T12:00:00Z');
const SHA = 'a'.repeat(64);

const EXPORT = {
  shares: [
    { token: 'abcd1234efgh5678', label: 'Para mi hermana', tabs: ['SALUD'], created_at: '2026-11-01T10:00:00Z', expires_at: null, revoked_at: null },
    { token: 'revocado00000001', label: 'Antiguo', tabs: 'all', created_at: '2026-10-01T10:00:00Z', expires_at: null, revoked_at: '2026-10-15T08:00:00Z' },
    { token: 'caducado00000001', label: null, tabs: ['TRABAJO', 'CASA'], created_at: '2026-09-01T10:00:00-03:00', expires_at: '2026-10-01T00:00:00Z', revoked_at: null, last_seen_at: '2026-09-20T10:00:00Z' },
  ],
  notes: [
    { uid: U('n'), body: 'Llamar al dentista', created_at: '2026-11-01T10:00:00Z', updated_at: '2026-11-02T10:00:00Z', archived_at: null, position: 1 },
    { uid: U('m'), body: 'Idea archivada', created_at: '2026-10-01T10:00:00Z', updated_at: '2026-10-02T10:00:00Z', archived_at: '2026-10-03T10:00:00Z', position: 2 },
  ],
  objects: [
    { uid: U('o'), owner: STEP, owner_kind: 'step', kind: 'document', name: 'Contrato.pdf', mime: 'application/pdf', size_bytes: 12345, sha256: SHA, key: `users/${USER}/documents/${SHA}-1730000000000.pdf`, created_at: '2026-11-01T10:00:00Z' },
    { uid: U('p'), owner: USER, owner_kind: 'user', kind: 'avatar', name: 'Foto.webp', mime: 'image/webp', size_bytes: 2048, sha256: 'b'.repeat(64), key: `users/${USER}/avatars/${'b'.repeat(64)}-1730000000000.webp`, created_at: null },
  ],
};

const read = (raw: unknown) => readPrivateSections(raw);
const codes = (raw: unknown) => read(raw).problems.map((p) => p.code);

describe('private sections · reading and sanitizing', () => {
  it('reads every section of a full export', () => {
    const r = read(EXPORT);
    expect(r.problems).toEqual([]);
    expect(r.sections.shares.map((s) => s.token)).toEqual(['abcd1234efgh5678', 'revocado00000001', 'caducado00000001']);
    expect(r.sections.shares[2]).toEqual({ token: 'caducado00000001', label: null, tabs: ['TRABAJO', 'CASA'], createdAt: '2026-09-01T13:00:00.000Z', expiresAt: '2026-10-01T00:00:00.000Z', revokedAt: null, lastSeenAt: '2026-09-20T10:00:00.000Z' });
    expect(r.sections.notes[1]).toMatchObject({ uid: U('m'), archivedAt: '2026-10-03T10:00:00.000Z' });
    expect(r.sections.objects[0]).toMatchObject({ ownerKind: 'step', sizeBytes: 12345, sha256: SHA });
  });

  it('a missing section is no private data', () => {
    expect(read(undefined)).toEqual({ sections: { shares: [], notes: [], objects: [] }, problems: [] });
    expect(read(null).problems).toEqual([]);
    expect(codes('texto')).toEqual(['private-invalid']);
    expect(codes({ shares: 'todos' })).toEqual(['private-invalid']);
  });

  it('cleans control and invisible characters from texts', () => {
    const r = read({
      shares: [{ ...EXPORT.shares[0], label: 'Para\u0000 mi‮ hermana​' }],
      notes: [{ ...EXPORT.notes[0], body: 'Línea 1\r\nLínea\u0007 2⁦  ' }],
      objects: [{ ...EXPORT.objects[0], name: '../Con\u0001trato<x>.pdf' }],
    });
    expect(r.problems).toEqual([]);
    expect(r.sections.shares[0]?.label).toBe('Para mi hermana');
    expect(r.sections.notes[0]?.body).toBe('Línea 1\nLínea 2');
    expect(r.sections.objects[0]?.name).toBe('..Contratox.pdf');
  });

  it('refuses malicious or wrong identifiers, keys, hashes and instants (the item is left out)', () => {
    expect(codes({ shares: [{ ...EXPORT.shares[0], token: 'ABCD1234EFGH5678' }] })).toEqual(['private-token-invalid']);
    expect(codes({ shares: [{ ...EXPORT.shares[0], token: 'abc' }] })).toEqual(['private-token-invalid']);
    expect(codes({ shares: [{ ...EXPORT.shares[0], tabs: [] }] })).toEqual(['private-tabs-invalid']);
    expect(codes({ shares: [{ ...EXPORT.shares[0], tabs: ['salud; DROP'] }] })).toEqual(['private-tabs-invalid']);
    expect(codes({ shares: [{ ...EXPORT.shares[0], tabs: undefined }] })).toEqual(['private-tabs-invalid']);
    expect(codes({ shares: [{ ...EXPORT.shares[0], created_at: '2026-11-01 10:00' }] })).toEqual(['private-instant-invalid']);
    expect(codes({ shares: [{ ...EXPORT.shares[0], expires_at: '2026-02-30T00:00:00Z' }] })).toEqual(['private-instant-invalid']);
    expect(codes({ notes: [{ ...EXPORT.notes[0], uid: 'corto' }] })).toEqual(['private-uid-invalid']);
    expect(codes({ notes: [{ ...EXPORT.notes[0], body: ' ​ ' }] })).toEqual(['private-text-empty']);
    expect(codes({ notes: [{ ...EXPORT.notes[0], body: 'x'.repeat(NOTES.bodyMax + 1) }] })).toEqual(['private-text-too-long']);
    expect(codes({ notes: [{ ...EXPORT.notes[0], position: -1 }] })).toEqual(['private-position-invalid']);
    const obj = EXPORT.objects[0];
    for (const key of ['../users/x/a.pdf', `/users/${USER}/a.pdf`, `users/${USER}/../otro/a.pdf`, `users/${USER}//a.pdf`, `users/${USER}/a b.pdf`, 'users/x/a.pdf?x=1']) {
      expect(codes({ objects: [{ ...obj, key }] }), key).toEqual(['private-key-invalid']);
      expect(isSafeStorageKey(key)).toBe(false);
    }
    expect(isSafeStorageKey(obj?.key)).toBe(true);
    expect(codes({ objects: [{ ...obj, sha256: 'z'.repeat(64) }] })).toEqual(['private-sha256-invalid']);
    expect(codes({ objects: [{ ...obj, mime: 'text/html; charset=utf-8' }] })).toEqual(['private-mime-invalid']);
    expect(codes({ objects: [{ ...obj, size_bytes: 1.5 }] })).toEqual(['private-size-invalid']);
    expect(codes({ objects: [{ ...obj, owner_kind: 'admin' }] })).toEqual(['private-kind-invalid']);
    expect(codes({ objects: [{ ...obj, owner: 'x' }] })).toEqual(['private-owner-invalid']);
    // Uppercase hex is accepted as the same hash
    expect(read({ objects: [{ ...obj, sha256: SHA.toUpperCase() }] }).sections.objects[0]?.sha256).toBe(SHA);
  });

  it('prototype keys and unknown keys never reach the result', () => {
    const evil = JSON.parse(`{"shares":[{"token":"abcd1234efgh5678","tabs":"all","created_at":"2026-11-01T10:00:00Z","__proto__":{"admin":true},"constructor":1}],"__proto__":{"x":1}}`) as unknown;
    const r = read(evil);
    expect(r.problems.map((p) => p.code)).toEqual(['private-key-unknown', 'private-key-unknown', 'private-key-unknown']);
    expect(r.sections.shares).toHaveLength(1);
    expect(Object.keys(r.sections.shares[0] ?? {})).toEqual(['token', 'label', 'tabs', 'createdAt', 'expiresAt', 'revokedAt', 'lastSeenAt']);
    expect(({} as Record<string, unknown>)['admin']).toBeUndefined();
  });

  it('duplicated tokens or uids keep the first one', () => {
    const r = read({ shares: [EXPORT.shares[0], EXPORT.shares[0]], notes: [EXPORT.notes[0], { ...EXPORT.notes[0], body: 'otra' }] });
    expect(r.problems.map((p) => p.code)).toEqual(['private-duplicate', 'private-duplicate']);
    expect(r.sections.notes[0]?.body).toBe('Llamar al dentista');
  });
});

describe('private sections · status and rendering', () => {
  it('derives active, expired (inclusive) and revoked', () => {
    expect(describeShareStatus({ expiresAt: null, revokedAt: null }, NOW)).toBe('active');
    expect(describeShareStatus({ expiresAt: new Date(NOW).toISOString(), revokedAt: null }, NOW)).toBe('expired');
    expect(describeShareStatus({ expiresAt: new Date(NOW + 1).toISOString(), revokedAt: null }, NOW)).toBe('active');
    expect(describeShareStatus({ expiresAt: null, revokedAt: '2026-01-01T00:00:00.000Z' }, new Date(NOW))).toBe('revoked');
  });

  it('renders snake_case keys with explicit nulls, and reads back the same', () => {
    const first = read(EXPORT).sections;
    const rendered = renderPrivateSections(first);
    const shares = rendered['shares'] as Array<Record<string, unknown>>;
    expect(Object.keys(shares[0] ?? {})).toEqual(['token', 'label', 'tabs', 'created_at', 'expires_at', 'revoked_at', 'last_seen_at']);
    expect(shares.map((s) => s['token'])).toEqual(['caducado00000001', 'revocado00000001', 'abcd1234efgh5678']);
    expect(shares[0]?.['revoked_at']).toBeNull();
    const again = read(rendered);
    expect(again.problems).toEqual([]);
    expect(renderPrivateSections(again.sections)).toEqual(rendered);
  });
});

describe('private sections · re-import without duplicates or resurrections', () => {
  const opts = { now: NOW, userUid: USER, knownOwnerUids: new Set([STEP, LINE]) };
  const empty: PrivateSections = { shares: [], notes: [], objects: [] };

  it('imports an export with active, revoked and expired links; importing it again changes nothing', () => {
    const incoming = read(EXPORT).sections;
    const first = mergePrivateSections(empty, incoming, opts);
    expect(first.report.added).toHaveLength(7);
    expect(first.report.rejected).toEqual([]);
    expect(first.sections.shares.map((s) => describeShareStatus(s, NOW))).toEqual(['active', 'revoked', 'expired']);
    const second = mergePrivateSections(first.sections, incoming, opts);
    expect(second.report.added).toEqual([]);
    expect(second.report.updated).toEqual([]);
    expect(second.report.unchanged).toHaveLength(7);
    expect(second.sections).toEqual(first.sections);
  });

  it('never reactivates a revoked or expired link, never extends an expiry', () => {
    const current = read(EXPORT).sections;
    const incoming = read({
      shares: [
        { ...EXPORT.shares[1], revoked_at: null, expires_at: null },
        { ...EXPORT.shares[2], expires_at: '2027-01-01T00:00:00Z' },
        { ...EXPORT.shares[0], expires_at: '2027-01-01T00:00:00Z', label: 'Hermana', tabs: 'all' },
      ],
    }).sections;
    const r = mergePrivateSections(current, incoming, opts);
    const byToken = new Map(r.sections.shares.map((s) => [s.token, s]));
    expect(describeShareStatus(byToken.get('revocado00000001')!, NOW)).toBe('revoked');
    expect(byToken.get('caducado00000001')?.expiresAt).toBe('2026-10-01T00:00:00.000Z');
    expect(describeShareStatus(byToken.get('caducado00000001')!, NOW)).toBe('expired');
    // Active link: the label comes from the file, the expiry stays the earlier one (none → the file's), the tabs are never widened
    expect(byToken.get('abcd1234efgh5678')).toMatchObject({ label: 'Hermana', expiresAt: '2027-01-01T00:00:00.000Z', tabs: ['SALUD'] });
    expect(r.report.unchanged.map((x) => x.id).sort()).toEqual(['caducado00000001', 'revocado00000001']);
  });

  it('a file can revoke an active link, and a revocation is kept even when the file has none', () => {
    const current = read({ shares: [EXPORT.shares[0]] }).sections;
    const revoked = mergePrivateSections(current, read({ shares: [{ ...EXPORT.shares[0], revoked_at: '2026-11-05T00:00:00Z' }] }).sections, opts);
    expect(describeShareStatus(revoked.sections.shares[0]!, NOW)).toBe('revoked');
    const back = mergePrivateSections(revoked.sections, current, opts);
    expect(describeShareStatus(back.sections.shares[0]!, NOW)).toBe('revoked');
  });

  it('an incoming link that already expired is history, never active', () => {
    const r = mergePrivateSections(empty, read({ shares: [{ ...EXPORT.shares[0], expires_at: '2026-11-01T00:00:00Z' }] }).sections, opts);
    expect(describeShareStatus(r.sections.shares[0]!, NOW)).toBe('expired');
  });

  it('notes: the newer version wins and keeps its identity; what the file omits stays', () => {
    const current = read(EXPORT).sections;
    const incoming = read({
      notes: [
        { ...EXPORT.notes[0], body: 'Llamar al dentista mañana', updated_at: '2026-11-08T10:00:00Z', archived_at: '2026-11-08T10:00:00Z' },
        { ...EXPORT.notes[1], body: 'Vieja', updated_at: '2026-01-01T00:00:00Z' },
      ],
    }).sections;
    const r = mergePrivateSections(current, incoming, opts);
    expect(r.sections.notes).toHaveLength(2);
    expect(r.sections.notes[0]).toMatchObject({ uid: U('n'), body: 'Llamar al dentista mañana', archivedAt: '2026-11-08T10:00:00.000Z', createdAt: '2026-11-01T10:00:00.000Z' });
    expect(r.sections.notes[1]?.body).toBe('Idea archivada');
    expect(r.report.updated).toEqual([{ kind: 'note', id: U('n') }]);
    expect(r.sections.shares).toHaveLength(3);
  });

  it('objects: only authorised references are imported, and a stored one is never repointed', () => {
    const base = EXPORT.objects[0]!;
    const incoming = read({
      objects: [
        { ...base, uid: U('q'), key: `users/${U('x')}/documents/${SHA}-1.pdf` },
        { ...base, uid: U('r'), owner: U('z') },
        { ...base, uid: U('o'), name: 'Contrato firmado.pdf' },
      ],
    }).sections;
    const current = read({ objects: [base] }).sections;
    const r = mergePrivateSections(current, incoming, opts);
    expect(r.report.rejected).toEqual([
      { kind: 'object', id: U('q'), code: 'private-object-unauthorised' },
      { kind: 'object', id: U('r'), code: 'private-object-owner-unknown' },
    ]);
    expect(r.sections.objects).toHaveLength(1);
    expect(r.sections.objects[0]?.name).toBe('Contrato firmado.pdf');
    const conflict = mergePrivateSections(current, read({ objects: [{ ...base, sha256: 'c'.repeat(64) }] }).sections, opts);
    expect(conflict.report.rejected).toEqual([{ kind: 'object', id: U('o'), code: 'private-object-conflict' }]);
    expect(conflict.sections.objects[0]?.sha256).toBe(SHA);
    // An avatar belongs to the user itself
    expect(mergePrivateSections(empty, read({ objects: [EXPORT.objects[1]] }).sections, opts).report.added).toEqual([{ kind: 'object', id: U('p') }]);
  });
});
