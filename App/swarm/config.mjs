// No npm dependencies: deployment validation must work before installing Node packages.
import { readFileSync } from 'node:fs';
import { randomUUID, createHmac } from 'node:crypto';

export const REQUIRED_SECRETS = Object.freeze({
  ADMIN_PASSWORD: 'SWARM_ADMIN_PASSWORD_SECRET',
  DB_PASSWORD: 'SWARM_DB_PASSWORD_SECRET',
  S3_ACCESS_KEY: 'SWARM_S3_ACCESS_KEY_SECRET',
  S3_SECRET_KEY: 'SWARM_S3_SECRET_KEY_SECRET',
  GATEWAY_SECRET: 'SWARM_GATEWAY_SECRET',
  TLS_CERT: 'SWARM_TLS_CERT_SECRET',
  TLS_KEY: 'SWARM_TLS_KEY_SECRET',
});
export const OPTIONAL_SECRETS = Object.freeze({
  DB_CA: ['SWARM_DB_CA_SECRET', 'optional-db-ca.yml'],
  SMTP_PASSWORD: ['SWARM_SMTP_PASSWORD_SECRET', 'optional-smtp.yml'],
  INITIAL_USER_PASSWORD: ['SWARM_INITIAL_USER_PASSWORD_SECRET', 'optional-initial.yml'],
  JWT_SECRET: ['SWARM_JWT_SECRET', 'optional-jwt.yml'],
  VAPID_PRIVATE_KEY: ['SWARM_VAPID_PRIVATE_KEY_SECRET', 'optional-vapid.yml'],
});

/** Strict, non-executing .env reader. Does not expand shell expressions or interpolate secrets. */
export function parseDotEnv(content) {
  const env = {};
  for (const [index, line] of content.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    const text = line.trim();
    if (!text || text.startsWith('#')) continue;
    const match = /^([A-Za-z_][A-Za-z_0-9]*)\s*=\s*(.*)$/.exec(text);
    if (!match) throw new Error(`Invalid .env assignment at line ${index + 1}`);
    const [, name, raw] = match;
    if (Object.hasOwn(env, name)) throw new Error(`Duplicate .env setting ${name}`);
    let value;
    if (raw[0] === '"') {
      try { value = JSON.parse(raw); } catch { throw new Error(`Invalid quoted value for ${name}`); }
    } else if (raw[0] === "'") {
      if (!/^'[^']*'$/.test(raw)) throw new Error(`Invalid quoted value for ${name}`);
      value = raw.slice(1, -1);
    } else {
      value = raw.replace(/\s+#.*$/, '').trim();
    }
    if (typeof value !== 'string' || /[\r\n\0]/.test(value)) throw new Error(`Invalid value for ${name}`);
    env[name] = value;
  }
  return env;
}

export const loadDotEnv = (path) => parseDotEnv(readFileSync(path, 'utf8'));

function httpsOrigin(value, name) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || parsed.origin !== value || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash)
      throw new Error();
    return parsed;
  } catch {
    throw new Error(`${name} must be a public HTTPS origin without credentials, path, query or fragment`);
  }
}

const isTrue = (value) => /^(true|yes|1|on)$/i.test(value || '');
const isDigest = (v) => /^[a-z0-9._/-]+(?:\:[0-9]+)?\/[-a-z0-9._]+@sha256:[a-f0-9]{64}$/.test(v || '');

/** Deployment is deliberately stricter than the local Compose development setup. */
export function validateSwarm(env) {
  for (const name of ['ADMIN_USERNAME', 'ADMIN_PASSWORD', 'DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET', 'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'GATEWAY_SECRET', 'SWARM_API_IMAGE', 'SWARM_WEB_IMAGE', 'SWARM_GATEWAY_IMAGE', 'SWARM_TLS_CERT_PATH', 'SWARM_TLS_KEY_PATH']) {
    if (!env[name] || env[name].startsWith('change-this')) throw new Error(`${name} must be set to a real, nonexample value before deployment`);
  }
  if (!/^\/[\w./-]+$/.test(env.SWARM_TLS_CERT_PATH) || !/^\/[\w./-]+$/.test(env.SWARM_TLS_KEY_PATH)) throw new Error('TLS certificates must be referenced by absolute, trusted local file paths');
  if (env.DB_SSL_CA_FILE && !/^\/[\w./-]+$/.test(env.DB_SSL_CA_FILE)) throw new Error('DB_SSL_CA_FILE must be an absolute local PEM file on the deploying manager');
  if (env.DATABASE_URL) throw new Error('Use DB_HOST, DB_PORT, DB_NAME, DB_USER and DB_PASSWORD in Swarm (DATABASE_URL may contain embedded credentials)');
  if (['db', 'localhost', '127.0.0.1', 'host.docker.internal'].includes(env.DB_HOST)) throw new Error('Swarm DB_HOST must refer to a reachable external, shared PostgreSQL service');
  if (env.S3_ENDPOINT.startsWith('http://') || env.S3_ENDPOINT.includes('://s3:')) throw new Error('Swarm S3_ENDPOINT must use HTTPS to a reachable shared object store');
  try { if (new URL(env.S3_ENDPOINT).protocol !== 'https:') throw new Error(); } catch { throw new Error('S3_ENDPOINT must be an HTTPS URL'); }
  if (!['require', 'aws-rds', 'verify-full', 'strict'].includes((env.DB_SSL || '').toLowerCase())) throw new Error('Swarm DB_SSL must verify TLS certificates (require or aws-rds)');
  const front = httpsOrigin((env.PUBLIC_URL || '').replace(/\/+$/, ''), 'PUBLIC_URL');
  const api = env.API_PUBLIC_URL ? httpsOrigin(env.API_PUBLIC_URL.replace(/\/+$/, ''), 'API_PUBLIC_URL') : front;
  const hosts = new Set((env.ALLOWED_HOSTS || '').split(',').map((part) => part.trim().toLowerCase()));
  if (!hosts.has(front.hostname) || !hosts.has(api.hostname)) throw new Error('ALLOWED_HOSTS must contain the frontend and API hostnames');
  if (front.origin !== api.origin) {
    if (!isTrue(env.CROSS_ORIGIN_COOKIES)) throw new Error('Separated browser API origins require CROSS_ORIGIN_COOKIES=true');
    if ((env.CORS_ORIGINS || '*').split(',').map((s) => s.trim()).indexOf(front.origin) < 0) throw new Error('CORS_ORIGINS must explicitly allow PUBLIC_URL');
  }
  if (isTrue(env.CROSS_ORIGIN_COOKIES) && (!env.CORS_ORIGINS || env.CORS_ORIGINS.trim() === '*' || env.CORS_ORIGINS.split(',').some((o) => !o.trim().startsWith('https://'))))
    throw new Error('Cross-origin cookies require an explicit HTTPS CORS allowlist');
  if (!/^[A-Za-z0-9_-]{32,}$/.test(env.GATEWAY_SECRET)) throw new Error('GATEWAY_SECRET must contain at least 32 base64url-safe characters');
  for (const image of ['SWARM_API_IMAGE', 'SWARM_WEB_IMAGE', 'SWARM_GATEWAY_IMAGE']) {
    if (!isDigest(env[image])) throw new Error(`${image} must be an immutable repository@sha256:... image reference`);
  }
  for (const n of ['SWARM_WEB_REPLICAS', 'SWARM_API_REPLICAS']) {
    const raw = env[n] || '3';
    if (!/^[1-9][0-9]*$/.test(raw) || Number(raw) < 2 || Number(raw) > 64) throw new Error(`${n} must be an integer from 2 to 64 for HA`);
  }
  const edgePort = env.SWARM_GATEWAY_PORT || '443';
  if (!/^[0-9]+$/.test(edgePort) || Number(edgePort) < 1 || Number(edgePort) > 65535) throw new Error('SWARM_GATEWAY_PORT must be an integer TCP port 1..65535');
  const stack = env.SWARM_STACK_NAME || 'action-plan-v8';
  if (!/^[a-z][a-z0-9_-]{2,40}$/.test(stack)) throw new Error('SWARM_STACK_NAME is invalid');
  if (env.SMTP_USERNAME && (!env.SMTP_PASSWORD || !env.MAIL_FROM)) throw new Error('SMTP_USERNAME requires SMTP_PASSWORD and MAIL_FROM');
  if (Boolean(env.INITIAL_USER_USERNAME) !== Boolean(env.INITIAL_USER_PASSWORD)) throw new Error('INITIAL_USER_USERNAME and INITIAL_USER_PASSWORD must be configured together');
  if (Boolean(env.VAPID_PUBLIC_KEY) !== Boolean(env.VAPID_PRIVATE_KEY)) throw new Error('VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be configured together');
  return { stack, network: `${stack}-backend`, apiHost: api.hostname, frontendHost: front.hostname, split: front.origin !== api.origin, apiReplicas: Number(env.SWARM_API_REPLICAS || 3), webReplicas: Number(env.SWARM_WEB_REPLICAS || 3) };
}

/** The secret manifest uses keyed HMACs, never a reversible plaintext or unkeyed password hash. */
export function secretFingerprint(key, name, contents) {
  return createHmac('sha256', Buffer.from(key, 'hex')).update(`${name}\0${contents}`).digest('hex');
}
export const newSecretName = (stack, key) => `${stack}-${key.toLowerCase().replace(/[^a-z0-9_-]/g, '-')}-${randomUUID()}`;

export function secretBindings(env, manifest) {
  const vars = {};
  for (const [input, variable] of Object.entries(REQUIRED_SECRETS)) {
    if (!manifest[input]?.name) throw new Error(`Missing Docker secret for ${input}`);
    vars[variable] = manifest[input].name;
  }
  const optional = [];
  for (const [input, [variable, overlay]] of Object.entries(OPTIONAL_SECRETS)) {
    if (!(input === 'DB_CA' ? env.DB_SSL_CA_FILE : env[input])) continue;
    if (!manifest[input]?.name) throw new Error(`Missing Docker secret for ${input}`);
    vars[variable] = manifest[input].name;
    optional.push(overlay);
  }
  return { vars, optional };
}
