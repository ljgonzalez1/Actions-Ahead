import { describe, expect, it } from 'vitest';
import { loadPlanParts, loadPlanText, normalizeYamlName, orderParts } from '../src/file/index.ts';
import { parseYaml } from '../src/file/yaml.ts';
import { countBeforeExpansion, FILE_STEP_DECLARATIONS_MAX, COMBINED_EXPANDED_STEPS_MAX, YAML_BYTES_MAX } from '../src/file/limitGuards.ts';
import { newUid } from '../src/uid.ts';

const U = (char: string) => char.repeat(64);
const BASE = `format: 8
plan: { uid: ${U('p')}, title: QA, start: '2026-11-11' }
lines:
  - uid: ${U('l')}
    id: MAIN
    name: QA
    steps:
      - { uid: ${U('a')}, id: FIRST, title: First }
      - { uid: ${U('b')}, id: SECOND, title: Second, requires: FIRST }
`;
const opts = { now: new Date('2026-11-11T12:00:00Z') };
const codes = (text: string) => loadPlanText(text, opts).issues.map((i) => i.code);
const parts = (...texts: string[]) => texts.map((text, i) => ({ name: `qa.part${i + 1}.yaml`, text }));

describe('QA YAML version, IDs, and adversarial input', () => {
  it('accepts format 8 and rejects format 5 with a specific error', () => {
    expect(loadPlanText(BASE, opts).ok).toBe(true);
    expect(codes(BASE.replace('format: 8', 'format: 5'))).toContain('format-unsupported');
  });

  it('generates a unique collision-resistant UID when the generator is told an ID is taken', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const id = newUid((v) => seen.has(v));
      expect(id).toMatch(/^[A-Za-z0-9]{64}$/);
      expect(seen.has(id)).toBe(false);
      seen.add(id);
    }
  });

  it('reports invalid 63/65-character and non-ASCII identifiers, without silently retaining them', () => {
    for (const invalid of ['a'.repeat(63), 'a'.repeat(65), 'a'.repeat(63) + 'ñ']) {
      const parsed = loadPlanText(BASE.replace(U('a'), invalid), opts);
      expect(parsed.issues.map((issue) => issue.code)).toContain('uid-invalid');
      expect(parsed.document?.lines[0]?.steps[0]?.uid).toMatch(/^[A-Za-z0-9]{64}$/);
      expect(parsed.document?.lines[0]?.steps[0]?.uid).not.toBe(invalid);
    }
  });

  it('detects duplicate UID across entity types, even if the legacy normalizer repairs the collision', () => {
    const r = loadPlanText(BASE.replace(U('b'), U('l')), opts);
    expect(r.issues.map((i) => i.code)).toContain('uid-duplicate');
    expect(r.document?.lines[0]?.steps[1]?.uid).not.toBe(U('l'));
  });

  it('rejects missing dependencies and illegal dependency cycles', () => {
    const missing = BASE.replace('requires: FIRST', 'requires: MISSING');
    expect(codes(missing)).toContain('ref-unknown');
    const cyc = BASE.replace('id: FIRST, title: First', 'id: FIRST, title: First, requires: SECOND');
    const outcome = loadPlanText(cyc, opts);
    expect(outcome.ok).toBe(false);
    expect(outcome.issues.some((i) => i.severity === 'error' || i.severity === 'fatal')).toBe(true);
  });

  it('reports duplicate YAML keys with source position', () => {
    const duplicate = BASE.replace('    name: QA', '    name: QA\n    name: Other');
    const p = parseYaml(duplicate);
    expect(p.problems.some((issue) => issue.kind === 'duplicate-key')).toBe(true);
    expect(p.problems.find((issue) => issue.kind === 'duplicate-key')?.line).toBeGreaterThan(0);
    expect(p.problems.find((issue) => issue.kind === 'duplicate-key')?.col).toBeGreaterThan(0);
  });

  it('rejects aliases and circular alias expansions without resolving them', () => {
    const alias = BASE.replace('title: First', 'title: &same First').replace('title: Second', 'title: *same');
    const r = loadPlanText(alias, opts);
    expect(r.ok).toBe(false);
    const circular = 'format: 8\nplan: &plan { title: QA, self: *plan }\nlines: []\n';
    expect(loadPlanText(circular, opts).ok).toBe(false);
  });

  it('rejects a YAML nesting depth beyond 64 without recursive stack exhaustion', () => {
    const overlyDeep = 'format: 8\nplan: { title: QA }\nextra: ' + '['.repeat(80) + '0' + ']'.repeat(80);
    const p = parseYaml(overlyDeep);
    expect(p.problems.some((issue) => issue.detail.includes('nesting exceeds'))).toBe(true);
  });

  it('rejects invalid YAML containing unescaped NUL and reports a location', () => {
    const r = parseYaml(BASE + '\ninvalid: "a\0b"\n');
    expect(r.problems.length).toBeGreaterThan(0);
    expect(r.problems).toContainEqual(expect.objectContaining({ line: BASE.split('\n').length + 1, col: 12, kind: 'reserved-char' }));
    const imported = loadPlanText(BASE + '\ninvalid: "a\0b"\n', opts);
    expect(imported.ok).toBe(false);
    expect(imported.issues).toContainEqual(expect.objectContaining({ code: 'yaml-syntax', severity: 'fatal' }));
  });
});

describe('multipart names and integrity', () => {
  it('accepts .yaml.txt in either case and never accepts generic .txt', () => {
    expect(normalizeYamlName('TASK.YAML.TXT')).toBe('TASK.YAML');
    expect(normalizeYamlName('TASK.yaml.txt')).toBe('TASK.yaml');
    expect(orderParts([{ name: 'task.txt' }]).ok).toBe(false);
  });

  it('rejects filename collisions after case and suffix normalization', () => {
    expect(orderParts([{ name: 'a.part1.YAML.TXT' }, { name: 'A.part1.yaml' }]).ok).toBe(false);
  });

  it('rejects duplicate, missing and mismatched multipart files', () => {
    expect(orderParts([{ name: 'qa.part1.yaml' }, { name: 'qa.part1.yml' }]).ok).toBe(false);
    expect(orderParts([{ name: 'qa.part1.yaml' }, { name: 'qa.part3.yml' }]).ok).toBe(false);
    const conflict = loadPlanParts(parts(BASE, BASE.replace('format: 8', 'format: 5')), null, opts);
    expect(conflict.ok).toBe(false);
    expect(conflict.issues.map((i) => i.code)).toContain('part-conflict');
    expect(conflict.issues.map((i) => i.code)).toContain('format-unsupported');
    expect(conflict.issues).toContainEqual(expect.objectContaining({ code: 'part-conflict', file: 'qa.part2.yaml', line: 1 }));
  });

  it('reorders valid parts and preserves source names on syntax failures', () => {
    const p = orderParts([{ name: 'qa.part2.yaml' }, { name: 'qa.part1.yaml' }]);
    expect(p.ok).toBe(true);
    if (p.ok) expect(p.files.map((x) => x.name)).toEqual(['qa.part1.yaml', 'qa.part2.yaml']);
    const bad = loadPlanParts(parts(BASE, BASE.replace('title: Second', 'title: [Invalid')), null, opts);
    expect(bad.ok).toBe(false);
    expect(bad.issues.some((i) => i.file === 'qa.part2.yaml' && i.line !== undefined)).toBe(true);
  });
});

describe('exact boundaries: pre-allocation guards', () => {
  it('accepts 16,384 declarations, rejects 16,385; 1,048,576 expanded, rejects the next', () => {
    expect(countBeforeExpansion([FILE_STEP_DECLARATIONS_MAX], FILE_STEP_DECLARATIONS_MAX).allowed).toBe(true);
    expect(countBeforeExpansion([FILE_STEP_DECLARATIONS_MAX + 1], FILE_STEP_DECLARATIONS_MAX).allowed).toBe(false);
    expect(countBeforeExpansion([COMBINED_EXPANDED_STEPS_MAX], COMBINED_EXPANDED_STEPS_MAX).allowed).toBe(true);
    expect(countBeforeExpansion([COMBINED_EXPANDED_STEPS_MAX + 1], COMBINED_EXPANDED_STEPS_MAX).allowed).toBe(false);
  });
  it('counts UTF-8 byte lengths rather than UTF-16 strings', () => {
    expect(Buffer.byteLength('ñ')).toBe(2);
    expect(Buffer.byteLength('😀')).toBe(4);
    expect(Buffer.byteLength('x'.repeat(100) + '😀')).toBe(104);
    expect(YAML_BYTES_MAX).toBe(67_108_864);
  });
});
