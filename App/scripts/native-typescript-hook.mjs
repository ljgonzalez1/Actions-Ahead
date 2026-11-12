/**
 * Native-test TypeScript transformer for Node 26+, which removed
 * --experimental-transform-types. Restrict the hook to local .ts/.tsx files;
 * ordinary dependencies, JavaScript modules and production builds are unchanged.
 * TypeScript is already a development dependency of the test image.
 */
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(new URL(url).pathname)) {
      return nextLoad(url, context);
    }
    const fileName = fileURLToPath(url);
    const source = readFileSync(fileName, 'utf8');
    const { outputText, diagnostics } = ts.transpileModule(source, {
      fileName,
      reportDiagnostics: true,
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ESNext,
        verbatimModuleSyntax: true,
        sourceMap: false,
      },
    });
    const errors = diagnostics?.filter((d) => d.category === ts.DiagnosticCategory.Error) ?? [];
    if (errors.length) {
      throw new Error(`TypeScript native test transform failed for ${fileName}: ${ts.formatDiagnosticsWithColorAndContext(errors, {
        getCurrentDirectory: () => process.cwd(),
        getCanonicalFileName: (name) => name,
        getNewLine: () => '\n',
      })}`);
    }
    return { format: 'module', source: outputText, shortCircuit: true };
  },
});
