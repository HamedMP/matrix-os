import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_OS_OPERATIONS } from "../../packages/contracts/src/app-os/operations";
import { PUBLIC_API_BINDINGS } from "../../packages/contracts/src/public-api/bindings";

// Exercise the installed build tool's actual matcher. A copied regex could
// silently stop protecting us after an electron-vite upgrade.
function installedStaticImportMatcher(): RegExp {
  const chunks = resolve("desktop/node_modules/electron-vite/dist/chunks");
  for (const file of readdirSync(chunks).filter((name) => name.endsWith(".js"))) {
    const source = readFileSync(resolve(chunks, file), "utf8");
    const declaration = source.match(/^const ESMStaticImportRe = \/(.*)\/([a-z]+);$/m);
    if (declaration) return new RegExp(declaration[1], declaration[2]);
  }
  throw new Error("Review the installed electron-vite ESM shim before updating this guard");
}

describe("Electron ESM shim compatibility", () => {
  it("keeps public binding and operation titles from being parsed as static imports", () => {
    const matcher = installedStaticImportMatcher();
    const unsafe: string[] = [];
    for (const [table, entries] of Object.entries({ BINDINGS: PUBLIC_API_BINDINGS, OPERATIONS: APP_OS_OPERATIONS })) {
      for (const [name, entry] of Object.entries(entries)) {
        if (!("title" in entry)) continue;
        matcher.lastIndex = 0;
        if (matcher.test(JSON.stringify(entry, null, 2))) unsafe.push(`${table}.${name}`);
      }
    }
    expect(Object.keys(PUBLIC_API_BINDINGS).length).toBeGreaterThan(0);
    expect(unsafe).toEqual([]);
  });
});
