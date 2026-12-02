import { resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

/** Type errors of a default app's code against the one declaration of `window.MatrixOS`. */
function errorsOf(code: string): string[] {
  const file = resolve(__dirname, "../../home/apps/_shared/__type-check__.ts");
  const options: ts.CompilerOptions = { strict: true, noEmit: true, types: [], target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists } = host;
  host.fileExists = (path) => path === file || fileExists(path);
  host.getSourceFile = (path, ...rest) => path === file
    ? ts.createSourceFile(path, `import type { MatrixOSSubscribeName, MatrixOSSystem } from "./matrix-os";\ndeclare const os: MatrixOSSystem;\n${code}`, ts.ScriptTarget.ES2022) : getSourceFile(path, ...rest);
  return ts.getPreEmitDiagnostics(ts.createProgram([file], options, host)).map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, "\n"));
}

it("subscribes to one operation, so its input and events are those of that operation", () => {
  expect(errorsOf(`void os.subscribe("terminal.events", {}, { onEvent(event) { event.seq.toFixed(); } });`)).toEqual([]);
  const several = errorsOf(`declare const name: MatrixOSSubscribeName;\nvoid os.subscribe(name, {}, {});`);
  expect(several).toHaveLength(1);
  expect(several[0]).toMatch(/not assignable to parameter of type 'never'/);
}, 60_000);
