/** Rewrites data/schema/tasks.schema.json and the field reference of data/README.md from the specification (npm run schema -w core) */
import { FILES } from '@plan/config';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildJsonSchema, updateFormatManual } from '../src/file/index.ts';

let dir = dirname(fileURLToPath(import.meta.url));
while (!existsSync(join(dir, 'data', FILES.examplesDir)) && dirname(dir) !== dir) dir = dirname(dir);
const folder = join(dir, 'data', FILES.schemaDir);
mkdirSync(folder, { recursive: true });
const out = join(folder, FILES.schemaFile);
writeFileSync(out, `${JSON.stringify(buildJsonSchema(), null, 2)}\n`);
console.log(`Written ${out}`);
// AP2_DOC_SCHEMA: the field reference of the format manual comes from the same specification
const manual = join(dir, 'data', 'README.md');
if (existsSync(manual)) {
  writeFileSync(manual, updateFormatManual(readFileSync(manual, 'utf8')));
  console.log(`Written ${manual}`);
}
