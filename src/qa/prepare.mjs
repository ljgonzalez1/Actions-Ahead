#!/usr/bin/env node
/**
 * The «prepare» step of the Docker QA (qa/compose.yml), inside the Node.js image of the QA:
 *  1. copies the checkout (/source, read-only) into the work volume (/work), without dependencies,
 *     build output, reports, the .env of an installation or the files of the S3 folder;
 *  2. installs the dependencies with npm ci (for THIS image's C library: musl on Alpine), with the
 *     npm cache of the npm-cache volume;
 *  3. builds the API bundle (backend/dist) and the site (app/dist), and installs the browser tests;
 *  4. hands the folders of the gateway key and of the key of stored secrets to the API's user.
 * QA_PREPARE=copy only copies (for a quick look); anything else does every step.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, chownSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

const SOURCE = process.env.QA_SOURCE_DIR ?? '/source';
const WORK = process.env.QA_WORK_DIR ?? '/work';
const API_USER = { uid: 1000, gid: 1000 };
/** Never copied: dependencies, build output, reports and caches */
export const SKIP_NAMES = new Set(['node_modules', 'dist', 'coverage', 'coverage-docker', '.git', '.vite', '.cache', 'reports', 'out']);
/** Never copied, relative to the checkout: the settings and the files of an installation */
export const SKIP_PATHS = new Set(['.env', 's3', 'src/qa/out']);

/** Whether a path of the checkout is copied into the work volume */
export function copied(path, source = SOURCE) {
  const rel = relative(source, path).replace(/\\/g, '/');
  if (rel === '') return true;
  if (SKIP_PATHS.has(rel)) return false;
  return !SKIP_NAMES.has(basename(path));
}

const log = (m) => console.log(`[qa:prepare] ${m}`);

function run(cmd, args, cwd) {
  log(`${cwd.replace(WORK, '/work')}$ ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', env: { ...process.env, BUILD_ID: process.env.BUILD_ID || 'qa' } });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (exit ${r.status ?? r.signal})`);
}

function prepare() {
  const t0 = Date.now();
  mkdirSync(WORK, { recursive: true });
  for (const name of readdirSync(WORK)) rmSync(join(WORK, name), { recursive: true, force: true });
  log(`copying ${SOURCE} → ${WORK}`);
  cpSync(SOURCE, WORK, { recursive: true, filter: (p) => copied(p) });
  if (process.env.QA_PREPARE === 'copy') return;
  const src = join(WORK, 'src');
  run('npm', ['ci', '--no-audit', '--no-fund', '--ignore-scripts'], src);
  run('npm', ['run', 'build', '-w', 'backend'], src);
  run('npm', ['run', 'build', '-w', 'app'], src);
  run('npm', ['ci', '--no-audit', '--no-fund', '--ignore-scripts'], join(src, 'app', 'e2e'));
  for (const dir of ['/run/gateway', '/run/plan-secrets']) {
    if (!existsSync(dir)) continue;
    chownSync(dir, API_USER.uid, API_USER.gid);
    chmodSync(dir, 0o700);
  }
  log(`ready in ${Math.round((Date.now() - t0) / 1000)} s`);
}

const isMain = process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]));
if (isMain) {
  try {
    prepare();
  } catch (e) {
    console.error(`[qa:prepare] ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  }
}
