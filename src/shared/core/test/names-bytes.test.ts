import { FILE_LIMITS } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { checkYamlByteLimit, checkYamlTextBytes, measureUtf8Bytes } from '../src/file/bytes.ts';
import { findYamlNameCollisions, normalizeYamlFileName, normalizeYamlFileNames } from '../src/file/names.ts';

describe('REQ_YAML_TXT · names of YAML files', () => {
  it('accepts .yaml and .yml in any case, unchanged', () => {
    expect(normalizeYamlFileName('tasks.yaml')).toEqual({ ok: true, name: 'tasks.yaml', original: 'tasks.yaml', changed: false });
    expect(normalizeYamlFileName('Plan.YML')).toMatchObject({ ok: true, name: 'Plan.YML', changed: false });
    expect(normalizeYamlFileName('plan.part1.YaMl')).toMatchObject({ ok: true, name: 'plan.part1.YaMl' });
  });

  it('removes the final .txt of x.yaml.txt (any case), keeping the rest', () => {
    expect(normalizeYamlFileName('tasks.yaml.txt')).toEqual({ ok: true, name: 'tasks.yaml', original: 'tasks.yaml.txt', changed: true });
    expect(normalizeYamlFileName('plan.part2.YAML.TXT')).toMatchObject({ ok: true, name: 'plan.part2.YAML', changed: true });
    expect(normalizeYamlFileName('my plan.yml.Txt')).toMatchObject({ ok: true, name: 'my plan.yml' });
    expect(normalizeYamlFileName('x.yaml.txt.txt')).toMatchObject({ ok: true, name: 'x.yaml' });
  });

  it('quietly reads plain text as YAML: the name does not matter, the content decides', () => {
    expect(normalizeYamlFileName('notes.txt')).toEqual({ ok: true, name: 'notes.yaml', original: 'notes.txt', changed: true });
    expect(normalizeYamlFileName('PLAN.TXT')).toMatchObject({ ok: true, name: 'PLAN.yaml' });
    expect(normalizeYamlFileName('plan.part2.txt')).toMatchObject({ ok: true, name: 'plan.part2.yaml' });
    expect(normalizeYamlFileName('plan.json.txt')).toMatchObject({ ok: true, name: 'plan.json.yaml' });
  });

  it('refuses any other extension, and names that are only an extension', () => {
    expect(normalizeYamlFileName('plan.json')).toEqual({ ok: false, code: 'upload-extension', params: { name: 'plan.json' } });
    expect(normalizeYamlFileName('plan.docx')).toMatchObject({ ok: false, code: 'upload-extension' });
    expect(normalizeYamlFileName('plan.yaml.md')).toMatchObject({ ok: false, code: 'upload-extension' });
    expect(normalizeYamlFileName('.yaml')).toMatchObject({ ok: false, code: 'upload-extension' });
    expect(normalizeYamlFileName('.txt')).toMatchObject({ ok: false, code: 'upload-extension' });
    expect(normalizeYamlFileName('.yaml.txt')).toMatchObject({ ok: false, code: 'upload-extension' });
    expect(normalizeYamlFileName('')).toMatchObject({ ok: false, code: 'upload-extension' });
  });

  it('drops folders and spaces around, in NFC', () => {
    expect(normalizeYamlFileName('  C:\\Users\\ana\\Downloads\\tasks.yaml.txt ')).toMatchObject({ ok: true, name: 'tasks.yaml' });
    expect(normalizeYamlFileName('folder/sub/plan.yml')).toMatchObject({ ok: true, name: 'plan.yml' });
    expect(normalizeYamlFileName('move\u0301.yaml')).toMatchObject({ ok: true, name: 'mové.yaml'.normalize('NFC') });
  });

  it('detects names that collide after normalizing (without case)', () => {
    expect(findYamlNameCollisions(['tasks.yaml', 'TASKS.yaml.txt', 'other.yml', 'notes.txt'])).toEqual([['tasks.yaml', 'TASKS.yaml.txt']]);
    expect(findYamlNameCollisions(['tasks.yaml', 'tasks.txt'])).toEqual([['tasks.yaml', 'tasks.txt']]);
    expect(findYamlNameCollisions(['plan.part1.yaml', 'plan.part2.yaml'])).toEqual([]);
    expect(normalizeYamlFileNames(['plan.part1.yaml', 'PLAN.PART1.yaml.txt'])).toEqual({ ok: false, code: 'upload-name-collision', params: { name: 'PLAN.PART1.yaml.txt', other: 'plan.part1.yaml' } });
    expect(normalizeYamlFileNames(['plan.part1.yaml', 'notes.docx'])).toEqual({ ok: false, code: 'upload-extension', params: { name: 'notes.docx' } });
    expect(normalizeYamlFileNames(['plan.part1.yaml.txt', 'plan.part2.YML'])).toEqual({
      ok: true,
      files: [
        { name: 'plan.part1.yaml', original: 'plan.part1.yaml.txt', changed: true },
        { name: 'plan.part2.YML', original: 'plan.part2.YML', changed: false },
      ],
    });
  });
});

describe('REQ_LIMIT_YAML · bytes of the YAML', () => {
  const encoder = new TextEncoder();
  it('measures UTF-8 bytes like TextEncoder, without encoding', () => {
    for (const s of ['', 'plan: 1', 'naïve', '€ 100', 'Trip ✈️ to Rio 🏖️', 'a\u{1F600}b', '\ud800', 'x\udc00y', '\ud83d', 'mixed ñ € 😀 \ud800']) expect(measureUtf8Bytes(s), JSON.stringify(s)).toBe(encoder.encode(s).length);
    expect(measureUtf8Bytes('a')).toBe(1);
    expect(measureUtf8Bytes('ñ')).toBe(2);
    expect(measureUtf8Bytes('€')).toBe(3);
    expect(measureUtf8Bytes('😀')).toBe(4);
  });

  it('the limit is 64 MiB = 67 108 864 bytes, summed over every part, inclusive', () => {
    expect(FILE_LIMITS.yamlBytes).toBe(67_108_864);
    const exact = checkYamlByteLimit([
      { name: 'plan.part1.yaml', sizeBytes: 40_000_000 },
      { name: 'plan.part2.yaml', sizeBytes: 27_108_864 },
    ]);
    expect(exact).toEqual({ ok: true, totalBytes: 67_108_864, limitBytes: 67_108_864, overByBytes: 0, largest: 'plan.part1.yaml', invalidNames: [] });
    const over = checkYamlByteLimit([
      { name: 'plan.part1.yaml', sizeBytes: 40_000_000 },
      { name: 'plan.part2.yaml', sizeBytes: 27_108_865 },
    ]);
    expect(over).toMatchObject({ ok: false, totalBytes: 67_108_865, overByBytes: 1 });
    expect(checkYamlByteLimit([{ name: 'a.yaml', sizeBytes: -1 }])).toMatchObject({ ok: false, invalidNames: ['a.yaml'] });
    expect(checkYamlByteLimit([])).toMatchObject({ ok: true, totalBytes: 0, largest: '' });
  });

  it('multibyte characters count by their bytes, not by characters', () => {
    // 3 «€» are 9 bytes: within a limit of 9, over a limit of 8
    expect(checkYamlTextBytes([{ name: 'a.yaml', text: '€€€' }], 9)).toMatchObject({ ok: true, totalBytes: 9 });
    expect(checkYamlTextBytes([{ name: 'a.yaml', text: '€€€' }], 8)).toMatchObject({ ok: false, overByBytes: 1 });
    expect(
      checkYamlTextBytes(
        [
          { name: 'a.yaml', text: 'ñ' },
          { name: 'b.yaml', text: '😀' },
        ],
        6,
      ),
    ).toMatchObject({ ok: true, totalBytes: 6, largest: 'b.yaml' });
  });
});
