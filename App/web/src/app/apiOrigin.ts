/** The web service sets this once per HTML response. Development and a common origin use paths. */
const publicApiOrigin = typeof document === 'undefined' ? '' :
  document.querySelector<HTMLMetaElement>('meta[name="plan-api-origin"]')?.content ?? '';

export const apiUrl = (path: string): string => `${publicApiOrigin}${path}`;
