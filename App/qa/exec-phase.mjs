/** Execute one child command with live output and bounded test-summary memory. */
import { spawn } from 'node:child_process';
import { TestSummary } from './test-output-summary.mjs';
export function execPhase(command, args, { cwd = process.cwd(), env = process.env, test = false, forwardOutput = true } = {}) {
  return new Promise((resolve) => {
    const summary = test ? new TestSummary() : null;
    const start = Date.now();
    let done = false;
    let error = null;
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const [stream, destination] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
      stream.on('data', (chunk) => { if (forwardOutput) destination.write(chunk); summary?.push(chunk, stream === child.stdout ? 'stdout' : 'stderr'); });
    }
    child.on('error', (err) => { error = err; });
    child.on('close', (code, signal) => {
      if (done) return;
      done = true;
      let tests = null;
      if (summary) { try { tests = summary.finish(); } catch (err) { error ??= err; } }
      if (tests?.failed) error ??= Error(`${tests.failed} failing tests reported despite command exit status`);
      if (tests && tests.passed === 0) error ??= Error(`All ${tests.tests} tests were skipped; no test passed`);
      resolve({ code: code ?? 1, signal: signal ?? null, durationMs: Date.now() - start,
        ...(tests ? { tests } : {}), ...(error ? { error: error.message } : {}), passed: code === 0 && !signal && !error });
    });
  });
}
