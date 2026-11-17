// Smoke tests of the FINAL images (section 10 «Production»: start, health, API, upload, shared route,
// REQ_LIMIT_NGINX), through the gateway of a running stack. No dependencies: Node 24+ (fetch).
//   SMOKE_URL=http://localhost:18080 SMOKE_USER=ana.perez SMOKE_PASSWORD=… node stack.mjs
// Exit code 0 when every check passed; each check prints «ok» or «FAIL» with what was seen.
import { Buffer } from 'node:buffer';

const BASE = (process.env.SMOKE_URL ?? 'http://localhost:8080').replace(/\/+$/, '');
const USER = process.env.SMOKE_USER ?? '';
const PASSWORD = process.env.SMOKE_PASSWORD ?? '';
const BODY_MAX = Number(process.env.SMOKE_BODY_MAX ?? 134217728);
let failed = 0;
let cookie = '';

function check(name, ok, seen) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` — ${seen}`}`);
  if (!ok) failed++;
}

async function call(method, path, body, headers = {}) {
  const h = { 'X-Requested-With': 'plan', ...headers };
  if (cookie) h.cookie = cookie;
  let payload = body;
  if (body !== undefined && !(body instanceof Uint8Array) && typeof body !== 'string') {
    payload = JSON.stringify(body);
    h['content-type'] = 'application/json';
  }
  const res = await fetch(`${BASE}${path}`, { method, headers: h, body: payload, redirect: 'manual' });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, headers: res.headers, text, json };
}

const uid = (seed) => (seed.replace(/[^A-Za-z0-9]/g, '') + 'x'.repeat(64)).slice(0, 64);
// A 1×1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

async function main() {
  console.log(`Smoke tests of ${BASE}`);
  const gw = await call('GET', '/gateway-health');
  check('gateway health', gw.status === 200, gw.status);
  const health = await call('GET', '/api/health');
  check('API health: database and storage up', health.status === 200 && health.json?.db === 'up' && health.json?.storage === 'up', health.text.slice(0, 200));
  const home = await call('GET', '/');
  check('site: the page', home.status === 200 && /<div id="root">/.test(home.text), home.status);
  // REQ_API_CHAIN, REQ_API_PATH: the addresses of the API, its path and its identity are written into the page
  const metas = ['ap-api-addresses', 'ap-api-path', 'ap-api-instance'].filter((n) => !new RegExp(`<meta name="${n}" content="[^"]*" />`).test(home.text));
  check('site: the addresses, path and identity of the API are written into the page', metas.length === 0, `missing: ${metas.join(', ')}`);
  const cfg = await call('GET', '/api/config');
  check('API config (public)', cfg.status === 200 && typeof cfg.json?.ackMajorMs === 'number', cfg.status);
  check('REQ_SHARE_PATH: links are {PUBLIC_APP_URL}/shr', (cfg.json?.share?.baseUrl ?? '/shr').endsWith('/shr'), JSON.stringify(cfg.json?.share));

  const login = await call('POST', '/api/auth/login', { username: USER, password: PASSWORD });
  check('sign in (session cookie)', login.status === 200 && cookie !== '', `${login.status} ${login.text.slice(0, 200)}`);
  const plan = await call('GET', '/api/plan');
  check('the plan', plan.status === 200, plan.status);
  const line = uid('smokeline'),
    step = uid('smokestep');
  const known = plan.json?.document?.lines?.some((l) => l.uid === line);
  if (!known) {
    const edit = await call(
      'POST',
      '/api/plan/edit',
      {
        rev: plan.json?.rev,
        ops: [
          { op: 'line.create', uid: line, line: { name: 'Smoke test' } },
          { op: 'step.create', uid: step, line, step: { title: 'Check the deployment' } },
        ],
      },
      { 'X-Op-Id': `smoke-${Date.now()}` },
    );
    check('a change with an identifier', edit.status === 200, `${edit.status} ${edit.text.slice(0, 200)}`);
  }
  const up = await call('POST', `/api/steps/${step}/attachments`, new Uint8Array(PNG), { 'content-type': 'image/png', 'x-file-name': 'humo.png', 'X-Op-Id': `smoke-up-${Date.now()}` });
  check('upload of a file to S3 (through the upload route)', up.status === 200 && !!up.json?.attachment?.uid, `${up.status} ${up.text.slice(0, 200)}`);
  if (up.json?.attachment?.uid) {
    const back = await call('GET', `/api/attachments/${up.json.attachment.uid}`);
    check('the file comes back from S3', back.status === 200, back.status);
  }

  const share = await call('POST', '/api/shares', { tabs: ['*'], label: 'Smoke' }, { 'X-Op-Id': `smoke-share-${Date.now()}` });
  const token = share.json?.share?.token ?? '';
  check('a shared link', share.status === 200 && /^[a-z0-9]{16}$/.test(token), `${share.status} ${share.text.slice(0, 200)}`);
  const saved = cookie;
  cookie = '';
  const view = await call('GET', `/shr/${token}`);
  check(
    '/shr/{token} opened directly: the page, not indexed, no Referer',
    view.status === 200 && /<div id="root">/.test(view.text) && view.headers.get('x-robots-tag') === 'noindex, nofollow' && view.headers.get('referrer-policy') === 'no-referrer',
    `${view.status} ${view.headers.get('x-robots-tag')}`,
  );
  const again = await call('GET', `/shr/${token}`);
  check('/shr/{token} reloaded', again.status === 200, again.status);
  const data = await call('GET', `/api/share/${token}`);
  check('public read API of the link (no session)', data.status === 200, data.status);
  cookie = saved;
  if (share.json?.share?.id) await call('POST', `/api/shares/${share.json.share.id}/revoke`, {}, { 'X-Op-Id': `smoke-revoke-${Date.now()}` });
  cookie = '';
  const gone = await call('GET', `/api/share/${token}`);
  check('a revoked link answers 410 at once', gone.status === 410 && gone.json?.error?.code === 'share-gone', `${gone.status} ${gone.text.slice(0, 120)}`);
  const unknown = await call('GET', '/api/share/abcdefghij012345');
  check('an unknown link answers 404', unknown.status === 404, unknown.status);
  cookie = saved;

  // REQ_LIMIT_NGINX: one byte over GATEWAY_BODY_MAX is refused by the gateway (JSON 413 «request-too-large»);
  // exactly GATEWAY_BODY_MAX passes the gateway and reaches the API (which applies its own, smaller YAML limit)
  const over = await call('POST', '/api/plan/upload/preview', new Uint8Array(BODY_MAX + 1), { 'content-type': 'application/json' });
  check(`gateway 413 for ${BODY_MAX + 1} bytes (request-too-large, JSON)`, over.status === 413 && over.json?.error?.code === 'request-too-large' && over.json?.error?.params?.max === BODY_MAX, `${over.status} ${over.text.slice(0, 160)}`);
  const at = await call('POST', '/api/plan/upload/preview', new Uint8Array(BODY_MAX), { 'content-type': 'application/json' });
  check(`exactly ${BODY_MAX} bytes pass the gateway (the API answers with its own error)`, at.status !== 413 || at.json?.error?.code !== 'request-too-large', `${at.status} ${at.text.slice(0, 160)}`);
  const yamlTooBig = 'x'.repeat(70 * 1024 * 1024);
  const big = await call('POST', '/api/plan/upload/preview', { files: [{ name: 'plan.yaml', text: yamlTooBig }], intent: 'replace' });
  check('a YAML over the importer limit inside a body under the gateway limit: the API 413 (upload-too-large)', big.status === 413 && big.json?.error?.code === 'upload-too-large', `${big.status} ${big.text.slice(0, 160)}`);

  console.log(failed ? `${failed} check(s) FAILED` : 'every check passed');
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => {
  console.error(`FAIL smoke tests stopped: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
