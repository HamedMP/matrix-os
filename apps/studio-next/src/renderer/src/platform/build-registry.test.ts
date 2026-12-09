import { describe, expect, it } from "vitest";
import { buildRegistry } from "./build-registry";
import type { FeatureRegistration } from "./feature";

const Glyph = () => null;
const mod = (feature: Partial<FeatureRegistration> & { id: string }) => ({ default: feature });

describe("buildRegistry", () => {
  it("orders rail items and keeps bottom items apart", () => {
    const registry = buildRegistry({
      "../features/b/index.ts": mod({ id: "b", rail: { label: "B", icon: Glyph, order: 20 } }),
      "../features/a/index.ts": mod({ id: "a", rail: { label: "A", icon: Glyph, order: 10 } }),
      "../features/s/index.ts": mod({ id: "s", rail: { label: "Settings", icon: Glyph, order: 1, position: "bottom" } }),
    });
    expect(registry.rail.map((item) => `${item.featureId}:${item.position}`)).toEqual(["s:bottom", "a:top", "b:top"]);
    expect(registry.problems).toEqual([]);
  });

  it("skips a feature whose id differs from its folder", () => {
    const registry = buildRegistry({ "../features/terminals/index.ts": mod({ id: "terminal" }) });
    expect(registry.features).toEqual([]);
    expect(registry.problems[0]).toContain("must equal the folder name");
  });

  it("keeps the first owner of a surface kind, command id or key binding", () => {
    const run = () => undefined;
    const registry = buildRegistry({
      "../features/a/index.ts": mod({ id: "a", surfaces: { terminal: { icon: Glyph, component: Glyph } }, commands: [{ id: "x.new", title: "X", keys: "mod+t", run }] }),
      "../features/b/index.ts": mod({ id: "b", surfaces: { terminal: { icon: Glyph, component: Glyph } }, commands: [{ id: "x.new", title: "X2", run }, { id: "y.new", title: "Y", keys: "MOD+T", run }] }),
    });
    expect(registry.surfaces.get("terminal")?.featureId).toBe("a");
    expect(registry.commands.map((command) => command.id)).toEqual(["x.new"]);
    expect(registry.problems).toHaveLength(3);
  });

  it("reports a module without a default registration", () => {
    const registry = buildRegistry({ "../features/empty/index.ts": {} });
    expect(registry.problems[0]).toContain("no default defineFeature");
  });
});
