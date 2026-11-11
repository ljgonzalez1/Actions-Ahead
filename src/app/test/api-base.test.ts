import { afterEach, describe, expect, it } from 'vitest';
import { apiUrl, sanitizeApiBase, setApiBase } from '../src/app/http.ts';

/** AP2_URL_SERVICIOS: the app reaches the API on its own origin or on PUBLIC_API_URL (written into the page by the site server) */
describe('the address of the API in the browser', () => {
  afterEach(() => setApiBase(''));

  it('accepts only a plain http(s) origin; anything else means the same origin', () => {
    expect(sanitizeApiBase('https://api.example.com')).toBe('https://api.example.com');
    expect(sanitizeApiBase(' https://api.example.com:8443/ ')).toBe('https://api.example.com:8443');
    expect(sanitizeApiBase('http://localhost:3001')).toBe('http://localhost:3001');
    for (const bad of ['', 'api.example.com', 'https://api.example.com/api', 'javascript:alert(1)', 'https://a.example.com?x=1', 'https://exa mple.com', `https://${'a'.repeat(400)}.com`, null, 42]) expect(sanitizeApiBase(bad)).toBe('');
  });

  it('same origin: paths stay relative', () => {
    expect(apiUrl('/api/plan')).toBe('/api/plan');
  });

  it('another origin: every /api/ path goes there, other paths stay on the site', () => {
    setApiBase('https://api.example.com/');
    expect(apiUrl('/api/plan')).toBe('https://api.example.com/api/plan');
    expect(apiUrl('/api/attachments/x/thumb')).toBe('https://api.example.com/api/attachments/x/thumb');
    expect(apiUrl('/version.json')).toBe('/version.json');
    setApiBase('not an origin');
    expect(apiUrl('/api/plan')).toBe('/api/plan');
  });
});
