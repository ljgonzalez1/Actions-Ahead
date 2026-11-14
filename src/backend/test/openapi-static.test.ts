import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseYaml } from '../../shared/core/src/file/yaml.ts';

// Checks of openapi.yaml that need no server (openapi.test.ts checks it against the running API).
// The other test reads the file with toJS(), which keeps the last of two keys with the same name:
// a schema written twice would silently replace the first one.
const here = dirname(fileURLToPath(import.meta.url));
const text = readFileSync(join(here, '..', 'openapi', 'openapi.yaml'), 'utf8');

describe('openapi.yaml as a file', () => {
  it('is one YAML document without errors (duplicate keys included)', () => {
    const parsed = parseYaml(text);
    expect(parsed.problems.map((p) => `${p.line ?? '?'}: ${p.kind} ${p.detail}`)).toEqual([]);
    expect(parsed.documents).toBe(1);
  });

  it('every $ref points to a schema or a response that exists', () => {
    const spec = parseYaml(text).doc?.toJS() as { components: { schemas: Record<string, unknown>; responses: Record<string, unknown> } };
    const missing = [...text.matchAll(/\$ref: '#\/components\/(schemas|responses)\/([A-Za-z0-9_]+)'/g)].filter(([, kind, name]) => !(name! in (kind === 'schemas' ? spec.components.schemas : spec.components.responses))).map(([ref]) => ref);
    expect(missing).toEqual([]);
  });
});
