import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(dirname(dirname(fileURLToPath(import.meta.url)))), 'docker', 'run-as.sh');
const SH = ['/bin/sh', '/usr/bin/sh'].find((p) => existsSync(p));
const tmp = mkdtempSync(join(tmpdir(), 'ap-run-as-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

/** A fake image: a PATH with only the given tools (each one prints how it was called) */
function image(name, tools) {
  const bin = join(tmp, name);
  mkdirSync(bin, { recursive: true });
  for (const c of ['grep', 'echo']) {
    const real = spawnSync(SH, ['-c', `command -v ${c}`], { encoding: 'utf8' }).stdout.trim();
    if (real.startsWith('/')) writeFileSync(join(bin, c), `#!${SH}\nexec ${real} "$@"\n`);
  }
  for (const [c, body] of Object.entries(tools)) writeFileSync(join(bin, c), `#!${SH}\n${body}\n`);
  for (const c of ['grep', 'echo', ...Object.keys(tools)]) if (existsSync(join(bin, c))) chmodSync(join(bin, c), 0o755);
  return (...args) => spawnSync(SH, [SCRIPT, ...args], { encoding: 'utf8', env: { PATH: bin } });
}

const UTIL_LINUX = `case "$1" in --help) echo ' --reuid <user>  set real and effective user id' ;; *) echo "setpriv $*" ;; esac`;
const BUSYBOX = `case "$1" in --help) echo 'BusyBox v1.37.0 multi-call binary.' ;; *) echo 'setpriv: unrecognized option' >&2; exit 1 ;; esac`;

describe('run-as.sh', { skip: !SH && 'no POSIX sh on this machine' }, () => {
  it('uses su-exec first (Alpine)', () => {
    const r = image('alpine', { 'su-exec': 'echo "su-exec $*"', setpriv: BUSYBOX })('1000:1000', 'node', 'server.mjs');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'su-exec 1000:1000 node server.mjs');
  });

  it('uses gosu when there is no su-exec (Debian, Ubuntu)', () => {
    const r = image('debian', { gosu: 'echo "gosu $*"' })('node:node', 'node', 'server.mjs');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'gosu node:node node server.mjs');
  });

  it('uses the setpriv of util-linux with numeric ids and no extra groups', () => {
    const r = image('fedora', { setpriv: UTIL_LINUX })('1000:1001', 'versitygw', '--port', ':7070');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'setpriv --reuid=1000 --regid=1001 --clear-groups -- versitygw --port :7070');
  });

  it('never uses the setpriv applet of BusyBox, which cannot change the user', () => {
    const r = image('busybox-only', { setpriv: BUSYBOX })('1000:1000', 'node');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /no su-exec, gosu or setpriv of util-linux/);
  });
});
