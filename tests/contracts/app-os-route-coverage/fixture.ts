import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach } from "vitest";

export const REPOSITORY = resolve(import.meta.dirname, "../../..");

const temporary: string[] = [];
afterEach(async () => {
  await Promise.all(temporary.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A small repository. The two shared packages export `./paths` and import `#lib/*`, as their real manifests map such names. */
export async function fixture(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "app-os-routes-"));
  temporary.push(root);
  const manifest = JSON.stringify({ exports: { ".": "./src/index.ts", "./paths": "./src/paths.ts" }, imports: { "#lib/*": "./src/lib/*.ts" } });
  const all = { "packages/contracts/package.json": manifest, "packages/ui/package.json": manifest, ...files };
  for (const [path, source] of Object.entries(all)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), source);
  }
  return root;
}

/** The gateway file that creates and serves the root router. */
export const SERVER = "packages/gateway/src/server.ts";
export const serverSource = (source: string): string => `const app = new Hono(); serve({ fetch: app.fetch, port });\n${source}`;
