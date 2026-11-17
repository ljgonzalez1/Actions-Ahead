import { describe, expect, it } from 'vitest';
import { cleanLine, cleanList, cleanPassword, cleanText, cleanUrl } from '../src/lib/sanitize.ts';

/** Characters written by their code (never pasted: they are invisible) */
const ch = (...codes: number[]): string => String.fromCodePoint(...codes);
const ZWSP = ch(0x200b);
const RLO = ch(0x202e);
const LRI = ch(0x2066);
const BOM = ch(0xfeff);
const SHY = ch(0xad);
const NUL = ch(0);
const BELL = ch(7);
const LINE_SEP = ch(0x2028);

describe('cleanLine (one-line texts)', () => {
  it('removes invisible characters without leaving gaps', () => {
    expect(cleanLine(`Pa${ZWSP}y${SHY} the ${BOM}rent`, 100)).toBe('Pay the rent');
  });

  it('removes direction overrides (text that looks different from what it is)', () => {
    expect(cleanLine(`invoice${RLO}fdp.exe`, 100)).toBe('invoicefdp.exe');
    expect(cleanLine(`a${LRI}b`, 100)).toBe('ab');
  });

  it('turns control characters and line breaks into single spaces', () => {
    expect(cleanLine(`one\ntwo${NUL}three\tfour${LINE_SEP}five`, 100)).toBe('one two three four five');
  });

  it('normalizes to NFC and cuts at the maximum', () => {
    const decomposed = 'México';
    expect(cleanLine(decomposed, 100)).toBe('México');
    expect(cleanLine('abcdef', 3)).toBe('abc');
  });
});

describe('cleanText (texts with line breaks)', () => {
  it('keeps line breaks and tabs, removes the rest of the controls', () => {
    expect(cleanText(`line 1\r\nline${BELL} 2\n\tindented`, 100)).toBe('line 1\nline 2\n\tindented');
  });

  it('removes invisible characters and spaces at the end of lines', () => {
    expect(cleanText(`hola${ZWSP} \nmundo${RLO}`, 100)).toBe('hola\nmundo');
  });

  it('turns Unicode line separators into line breaks', () => {
    expect(cleanText(`a${LINE_SEP}b`, 100)).toBe('a\nb');
  });
});

describe('cleanUrl', () => {
  it('accepts web, mail and phone links', () => {
    expect(cleanUrl('https://example.com/a?b=1', 200)).toBe('https://example.com/a?b=1');
    expect(cleanUrl('mailto:ana@example.com', 200)).toBe('mailto:ana@example.com');
    expect(cleanUrl('tel:+56912345678', 200)).toBe('tel:+56912345678');
  });

  it('adds https:// to a bare domain', () => {
    expect(cleanUrl('example.cl/tramites', 200)).toBe('https://example.cl/tramites');
  });

  it('refuses scripts and other schemes', () => {
    expect(cleanUrl('javascript:alert(1)', 200)).toBe('');
    expect(cleanUrl('data:text/html,<b>x</b>', 200)).toBe('');
    expect(cleanUrl('vbscript:msgbox', 200)).toBe('');
  });
});

describe('cleanList', () => {
  it('splits by commas, cleans every item and drops empty ones', () => {
    expect(cleanList(` home, ${ZWSP}, work ,,family`, 20, 10)).toEqual(['home', 'work', 'family']);
  });

  it('keeps at most the given number of items', () => {
    expect(cleanList('a,b,c,d', 5, 2)).toEqual(['a', 'b']);
  });
});

describe('cleanPassword', () => {
  it('keeps spaces and symbols (they are part of the password)', () => {
    expect(cleanPassword(' My password-s3gura! ', 100)).toBe(' My password-s3gura! ');
  });

  it('drops control characters', () => {
    expect(cleanPassword(`clave${NUL}${BELL}`, 100)).toBe('clave');
  });
});
