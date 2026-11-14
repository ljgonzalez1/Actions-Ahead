import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntimeLock } from './runtime-lock.mjs';
const source = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
const deps = Object.fromEntries(['sharp','@napi-rs/canvas','pdfjs-dist'].map(name =>
  [name, source.packages[`node_modules/${name}`].version]));
const manifest = { name: 'action-plan-api-runtime', version: '8.0.0', private: true, type: 'module', dependencies: deps };
const copy = x => structuredClone(x);

test('API runtime lock retains exact tested direct/transitive and platform-native versions', () => {
  const lock = createRuntimeLock(source, manifest);
  assert.equal(lock.lockfileVersion, 3);
  assert.deepEqual(lock.packages[''].dependencies, deps);
  for (const name of ['sharp','@napi-rs/canvas','pdfjs-dist',
    '@img/sharp-linuxmusl-x64','@img/sharp-libvips-linuxmusl-x64',
    '@napi-rs/canvas-linux-x64-musl','@napi-rs/canvas-linux-arm64-musl']) {
    const key = `node_modules/${name}`;
    assert.deepEqual(lock.packages[key], source.packages[key], `Must preserve original ${name} integrity/version`);
  }
  assert.ok(Object.keys(lock.packages).length < 60, 'Runtime lock must not include unrelated dev/workspace dependencies');
  assert.equal(lock.packages['node_modules/vitest'], undefined);
  assert.equal(lock.packages['node_modules/typescript'], undefined);
  assert.equal(lock.packages['node_modules/@plan/config'], undefined);
  assert.deepEqual(createRuntimeLock(source, manifest), lock, 'Generated lock should be deterministic');
});

test('API runtime lock fails closed if a tested version, integrity or required transitive package differs', () => {
  assert.throws(() => createRuntimeLock(source, { ...manifest, dependencies: { ...deps, sharp:'0.0.0' } }), /exactly pinned/);
  const missing = copy(source); delete missing.packages['node_modules/@img/colour'];
  assert.throws(() => createRuntimeLock(missing, manifest), /Required runtime transitive dependency missing/);
  const altered = copy(source); delete altered.packages['node_modules/sharp'].integrity;
  assert.throws(() => createRuntimeLock(altered, manifest), /exactly pinned/);
  const replaced = copy(source); replaced.packages['node_modules/sharp'].link = true;
  assert.throws(() => createRuntimeLock(replaced, manifest), /exactly pinned/);
  const platform = copy(source); delete platform.packages['node_modules/@napi-rs/canvas-linux-x64-musl'];
  assert.throws(() => createRuntimeLock(platform, manifest), /Missing required Alpine runtime native binary/);
});

test('npm accepts the minimal runtime lock using offline npm ci dry run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ap-runtime-lock-'));
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
    writeFileSync(join(dir, 'package-lock.json'), JSON.stringify(createRuntimeLock(source, manifest)));
    const result = spawnSync('npm', ['ci', '--dry-run', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'],
      { cwd: dir, encoding: 'utf8', timeout: 20_000 });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    assert.match(result.stdout, /added \d+ packages/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Docker API runtime stage uses frozen npm ci rather than a second floating install', () => {
  const docker = readFileSync(new URL('../api/Dockerfile', import.meta.url), 'utf8');
  const build = readFileSync(new URL('../api/build.mjs', import.meta.url), 'utf8');
  assert.match(docker, /COPY --from=builder \/src\/api\/\.runtime-lock\/package-lock\.json/);
  assert.match(docker, /RUN --mount=type=cache,target=\/root\/\.npm npm ci --omit=dev/);
  assert.doesNotMatch(docker, /npm install --omit=dev/);
  assert.match(build, /writeRuntimeLock\('\.\.\/package-lock\.json'/);
  assert.match(build, /\.runtime-lock\/package-lock\.json/);
  assert.doesNotMatch(build, /writeRuntimeLock\([^\n]*dist\/package-lock\.json/);
  assert.match(readFileSync(new URL('../.dockerignore', import.meta.url), 'utf8'), /^api\/\.runtime-lock$/m);
  assert.match(readFileSync(new URL('../.gitignore', import.meta.url), 'utf8'), /^api\/\.runtime-lock\/$/m);
  for (const name of ['api', 'web']) {
    const file = readFileSync(new URL(`../${name}/Dockerfile`, import.meta.url), 'utf8');
    assert.match(file, /^COPY \.gitignore \.gitignore$/m, `${name} test stage needs the public .gitignore contract`);
  }
  const qaDocker = readFileSync(new URL('../qa/Dockerfile', import.meta.url), 'utf8');
  assert.match(qaDocker, /COPY --chown=node:node .*\.gitignore \.\//);
  assert.match(qaDocker, /ENV TMPDIR=\/qa\/\.qa-tmp/);
  const proof = readFileSync(new URL('../qa/prove-build-gates.mjs', import.meta.url), 'utf8');
  assert.match(proof, /'\.dockerignore', '\.gitignore'/);
});
