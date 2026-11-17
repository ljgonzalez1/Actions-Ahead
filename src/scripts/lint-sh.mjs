#!/usr/bin/env node
/**
 * Lint of the shell scripts of the repository (part of `npm run lint`).
 *
 * Every script runs with the /bin/sh of its image (BusyBox ash on Alpine, dash on Debian), so they
 * must be plain POSIX sh. For every *.sh and *.envsh file (and extensionless files that start with a
 * sh shebang) this checks:
 *   · a POSIX shebang (#!/bin/sh or #!/usr/bin/env sh), LF line endings, no BOM, a final newline;
 *   · the syntax, with `sh -n` of this machine;
 *   · common bashisms ([[ ]], `function`, `source`, arrays, here-strings, ${v//x/y}, &>, $'…', ==
 *     inside [ ]), outside comments and here-documents;
 *   · ShellCheck (`shellcheck -s sh -S warning`) when it is installed. SHELLCHECK=required makes a
 *     missing ShellCheck an error (CI); SHELLCHECK=skip never runs it.
 *
 *   node scripts/lint-sh.mjs [files…]      (no files: every script of the repository)
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = dirname(dirname(fileURLToPath(import.meta.url)));
const ROOT = dirname(SRC);
const SKIP = new Set(['node_modules', '.git', 'dist', 'coverage', 'coverage-docker', 'out', '.vite', '.cache', 'reports']);
/** The local data of the S3 service (root s3/ folder): never code */
const DATA_DIRS = new Set([join(ROOT, 's3')]);
const SHEBANG = /^#!(?:\/bin\/sh|\/usr\/bin\/env sh)(?:\s|$)/;
const ANY_SH_SHEBANG = /^#!.*\b(?:sh|bash|ash|dash)\b/;

/** The shell scripts below `dir` (paths), sorted */
export function findShellScripts(dir = ROOT) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (SKIP.has(name) || DATA_DIRS.has(p)) continue;
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (/\.(sh|envsh)$/.test(name)) out.push(p);
      else if (!name.includes('.') && st.size < 512 * 1024 && ANY_SH_SHEBANG.test(readFileSync(p, 'utf8').slice(0, 64))) out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}

/** Lines that are shell code: without comments and without the bodies of here-documents */
export function codeLines(text) {
  const out = [];
  let heredoc = null;
  text.split('\n').forEach((line, i) => {
    if (heredoc) {
      const end = heredoc.strip ? line.replace(/^\t+/, '') : line;
      if (end === heredoc.word) heredoc = null;
      return;
    }
    const m = /<<(-?)\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/.exec(line);
    if (m && !/^\s*#/.test(line)) heredoc = { word: m[3], strip: m[1] === '-' };
    // Drop a trailing comment (a « #» outside quotes is good enough for these scripts)
    let code = '';
    let quote = '';
    for (let j = 0; j < line.length; j++) {
      const c = line[j];
      if (quote) {
        if (c === quote && line[j - 1] !== '\\') quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '#' && (j === 0 || /\s/.test(line[j - 1]))) break;
      code += c;
    }
    out.push({ n: i + 1, code });
  });
  return out;
}

const BASHISMS = [
  [/\[\[/, '[[ ]] is not POSIX: use [ ]'],
  [/^\s*function\s+\w+/, '«function» is not POSIX: write name() { … }'],
  [/(^|[;&|]\s*)(source)\s+\S/, '«source» is not POSIX: use «.»'],
  [/^\s*(?:local\s+|readonly\s+|export\s+)?\w+=\(/, 'arrays are not POSIX'],
  [/<<</, 'here-strings (<<<) are not POSIX'],
  [/\$\{[A-Za-z_][A-Za-z0-9_]*\/\/?/, '${var/x/y} substitution is not POSIX'],
  [/&>/, '&> is not POSIX: use >file 2>&1'],
  [/\$'/, "$'…' strings are not POSIX: use printf"],
  [/\[\s[^\]]*\s==\s/, '== inside [ ] is not POSIX: use ='],
  [/\becho\s+-e\b/, 'echo -e is not portable: use printf'],
];

/** Problems found without running anything, as «line: message» */
export function staticProblems(text) {
  const problems = [];
  if (text.charCodeAt(0) === 0xfeff) problems.push('1: starts with a byte order mark');
  if (!SHEBANG.test(text)) problems.push('1: the first line must be #!/bin/sh (POSIX sh)');
  if (text.includes('\r')) problems.push(`${text.slice(0, text.indexOf('\r')).split('\n').length}: CR line ending (use LF)`);
  if (text.length && !text.endsWith('\n')) problems.push(`${text.split('\n').length}: no newline at the end of the file`);
  for (const { n, code } of codeLines(text)) {
    for (const [rx, message] of BASHISMS) if (rx.test(code)) problems.push(`${n}: ${message}`);
  }
  return problems;
}

const has = (cmd) => spawnSync(cmd, ['--version'], { encoding: 'utf8' }).error === undefined;

/** Lints `files`; returns the problems as «file:line: message» */
export function lint(files, { shellcheck = process.env.SHELLCHECK ?? 'auto', log = console.log } = {}) {
  const problems = [];
  for (const f of files) {
    const rel = relative(ROOT, f);
    const text = readFileSync(f, 'utf8');
    for (const p of staticProblems(text)) problems.push(`${rel}:${p}`);
    const syntax = spawnSync('sh', ['-n', f], { encoding: 'utf8' });
    if (syntax.error) problems.push(`${rel}: sh -n could not run (${syntax.error.message})`);
    else if (syntax.status !== 0) problems.push(`${rel}: sh -n: ${`${syntax.stderr ?? ''}${syntax.stdout ?? ''}`.trim()}`);
  }
  if (shellcheck !== 'skip') {
    if (has('shellcheck')) {
      const r = spawnSync('shellcheck', ['-s', 'sh', '-S', 'warning', '-f', 'gcc', ...files], { encoding: 'utf8' });
      if (r.status !== 0) {
        for (const line of `${r.stdout}${r.stderr}`.split('\n').filter(Boolean)) problems.push(line.startsWith(ROOT) ? relative(ROOT, line) : line);
      }
    } else if (shellcheck === 'required') problems.push('shellcheck: not installed (SHELLCHECK=required); install it (apk add shellcheck / apt-get install shellcheck)');
    else log('lint-sh: ShellCheck is not installed: only the POSIX checks ran (SHELLCHECK=required makes it mandatory)');
  }
  return problems;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const args = process.argv.slice(2);
  const files = args.length ? args.map((a) => (existsSync(a) ? a : join(ROOT, a))) : findShellScripts();
  const problems = lint(files);
  if (problems.length) {
    console.error(`lint-sh: ${problems.length} problem(s)\n${problems.join('\n')}`);
    process.exitCode = 1;
  } else console.log(`lint-sh: ${files.length} shell script(s) are POSIX sh and pass every check`);
}
