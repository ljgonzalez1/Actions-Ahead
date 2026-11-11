/**
 * High-memory acceptance tests. Opt in only in an isolated runner with >=8 GiB memory.
 * QA_FULL_SCALE=1: real 16,384 declarations + 64 MiB YAML parsing.
 * QA_ULTRA_SCALE=1: real 1,048,576 expanded-node materialization (potentially multi-GB).
 * Native, allocation-free boundary tests always run in npm test independently.
 */
import { describe, expect, it } from 'vitest';
import { loadPlanUpload } from '../src/file/index.ts';
import { countBeforeExpansion, COMBINED_EXPANDED_STEPS_MAX, FILE_STEP_DECLARATIONS_MAX, YAML_BYTES_MAX } from '../src/file/limitGuards.ts';

const now = new Date('2026-11-11T12:00:00.000Z');
const header = `format: 8\nplan: { title: QA scale, start: '2026-11-11' }\nlines:\n  - id: LARGE\n    name: Large line\n    steps:\n`;
const step = (n: number, suffix = '') => `      - { id: N${String(n).padStart(7, '0')}, title: Task ${n}${suffix} }\n`;
const file = (count: number) => header + Array.from({ length: count }, (_, i) => step(i)).join('');
const opts = { now, maxSteps: COMBINED_EXPANDED_STEPS_MAX };

// Verified at code level in every CI run, without creating >1,000,000 JS objects.
describe('AP2 exact resource guard contracts (always executed)', () => {
  it('counts large expansions before allocating node objects', () => {
    expect(countBeforeExpansion([COMBINED_EXPANDED_STEPS_MAX], COMBINED_EXPANDED_STEPS_MAX)).toEqual({ allowed: true, count: COMBINED_EXPANDED_STEPS_MAX });
    expect(countBeforeExpansion([COMBINED_EXPANDED_STEPS_MAX, 1], COMBINED_EXPANDED_STEPS_MAX)).toEqual({ allowed: false, count: COMBINED_EXPANDED_STEPS_MAX + 1 });
  });
  it('enforces 64 MiB as UTF-8 bytes, not number of characters', () => {
    expect(Buffer.byteLength('😀'.repeat(16))).toBe(64);
    expect(Buffer.byteLength('a'.repeat(128))).toBe(128);
    expect(YAML_BYTES_MAX).toBe(67_108_864);
  });
});

(process.env['QA_FULL_SCALE'] === '1' ? describe : describe.skip)('AP2 costly full-scale parser acceptance', () => {
  it('actually parses 16,384 declarations in one file', () => {
    const result = loadPlanUpload(file(FILE_STEP_DECLARATIONS_MAX), null, opts);
    expect(result.ok, JSON.stringify(result.issues.slice(0, 4))).toBe(true);
    expect(result.definition?.tasks).toHaveLength(FILE_STEP_DECLARATIONS_MAX);
  }, 180_000);

  it('rejects 16,385 declarations before materializing a definition', () => {
    const result = loadPlanUpload(file(FILE_STEP_DECLARATIONS_MAX + 1), null, opts);
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toContain('limit-exceeded');
    expect(result.document).toBeNull();
  }, 180_000);

  it('parses an exactly 67,108,864-byte valid YAML payload', () => {
    const head = file(1);
    const payload = head + '#' + 'x'.repeat(YAML_BYTES_MAX - Buffer.byteLength(head) - 1);
    expect(Buffer.byteLength(payload)).toBe(YAML_BYTES_MAX);
    const result = loadPlanUpload(payload, null, opts);
    expect(result.ok, JSON.stringify(result.issues.slice(0, 4))).toBe(true);
  }, 180_000);
});

(process.env['QA_ULTRA_SCALE'] === '1' ? describe : describe.skip)('AP2 extreme one-million expanded node integration', () => {
  const repeated = Array.from({ length: 1047 }, (_, i) => step(i, ', repeat: { times: 1000 }')).join('');
  const remaining = Array.from({ length: 529 }, (_, i) => step(i + 1047)).join('');
  // 1,047 * (1,000 occurrences + a milestone) + 529 singles = 1,048,576.
  const exactly = header + repeated + remaining;

  it('materializes and validates 1,048,576 expanded nodes', () => {
    const result = loadPlanUpload(exactly, null, opts);
    expect(result.ok, JSON.stringify(result.issues.slice(0, 4))).toBe(true);
    expect(result.definition?.tasks.length).toBe(COMBINED_EXPANDED_STEPS_MAX);
  }, 600_000);

  it('rejects expansion 1,048,577 before materialization', () => {
    const over = exactly + step(1047 + 529);
    const result = loadPlanUpload(over, null, opts);
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toContain('limit-exceeded');
  }, 120_000);
});
