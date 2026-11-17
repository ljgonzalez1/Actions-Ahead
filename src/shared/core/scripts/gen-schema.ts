/**
 * Rewrites schema/tasks.schema.json and the field reference of docs/format.md (both at the root of the
 * repository) from the specification of the format: npm run schema (from src/).
 */
import { FILES } from '@plan/config';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildJsonSchema, updateFormatManual } from '../src/file/index.ts';

let root = dirname(fileURLToPath(import.meta.url));
while (!existsSync(join(root, FILES.examplesDir)) && dirname(root) !== root) root = dirname(root);
if (!existsSync(join(root, FILES.examplesDir))) throw new Error(`No ${FILES.examplesDir}/ folder above ${fileURLToPath(import.meta.url)}: run this inside the repository`);
const folder = join(root, FILES.schemaDir);
mkdirSync(folder, { recursive: true });
const out = join(folder, FILES.schemaFile);
writeFileSync(out, `${JSON.stringify(buildJsonSchema(), null, 2)}\n`);
console.log(`Written ${out}`);
// The field reference of the format manual comes from the same specification
const manual = join(root, FILES.formatManual);
if (existsSync(manual)) {
  writeFileSync(manual, updateFormatManual(readFileSync(manual, 'utf8')));
  console.log(`Written ${manual}`);
}
