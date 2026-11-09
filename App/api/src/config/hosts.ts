/**
 * ALLOWED_HOSTS: the domains and IP addresses the site answers to, separated by commas
 * («localhost,192.168.1.5,example.com»). «0.0.0.0» (or «*») allows any. A leading «*.» allows the
 * subdomains of a domain («*.example.com»). Ports, schemes and paths written by mistake are
 * ignored («https://example.com:8443/» = «example.com»).
 */

export interface AllowedHosts {
  any: boolean;
  exact: ReadonlySet<string>;
  /** Suffixes («.example.com») of the allowed subdomains */
  suffixes: readonly string[];
  /** As written (for the log) */
  list: readonly string[];
}

const HOST_CHARS = /^[a-z0-9.-]+$|^\[[0-9a-f:.]+\]$|^[0-9a-f:]+$/;

function cleanEntry(raw: string): string {
  let v = raw.trim().toLowerCase();
  v = v.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  v = v.split('/')[0] ?? '';
  // «[::1]:8080» → «::1» · «example.com:8080» → «example.com» · «::1» stays
  if (v.startsWith('[')) v = v.slice(1, v.indexOf(']') > 0 ? v.indexOf(']') : undefined);
  else if ((v.match(/:/g) ?? []).length === 1) v = v.split(':')[0] ?? '';
  return v.replace(/\.$/, '');
}

export function parseAllowedHosts(raw: string | undefined): AllowedHosts {
  const list = (raw ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  if (!list.length || list.some((x) => x === '0.0.0.0' || x === '*')) return { any: true, exact: new Set(), suffixes: [], list: list.length ? list : ['0.0.0.0'] };
  const exact = new Set<string>();
  const suffixes: string[] = [];
  for (const item of list) {
    const wildcard = item.trim().startsWith('*.');
    const host = cleanEntry(wildcard ? item.trim().slice(2) : item);
    if (!host || !HOST_CHARS.test(host)) throw new Error(`«${item}» is not a domain or an IP address`);
    if (wildcard) suffixes.push(`.${host}`);
    else exact.add(host);
  }
  return { any: false, exact, suffixes, list };
}

/** Host header → bare host name («Example.COM:8080» → «example.com», «[::1]:80» → «::1») */
export function hostOf(header: string | undefined): string {
  return cleanEntry(header ?? '');
}

export function isHostAllowed(allowed: AllowedHosts, header: string | undefined): boolean {
  if (allowed.any) return true;
  const host = hostOf(header);
  if (!host) return false;
  return allowed.exact.has(host) || allowed.suffixes.some((s) => host.endsWith(s));
}
