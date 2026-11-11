import { IP_COUNTRY } from '@plan/config';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { Log } from '../bootstrap.ts';

/**
 * Country of a visitor, to suggest a language before they choose one: first the headers that
 * proxies and CDNs add (Cloudflare, CloudFront…), then the bundled IPv4 table (CC0 data from
 * ip-location-db, «first,last,country» with numeric addresses). Nothing is stored.
 */

const IPV4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i;
const COUNTRY = /^[A-Z]{2}$/;
/** Values some CDNs send when they do not know the country */
const UNKNOWN = new Set(['XX', 'T1', 'ZZ']);
const OCTET_MAX = 255;
const SHIFT = [16_777_216, 65_536, 256, 1];

export function ipv4ToNumber(ip: string): number | null {
  const m = IPV4.exec(ip.trim());
  if (!m) return null;
  let n = 0;
  for (let i = 0; i < 4; i++) {
    const o = Number(m[i + 1]);
    if (o > OCTET_MAX) return null;
    n += o * (SHIFT[i] as number);
  }
  return n;
}

export class LocaleService {
  private starts = new Uint32Array(0);
  private ends = new Uint32Array(0);
  private codes = new Uint16Array(0);
  private names: string[] = [];

  constructor(
    private readonly file: string | null,
    private readonly log: Log,
  ) {}

  /** Loads the IPv4 table (when present) */
  init(): void {
    if (!this.file || !existsSync(this.file)) {
      this.log.info('IPv4 country table not found: only proxy headers suggest a language');
      return;
    }
    try {
      const text = gunzipSync(readFileSync(this.file)).toString('utf8');
      const rows = text.split('\n');
      const starts = new Uint32Array(rows.length);
      const ends = new Uint32Array(rows.length);
      const codes = new Uint16Array(rows.length);
      const index = new Map<string, number>();
      let n = 0;
      for (const row of rows) {
        const [a, b, c] = row.split(',');
        if (!a || !b || !c) continue;
        const cc = c.trim().toUpperCase();
        let k = index.get(cc);
        if (k === undefined) {
          k = this.names.length;
          this.names.push(cc);
          index.set(cc, k);
        }
        starts[n] = Number(a);
        ends[n] = Number(b);
        codes[n] = k;
        n++;
      }
      this.starts = starts.slice(0, n);
      this.ends = ends.slice(0, n);
      this.codes = codes.slice(0, n);
      this.log.info(`IPv4 country table loaded (${n} ranges)`);
    } catch (e) {
      this.log.warn(`The IPv4 country table could not be read: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private lookup(ip: string): string | null {
    const n = ipv4ToNumber(ip);
    if (n === null || !this.starts.length) return null;
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((this.starts[mid] as number) > n) hi = mid - 1;
      else if ((this.ends[mid] as number) < n) lo = mid + 1;
      else return this.names[this.codes[mid] as number] ?? null;
    }
    return null;
  }

  country(headers: Record<string, string | string[] | undefined>, ip: string): string | null {
    for (const h of IP_COUNTRY.headers) {
      const raw = headers[h];
      const v = (Array.isArray(raw) ? raw[0] : raw)?.trim().toUpperCase();
      if (v && COUNTRY.test(v) && !UNKNOWN.has(v)) return v;
    }
    return this.lookup(ip);
  }
}
