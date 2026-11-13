/** Bounded streaming parser for Node TAP/spec and Vitest test summaries.
 * Separate channels prevent stdout/stderr chunks from corrupting each other's lines.
 * Multiple child summaries are aggregated instead of silently keeping only the last.
 */
import { StringDecoder } from 'node:string_decoder';
const clean = text => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r/g, '');
const integer = (n) => Number.isSafeInteger(n) && n >= 0;
export class TestSummary {
  constructor() {
    this.channels = new Map();
    this.line = ''; // Legacy inspection of the default channel; remains bounded.
    this.node = {};
    this.entries = [];
    this.invalid = null;
  }
  record(value) {
    if (!integer(value.tests) || value.tests === 0 ||
        ![value.passed, value.failed, value.skipped].every(integer) ||
        value.tests !== value.passed + value.failed + value.skipped) {
      this.invalid ??= Error('No complete, consistent test summary was produced');
      return;
    }
    this.entries.push(value);
  }
  flushNode() {
    if (!Object.keys(this.node).length) return;
    this.record({ format:'node', tests:this.node.tests ?? 0,
      passed:this.node.pass ?? 0, failed:this.node.fail ?? 0,
      skipped:(this.node.skipped ?? 0) + (this.node.cancelled ?? 0), suites:this.node.suites ?? 0 });
    this.node = {};
  }
  lineIn(input) {
    const s = clean(input).trim();
    const pair = /^(?:#\s*|ℹ\s*)(tests|pass|fail|skipped|cancelled|suites)\s+(\d+)(?:\s|$)/.exec(s);
    if (pair) {
      if (pair[1] === 'tests' && this.node.tests !== undefined) this.flushNode();
      this.node[pair[1]] = Number(pair[2]);
      return;
    }
    const vitest = /^Tests\s+(.+)$/.exec(s);
    if (vitest) {
      const counts = { passed: 0, failed: 0, skipped: 0 };
      const words = vitest[1];
      for (const [, n, label] of words.matchAll(/(\d+)\s+(passed|failed|skipped|todo|pending)/gi)) {
        const target = /todo|pending|skipped/i.test(label) ? 'skipped' : label.toLowerCase();
        counts[target] += Number(n);
      }
      const total = /\((\d+)\)\s*$/.exec(words)?.[1];
      if (total !== undefined && +total >= counts.passed + counts.failed + counts.skipped) {
        this.record({ format:'vitest', tests:+total, ...counts,
          skipped:counts.skipped + (+total - counts.passed - counts.failed - counts.skipped), suites:null });
      }
    }
  }
  push(chunk, channel = 'stdout') {
    let state = this.channels.get(channel);
    if (!state) {
      state = { decoder:new StringDecoder('utf8'), line:'' };
      this.channels.set(channel,state);
    }
    const input = state.decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    for (const char of input) {
      if (char === '\n') { this.lineIn(state.line); state.line = ''; }
      else if (state.line.length < 32768) state.line += char;
    }
    if (channel === 'stdout') this.line = state.line;
  }
  finish() {
    for (const state of this.channels.values()) {
      state.line += state.decoder.end();
      if (state.line) this.lineIn(state.line);
    }
    this.flushNode();
    if (this.invalid || !this.entries.length) throw Error('No complete, consistent test summary was produced');
    if (this.entries.length === 1) return { ...this.entries[0] };
    const counts = { format:'multiple', tests:0, passed:0, failed:0, skipped:0, suites:0 };
    for (const entry of this.entries) {
      for (const key of ['tests','passed','failed','skipped']) counts[key] += entry[key];
      if (entry.suites === null) counts.suites = null;
      else if (counts.suites !== null) counts.suites += entry.suites;
    }
    if (!integer(counts.tests) || !integer(counts.passed) || !integer(counts.failed) ||
        !integer(counts.skipped) || counts.tests !== counts.passed + counts.failed + counts.skipped)
      throw Error('No complete, consistent test summary was produced');
    return counts;
  }
}
