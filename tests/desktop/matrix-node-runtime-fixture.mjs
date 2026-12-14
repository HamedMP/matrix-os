import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const runtime = new URL("../../desktop/src/main/matrix-node/runtime.ts", import.meta.url);
// The Electron bundler accepts extensionless imports. Resolve them for the
// Node test runner so the tests can call the same runtime without bundling it.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return next(context.parentURL === runtime.href && specifier.startsWith("./") ? specifier + ".ts" : specifier, context);
  },
});
const { createDesktopMatrixNode } = await import(runtime.href);
hooks.deregister();

export const origin = "https://app.matrix-os.com";

export async function fixture(t, platformOrigin = origin) {
  const temp = await mkdtemp(join(tmpdir(), "matrix-node-runtime-"));
  const resources = join(temp, "resources");
  const resourceDir = join(resources, "matrix-node");
  const shared = join(temp, "Matrix Node");
  const controllers = [];
  t.after(async () => {
    await Promise.all(controllers.map(controller => controller.stop()));
    await rm(temp, { recursive: true, force: true });
  });
  await mkdir(resourceDir, { recursive: true });

  return {
    shared,
    profile(name) {
      return join(temp, name);
    },
    async bundle(binary) {
      await writeFile(join(resourceDir, "matrix-node"), binary);
      const cpu = process.arch === "arm64" ? "aarch64" : "x86_64";
      await writeFile(join(resourceDir, "matrix-node.json"), JSON.stringify({
        target: `${cpu}-unknown-linux-musl`,
        sha256: createHash("sha256").update(binary).digest("hex"),
        size: Buffer.byteLength(binary),
      }));
    },
    open(userData, owner, session = () => ({ owner, generation: 1, token: "fixture-token" })) {
      const controller = createDesktopMatrixNode({
        platform: "linux", resources, home: temp, origin: platformOrigin, userData,
        session,
      });
      controllers.push(controller);
      return controller;
    },
  };
}
