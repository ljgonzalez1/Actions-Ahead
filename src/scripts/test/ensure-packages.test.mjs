import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(dirname(dirname(fileURLToPath(import.meta.url)))), 'docker', 'ensure-packages.sh');
const SH = ['/bin/sh', '/usr/bin/sh'].find((p) => existsSync(p));
const CHMOD = ['/bin/chmod', '/usr/bin/chmod'].find((p) => existsSync(p));
const tmp = mkdtempSync(join(tmpdir(), 'ap-ensure-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const realCommand = (c) => spawnSync(SH, ['-c', `command -v ${c}`], { encoding: 'utf8' }).stdout.trim();

/**
 * A fake image: a PATH with the commands it has. A fake package manager records what it was asked
 * to install and «installs» the commands of those packages (so the script's final check passes).
 *
 * The script cleans the package caches of the image it runs in (`rm -rf /var/lib/apt/lists/*`). The
 * fake image runs on the machine of the tests, so its `rm` never touches a path outside the folder of
 * the tests: it records those paths instead (removing the apt lists of a CI runner fails without root,
 * and as root it would empty the lists of the machine itself).
 */
function image(name, { manager, commands = [], installs = {}, tools = {} }) {
  const bin = join(tmp, name);
  spawnSync('mkdir', ['-p', bin]);
  const log = join(bin, 'installed.log');
  const removed = join(bin, 'removed.log');
  const tool = (cmd, body = 'exit 0') => {
    writeFileSync(join(bin, cmd), `#!${SH}\n${body}\n`);
    chmodSync(join(bin, cmd), 0o755);
  };
  // The basic tools the script itself uses
  for (const c of ['printf', 'echo', 'grep']) {
    const real = realCommand(c);
    if (real.startsWith('/')) tool(c, `exec ${real} "$@"`);
  }
  const rm = realCommand('rm');
  tool('rm', `for a in "$@"; do\n  case "$a" in\n    -*) ;;\n    ${tmp}/*) ${rm} -rf -- "$a" ;;\n    *) echo "$a" >> "${removed}" ;;\n  esac\ndone\nexit 0`);
  for (const c of commands) tool(c);
  for (const [c, body] of Object.entries(tools)) tool(c, body);
  if (manager) {
    const make = Object.entries(installs)
      .map(([pkg, cmd]) => `case " $* " in *" ${pkg} "*) printf '#!${SH}\\nexit 0\\n' > "${bin}/${cmd}"; ${CHMOD} 755 "${bin}/${cmd}" ;; esac`)
      .join('\n');
    tool(manager, `echo "$*" >> "${log}"\n${make}\nexit 0`);
  }
  const run = (...caps) => spawnSync(SH, [SCRIPT, ...caps], { encoding: 'utf8', env: { PATH: bin } });
  return { run, log: () => (existsSync(log) ? readFileSync(log, 'utf8') : ''), removed: () => (existsSync(removed) ? readFileSync(removed, 'utf8') : '') };
}

describe('ensure-packages.sh', { skip: !SH && 'no POSIX sh on this machine' }, () => {
  it('does nothing when every capability is present', () => {
    const img = image('present', { manager: 'apk', commands: ['wget', 'su-exec', 'ps', 'pgrep'] });
    const r = img.run('wget', 'su-exec', 'procps');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /present: wget su-exec procps/);
    assert.equal(img.log(), '');
  });

  it('installs what is missing with apk (Alpine)', () => {
    const img = image('alpine', { manager: 'apk', installs: { 'su-exec': 'su-exec', wget: 'wget' } });
    const r = img.run('su-exec', 'wget');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(img.log().trim(), 'add --no-cache su-exec wget');
  });

  it('installs su-exec when the only setpriv is the applet of BusyBox (it cannot change the user)', () => {
    const busybox = "echo 'BusyBox v1.37.0 multi-call binary.'; echo '--nnp,--no-new-privs Ignore setuid/setgid bits'";
    const img = image('alpine-busybox', { manager: 'apk', tools: { setpriv: busybox }, installs: { 'su-exec': 'su-exec' } });
    const r = img.run('su-exec');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(img.log().trim(), 'add --no-cache su-exec');
  });

  it('accepts the setpriv of util-linux as a way to drop privileges', () => {
    const utilLinux = "echo ' --reuid <user>  set real and effective user id'";
    const img = image('fedora-setpriv', { manager: 'dnf', tools: { setpriv: utilLinux } });
    const r = img.run('su-exec');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /present: su-exec/);
    assert.equal(img.log(), '');
  });

  it('uses gosu for su-exec with apt-get (Debian and Ubuntu)', () => {
    const img = image('debian', { manager: 'apt-get', installs: { gosu: 'gosu', wget: 'wget' } });
    const r = img.run('su-exec', 'wget');
    assert.equal(r.status, 0, r.stderr);
    assert.match(img.log(), /install -y -qq --no-install-recommends gosu wget/);
    // The lists of apt are cleaned (asked of the fake rm: the lists of the machine running the tests are never touched)
    assert.match(img.removed(), /^\/var\/lib\/apt\/lists\//m);
  });

  it('uses procps-ng with dnf (Fedora, RHEL)', () => {
    const img = image('fedora', { manager: 'dnf', installs: { 'procps-ng': 'pgrep' }, commands: ['ps'] });
    const r = img.run('procps');
    assert.equal(r.status, 0, r.stderr);
    assert.match(img.log(), /install -y -q procps-ng/);
  });

  it('fails with 3 when something is missing and there is no package manager', () => {
    const r = image('scratch', {}).run('wget');
    assert.equal(r.status, 3);
    assert.match(r.stderr, /no supported package manager/);
  });

  it('fails with 3 when the package did not provide the capability', () => {
    const img = image('broken', { manager: 'apk' });
    const r = img.run('wget');
    assert.equal(r.status, 3);
    assert.match(r.stderr, /still missing/);
  });

  it('trusts the authority of BUILD_CA through a temporary bundle, never the bundle of the image', () => {
    const bin = join(tmp, 'ca-image');
    spawnSync('mkdir', ['-p', bin]);
    const ca = join(tmp, 'proxy-ca.pem');
    writeFileSync(ca, '-----BEGIN CERTIFICATE-----\nPROXY\n-----END CERTIFICATE-----\n');
    const seen = join(tmp, 'seen-bundle');
    const real = (c) => spawnSync(SH, ['-c', `command -v ${c}`], { encoding: 'utf8' }).stdout.trim();
    for (const c of ['printf', 'echo', 'rm', 'cat', 'mktemp']) if (real(c).startsWith('/')) writeFileSync(join(bin, c), `#!${SH}\nexec ${real(c)} "$@"\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'apk'), `#!${SH}\ncat "$SSL_CERT_FILE" > "${seen}"\nprintf '#!${SH}\\nexit 0\\n' > "${bin}/wget"; ${CHMOD} 755 "${bin}/wget"\n`, { mode: 0o755 });
    const r = spawnSync(SH, [SCRIPT, 'wget'], { encoding: 'utf8', env: { PATH: bin, BUILD_CA: ca } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /trusting the authority of BUILD_CA/);
    assert.match(readFileSync(seen, 'utf8'), /PROXY/);
  });

  it('fails with 2 on an unknown capability', () => {
    const r = image('unknown', { manager: 'apk' }).run('teleporter');
    assert.equal(r.status, 2);
    assert.match(r.stderr, /unknown capability/);
  });
});
