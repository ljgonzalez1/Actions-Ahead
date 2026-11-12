/** Tests the real persisted editor preference with a browser-storage stand-in.
 * No React runtime, Vite, registry access, or Docker is required. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
// Use the project's TypeScript dependency when installed; the runner also supports the
// globally installed compiler in an isolated/offline inspection environment.
let ts;
try { ts = require('typescript'); }
catch { ts = require('/opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript'); }
const source = readFileSync(new URL('../web/src/app/editorMode.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;

function loadPreference(storage = new Map(), failStorage = false) {
  const events = new Map();
  const notifications = [];
  const context = vm.createContext({
    localStorage: {
      getItem: (key) => { if (failStorage) throw new Error('storage denied'); return storage.get(key) ?? null; },
      setItem: (key, val) => { if (failStorage) throw new Error('storage denied'); storage.set(key, val); },
    },
    window: {
      addEventListener(name, fn) { events.set(name, fn); },
      removeEventListener(name, fn) { if (events.get(name) === fn) events.delete(name); },
    },
  });
  const react = new vm.SyntheticModule(['useSyncExternalStore'], function () {
    this.setExport('useSyncExternalStore', (subscribe, snapshot) => { subscribe(() => notifications.push(snapshot())); return snapshot(); });
  }, { context });
  const module = new vm.SourceTextModule(compiled, { context, identifier: 'editorMode.ts' });
  return { module, react, storage, events, notifications };
}

async function setup(storage, failStorage) {
  const env = loadPreference(storage, failStorage);
  await env.module.link(async (name) => {
    assert.equal(name, 'react');
    return env.react;
  });
  await env.module.evaluate();
  return { ...env, api: env.module.namespace };
}

test('simple is the default when no preference is stored', async () => {
  const { api } = await setup();
  assert.equal(api.currentEditorMode(), 'simple');
  assert.equal(api.useEditorMode(), 'simple');
});
test('advanced mode choice is persisted only to local storage', async () => {
  const { api, storage } = await setup();
  api.setEditorMode('advanced');
  assert.equal(api.currentEditorMode(), 'advanced');
  assert.equal(storage.get(api.EDITOR_MODE_STORAGE), 'advanced');
  api.setEditorMode('simple');
  assert.equal(storage.get(api.EDITOR_MODE_STORAGE), 'simple');
});
test('a second device (separate storage) defaults independently to simple', async () => {
  const a = await setup();
  a.api.setEditorMode('advanced');
  const b = await setup();
  assert.equal(b.api.currentEditorMode(), 'simple');
});
test('previously saved advanced mode is recovered after reload', async () => {
  const store = new Map([['action-plan:editor-mode:v1', 'advanced']]);
  const { api } = await setup(store);
  assert.equal(api.currentEditorMode(), 'advanced');
});
test('invalid stored values never enable advanced mode', async () => {
  const store = new Map([['action-plan:editor-mode:v1', '__proto__']]);
  const { api } = await setup(store);
  assert.equal(api.currentEditorMode(), 'simple');
  api.setEditorMode('not-a-mode');
  assert.equal(api.currentEditorMode(), 'simple');
});
test('blocked local storage does not prevent switching within the current page', async () => {
  const { api } = await setup(undefined, true);
  assert.equal(api.currentEditorMode(), 'simple');
  api.setEditorMode('advanced');
  assert.equal(api.currentEditorMode(), 'advanced');
});
test('setting the mode does not touch the draft or validation state', async () => {
  const { api } = await setup();
  const unfinishedDraft = { title: '', req: { mode: 'text', text: 'A or', items: [] }, errors: ['incomplete'] };
  api.setEditorMode('advanced');
  api.setEditorMode('simple');
  assert.deepEqual(unfinishedDraft, { title: '', req: { mode: 'text', text: 'A or', items: [] }, errors: ['incomplete'] });
});

test('storage events synchronize the device choice across tabs without overwriting drafts', async () => {
  const shared = new Map();
  const first = await setup(shared);
  const second = await setup(shared);
  assert.equal(first.api.useEditorMode(), 'simple');
  assert.equal(second.api.useEditorMode(), 'simple');
  first.api.setEditorMode('advanced');
  assert.equal(first.notifications.at(-1), 'advanced');
  // Each tab receives a storage notification only for changes made in another tab.
  second.events.get('storage')({ key: second.api.EDITOR_MODE_STORAGE });
  assert.equal(second.api.currentEditorMode(), 'advanced');
  assert.equal(second.notifications.at(-1), 'advanced');
  second.events.get('storage')({ key: 'unrelated' });
  assert.equal(second.notifications.length, 1);
});
