import { buildRegistry } from "./build-registry";

/** Every feature folder's index.ts, discovered at build time. Add a folder; never edit this file. */
const modules = import.meta.glob("../features/*/index.{ts,tsx}", { eager: true });

export const registry = buildRegistry(modules);
for (const problem of registry.problems) console.error(`[studio] feature registration: ${problem}`);
