import { describe, expect, it } from 'vitest';
import { API_ADDRESS_PATTERN, API_ROUTE, normalizeApiBasePath, parseApiAddresses } from '../src/index.ts';

describe('parseApiAddresses', () => {
  it('splits on commas and spaces, lowercases, drops trailing slashes and repetitions', () => {
    expect(parseApiAddresses(' https://API.example.org/, self  http://10.0.0.2:3001,https://api.example.org self')).toEqual({
      addresses: ['https://api.example.org', 'self', 'http://10.0.0.2:3001'],
      invalid: [],
    });
  });

  it('accepts IPv6 literals with and without a port', () => {
    expect(parseApiAddresses('http://[::1]:8080 https://[2001:db8::7]').addresses).toEqual(['http://[::1]:8080', 'https://[2001:db8::7]']);
  });

  it('keeps what is not an address apart, cut to the longest address', () => {
    const long = `https://${'a'.repeat(API_ROUTE.addressMax)}.org`;
    const r = parseApiAddresses(`ftp://files.example.org https://api.example.org/v1 ${long} https://ok.example.org`);
    expect(r.addresses).toEqual(['https://ok.example.org']);
    expect(r.invalid).toHaveLength(3);
    expect(r.invalid[2]).toHaveLength(API_ROUTE.addressMax);
  });

  it('returns nothing for empty, null and undefined input', () => {
    for (const raw of ['', '  , ', null, undefined]) expect(parseApiAddresses(raw)).toEqual({ addresses: [], invalid: [] });
  });

  it('has a pattern without paths', () => {
    expect(API_ADDRESS_PATTERN.test('https://api.example.org')).toBe(true);
    expect(API_ADDRESS_PATTERN.test('https://api.example.org/api')).toBe(false);
  });
});

describe('normalizeApiBasePath', () => {
  it('uses the internal path when empty and adds the final slash', () => {
    expect(normalizeApiBasePath('')).toBe(API_ROUTE.internalPath);
    expect(normalizeApiBasePath(undefined)).toBe(API_ROUTE.internalPath);
    expect(normalizeApiBasePath(' /api/beta/v1 ')).toBe('/api/beta/v1/');
    expect(normalizeApiBasePath('/api/')).toBe('/api/');
  });

  it('rejects paths outside /api/, dot segments, odd characters and very long paths', () => {
    for (const bad of ['/v1/', '/api/../admin/', '/api/./x/', '/api/a b/', '/api/ñ/', `/api/${'x'.repeat(API_ROUTE.basePathMax)}/`]) {
      expect(normalizeApiBasePath(bad), bad).toBeNull();
    }
  });
});
