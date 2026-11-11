/** Identifier of this version of the site (set by the build; the service worker uses the same) */
export const BUILD_ID: string = typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'dev';
