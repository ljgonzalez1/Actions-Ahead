import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const read = name => readFileSync(new URL(`../${name}`,import.meta.url),'utf8');
test('four production targets are independent fresh bases',()=>{
  for(const name of ['api','web','gateway','storage']){
    const lines=read(`${name}/Dockerfile`).split('\n').filter(s=>/^FROM /i.test(s));
    assert.ok(lines.length>=2,name);
    assert.match(lines.at(-1),/ AS target$/);
    assert.doesNotMatch(lines.at(-1),/\bFROM\s+(?:sources|builder|test|runtime-deps)\s+AS/i);
    assert.match(read(`${name}/Dockerfile`),/COPY --from=builder/);
  }
});
test('QA Dockerfile stays single stage and carries all sources required by tests',()=>{
  const docker=read('qa/Dockerfile');assert.equal((docker.match(/^FROM /gm)??[]).length,1);
  for(const part of ['shared','api','web','gateway','storage','backup','scripts','qa','docs','.dockerignore'])
    assert.match(docker,new RegExp(`COPY --chown=node:node .*${part}`));
});
test('API and Web test gates execute before target, including full dev family',()=>{
  const scripts=JSON.parse(read('package.json')).scripts;
  assert.match(scripts['qa:prod:build'],/typecheck && npm run test:prod:unit && npm run coverage:prod/);
  assert.match(scripts['test:prod:unit'],/test:dev/);
  assert.match(scripts['coverage:prod'],/coverage:dev/);
  for(const name of ['api','web']){
    const text=read(`${name}/Dockerfile`);
    assert.match(text,/FROM sources AS test/);
    assert.match(text,/RUN npm run qa:prod:build/);
    assert.match(text,/COPY --from=test \/tests-passed \/tests-passed/);
    assert.match(text,/COPY storage storage/);
  }
  assert.match(read('storage/Dockerfile'),/RUN command -v versitygw && versitygw --version/);
});
test('production startup entrypoints are copied from tested builder artifacts', () => {
  const api = read('api/Dockerfile');
  assert.match(api, /RUN sh -n api\/docker-entrypoint\.sh && npm run build -w api/);
  assert.match(api, /COPY --from=builder \/src\/api\/docker-entrypoint\.sh \/usr\/local\/bin\/entrypoint/);
  const web = read('web/Dockerfile');
  assert.match(web, /COPY --from=builder --chown=root:root \/src\/web\/serve\/server\.mjs \.\/server\.mjs/);
  const storage = read('storage/Dockerfile');
  assert.match(storage, /COPY storage\/docker-entrypoint\.sh \/build\/storage-entrypoint\.sh/);
  assert.match(storage, /sh -n \/build\/storage-entrypoint\.sh/);
  assert.match(storage, /COPY --from=builder \/build\/storage-entrypoint\.sh \/usr\/local\/bin\/storage-entrypoint/);
  assert.doesNotMatch(storage, /^COPY storage\/docker-entrypoint\.sh \/usr\/local\/bin\/storage-entrypoint$/m);
});
test('Compose selects explicit final targets; dev QA runs full suite',()=>{
  const compose=read('compose.yml');assert.equal((compose.match(/target: target/g)??[]).length,4);
  assert.match(compose,/AP_TEST_MAX_WORKERS:\s+\$\{AP_TEST_MAX_WORKERS:-8\}/);
  assert.match(read('qa/compose.yml'),/qa:dev:docker:container/);
  assert.equal(JSON.parse(read('package.json')).scripts['qa:dev:docker:container'], 'node qa/dev-phases.mjs');
  assert.match(read('qa/dev-phases.mjs'),/qa:dev:docker:browser/);
});
test('all canonical Docker npm commands specify docker, and dev/prod names are explicit',()=>{
  const scripts=JSON.parse(read('package.json')).scripts;
  for(const name of ['qa:prod:docker:build','qa:prod:docker:smoke:final','qa:prod:docker:prove-build-gates','qa:dev:docker:coverage','qa:dev:docker:full'])
    assert.ok(scripts[name],name);
  assert.equal(scripts['test'],'npm run test:dev');
  assert.equal(scripts['coverage'],'npm run coverage:dev');
});
test('Docker context and QA image exclude production secrets and generated browser artifacts',()=>{
  const ignore=read('.dockerignore');
  for(const name of ['.env','s3','reports','**/node_modules','**/coverage'])assert.ok(ignore.split('\n').includes(name),name);
  assert.doesNotMatch(read('qa/Dockerfile'), /^COPY .*\s\.env(?:\s|$)/m);
});

test('clean Compose build uses supported flags with plain logs and never starts or stops services', () => {
  const command = JSON.parse(read('package.json')).scripts['docker:build:clean'];
  assert.equal(command, 'docker compose --progress=plain build --no-cache');
  assert.doesNotMatch(command, /no-cahce/);
  assert.match(read('README.md'), /npm run docker:build:clean/);
  assert.match(read('docs/DOCKER_MULTISTAGE.md'), /npm run docker:build:clean/);

  // Mock only the Docker executable, never contact a real daemon or deployment.
  const workdir = mkdtempSync(join(tmpdir(), 'ap-compose-clean-build-'));
  try {
    const binDir = join(workdir, 'bin');
    mkdirSync(binDir);
    const docker = join(binDir, 'docker');
    const argsFile = join(workdir, 'arguments.txt');
    writeFileSync(docker, '#!/bin/sh\nprintf "%s\\n" "$@" > "$AP_TEST_DOCKER_ARGS"\nexit "${AP_TEST_DOCKER_EXIT:-0}"\n');
    chmodSync(docker, 0o755);
    const cwd = fileURLToPath(new URL('..', import.meta.url));
    const env = { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}`, AP_TEST_DOCKER_ARGS: argsFile };
    const ok = spawnSync('npm', ['run', 'docker:build:clean'], { cwd, env, encoding: 'utf8', timeout: 15000 });
    assert.ifError(ok.error);
    assert.equal(ok.status, 0, ok.stderr);
    assert.deepEqual(readFileSync(argsFile, 'utf8').trimEnd().split('\n'),
      ['compose', '--progress=plain', 'build', '--no-cache']);

    const failed = spawnSync('npm', ['run', 'docker:build:clean'],
      { cwd, env: { ...env, AP_TEST_DOCKER_EXIT: '37' }, encoding: 'utf8', timeout: 15000 });
    assert.ifError(failed.error);
    assert.notEqual(failed.status, 0, 'a Docker build failure must propagate to npm');
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
});
