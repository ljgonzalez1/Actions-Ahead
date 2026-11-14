import { hostOf } from '../config/hosts.ts';

/**
 * The API's own address (same-origin deployments): the host and the port of «Origin» against those
 * of the request (the gateway passes the Host with its port). The scheme is not compared: a TLS
 * proxy in front that does not say «X-Forwarded-Proto: https» must not turn every change of the
 * site into a refusal. A Host without a port (a proxy that dropped it) compares the name only.
 */
export function sameHostAsOrigin(origin: string, hostHeader: string | undefined): boolean {
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]+)$/.exec(origin);
  if (!m || typeof hostHeader !== 'string' || hostHeader === '') return false;
  const scheme = m[1] ?? '';
  const name = hostOf(m[2]);
  if (!name || name !== hostOf(hostHeader)) return false;
  const port = (raw: string): string | null => {
    const p = /:(\d{1,5})$/.exec(raw.startsWith('[') ? raw.slice(raw.indexOf(']') + 1) : raw);
    return p ? String(Number(p[1])) : null;
  };
  const hostPort = port(hostHeader.trim().toLowerCase());
  if (hostPort === null) return true;
  const originPort = port(m[2] ?? '') ?? (scheme === 'https' ? '443' : scheme === 'http' ? '80' : null);
  return originPort === hostPort;
}
