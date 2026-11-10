#!/usr/bin/env node
/**
 * Swarm deployment and preflight on a manager, without requiring npm modules.
 * Secrets are written through docker's stdin and never placed in service env,
 * generated Compose files, argument lists or process logs.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, renameSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnv, validateSwarm, REQUIRED_SECRETS, OPTIONAL_SECRETS, secretFingerprint, secretBindings, newSecretName } from './config.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = resolve(process.env.AP_ENV_FILE || join(ROOT, '.env'));
const STATE_DIR = resolve(process.env.AP_SWARM_STATE_DIR || join(ROOT, '.swarm'));
const STATE_FILE = join(STATE_DIR, 'secrets.json');
const command = process.argv[2] || 'help';
const env = loadDotEnv(ENV_FILE);
const spec = validateSwarm(env);
const fromEnv = { ...env, SWARM_STACK_NAME: spec.stack, SWARM_BACKEND_NETWORK: spec.network };

function docker(args, options = {}) {
  const dockerEnvironment = { ...process.env, ...fromEnv, ...options.env };
  for (const setting of [...Object.keys(REQUIRED_SECRETS), ...Object.keys(OPTIONAL_SECRETS)]) delete dockerEnvironment[setting];
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: options.timeout || 120000, input: options.input, env: dockerEnvironment, maxBuffer: 8 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(`docker ${args[0]} ${args[1] || ''}: ${(result.stderr || result.error?.message || 'failed').trim().slice(0, 500)}`);
  return result.stdout.trim();
}
function isSecretPresent(name) {
  try { docker(['secret', 'inspect', name]); return true; } catch { return false; }
}
function loadState() {
  if (!existsSync(STATE_FILE)) return { salt: randomBytes(32).toString('hex'), secrets: {} };
  const st = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  if (!/^[0-9a-f]{64}$/.test(st.salt) || typeof st.secrets !== 'object') throw new Error('Corrupt local secret manifest; recover its backup before deploying');
  return st;
}
function saveState(state) {
  mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${STATE_FILE}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600, flag: 'w' });
  chmodSync(tmp, 0o600);
  // Atomic replace on the same filesystem, no secrets in the manifest (only keyed MAC).
  renameSync(tmp, STATE_FILE);
}

function updateSecrets() {
  const state = loadState();
  const inputs = [...Object.keys(REQUIRED_SECRETS), ...Object.keys(OPTIONAL_SECRETS).filter((key) => key === 'DB_CA' ? !!env.DB_SSL_CA_FILE : !!env[key])];
  for (const key of inputs) {
    const value = key === 'TLS_CERT' ? readFileSync(env.SWARM_TLS_CERT_PATH, 'utf8') : key === 'TLS_KEY' ? readFileSync(env.SWARM_TLS_KEY_PATH, 'utf8') : key === 'DB_CA' ? readFileSync(env.DB_SSL_CA_FILE, 'utf8') : env[key];
    const fingerprint = secretFingerprint(state.salt, key, value);
    const prev = state.secrets[key];
    if (prev && prev.fingerprint === fingerprint && isSecretPresent(prev.name)) continue;
    const name = newSecretName(spec.stack, key);
    docker(['secret', 'create', name, '-'], { input: Buffer.from(value, 'utf8') });
    state.secrets[key] = { name, fingerprint };
    saveState(state);
    process.stderr.write(`Installed ${key} as a versioned Docker secret (value withheld)\n`);
  }
  saveState(state);
  return state;
}

function managerNodes() {
  if (docker(['info', '--format', '{{.Swarm.LocalNodeState}}']) !== 'active') throw new Error('Docker Swarm is not active on this node');
  const ids = docker(['node', 'ls', '-q']).split('\n').filter(Boolean);
  if (!ids.length) throw new Error('Run on a Swarm manager');
  return ids.map((id) => JSON.parse(docker(['node', 'inspect', id, '--format', '{{json .}}'])));
}

function validateNodes() {
  const nodes = managerNodes();
  const ready = nodes.filter((node) => node.Status?.State === 'ready' && node.Spec?.Availability === 'active');
  const managers = ready.filter((node) => node.ManagerStatus);
  const edge = ready.filter((node) => node.Spec?.Labels?.['actionplan.edge'] === 'true');
  const required = Math.max(spec.apiReplicas, spec.webReplicas);
  if (managers.length < 3) throw new Error('HA requires at least three healthy Swarm managers for quorum');
  if (ready.length < required) throw new Error(`HA requires ${required} available distinct Swarm nodes (one replica per node)`);
  if (edge.length < 2) throw new Error('Label at least two separate edge nodes: docker node update --label-add actionplan.edge=true NODE');
  return { nodes, ready, managers, edge };
}

function ensureNetwork() {
  try {
    const current = JSON.parse(docker(['network', 'inspect', spec.network, '--format', '{{json .}}']));
    if (current.Driver !== 'overlay' || current.Attachable !== true || !Object.hasOwn(current.Options || {}, 'encrypted')) throw new Error('The existing network must be an encrypted attachable overlay');
  } catch (error) {
    if (!String(error).includes('docker network inspect')) throw error;
    docker(['network', 'create', '--driver', 'overlay', '--attachable', '--opt', 'encrypted', spec.network]);
  }
}

function serviceName(prefix) { return `${spec.stack}-${prefix}-${Date.now()}`; }

function migrate() {
  validateNodes();
  const running = docker(['service', 'ls', '--format', '{{.Name}}']).split('\n').includes(`${spec.stack}_api`);
  if (running && process.env.AP_APPROVE_LIVE_MIGRATION !== 'YES') throw new Error('Refusing to migrate a running API: plan a compatibility-approved maintenance window (AP_APPROVE_LIVE_MIGRATION=YES)');
  ensureNetwork();
  const state = updateSecrets();
  const { vars } = secretBindings(env, state.secrets);
  const name = serviceName('migration');
  const args = ['service', 'create', '--name', name, '--mode', 'replicated', '--replicas', '1', '--restart-condition', 'none', '--network', spec.network, '--detach'];
  for (const [key, alias] of Object.entries(REQUIRED_SECRETS)) if (key !== 'TLS_CERT' && key !== 'TLS_KEY') args.push('--secret', `source=${vars[alias]},target=${key.toLowerCase()}`);
  for (const [key, [alias]] of Object.entries(OPTIONAL_SECRETS)) if (key === 'DB_CA' ? env.DB_SSL_CA_FILE : env[key]) args.push('--secret', `source=${vars[alias]},target=${key.toLowerCase()}`);
  // Only nonsensitive settings appear as service environment variables.
  for (const key of ['ADMIN_USERNAME', 'INITIAL_USER_USERNAME', 'INITIAL_USER_FIRST_NAMES', 'INITIAL_USER_LAST_NAMES', 'INITIAL_USER_BIRTH_DATE', 'INITIAL_USER_PHONE', 'INITIAL_USER_EMAIL', 'DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_SSL', 'DB_POOL_MAX', 'S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET', 'S3_FORCE_PATH_STYLE', 'S3_PREFIX', 'S3_TIMEOUT_S', 'PUBLIC_URL', 'ALLOWED_HOSTS', 'CORS_ORIGINS', 'CROSS_ORIGIN_COOKIES', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURITY', 'SMTP_USERNAME', 'MAIL_FROM', 'MAIL_FROM_NAME', 'ADMIN_EMAIL', 'VAPID_PUBLIC_KEY', 'VAPID_SUBJECT']) if (env[key]) args.push('--env', `${key}=${env[key]}`);
  for (const [key] of Object.entries(REQUIRED_SECRETS)) {
    if (key === 'GATEWAY_SECRET' || key === 'TLS_CERT' || key === 'TLS_KEY') continue;
    args.push('--env', `${key}_FILE=/run/secrets/${key.toLowerCase()}`);
  }
  for (const key of Object.keys(OPTIONAL_SECRETS)) if (key !== 'DB_CA' && env[key]) args.push('--env', `${key}_FILE=/run/secrets/${key.toLowerCase()}`);
  if (env.DB_SSL_CA_FILE) args.push('--env', 'DB_SSL_CA_FILE=/run/secrets/db_ca');
  args.push('--env', 'GATEWAY_KEY_FILE=/run/secrets/gateway_secret', '--env', 'GATEWAY_REQUIRED=true', '--env', 'LOCAL_BACKUP_FILES=false', '--env', 'NODE_ENV=production');
  args.push(env.SWARM_API_IMAGE, 'node', 'server.mjs', 'migrate');
  docker(args, { timeout: 120000 });
  process.stderr.write(`Migration job: ${name}\n`);
  try {
    const deadline = Date.now() + 300000;
    while (Date.now() < deadline) {
      const tasks = docker(['service', 'ps', name, '--no-trunc', '--format', '{{.CurrentState}}|{{.Error}}']);
      if (tasks.split('\n').some((line) => line.startsWith('Complete '))) { process.stderr.write('Migration completed\n'); return; }
      if (tasks.split('\n').some((line) => /^(Failed|Rejected|Shutdown) /.test(line))) throw new Error(`Migration task did not complete: ${tasks}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
    }
    throw new Error('Migration timed out after 300 seconds');
  } finally {
    // Leave logs accessible on failure? A failed service can be inspected manually.
    // On success a one-shot task is removed to prevent stale tasks being mistaken for production.
    const tasks = docker(['service', 'ps', name, '--format', '{{.CurrentState}}']);
    if (tasks.startsWith('Complete ')) docker(['service', 'rm', name]);
  }
}

function stackFiles(state) {
  const { vars, optional } = secretBindings(env, state.secrets);
  return { env: { ...fromEnv, ...vars }, files: ['stack.yml', ...optional].map((name) => join(ROOT, 'swarm', name)) };
}
function runStackConfig(state) {
  const { env: vars, files } = stackFiles(state);
  const args = ['stack', 'config', ...files.flatMap((path) => ['-c', path])];
  return docker(args, { env: vars });
}
function deploy() {
  const { ready, managers, edge } = validateNodes();
  ensureNetwork();
  const state = updateSecrets();
  const { env: vars, files } = stackFiles(state);
  docker(['stack', 'config', ...files.flatMap((path) => ['-c', path])], { env: vars });
  docker(['stack', 'deploy', '--with-registry-auth', '--resolve-image', 'always', ...files.flatMap((path) => ['-c', path]), spec.stack], { env: vars, timeout: 240000 });
  process.stderr.write(`Stack ${spec.stack} deployed on Swarm with ${ready.length} available nodes, ${managers.length} managers, ${edge.length} edge nodes.\n`);
  process.stderr.write('Important: a host-level VIP or redundant external L7 load balancer is still required for public host failover.\n');
}
function verifyServices() {
  const nodes = validateNodes();
  const services = [{ name: 'api', replicas: spec.apiReplicas }, { name: 'web', replicas: spec.webReplicas }, { name: 'gateway', replicas: nodes.edge.length }];
  for (const service of services) {
    const name = `${spec.stack}_${service.name}`;
    const details = JSON.parse(docker(['service', 'inspect', name, '--format', '{{json .}}']));
    if (details.UpdateStatus && /paused/i.test(details.UpdateStatus.State || '')) throw new Error(`${name} has a paused rolling update`);
    const rows = docker(['service', 'ps', name, '--filter', 'desired-state=running', '--format', '{{.Node}}|{{.CurrentState}}']).split('\n').filter(Boolean);
    const running = rows.filter((row) => /\|Running /.test(row));
    const unique = new Set(running.map((row) => row.split('|')[0]));
    if (running.length < service.replicas || unique.size < service.replicas) throw new Error(`${name}: ${running.length}/${service.replicas} tasks running across ${unique.size} hosts`);
    process.stderr.write(`OK ${name}: ${running.length} running across ${unique.size} nodes\n`);
  }
}
async function verifyPublic() {
  verifyServices();
  const endpoints = [`${env.PUBLIC_URL}/gateway-health`, `${env.PUBLIC_URL}/readyz`, `${env.PUBLIC_URL}/api/ready`, `${env.PUBLIC_URL}/api/health`];
  if (env.API_PUBLIC_URL) endpoints.push(`${env.API_PUBLIC_URL}/api/ready`, `${env.API_PUBLIC_URL}/api/health`);
  for (const endpoint of endpoints) {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(8000), cache: 'no-store' });
    if (!response.ok) throw new Error(`${endpoint} returned HTTP ${response.status}`);
    process.stderr.write(`OK ${endpoint}\n`);
  }
}

try {
  switch (command) {
    case 'preflight': {
      const { ready, managers, edge } = validateNodes();
      process.stderr.write(`Preflight OK: ${ready.length} nodes, ${managers.length} managers, ${edge.length} edge nodes\n`);
      break;
    }
    case 'secrets':
      updateSecrets();
      break;
    case 'migrate':
      migrate();
      break;
    case 'config': {
      const state = loadState();
      process.stdout.write(`${runStackConfig(state)}\n`);
      break;
    }
    case 'deploy':
      deploy();
      break;
    case 'verify':
      await verifyPublic();
      break;
    case 'help':
      process.stdout.write('Usage: node swarm/deploy.mjs preflight|secrets|migrate|config|deploy|verify\n');
      break;
    default:
      throw new Error(`Unknown command ${command}`);
  }
} catch (error) {
  process.stderr.write(`Swarm deployment error: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
