/** Rewrites data/schema/tasks.schema.json from the specification (npm run schema -w core) */
import { FILES } from '@plan/config';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildJsonSchema } from '../src/file/index.ts';

let dir = dirname(fileURLToPath(import.meta.url));
while (!existsSync(join(dir, 'data', FILES.examplesDir)) && dirname(dir) !== dir) dir = dirname(dir);
const folder = join(dir, 'data', FILES.schemaDir);
mkdirSync(folder, { recursive: true });
const out = join(folder, FILES.schemaFile);
writeFileSync(out, `${JSON.stringify(buildJsonSchema(), null, 2)}\n`);
console.log(`Written ${out}`);
