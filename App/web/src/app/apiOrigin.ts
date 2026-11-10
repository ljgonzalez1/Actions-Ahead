/** The frontend and API may share an origin or use a separately authorized API origin.
 * The origin is injected by the local web server, never by a third-party CDN. */
declare global {
  interface Window {
    __ACTION_PLAN_API_ORIGIN__?: string;
  }
}

export function apiUrl(path: string): string {
  if (!path.startsWith('/api/')) return path;
  if (typeof window === 'undefined') return path;
  const origin = window.__ACTION_PLAN_API_ORIGIN__;
  return origin ? `${origin}${path}` : path;
}
