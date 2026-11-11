import { describe, expect, it } from 'vitest';
import { pngName } from '../src/lib/exportPng.ts';
import { isShareRoute, shareLink, shareTokenOf } from '../src/app/share.ts';

/** APP_COMPARTIR / APP_EXPORTAR helpers of the browser */

describe('shared links in the address (AP2_COMPARTIR_RUTA: /shr/{token} on the host of the site)', () => {
  it('v8: the token is the segment after /shr/: exactly 16 lowercase letters and digits', () => {
    expect(shareTokenOf('/shr/abcdefghij012345')).toBe('abcdefghij012345');
    expect(shareTokenOf('/shr/abcdefghij012345/')).toBe('abcdefghij012345');
    expect(shareTokenOf('/shr/ABCDEFGHIJ012345')).toBeNull();
    expect(shareTokenOf('/shr/abcdefghij01234')).toBeNull();
    expect(shareTokenOf('/shr/abcdefghij0123456')).toBeNull();
    expect(shareTokenOf('/shr/abcdefghij01234_')).toBeNull();
    expect(shareTokenOf('/shr/')).toBeNull();
    expect(shareTokenOf('/shr/abcdefghij012345/extra')).toBeNull();
  });

  it('v8: a token outside /shr/ is not a shared view any more (v7 links on a subdomain are gone)', () => {
    expect(shareTokenOf('/abcdefghij012345')).toBeNull();
    expect(isShareRoute('/abcdefghij012345')).toBe(false);
    expect(isShareRoute('/')).toBe(false);
    expect(isShareRoute('/shrx/abcdefghij012345')).toBe(false);
    expect(isShareRoute('/calendar')).toBe(false);
  });

  it('a malformed token under /shr/ is still a shared view (it shows «not available», never the sign-in)', () => {
    expect(isShareRoute('/shr')).toBe(true);
    expect(isShareRoute('/shr/')).toBe(true);
    expect(isShareRoute('/shr/ABC')).toBe(true);
    expect(shareTokenOf('/shr/ABC')).toBeNull();
  });

  it('follows the base path of the site', () => {
    expect(shareTokenOf('/plan/shr/abcdefghij012345', '/plan/')).toBe('abcdefghij012345');
    expect(isShareRoute('/shr/abcdefghij012345', '/plan/')).toBe(false);
    expect(isShareRoute('/plan', '/plan/')).toBe(false);
  });

  it('builds the link from PUBLIC_APP_URL (sent by the server), or from the address the site is opened on', () => {
    expect(shareLink('abcdefghij012345', { baseUrl: 'https://plan.example.com/shr' })).toBe('https://plan.example.com/shr/abcdefghij012345');
    expect(shareLink('abcdefghij012345', { baseUrl: 'https://plan.example.com/shr/' })).toBe('https://plan.example.com/shr/abcdefghij012345');
    expect(shareLink('abcdefghij012345', { baseUrl: null }, 'https://plan.example.com', '/')).toBe('https://plan.example.com/shr/abcdefghij012345');
    expect(shareLink('abcdefghij012345', undefined, 'http://localhost:8080', '/plan/')).toBe('http://localhost:8080/plan/shr/abcdefghij012345');
  });
});

describe('the picture of the diagram', () => {
  it('is named after the plan, without characters files cannot have', () => {
    expect(pngName('Mudanza a Valdivia', new Date(2026, 10, 7))).toBe('Mudanza a Valdivia 2026-11-07.png');
    expect(pngName('a/b:c*?"<>|d', new Date(2026, 0, 2))).toBe('a b c d 2026-01-02.png');
    expect(pngName('   ', new Date(2026, 0, 2))).toBe('plan 2026-01-02.png');
  });
});
