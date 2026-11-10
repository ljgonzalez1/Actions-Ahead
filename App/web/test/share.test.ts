import { describe, expect, it } from 'vitest';
import { pngName } from '../src/lib/exportPng.ts';
import { shareTokenOf } from '../src/app/share.ts';

/** APP_COMPARTIR / APP_EXPORTAR helpers of the browser */

describe('shared links in the address', () => {
  it('are the last part of the path: exactly 16 lowercase letters and digits', () => {
    expect(shareTokenOf('/shr/abcdefghij012345')).toBe('abcdefghij012345');
    expect(shareTokenOf('/shr/abcdefghij012345/')).toBe('abcdefghij012345');
    expect(shareTokenOf('/')).toBeNull();
    expect(shareTokenOf('/ABCDEFGHIJ012345')).toBeNull();
    expect(shareTokenOf('/abcdefghij01234')).toBeNull();
    expect(shareTokenOf('/abcdefghij0123456')).toBeNull();
    expect(shareTokenOf('/abcdefghij01234_')).toBeNull();
  });
});

describe('the picture of the diagram', () => {
  it('is named after the plan, without characters files cannot have', () => {
    expect(pngName('Mudanza a Valdivia', new Date(2026, 10, 7))).toBe('Mudanza a Valdivia 2026-11-07.png');
    expect(pngName('a/b:c*?"<>|d', new Date(2026, 0, 2))).toBe('a b c d 2026-01-02.png');
    expect(pngName('   ', new Date(2026, 0, 2))).toBe('plan 2026-01-02.png');
  });
});
