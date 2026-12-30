// vitest.config.ts resolves "kysely-pglite" here. PGlite runs initdb on every cold start (about 3s);
// restoring the bytes of one empty, freshly initialized database gives the same engine in about 0.6s.
// Only create() without arguments changes. Production code never imports this file.
import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import * as original from "../../node_modules/kysely-pglite/dist/index.js";

export * from "../../node_modules/kysely-pglite/dist/index.js";

const root = resolve(import.meta.dirname, "../..");
let snapshot: Promise<Blob> | undefined;

// The resolved path names the exact PGlite version and build, so an upgrade never reads an old image.
function cacheFile(): string {
  const library = realpathSync(join(root, "node_modules/kysely-pglite/dist/index.js"));
  const engine = realpathSync(createRequire(library).resolve("@electric-sql/pglite"));
  return join(root, "node_modules/.cache/matrix-pglite", `${createHash("sha256").update(engine).digest("hex").slice(0, 16)}.tar`);
}

async function loadSnapshot(): Promise<Blob> {
  const file = cacheFile();
  try {
    return new Blob([await readFile(file)]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const template = await original.KyselyPGlite.create();
  let image: Blob;
  try {
    image = await template.client.dumpDataDir("none");
  } finally {
    await template.client.close();
  }
  // Workers can race here; each writes its own file and the rename is atomic.
  const temporary = `${file}.${randomUUID()}.tmp`;
  await mkdir(join(file, ".."), { recursive: true });
  try {
    await writeFile(temporary, Buffer.from(await image.arrayBuffer()), { flag: "wx" });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
  return image;
}

export class KyselyPGlite extends original.KyselyPGlite {
  static override async create(...args: Parameters<typeof original.KyselyPGlite.create>) {
    if (args.length > 0) return original.KyselyPGlite.create(...args);
    snapshot ??= loadSnapshot().catch((error: unknown) => {
      snapshot = undefined;
      throw error;
    });
    return original.KyselyPGlite.create({ loadDataDir: await snapshot });
  }
}
