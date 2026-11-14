import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { pwaPlugin } from '../web/vite/pwa-plugin.ts';

const publicDir = fileURLToPath(new URL('../web/public/', import.meta.url));
const build = 'native-qa-worker';
const currentAppCache = 'action-plan-app-' + build;
const oldAppCache = 'action-plan-app-previous';
const origin = 'http://127.0.0.1:38657';
const entry = 'assets/index-fixture.js';

function emittedAssets() {
  const output = new Map();
  const plugin = pwaPlugin(build);
  plugin.configResolved({ publicDir });
  plugin.generateBundle.call({ emitFile: (asset) => output.set(asset.fileName, asset.source) }, null, {
    [entry]: { type: 'chunk', fileName: entry, imports: [], viteMetadata: { importedCss: new Set(['assets/styles.css']) } },
  });
  return output;
}

/** Run the actual generated script with controlled worker events and Cache Storage. */
function worker({ networkDown = false } = {}) {
  const listeners = new Map();
  const cached = new Map([[oldAppCache, []], ['other-app', []]]);
  const messages = [];
  const self = {
    addEventListener: (name, handler) => listeners.set(name, handler),
    location: { origin },
    clients: { claim: async () => messages.push('claimed') },
    skipWaiting: async () => messages.push('skip-waiting'),
  };
  const caches = {
    keys: async () => [...cached.keys()],
    delete: async (name) => cached.delete(name),
    match: async () => undefined,
    open: async (name) => ({
      addAll: async (urls) => cached.set(name, [...urls]),
      match: async (url) => cached.get(name)?.includes(url) ? { url, cache: name } : undefined,
    }),
  };
  const fetch = async (request) => {
    if (networkDown) throw new TypeError('Failed to fetch');
    return { url: request.url, network: true };
  };
  const assets = emittedAssets();
  runInNewContext(assets.get('sw.js'), { self, caches, fetch, URL, Response });
  const event = (name, props = {}) => {
    let result;
    const hold = (promise) => { result = promise; };
    listeners.get(name)({ ...props, waitUntil: hold, respondWith: hold });
    return result;
  };
  return { assets, cached, event, messages };
}

test('worker precache contains the matching HTML, entry, styles and icon assets', async () => {
  const w = worker();
  await w.event('install');
  const files = w.cached.get(currentAppCache);
  assert.equal(new Set(files).size, files.length);
  for (const path of ['/index.html', '/theme-init.js', '/' + entry, '/assets/styles.css', '/icons/light/icon-192.png']) {
    assert.ok(files.includes(path), path);
  }
  for (const path of ['/sw.js', '/version.json', '/seo.json']) assert.ok(!files.includes(path), path);
  assert.deepEqual(JSON.parse(w.assets.get('version.json')), { build });
  assert.deepEqual(w.messages, ['skip-waiting']);
});

test('worker activation evicts the previous app cache, preserves foreign caches and claims clients', async () => {
  const w = worker();
  await w.event('install');
  await w.event('activate');
  assert.equal(w.cached.has(oldAppCache), false);
  assert.equal(w.cached.has('other-app'), true);
  assert.equal(w.cached.has(currentAppCache), true);
  assert.deepEqual(w.messages, ['skip-waiting', 'claimed']);
});

test('offline navigation uses the shell and the worker leaves API, versions and foreign requests alone', async () => {
  const w = worker();
  await w.event('install');
  const navigate = (url, method = 'GET') => w.event('fetch', { request: { url, method, mode: 'navigate' } });
  assert.deepEqual(await navigate(origin + '/shr/disposable'), { url: '/index.html', cache: currentAppCache });
  for (const path of ['/api/plan', '/version.json', '/sw.js']) assert.equal(navigate(origin + path), undefined);
  assert.equal(navigate(origin + '/', 'POST'), undefined);
  assert.equal(navigate('https://foreign.example.invalid/'), undefined);
});


test('offline non-cached GET requests settle without uncaught worker promise rejections', async () => {
  const w = worker({ networkDown: true });
  await w.event('install');
  const unavailable = await w.event('fetch', { request: { url: origin + '/login/not-cached.png', method: 'GET', mode: 'no-cors' } });
  assert.equal(unavailable.status, 503);
  const shell = await w.event('fetch', { request: { url: origin + '/unknown-route', method: 'GET', mode: 'navigate' } });
  assert.equal(shell.url, '/index.html');
  const withoutCache = worker({ networkDown: true });
  const response = await withoutCache.event('fetch', { request: { url: origin + '/unknown-route', method: 'GET', mode: 'navigate' } });
  assert.equal(response.status, 503);
  assert.equal(withoutCache.event('fetch', { request: { url: origin + '/api/plan', method: 'GET', mode: 'no-cors' } }), undefined);
});
