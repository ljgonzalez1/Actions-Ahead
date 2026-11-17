#!/usr/bin/env node
/**
 * The recommended base images, read from where they are written (the ARG defaults of the
 * Dockerfiles and the defaults of compose.yml), so the Docker QA (qa/docker.mjs), the tests and the
 * documentation never keep copies of their own:
 *
 *   appNode, backendNode  src/app/Dockerfile, src/backend/Dockerfile  (APP_/BACKEND_NODE_BUILD_IMAGE)
 *   nginx                 src/gateway/Dockerfile                       (GATEWAY_NGINX_IMAGE)
 *   versitygw             src/s3/Dockerfile                            (S3_VERSITYGW_IMAGE)
 *   postgres              compose.yml                                  (POSTGRES_COMPOSE_IMAGE)
 *   playwright            src/app/e2e/Dockerfile                       (test image only)
 *
 *   node scripts/base-images.mjs    prints them
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = dirname(dirname(fileURLToPath(import.meta.url)));
const ROOT = dirname(SRC);

/** The default of `${VARIABLE:-default}` in a text (the first one), or null */
export function defaultOf(text, variable) {
  const m = new RegExp(`\\$\\{${variable}:-([^}$]+)\\}`).exec(text);
  return m ? m[1] : null;
}

/** The default of «ARG NAME=value» in a Dockerfile */
export function argOf(text, name) {
  const m = new RegExp(`^ARG ${name}=(\\S+)\\s*$`, 'm').exec(text);
  return m ? m[1] : null;
}

export function baseImages(root = ROOT) {
  const read = (p) => readFileSync(join(root, p), 'utf8');
  const need = (value, what) => {
    if (!value) throw new Error(`base-images: cannot read the default of ${what}`);
    return value;
  };
  return {
    appNode: need(defaultOf(read('src/app/Dockerfile'), 'APP_NODE_BUILD_IMAGE'), 'APP_NODE_BUILD_IMAGE (src/app/Dockerfile)'),
    backendNode: need(defaultOf(read('src/backend/Dockerfile'), 'BACKEND_NODE_BUILD_IMAGE'), 'BACKEND_NODE_BUILD_IMAGE (src/backend/Dockerfile)'),
    nginx: need(defaultOf(read('src/gateway/Dockerfile'), 'GATEWAY_NGINX_IMAGE'), 'GATEWAY_NGINX_IMAGE (src/gateway/Dockerfile)'),
    versitygw: need(defaultOf(read('src/s3/Dockerfile'), 'S3_VERSITYGW_IMAGE'), 'S3_VERSITYGW_IMAGE (src/s3/Dockerfile)'),
    postgres: need(defaultOf(read('compose.yml'), 'POSTGRES_COMPOSE_IMAGE'), 'POSTGRES_COMPOSE_IMAGE (compose.yml)'),
    playwright: need(argOf(read('src/app/e2e/Dockerfile'), 'PLAYWRIGHT_IMAGE'), 'PLAYWRIGHT_IMAGE (src/app/e2e/Dockerfile)'),
  };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  for (const [k, v] of Object.entries(baseImages())) console.log(`${k.padEnd(12)} ${v}`);
}
