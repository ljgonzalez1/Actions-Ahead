import { TIMEOUTS_MS } from './timeouts.ts';
import { HOUR_S, MINUTE_MS, SECOND_MS } from './units.ts';

/**
 * Where browsers find the API (AP2_URL_SERVICIOS, AP2_API_CADENA). The deployment values live in
 * .env: PUBLIC_API_URL (the addresses, in the order they are tried) and API_BASE_PATH (the path of
 * the API on every address; only in .env, because the API belongs to its database). The
 * administration can add addresses, allowed hosts and CORS origins (AP2_RED_PANEL).
 */
export const API_ROUTE = {
  /** The path the API itself serves; also the public path when API_BASE_PATH is empty */
  internalPath: '/api/',
  /** API_BASE_PATH: «/api/» plus segments of letters, digits, «.», «_», «-» or «~», ending in «/» */
  basePathPattern: /^\/api\/(?:[A-Za-z0-9._~-]+\/)*$/,
  basePathMax: 120,
  /** The word of PUBLIC_API_URL for the address the site itself is opened on */
  self: 'self',
  /** Most addresses PUBLIC_API_URL and the administration may list together */
  addressesMax: 16,
  /** Longest address (scheme://host:port) */
  addressMax: 300,
  /** With an address on another origin the app asks for the session in the answer (not a cookie) */
  transportHeader: 'X-Session-Transport',
  transportBearer: 'bearer',
  /** Query parameter of the addresses of pictures and files (<img>, links) on another origin */
  mediaParam: 'media',
  /** A key of those addresses lasts this long (a new one comes with every /api/auth/me) */
  mediaTtlS: 12 * HOUR_S,
  /** Random bytes of the challenge with which the app checks that an address is the same API */
  nonceBytes: 18,
  /** Length of the identifier of an installation of the API */
  instanceLength: 22,
  /** The app waits this long for each address before trying the next one (3 s × 1.3 = 3.9 s) */
  probeTimeoutMs: TIMEOUTS_MS.clientApiProbe,
  /** The site server asks the API for its addresses and identity this often */
  siteRefreshMs: MINUTE_MS,
  /** …and remembers whether a host is allowed this long (at most hostCheckMax hosts) */
  hostCheckMs: MINUTE_MS,
  hostCheckMax: 512,
} as const;

/** The network settings of the administration (AP2_RED_PANEL) */
export const NETWORK_SETTINGS = {
  /** Every API instance reads them again this often (the one that saves them, at once) */
  refreshMs: 15 * SECOND_MS,
  /** Entries of one list, and the longest entry */
  entriesMax: 256,
  entryMax: 300,
} as const;

/** An address of PUBLIC_API_URL: «self» or scheme://host[:port] (no path: API_BASE_PATH applies everywhere) */
export const API_ADDRESS_PATTERN = /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$|^https?:\/\/\[[0-9A-Fa-f:.]+\](?::\d{1,5})?$/;

/**
 * The addresses of a list (PUBLIC_API_URL or the administration): separated by commas or spaces,
 * lowercase, without a trailing «/», without repetitions; what is not an address is returned apart.
 */
export function parseApiAddresses(raw: string | null | undefined): { addresses: string[]; invalid: string[] } {
  const addresses: string[] = [];
  const invalid: string[] = [];
  for (const part of String(raw ?? '').split(/[\s,]+/)) {
    const v = part.trim().replace(/\/+$/, '');
    if (!v) continue;
    const lower = v.toLowerCase();
    if (lower === API_ROUTE.self) {
      if (!addresses.includes(API_ROUTE.self)) addresses.push(API_ROUTE.self);
      continue;
    }
    if (v.length > API_ROUTE.addressMax || !API_ADDRESS_PATTERN.test(lower)) {
      invalid.push(v.slice(0, API_ROUTE.addressMax));
      continue;
    }
    if (!addresses.includes(lower)) addresses.push(lower);
  }
  return { addresses, invalid };
}

/** API_BASE_PATH normalized («/api/beta/v1» → «/api/beta/v1/»); null when it is not a valid path */
export function normalizeApiBasePath(raw: string | null | undefined): string | null {
  const v = String(raw ?? '').trim();
  if (v === '') return API_ROUTE.internalPath;
  const withSlash = v.endsWith('/') ? v : `${v}/`;
  if (withSlash.length > API_ROUTE.basePathMax || !API_ROUTE.basePathPattern.test(withSlash) || /\/\.{1,2}\//.test(withSlash)) return null;
  return withSlash;
}
