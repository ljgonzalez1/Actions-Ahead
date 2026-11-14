/**
 * Produce the API runtime lock from the *already tested* monorepo npm lock.
 * Do not contact a registry or silently pick newer transitive/native packages.
 * `npm ci` in the standalone runtime-deps stage consumes this reduced lock.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const required = ['sharp', '@napi-rs/canvas', 'pdfjs-dist'];
const safePackage = (name) => /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(name) && !name.includes('..');

function resolveLockedDependency(packages, from, name) {
  let parent = from;
  while (true) {
    const candidate = parent ? `${parent}/node_modules/${name}` : `node_modules/${name}`;
    if (Object.hasOwn(packages, candidate)) return candidate;
    const index = parent.lastIndexOf('/node_modules/');
    if (index !== -1) parent = parent.slice(0, index);
    else if (parent) parent = '';
    else return null;
  }
}

export function createRuntimeLock(monorepoLock, runtimePackage) {
  if (monorepoLock?.lockfileVersion !== 3 || typeof monorepoLock.packages !== 'object') {
    throw Error('Runtime lock requires an npm lockfile v3');
  }
  const packages = monorepoLock.packages;
  const direct = runtimePackage?.dependencies;
  if (!direct || Object.keys(direct).sort().join('|') !== [...required].sort().join('|')) {
    throw Error('Runtime dependency list must match the three tested external packages');
  }
  const selected = new Set();
  const queue = [];
  for (const name of required) {
    if (!safePackage(name)) throw Error(`Invalid runtime package: ${name}`);
    const key = `node_modules/${name}`;
    const entry = packages[key];
    if (!entry || entry.link || entry.version !== direct[name] || !entry.integrity || !entry.resolved) {
      throw Error(`Runtime package ${name} is not exactly pinned to its tested lockfile version`);
    }
    queue.push(key);
  }
  while (queue.length) {
    const key = queue.shift();
    if (selected.has(key)) continue;
    const entry = packages[key];
    if (!entry || entry.link || !entry.integrity || !entry.resolved) {
      throw Error(`Unpinned or linked runtime dependency: ${key}`);
    }
    selected.add(key);
    for (const [name, spec] of Object.entries({ ...entry.dependencies, ...entry.optionalDependencies })) {
      if (!safePackage(name) || typeof spec !== 'string') throw Error(`Invalid dependency of ${key}`);
      const found = resolveLockedDependency(packages, key, name);
      if (!found) {
        if (Object.hasOwn(entry.optionalDependencies ?? {}, name)) continue;
        throw Error(`Required runtime transitive dependency missing: ${key} -> ${name}`);
      }
      queue.push(found);
    }
  }
  // The production base is Alpine/musl. Optional package entries may be
  // skipped by npm on unsupported hosts, but both supported Linux targets need
  // their prebuilt native dependencies recorded in the pinned lock.
  for (const name of [
    '@img/sharp-linuxmusl-x64', '@img/sharp-libvips-linuxmusl-x64',
    '@img/sharp-linuxmusl-arm64', '@img/sharp-libvips-linuxmusl-arm64',
    '@napi-rs/canvas-linux-x64-musl', '@napi-rs/canvas-linux-arm64-musl',
  ]) {
    if (!selected.has(`node_modules/${name}`)) {
      throw Error(`Missing required Alpine runtime native binary from tested lock: ${name}`);
    }
  }
  return {
    name: runtimePackage.name,
    version: runtimePackage.version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': { name: runtimePackage.name, version: runtimePackage.version, dependencies: { ...direct } },
      ...Object.fromEntries([...selected].sort().map((key) => [key, packages[key]])),
    },
  };
}

export function writeRuntimeLock(lockPath, packagePath, destPath) {
  const lock = createRuntimeLock(JSON.parse(readFileSync(lockPath, 'utf8')), JSON.parse(readFileSync(packagePath, 'utf8')));
  writeFileSync(destPath, `${JSON.stringify(lock, null, 2)}\n`);
  return Object.keys(lock.packages).length - 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 5) {
    console.error('Usage: node scripts/runtime-lock.mjs <monorepo-package-lock> <runtime-package-json> <output-lock>');
    process.exitCode = 2;
  } else {
    console.log(`Pinned ${writeRuntimeLock(...process.argv.slice(2))} runtime packages`);
  }
}
