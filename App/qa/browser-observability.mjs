/** Browser observations: actual view readiness, JS execution, screenshots, sanitized console. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const names = ['login', 'desktop', 'mobile', 'offline', 'shared'];
const protectedNames = /(?:(?:token|secret|password|credential|authorization|session|api[_-]?key)\s*[:=]\s*)([^\s,;&]+)/gi;
export function sanitizeConsole(text, secrets = []) {
  let clean = String(text ?? '');
  for (const secret of secrets) if (secret && secret.length >= 4) clean = clean.split(secret).join('[REDACTED]');
  return clean
    .replace(/https?:\/\/[^\s'"<>]+/gi, (url) => {
      try {
        const x = new URL(url);
        // A public share token is a bearer credential even when it lives in the path.
        const pathname = x.pathname.replace(/\/(shr|share)\/[^/]+/gi, '/$1/[REDACTED]');
        return `${x.origin}${pathname}`;
      } catch { return '[URL]'; }
    })
    .replace(protectedNames, (_, prefix) => _.replace(prefix, '[REDACTED]'))
    .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
    .slice(0, 1200);
}
/** A successful browser run must never silently omit console evidence. */
export async function readBrowserConsole(request) {
  for (const path of ['/se/log', '/log']) {
    try {
      const logs = await request(path, 'POST', { type: 'browser' });
      if (Array.isArray(logs)) return logs;
    } catch { /* Try the legacy Selenium logging endpoint. */ }
  }
  // Do not include WebDriver error details: they may contain sensitive URLs.
  throw Error('Chromium console logging is unavailable through both WebDriver endpoints');
}
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
export function pngDimensions(data) {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data, 'base64');
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])))
    throw Error('PNG signature missing');
  let at = 8, ihdr = false, idat = false, iend = false, width = 0, height = 0;
  while (at + 12 <= bytes.length) {
    const len = bytes.readUInt32BE(at);
    if (len > bytes.length - at - 12) throw Error('PNG chunk exceeds file bounds');
    const name = bytes.toString('ascii', at + 4, at + 8);
    const chunk = bytes.subarray(at + 4, at + 8 + len);
    if (bytes.readUInt32BE(at + 8 + len) !== crc32(chunk)) throw Error(`PNG ${name} CRC mismatch`);
    if (name === 'IHDR') {
      if (ihdr || at !== 8 || len !== 13) throw Error('Invalid PNG IHDR');
      width = bytes.readUInt32BE(at + 8); height = bytes.readUInt32BE(at + 12);
      if (!width || !height || width > 10000 || height > 10000) throw Error('PNG dimensions out of bounds');
      ihdr = true;
    } else if (name === 'IDAT') idat = true;
    else if (name === 'IEND') { if (len !== 0) throw Error('Invalid PNG IEND'); iend = true; at += 12; break; }
    at += 12 + len;
  }
  if (!ihdr || !idat || !iend || at !== bytes.length) throw Error('Incomplete PNG image');
  return { width, height, sizeBytes: bytes.length };
}
export class BrowserReport {
  constructor({ origin, secrets = [], root = 'reports/browser' }) {
    this.origin = origin; this.secrets = secrets; this.root = root;
    this.views = []; this.shots = []; this.functions = new Map();
    this.consoleCounts = { severe: 0, warning: 0, info: 0, other: 0, total: 0 };
    this.recentConsole = []; this.unhandled = 0;
  }
  addCoverage(entries) {
    for (const file of entries ?? []) {
      // Only the built site, not Chromium internals or third-party runtime.
      if (!file.url?.startsWith(`${this.origin}/assets/`) || !/\.js(?:$|\?)/.test(file.url)) continue;
      for (const fn of file.functions ?? []) {
        const location = fn.ranges?.[0];
        if (!location) continue;
        const id = `${file.url}#${location.startOffset}-${location.endOffset}`;
        this.functions.set(id, Boolean(this.functions.get(id)) || fn.ranges.some(r => r.count > 0));
      }
    }
  }
  addConsole(logs) {
    for (const log of logs ?? []) {
      this.consoleCounts.total++;
      const level = String(log.level ?? '').toUpperCase();
      const label = level === 'SEVERE' ? 'severe' : level === 'WARNING' ? 'warning' : level === 'INFO' ? 'info' : 'other';
      this.consoleCounts[label]++;
      const message = sanitizeConsole(log.message, this.secrets);
      if (label === 'severe' && /\b(?:Uncaught|unhandledrejection|Unhandled Promise Rejection)\b/i.test(message)) this.unhandled++;
      this.recentConsole.push({ level: label, message });
      if (this.recentConsole.length > 50) this.recentConsole.shift();
    }
  }
  screenshot(name, base64) {
    if (!names.includes(name)) throw Error(`Unknown screenshot name: ${name}`);
    const bytes = Buffer.from(base64, 'base64');
    const dimensions = pngDimensions(bytes);
    mkdirSync(this.root, { recursive: true });
    writeFileSync(join(this.root, `${name}.png`), bytes);
    this.shots.push({ name, file: `browser/${name}.png`, ...dimensions });
  }
  /** Diagnostic only. Never replace a required, successfully captured view. */
  failureScreenshot(base64) {
    const bytes = Buffer.from(base64, 'base64');
    const dimensions = pngDimensions(bytes);
    mkdirSync(this.root, { recursive: true });
    writeFileSync(join(this.root, 'failure.png'), bytes);
    return { file: 'browser/failure.png', ...dimensions };
  }
  record(name, metrics, readyMs) {
    if (!names.includes(name) || this.views.some(x => x.name === name)) throw Error(`Duplicate or unknown view: ${name}`);
    const valid = n => typeof n === 'number' && Number.isFinite(n) && n >= 0;
    const navigationStartMs = metrics?.navigationStartMs;
    const transfer = metrics?.resourceTransferBytes;
    if (![readyMs, metrics?.loadMs, metrics?.resourceCount, transfer, navigationStartMs].every(valid) ||
        !Number.isInteger(metrics.resourceCount) || navigationStartMs === 0)
      throw Error(`Invalid navigation metrics for ${name}`);
    const previous = this.views.at(-1);
    const sameDocument = Boolean(previous && previous.navigationStartMs === navigationStartMs);
    if (sameDocument && (metrics.resourceCount < previous.resourceCount || transfer < previous.resourceTransferBytes))
      throw Error(`Nonmonotonic resource counters within one document at ${name}`);
    const newResourceCount = metrics.resourceCount - (sameDocument ? previous.resourceCount : 0);
    const newResourceTransferBytes = transfer - (sameDocument ? previous.resourceTransferBytes : 0);
    this.views.push({ name, navigationStartMs, viewReadyMs: readyMs, loadMs: metrics.loadMs,
      resourceCount: metrics.resourceCount, newResourceCount,
      resourceTransferBytes: transfer, newResourceTransferBytes,
      documentUrl: sanitizeConsole(metrics.documentUrl ?? '', this.secrets) });
  }
  finish() {
    const total = this.functions.size, executed = [...this.functions.values()].filter(Boolean).length;
    const coverage = { kind: 'chromium-generated-js-function-execution', total, executed,
      pct: total ? Number((executed / total * 100).toFixed(2)) : 0 };
    if (this.views.length !== names.length || this.shots.length !== names.length || !total || !executed || this.unhandled)
      throw Error(`Incomplete browser evidence: views=${this.views.length}, screenshots=${this.shots.length}, functions=${executed}/${total}, unhandled=${this.unhandled}`);
    if (names.some(name => !this.views.some(v => v.name === name) || !this.shots.some(v => v.name === name)))
      throw Error('Missing required Chromium view or screenshot');
    return { schema: 1, status: 'passed', views: this.views, screenshots: this.shots,
      coverage, console: { counts: this.consoleCounts, recent: this.recentConsole, unhandledExceptions: this.unhandled } };
  }
  partial(error) {
    const total = this.functions.size, executed = [...this.functions.values()].filter(Boolean).length;
    return { schema: 1, status: 'failed', error: sanitizeConsole(error?.message ?? error, this.secrets),
      views: this.views, screenshots: this.shots, coverage: { total, executed },
      console: { counts: this.consoleCounts, recent: this.recentConsole, unhandledExceptions: this.unhandled } };
  }
}
