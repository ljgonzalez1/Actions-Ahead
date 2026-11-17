import {
  OFFLINE_SYNC,
  ACK,
  CONNECTION,
  DOCX_GENERATION,
  DOCX_GENERATION_TIMEOUT_MS,
  DOCX_TIMEOUT_FACTOR,
  ERRORS,
  GATEWAY_TIMEOUTS,
  HEALTHCHECK_TIMEOUT,
  LAYER_MARGIN_MS,
  MAIL,
  MAIL_OUTBOX,
  MAIL_WAIT,
  NOTIFICATIONS,
  OFFLINE,
  OPS,
  SERVER,
  SPLASH,
  STORAGE,
  TIMEOUT_FACTOR,
  UI_TIMING,
  REFERENCE_TIMEOUTS_MS,
  TIMEOUTS_MS,
  dockerDuration,
  nginxTime,
  scaleTimeoutMs,
} from '@plan/config';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, nginxTimeMs } from '../src/config/env.ts';
import { S3Store } from '../src/services/storage/s3.ts';

/**
 * REQ_TIMEOUT_INCREASE and the owner's items «Increase 30 % the default timeouts» and
 * «Extend the time limit for generating the Word document»: the arithmetic, the order of the layers, the gateway's
 * defaults (nginx, compose, Swarm) and slow answers that end within the new budget or exceed it.
 */

const SRC = fileURLToPath(new URL('../../', import.meta.url));
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path: string): string | null => (existsSync(path) ? readFileSync(path, 'utf8') : null);
const BASE = { ADMIN_USERNAME: 'root', ADMIN_PASSWORD: 'any password works here', DATA_DIR: '/tmp/plan-test-data', IP_COUNTRY_FILE: '' };

describe('REQ_TIMEOUT_INCREASE · arithmetic', () => {
  it('multiplies every reference request and transfer timeout by 1.30', () => {
    expect(TIMEOUT_FACTOR).toBe(1.3);
    for (const [name, reference] of Object.entries(REFERENCE_TIMEOUTS_MS)) expect(TIMEOUTS_MS[name as keyof typeof REFERENCE_TIMEOUTS_MS], name).toBe(Math.round(reference * 1.3));
    // The examples of the spec: gateway 10 s → 13 s, ordinary client request 20 s → 26 s, S3 30 s → 39 s
    expect(TIMEOUTS_MS.gatewayProxy).toBe(13_000);
    expect(TIMEOUTS_MS.clientRequest).toBe(26_000);
    expect(TIMEOUTS_MS.s3Request).toBe(39_000);
  });

  it('rounds to whole milliseconds and refuses nonsense', () => {
    expect(scaleTimeoutMs(1500)).toBe(1950);
    expect(scaleTimeoutMs(1)).toBe(1);
    expect(scaleTimeoutMs(0)).toBe(0);
    expect(scaleTimeoutMs(26_000, 2.5)).toBe(65_000);
    expect(() => scaleTimeoutMs(-1)).toThrow(RangeError);
    expect(() => scaleTimeoutMs(Number.NaN)).toThrow(RangeError);
    expect(() => scaleTimeoutMs(1000, 0)).toThrow(RangeError);
  });

  it('the defaults read by the code are the scaled ones', () => {
    expect(UI_TIMING.requestTimeoutMs).toBe(26_000);
    expect(UI_TIMING.localeHintTimeoutMs).toBe(1950);
    expect(UI_TIMING.serviceWorkerInstallTimeoutMs).toBe(13_000);
    expect(ERRORS.bootWatchdogMs).toBe(26_000);
    expect(SPLASH.maxWaitMs).toBe(26_000);
    expect(OFFLINE.navigationTimeoutMs).toBe(5200);
    expect(CONNECTION.pingTimeoutMs).toBe(5200);
    expect(ACK.minorMs).toBe(2600);
    expect(ACK.majorMs).toBe(39_000);
    expect(OPS).toMatchObject({ earlyReplyMs: 10_400, flexMs: 13_000, pollWindowMs: 13_000, askTimeoutMs: 10_400, abandonLockMs: 6500 });
    expect(STORAGE.healthTimeoutMs).toBe(3900);
    expect(STORAGE.requestTimeoutS).toBe(39);
    expect(MAIL).toMatchObject({ connectionTimeoutMs: 13_000, greetingTimeoutMs: 13_000, socketTimeoutMs: 39_000 });
    expect(NOTIFICATIONS.pushTimeoutMs).toBe(13_000);
    expect(SERVER.shutdownGraceMs).toBe(13_000);
    expect(HEALTHCHECK_TIMEOUT).toBe('6.5s');
    // The start of the offline area (REQ_OFFLINE_OPEN) uses the same values
    expect(OFFLINE_SYNC).toMatchObject({ bootPingTimeoutMs: 5200, bootSessionTimeoutMs: 10_400, bootWatchdogMs: 26_000 });
  });

  it('intervals, margins and retries keep their reference value (they are not timeouts of a request)', () => {
    expect(OPS.pollMs).toBe(1000);
    expect(CONNECTION.pingMs).toBe(5000);
    expect(CONNECTION.lostAfterMs).toBe(30_000);
    expect(ACK.serverMarginMs).toBe(400);
    expect(MAIL.retryDelayMs).toBe(5000);
  });

  it('keeps the values set explicitly in .env (the owner sets ACK_MINOR_MS=4000, ACK_MAJOR_MS=45000, OPS_POLL_MS=1500)', () => {
    const c = loadConfig({ ...BASE, ACK_MINOR_MS: '4000', ACK_MAJOR_MS: '45000', OPS_POLL_MS: '1500', S3_ENDPOINT: 'http://s3:7070', S3_BUCKET: 'action-plan', S3_ACCESS_KEY: 'k', S3_SECRET_KEY: 's', S3_TIMEOUT_S: '30' } as NodeJS.ProcessEnv);
    expect(c.ack).toEqual({ minorMs: 4000, majorMs: 45_000 });
    expect(c.ops.pollMs).toBe(1500);
    expect(c.s3?.timeoutMs).toBe(30_000);
    const d = loadConfig({ ...BASE } as NodeJS.ProcessEnv);
    expect(d.ack).toEqual({ minorMs: 2600, majorMs: 39_000 });
    expect(d.ops).toEqual({ earlyReplyMs: 10_400, flexMs: 13_000, pollMs: 1000, pollWindowMs: 13_000 });
  });
});

describe('combinations of .env checked at start', () => {
  it('warns when OPS_EARLY_REPLY_MS is not below GATEWAY_PROXY_TIMEOUT (a 504 instead of «in progress»)', () => {
    expect(loadConfig({ ...BASE, GATEWAY_PROXY_TIMEOUT: '13s' } as NodeJS.ProcessEnv).warnings).toEqual([]);
    expect(loadConfig({ ...BASE, GATEWAY_PROXY_TIMEOUT: '10s' } as NodeJS.ProcessEnv).warnings.join(' ')).toMatch(/OPS_EARLY_REPLY_MS \(10400 ms\) is not below GATEWAY_PROXY_TIMEOUT \(10000 ms\)/);
    expect(loadConfig({ ...BASE, GATEWAY_PROXY_TIMEOUT: '10s', OPS_EARLY_REPLY_MS: '8000' } as NodeJS.ProcessEnv).warnings).toEqual([]);
    expect(nginxTimeMs('19500ms')).toBe(19_500);
    expect(nginxTimeMs('2m')).toBe(120_000);
    expect(nginxTimeMs('1h')).toBe(3_600_000);
    expect(nginxTimeMs('30')).toBe(30_000);
    expect(nginxTimeMs('soon')).toBeNull();
    expect(nginxTimeMs(undefined)).toBeNull();
  });
});

describe('owner item «Extend the time limit for generating the Word document»', () => {
  it('the DOCX generation gets 2.50 × the adjusted timeout = 3.25 × the reference one (65 s)', () => {
    expect(DOCX_TIMEOUT_FACTOR).toBe(2.5);
    expect(DOCX_GENERATION_TIMEOUT_MS).toBe(65_000);
    expect(DOCX_GENERATION_TIMEOUT_MS).toBe(Math.round(TIMEOUTS_MS.clientRequest * 2.5));
    expect(DOCX_GENERATION_TIMEOUT_MS).toBe(Math.round(REFERENCE_TIMEOUTS_MS.clientRequest * 3.25));
  });

  it('API generation < gateway DOCX route < client download, each a layer margin apart', () => {
    expect(DOCX_GENERATION.timeoutMs).toBe(65_000);
    expect(DOCX_GENERATION.gatewayTimeoutMs).toBe(65_000 + LAYER_MARGIN_MS);
    expect(DOCX_GENERATION.clientTimeoutMs).toBe(65_000 + 2 * LAYER_MARGIN_MS);
    expect(GATEWAY_TIMEOUTS.docx).toBe('67s');
  });
});

describe('finding «the gateway cuts the e-mails of the administration»: the mail routes get their own budget', () => {
  it('the API waits 25 s for the mail server, the gateway 27 s on the mail routes, the browser 29 s', () => {
    expect(MAIL_WAIT).toEqual({ apiMs: 25_000, gatewayTimeoutMs: 27_000, clientTimeoutMs: 29_000 });
    expect(MAIL_OUTBOX.waitForResultMs).toBe(MAIL_WAIT.apiMs);
    expect(GATEWAY_TIMEOUTS.mail).toBe('27s');
    // The ordinary 13 s of the gateway would cut the answer of a test e-mail
    expect(MAIL_WAIT.apiMs).toBeGreaterThan(TIMEOUTS_MS.gatewayProxy);
    expect(MAIL_WAIT.apiMs).toBeLessThan(MAIL_WAIT.gatewayTimeoutMs);
    expect(MAIL_WAIT.gatewayTimeoutMs).toBeLessThan(MAIL_WAIT.clientTimeoutMs);
  });
});

describe('the layers are ordered: the inner one answers before the outer one closes', () => {
  it('ordinary requests and changes', () => {
    // The API answers «in progress» before the gateway's idle read cuts the request
    expect(OPS.earlyReplyMs).toBeLessThan(TIMEOUTS_MS.gatewayProxy);
    // The gateway's 504 comes before the client's own watchdog of a read
    expect(TIMEOUTS_MS.gatewayProxy).toBeLessThan(UI_TIMING.requestTimeoutMs);
    // Asking for a change: the lock wait of the database ends before the client stops asking
    expect(OPS.abandonLockMs).toBeLessThan(OPS.askTimeoutMs);
    expect(OPS.askTimeoutMs).toBeLessThan(TIMEOUTS_MS.gatewayProxy);
    // The browser keeps asking at least as long as the API keeps a change open
    expect(OPS.pollWindowMs).toBeGreaterThanOrEqual(OPS.flexMs);
    // A ping gives up before the next one is due… plus its own timeout
    expect(CONNECTION.pingTimeoutMs).toBeLessThan(CONNECTION.lostAfterMs);
    // An S3 request ends before a large change is given up (ACK major + flex)
    expect(STORAGE.requestTimeoutS * 1000).toBeLessThanOrEqual(ACK.majorMs + OPS.flexMs);
    // Requests in flight of a stopping API fit in the gateway's idle read
    expect(SERVER.shutdownGraceMs).toBeLessThanOrEqual(TIMEOUTS_MS.gatewayProxy);
  });

  it('the start: the request gives up no later than the watchdogs of the screen', () => {
    expect(UI_TIMING.requestTimeoutMs).toBeLessThanOrEqual(ERRORS.bootWatchdogMs);
    expect(UI_TIMING.requestTimeoutMs).toBeLessThanOrEqual(SPLASH.maxWaitMs);
  });
});

describe('the gateway says the same as shared/config (nginx, compose.yml, stack.yml)', () => {
  it('nginx and Docker duration syntax', () => {
    expect(nginxTime(13_000)).toBe('13s');
    expect(nginxTime(19_500)).toBe('19500ms');
    expect(() => nginxTime(1.5)).toThrow(RangeError);
    expect(dockerDuration(6500)).toBe('6.5s');
    expect(dockerDuration(13_000)).toBe('13s');
  });

  // The image of the API copies them into its test stage; elsewhere they may be missing
  const HAS_DEPLOY_FILES = existsSync(`${SRC}gateway/Dockerfile`) && existsSync(`${SRC}gateway/default.conf.template`);

  it.skipIf(!HAS_DEPLOY_FILES)('the Dockerfile of the gateway', () => {
    const docker = read(`${SRC}gateway/Dockerfile`) ?? '';
    expect(docker).toContain(`GATEWAY_PROXY_TIMEOUT=${GATEWAY_TIMEOUTS.proxy}`);
    expect(docker).toContain(`GATEWAY_DOCX_TIMEOUT=${GATEWAY_TIMEOUTS.docx}`);
    expect(docker).toContain(`GATEWAY_MAIL_TIMEOUT=${GATEWAY_TIMEOUTS.mail}`);
    expect(docker).toContain(`GATEWAY_CONNECT_TIMEOUT=${GATEWAY_TIMEOUTS.connect}`);
    expect(docker).toContain(`GATEWAY_CLIENT_BODY_TIMEOUT=${GATEWAY_TIMEOUTS.clientBody}`);
    expect(docker).toContain(`GATEWAY_CLIENT_HEADER_TIMEOUT=${GATEWAY_TIMEOUTS.clientHeader}`);
    expect(docker).toContain(`GATEWAY_SEND_TIMEOUT=${GATEWAY_TIMEOUTS.send}`);
    // Every HEALTHCHECK of the images
    for (const f of ['gateway/Dockerfile', 'backend/Dockerfile', 'app/Dockerfile', 's3/Dockerfile']) {
      const text = read(`${SRC}${f}`) ?? '';
      for (const m of text.matchAll(/HEALTHCHECK[^\n]*--timeout=(\S+)/g)) expect(m[1], f).toBe(HEALTHCHECK_TIMEOUT);
    }
  });

  it.skipIf(!HAS_DEPLOY_FILES)('the template of the gateway uses the variables (no fixed timeout left)', () => {
    const conf = read(`${SRC}gateway/default.conf.template`) ?? '';
    for (const v of ['GATEWAY_PROXY_TIMEOUT', 'GATEWAY_DOCX_TIMEOUT', 'GATEWAY_MAIL_TIMEOUT', 'GATEWAY_CONNECT_TIMEOUT', 'GATEWAY_CLIENT_BODY_TIMEOUT', 'GATEWAY_CLIENT_HEADER_TIMEOUT', 'GATEWAY_SEND_TIMEOUT']) expect(conf).toContain(`\${${v}}`);
    // keepalive_timeout (an idle client connection, not a request) is the only fixed one
    expect(conf).not.toMatch(/(?<!keepalive)_timeout\s+\d/);
    expect(conf).toContain('keepalive_timeout 65s;');
  });

  // compose.yml and stack.yml live at the root of the repository, outside the Docker build context (src/)
  it.skipIf(!existsSync(`${ROOT}compose.yml`))('compose.yml and stack.yml: the same defaults and health check timeouts', () => {
    for (const f of ['compose.yml', 'stack.yml']) {
      const text = read(`${ROOT}${f}`);
      if (text === null) continue;
      expect(text, f).toContain(`\${GATEWAY_PROXY_TIMEOUT:-${GATEWAY_TIMEOUTS.proxy}}`);
      expect(text, f).toContain(`\${GATEWAY_DOCX_TIMEOUT:-${GATEWAY_TIMEOUTS.docx}}`);
      expect(text, f).toContain(`\${GATEWAY_MAIL_TIMEOUT:-${GATEWAY_TIMEOUTS.mail}}`);
      for (const m of text.matchAll(/^\s+timeout:\s*(\S+)/gm)) expect(m[1], f).toBe(HEALTHCHECK_TIMEOUT);
    }
  });
});

describe('slow answers with the effective configuration (S3 client, REQ_TIMEOUT_INCREASE)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** A storage that answers after `delayMs` (fake clock), or never when the request is aborted first */
  function slowStorage(delayMs: number): { calls: () => number } {
    let calls = 0;
    vi.stubGlobal('fetch', (_url: string, init: RequestInit = {}) => {
      calls++;
      return new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => resolve(new Response(Buffer.from('contenido'), { status: 200 })), delayMs);
        init.signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
    });
    return { calls: () => calls };
  }

  const store = () =>
    new S3Store({
      endpoint: 'http://s3:7070',
      region: 'us-east-1',
      bucket: 'action-plan',
      accessKey: 'k',
      secretKey: 's',
      forcePathStyle: true,
      prefix: '',
      timeoutMs: loadConfig({ ...BASE, S3_ENDPOINT: 'http://s3:7070', S3_BUCKET: 'action-plan', S3_ACCESS_KEY: 'k', S3_SECRET_KEY: 's' } as NodeJS.ProcessEnv).s3?.timeoutMs ?? 0,
    });

  it('an answer after 31 s (beyond 30 s) now arrives: the new budget is 39 s', async () => {
    vi.useFakeTimers();
    const s = slowStorage(31_000);
    const got = store().get('users/a/file');
    await vi.advanceTimersByTimeAsync(31_000);
    expect((await got)?.toString()).toBe('contenido');
    expect(s.calls()).toBe(1);
  });

  it('an answer after 40 s exceeds it: the request is aborted at 39 s (and retried, then reported as a timeout of the storage, REQ_S3_RECOVER)', async () => {
    vi.useFakeTimers();
    const s = slowStorage(40_000);
    const got = store().get('users/a/file');
    const outcome = got.then(
      () => 'answered',
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
    // First try aborted at 39 s; two retries (150 ms and 600 ms later) are aborted as well
    await vi.advanceTimersByTimeAsync(39_000 * 3 + 150 + 600 + 10);
    expect(await outcome).toMatch(/did not answer within 39 s/);
    expect(s.calls()).toBe(3);
  });
});
