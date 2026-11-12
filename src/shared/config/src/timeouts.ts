import { SECOND_MS } from './units.ts';

/**
 * Timeouts of v0.8.1 (AP2_TIMEOUT_AUMENTAR and the owner's item «Aumentar 30 % los timeouts
 * predeterminados»). Every reference timeout that covers a request or a transfer is multiplied
 * by TIMEOUT_FACTOR (1.30); intervals, margins, retries and processing limits keep their reference value.
 * Values set explicitly in .env are kept as they are (only the defaults change).
 *
 * The reference starting points are written here once (REFERENCE_TIMEOUTS_MS) and every v0.8.1 default is derived
 * from them, so docs/timeouts.md, the tests and the code cannot drift apart. The layers are
 * ordered so that the inner one can answer an error before the outer one closes the connection:
 *   API early reply (10.4 s) < gateway idle read (13 s) < client request watchdog (26 s)
 *   DOCX: API generation (65 s) < gateway DOCX route (67 s) < client DOCX download (69 s)
 */

/** AP2_TIMEOUT_AUMENTAR: factor applied to the reference request and transfer timeouts */
export const TIMEOUT_FACTOR = 1.3;

/** The owner's item «Ampliar el límite de generación del Word»: 150 % more on top of the adjusted value (2.5 × 1.3 = 3.25 × the reference) */
export const DOCX_TIMEOUT_FACTOR = 2.5;

/**
 * Margin between two layers of the same operation (ms): the inner layer stops this long before the
 * next outer one, so its error (JSON with a code) reaches the person instead of a cut connection.
 */
export const LAYER_MARGIN_MS = 2 * SECOND_MS;

/** A reference timeout scaled by a factor, rounded to whole milliseconds */
export function scaleTimeoutMs(referenceMs: number, factor: number = TIMEOUT_FACTOR): number {
  if (!Number.isFinite(referenceMs) || referenceMs < 0) throw new RangeError(`A timeout must be a finite number of ms ≥ 0 (got ${referenceMs})`);
  if (!Number.isFinite(factor) || factor <= 0) throw new RangeError(`A timeout factor must be a finite number > 0 (got ${factor})`);
  return Math.round(referenceMs * factor);
}

/**
 * The reference timeouts, in ms: the inventory of docs/timeouts.md. Only the ones that cover a
 * request or a transfer are listed; the rest keep their value.
 */
export const REFERENCE_TIMEOUTS_MS = {
  /* Browser */
  /** Requests that read (UI_TIMING.requestTimeoutMs), also the DOCX download before the dedicated budget */
  clientRequest: 20 * SECOND_MS,
  /** Asking the API for the result of a change, and giving it up (ops.ts ASK_TIMEOUT_MS) */
  clientOpAsk: 8 * SECOND_MS,
  /** GET /api/ping (CONNECTION.pingTimeoutMs) */
  clientPing: 4 * SECOND_MS,
  /** Each address of PUBLIC_API_URL asked for its identity before the next one is tried (API_ROUTE.probeTimeoutMs) */
  clientApiProbe: 3 * SECOND_MS,
  /** GET /api/locale-hint before the first render (i18n HINT_TIMEOUT_MS) */
  clientLocaleHint: 1500,
  /** The service worker waits for the network before using the copy kept for a page (OFFLINE.navigationTimeoutMs) */
  clientNavigation: 4 * SECOND_MS,
  /** A new version of the service worker is downloaded and installed (pwa.ts WAITING_TIMEOUT_MS) */
  clientServiceWorkerInstall: 10 * SECOND_MS,
  /** UI watchdog of the start (ERRORS.bootWatchdogMs) */
  clientBootWatchdog: 20 * SECOND_MS,
  /** UI watchdog of the splash (SPLASH.maxWaitMs) */
  clientSplash: 20 * SECOND_MS,
  /** Confirmation of a small and of a large change (ACK_MINOR_MS, ACK_MAJOR_MS defaults) */
  ackMinor: 2 * SECOND_MS,
  ackMajor: 30 * SECOND_MS,
  /** The browser keeps asking for a change this long after its confirmation time (OPS_POLL_WINDOW_MS) */
  opsPollWindow: 10 * SECOND_MS,

  /* API */
  /** A change still running is answered «in progress» after this (OPS_EARLY_REPLY_MS) */
  opsEarlyReply: 8 * SECOND_MS,
  /** Time a change with an identifier gets on top of its confirmation time (OPS_FLEX_MS) */
  opsFlex: 10 * SECOND_MS,
  /** One request to the S3 storage (S3_TIMEOUT_S × 1000) */
  s3Request: 30 * SECOND_MS,
  /** Health check of the S3 storage (STORAGE.healthTimeoutMs) */
  s3Health: 3 * SECOND_MS,
  /** SMTP connection, greeting and idle socket (MAIL.*TimeoutMs) */
  smtpConnection: 10 * SECOND_MS,
  smtpGreeting: 10 * SECOND_MS,
  smtpSocket: 30 * SECOND_MS,
  /** One request to a push service (notifications.ts PUSH_TIMEOUT_MS) */
  pushRequest: 10 * SECOND_MS,
  /** PostgreSQL lock_timeout while a change is given up (ops.ts ABANDON_LOCK_MS) */
  dbAbandonLock: 5 * SECOND_MS,
  /** Requests in flight when an API instance stops (SERVER.shutdownGraceMs) */
  shutdownGrace: 10 * SECOND_MS,

  /* Gateway (nginx) */
  /** proxy_read_timeout / proxy_send_timeout (GATEWAY_PROXY_TIMEOUT) */
  gatewayProxy: 10 * SECOND_MS,
  /** proxy_connect_timeout */
  gatewayConnect: 5 * SECOND_MS,
  /** client_body_timeout */
  gatewayClientBody: 30 * SECOND_MS,
  /** client_header_timeout */
  gatewayClientHeader: 15 * SECOND_MS,
  /** send_timeout */
  gatewaySend: 60 * SECOND_MS,

  /* Containers */
  /** Timeout of every Docker health check (HEALTHCHECK --timeout, compose healthcheck.timeout) */
  healthcheck: 5 * SECOND_MS,
} as const;

export type TimeoutName = keyof typeof REFERENCE_TIMEOUTS_MS;

/** The v0.8.1 default of every timeout of the inventory (reference × 1.30) */
export const TIMEOUTS_MS: Readonly<Record<TimeoutName, number>> = Object.fromEntries(Object.entries(REFERENCE_TIMEOUTS_MS).map(([k, v]) => [k, scaleTimeoutMs(v)])) as Record<TimeoutName, number>;

/**
 * Generation of the Word document for an assistant, to replace or to edit the plan (the owner's
 * item «Ampliar el límite de generación del Word»). The reference bound is the client request
 * watchdog (20 s; the gateway's 10 s idle read is stricter, but the spec takes the more permissive
 * value of one operation): 20 s × 1.3 = 26 s, × 2.5 = 65 s (3.25 × 20 s).
 *  · `timeoutMs`: what the API gives the generation (the Word engineer aborts it after this and
 *    answers a JSON error, so the person gets a message instead of a cut connection);
 *  · `gatewayTimeoutMs`: proxy_read_timeout and proxy_send_timeout of the DOCX route of the gateway
 *    (GATEWAY_DOCX_TIMEOUT, default «67s»);
 *  · `clientTimeoutMs`: how long the browser waits for the download.
 */
export const DOCX_GENERATION_TIMEOUT_MS = scaleTimeoutMs(scaleTimeoutMs(REFERENCE_TIMEOUTS_MS.clientRequest), DOCX_TIMEOUT_FACTOR);
export const DOCX_GENERATION = {
  timeoutMs: DOCX_GENERATION_TIMEOUT_MS,
  gatewayTimeoutMs: DOCX_GENERATION_TIMEOUT_MS + LAYER_MARGIN_MS,
  clientTimeoutMs: DOCX_GENERATION_TIMEOUT_MS + 2 * LAYER_MARGIN_MS,
} as const;

/**
 * E-mails the administration waits for (a test e-mail, a message to a user: AP2_CORREO_PANEL): the
 * API waits at most `apiMs` for the mail server and then answers «queued»; the mail routes of the
 * gateway get one layer margin more (GATEWAY_MAIL_TIMEOUT, default «27s»: the ordinary 13 s would
 * cut the answer), and the browser two.
 */
export const MAIL_WAIT_MS = 25 * SECOND_MS;
export const MAIL_WAIT = {
  apiMs: MAIL_WAIT_MS,
  gatewayTimeoutMs: MAIL_WAIT_MS + LAYER_MARGIN_MS,
  clientTimeoutMs: MAIL_WAIT_MS + 2 * LAYER_MARGIN_MS,
} as const;

/** nginx time syntax of a value in ms («13s», «19500ms»): what the gateway's defaults must say */
export function nginxTime(ms: number): string {
  if (!Number.isInteger(ms) || ms < 0) throw new RangeError(`nginx times are whole ms ≥ 0 (got ${ms})`);
  return ms % SECOND_MS === 0 ? `${ms / SECOND_MS}s` : `${ms}ms`;
}

/** Docker / Compose duration syntax («6.5s») */
export function dockerDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) throw new RangeError(`Durations are ms ≥ 0 (got ${ms})`);
  return `${Number((ms / SECOND_MS).toFixed(3))}s`;
}

/**
 * Defaults of the gateway (src/gateway/Dockerfile ENV, compose.yml and stack.yml): kept equal to
 * these by src/backend/test/timeouts.test.ts.
 */
export const GATEWAY_TIMEOUTS = {
  proxy: nginxTime(TIMEOUTS_MS.gatewayProxy),
  connect: nginxTime(TIMEOUTS_MS.gatewayConnect),
  clientBody: nginxTime(TIMEOUTS_MS.gatewayClientBody),
  clientHeader: nginxTime(TIMEOUTS_MS.gatewayClientHeader),
  send: nginxTime(TIMEOUTS_MS.gatewaySend),
  docx: nginxTime(DOCX_GENERATION.gatewayTimeoutMs),
  mail: nginxTime(MAIL_WAIT.gatewayTimeoutMs),
} as const;

/** Timeout of every Docker health check (6.5 s) */
export const HEALTHCHECK_TIMEOUT = dockerDuration(TIMEOUTS_MS.healthcheck);
