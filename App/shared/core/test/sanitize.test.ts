import { describe, expect, it } from 'vitest';
import { adminPasswordOk, assistantTextFits, cleanAssistantRequest, passwordProblems, profileProblems, usernameProblems } from '../src/policy.ts';
import { decodeUtf8, displayName, kindOfFile, looksBinary, shortName, storedName } from '../src/sanitize/text.ts';

describe('text documents and file names', () => {
  it('normalizes assistant text and removes controls while preserving its visible content', () => {
    const safe = cleanAssistantRequest('Cafe\u0301\r\n\t10\u00a0€\u202f🐶\u202e\u0000\u001b');
    expect(safe).toBe('Café\n\t10\u00a0€\u202f🐶');
    expect(cleanAssistantRequest(safe)).toBe(safe);
  });

  it('counts supplementary Unicode characters once at the assistant text boundary', () => {
    const exact = '🐶'.repeat(100_000);
    expect(assistantTextFits(exact, 100_000)).toBe(true);
    expect(assistantTextFits(exact + 'a', 100_000)).toBe(false);
    expect(assistantTextFits('abc', 3)).toBe(true);
  });
  it('rejects invalid UTF-8 and binary files', () => {
    expect(decodeUtf8(new Uint8Array([0xff, 0xfe, 0x41]))).toBeNull();
    expect(decodeUtf8(new TextEncoder().encode('# Título'))).toBe('# Título');
    expect(looksBinary(new Uint8Array([0x41, 0x00, 0x42]))).toBe(true);
  });
  it('display names keep the uploaded name, cleaned, with the stored extension', () => {
    expect(displayName('../../etc/pass<wd>.exe', 'pdf')).toBe('passwd.pdf');
    expect(displayName('', 'md')).toBe('file.md');
    expect(displayName('Señal de tránsito.JPG', 'webp')).toBe('Señal de tránsito.webp');
  });
  it('stored names only use A-Z a-z 0-9 . , space _ -', () => {
    expect(storedName('Señal de tránsito.webp')).toBe('Senal de transito.webp');
    expect(storedName('Straße – plan (v2).pdf')).toBe('Strasse _ plan _v2.pdf');
    expect(storedName('日本語.txt')).toBe('file.txt');
    expect(storedName('   ...hidden.md')).toBe('hidden.md');
    for (const n of ['a/b.pdf', 'x<y>z.md', 'emoji 😀 name.txt']) expect(storedName(n)).toMatch(/^[A-Za-z0-9., _-]+$/);
  });
  it('shortens long names in the middle and keeps the extension', () => {
    const long = `${'nombre muy largo '.repeat(5)}.pdf`;
    const s = shortName(long, 20);
    expect([...s].length).toBeLessThanOrEqual(20);
    expect(s.endsWith('….pdf')).toBe(true);
    expect(shortName('corto.pdf', 20)).toBe('corto.pdf');
  });
  it('knows the kind of a file from its extension or type', () => {
    expect(kindOfFile('Notes.markdown', '')).toBe('markdown');
    expect(kindOfFile('scan.PDF', 'application/octet-stream')).toBe('pdf');
    expect(kindOfFile('photo.heic', '')).toBe('image');
    expect(kindOfFile('x.docx', '')).toBeNull();
  });
});

describe('account fields', () => {
  const ok = { firstNames: 'María José', lastNames: "O'Higgins-Riquelme", birthDate: '1990-02-28', phone: '+56 9 1234 5678', email: 'ana@example.com' };
  it('accepts a complete profile', () => {
    expect(profileProblems(ok, new Date(2026, 10, 6))).toEqual({});
  });
  it('explains every invalid field', () => {
    const bad = profileProblems({ firstNames: '', lastNames: 'R2D2', birthDate: '2030-01-01', phone: '12', email: 'no-at-sign' }, new Date(2026, 10, 6));
    expect(bad).toEqual({ firstNames: 'required', lastNames: 'chars', birthDate: 'range', phone: 'length', email: 'format' });
    expect(profileProblems({ ...ok, birthDate: '1990-02-30' }).birthDate).toBe('format');
  });
});

describe('account rules', () => {
  it('passwords chosen by users', () => {
    expect(passwordProblems('Abcde1f2!x')).toEqual([]);
    expect(passwordProblems('abc')).toEqual(expect.arrayContaining(['minLength', 'uppercase', 'symbol', 'digits']));
    expect(passwordProblems('Abcdef12!x')).toContain('digits'); // the two digits are next to each other
    expect(passwordProblems('!Abcd1e2fg')).toContain('edges');
    expect(passwordProblems('Abc1d2ef/g')).toContain('forbidden');
    expect(passwordProblems('Abc1d2e(f!g')).toContain('forbidden');
  });
  it('passwords set by the administrator only need to be sane', () => {
    expect(adminPasswordOk('x')).toBe(true);
    expect(adminPasswordOk('')).toBe(false);
  });
  it('usernames', () => {
    expect(usernameProblems('ana.maria_2-x')).toEqual([]);
    expect(usernameProblems('ana maría')).toContain('chars');
    expect(usernameProblems('..')).toContain('dots');
    expect(usernameProblems('a')).toContain('length');
  });
});
