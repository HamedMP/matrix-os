import { spawnSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { root, themeFile } from "./ds-theme.ts";
import { hookFile, isSource, relativeFile, validate } from "./ds-validate.ts";

function changedFiles() {
  const args = process.argv.slice(2);
  const paths = args.includes("--hook") ? [hookFile()] : args;
  const files = new Set<string>();
  for (const path of paths) {
    if (!path || !/\.(tsx?|css|json|md)$/.test(path)) continue;
    if (relativeFile(path).startsWith("../") || !statSync(path, { throwIfNoEntry: false })?.isFile()) continue;
    const file = relativeFile(realpathSync(path));
    if (file.startsWith("../") || file.split("/").includes("node_modules")) continue;
    files.add(file);
  }
  return [...files];
}

function run(tool: "fmt" | "lint", file: string) {
  const result = spawnSync(
    resolve(root, "node_modules/.bin/vp"),
    [tool, "--no-error-on-unmatched-pattern", resolve(root, file)],
    {
      cwd: root,
      encoding: "utf8",
    },
  );
  if (result.status === 0) return;
  const output = [result.status === null && result.error?.message, result.stdout, result.stderr]
    .filter(Boolean)
    .join("\n")
    .trim();
  return `${file} failed vp ${tool}\n${output}`;
}

const errors: string[] = [];
try {
  const files = changedFiles();
  for (const file of files) {
    const format = run("fmt", file);
    if (format) errors.push(format);
    if (/\.tsx?$/.test(file)) {
      const lint = run("lint", file);
      if (lint) errors.push(lint);
    }
  }
  const sources = files.filter((file) => isSource(file) || file === themeFile || file === "DESIGN.md");
  if (sources.length) errors.push(...(await validate(sources)));
} catch (error) {
  errors.push(error instanceof Error ? error.message : String(error));
}
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 2;
}
