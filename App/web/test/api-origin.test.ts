import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiUrl } from '../src/app/apiOrigin.ts';

afterEach(() => vi.unstubAllGlobals());

describe('runtime API base origin', () => {
  it('uses same-origin API paths when no separate public API is configured', () => {
    vi.stubGlobal('window', {});
    expect(apiUrl('/api/config')).toBe('/api/config');
    expect(apiUrl('/version.json')).toBe('/version.json');
  });
  it('routes API calls, including query strings, to the configured HTTPS origin', () => {
    vi.stubGlobal('window', { __ACTION_PLAN_API_ORIGIN__: 'https://api.example.net' });
    expect(apiUrl('/api/plan?device=abc')).toBe('https://api.example.net/api/plan?device=abc');
    expect(apiUrl('/api/auth/login')).toBe('https://api.example.net/api/auth/login');
    expect(apiUrl('/shr/token')).toBe('/shr/token');
  });
  it('works without window during server-side rendering and tests', () => {
    vi.stubGlobal('window', undefined);
    expect(apiUrl('/api/health')).toBe('/api/health');
  });
});
