/**
 * Native-test TypeScript transformer for Node 26+, which removed
 * --experimental-transform-types. Restrict the hook to local .ts/.tsx files;
 * ordinary dependencies, JavaScript modules and production builds are unchanged.
 * esbuild is a pinned development dependency of the test image.
 */
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(new URL(url).pathname)) {
      return nextLoad(url, context);
    }
    const fileName = fileURLToPath(url);
    const source = readFileSync(fileName, 'utf8');
    const { code } = transformSync(source, {
      sourcefile: fileName,
      loader: fileName.endsWith('.tsx') ? 'tsx' : 'ts',
      format: 'esm',
      target: 'esnext',
      sourcemap: false,
    });
    return { format: 'module', source: code, shortCircuit: true };
  },
});
