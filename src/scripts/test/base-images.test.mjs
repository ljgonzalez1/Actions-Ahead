import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { argOf, baseImages, defaultOf } from '../base-images.mjs';

const ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const images = baseImages();

/** «## NAME: If empty will use IMAGE (recommended…» and «## Default: empty (IMAGE).» of example.env */
function documented(name) {
  const t = read('example.env');
  const block = t.slice(t.indexOf(`## ${name}: `));
  return {
    recommended: /^## [A-Z0-9_]+: If empty will use (\S+) \(recommended/.exec(block)?.[1] ?? null,
    fallback: /\n## Default: empty \(([^)]+)\)\./.exec(block)?.[1] ?? null,
  };
}

describe('the base images', () => {
  it('parse ${VAR:-default} and ARG defaults', () => {
    assert.equal(defaultOf('ARG X=${A_IMAGE:-node:26-alpine}', 'A_IMAGE'), 'node:26-alpine');
    assert.equal(defaultOf('ARG X=${A_IMAGE:-${B}}', 'A_IMAGE'), null);
    assert.equal(argOf('ARG PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright:v1\nFROM x', 'PLAYWRIGHT_IMAGE'), 'mcr.microsoft.com/playwright:v1');
  });

  it('are whole image references, Alpine based (the test-only Playwright image apart)', () => {
    for (const [k, v] of Object.entries(images)) assert.match(v, /^[a-z0-9.-]+(\/[a-z0-9._-]+)*:[A-Za-z0-9._-]+$/, k);
    for (const k of ['appNode', 'backendNode', 'nginx', 'postgres']) assert.match(images[k], /-alpine3\.\d+$/, k);
    assert.equal(images.appNode, images.backendNode, 'the site and the API build on the same Node.js');
  });

  it('are the ones example.env recommends, for every variable', () => {
    const expected = {
      APP_NODE_BUILD_IMAGE: images.appNode,
      BACKEND_NODE_BUILD_IMAGE: images.backendNode,
      GATEWAY_NGINX_IMAGE: images.nginx,
      S3_VERSITYGW_IMAGE: images.versitygw,
      POSTGRES_COMPOSE_IMAGE: images.postgres,
    };
    for (const [name, image] of Object.entries(expected)) {
      const doc = documented(name);
      assert.equal(doc.recommended, image, `${name}: «If empty will use …»`);
      assert.equal(doc.fallback, image, `${name}: «Default: empty (…)»`);
    }
  });

  it('agree between compose.yml and stack.yml, the backup database included', () => {
    for (const f of ['compose.yml', 'stack.yml']) {
      const t = read(f);
      assert.ok(t.includes(`image: \${POSTGRES_COMPOSE_IMAGE:-${images.postgres}}`), `${f}: db`);
      assert.ok(t.includes(`image: \${BACKUP_POSTGRES_COMPOSE_IMAGE:-\${POSTGRES_COMPOSE_IMAGE:-${images.postgres}}}`), `${f}: db-backup`);
    }
  });

  it('fall back from the runtime image to the build image', () => {
    for (const [file, prefix] of [['src/app/Dockerfile', 'APP'], ['src/backend/Dockerfile', 'BACKEND']]) {
      const t = read(file);
      assert.ok(t.includes(`ARG NODE_RUNTIME_IMAGE=\${${prefix}_NODE_RUNTIME_IMAGE:-\${NODE_BUILD_IMAGE}}`), file);
      assert.match(t, /^FROM \$\{NODE_BUILD_IMAGE\} AS deps$/m);
      assert.match(t, /^FROM \$\{NODE_RUNTIME_IMAGE\} AS /m);
      assert.equal(documented(`${prefix}_NODE_RUNTIME_IMAGE`).fallback, `the image of ${prefix}_NODE_BUILD_IMAGE`);
    }
  });

  it('match the Playwright version of the browser tests', () => {
    const pkg = JSON.parse(read('src/app/e2e/package.json'));
    assert.ok(images.playwright.includes(`:v${pkg.devDependencies['@playwright/test']}-`));
  });
});

describe('the health checks of the Node services', () => {
  /** The `test:` of the healthcheck of a service (the first one after «  <service>:») */
  const healthOf = (text, service) => {
    const at = text.search(new RegExp(`^  ${service}:\\s*$`, 'm'));
    if (at < 0) return null;
    const rest = text.slice(at);
    const next = rest.slice(1).search(/^ {2}[a-z][\w-]*:\s*$/m);
    const block = next < 0 ? rest : rest.slice(0, next + 1);
    return /healthcheck:\s*\n(?:\s*#.*\n)*\s*test:\s*(.+)/.exec(block)?.[1] ?? null;
  };

  it('use the Node helper of the image (no wget nor curl: a custom runtime image may lack them)', () => {
    const helper = '/usr/local/lib/action-plan/healthcheck.mjs';
    for (const [file, service, url] of [
      ['src/app/Dockerfile', null, 'http://127.0.0.1:3000/healthz'],
      ['src/backend/Dockerfile', null, 'http://127.0.0.1:3001/api/health'],
      ['stack.yml', 'app', 'http://127.0.0.1:3000/healthz'],
      ['stack.yml', 'backend', 'http://127.0.0.1:3001/api/health'],
    ]) {
      const t = read(file);
      const test = service ? healthOf(t, service) : /HEALTHCHECK[^\n]*\\\n\s*CMD (.+)/.exec(t)?.[1];
      assert.ok(test, `${file} ${service ?? ''}: a health check`);
      assert.doesNotMatch(test, /\b(wget|curl)\b/, `${file} ${service ?? ''}`);
      assert.ok(test.includes(`"node", "${helper}", "${url}"`), `${file} ${service ?? ''}: ${test}`);
    }
    for (const file of ['src/app/Dockerfile', 'src/backend/Dockerfile']) assert.match(read(file), new RegExp(`COPY .*src/docker/healthcheck\\.mjs ${helper.replaceAll('.', '\\.')}`));
  });

  it('compose.yml leaves them to the images (no override that could need another tool)', () => {
    const t = read('compose.yml');
    for (const service of ['app', 'backend']) {
      const test = healthOf(t, service);
      if (test) assert.doesNotMatch(test, /\b(wget|curl)\b/, service);
    }
  });
});
