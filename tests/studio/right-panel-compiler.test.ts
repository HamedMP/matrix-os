// Fault (live on Web, 2026-12-09): the React Compiler cached a right-panel tab's count hook because the prop was
// named `use`, so "Changes 3" never appeared in the app while the unit tests (no compiler) passed. This compiles the
// real RightPanelHost.tsx with the compiler the shell uses and checks the count hook is called on every render.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const root = join(__dirname, "../..");
const shellRequire = createRequire(join(root, "shell/package.json"));

describe("RightPanelHost under the React Compiler", () => {
  it("never memoizes the tab count hook", () => {
    const babel = shellRequire("@babel/core") as typeof import("@babel/core");
    const source = readFileSync(join(root, "packages/ui/src/studio/shell/RightPanelHost.tsx"), "utf8");
    const out = babel.transformSync(source, {
      filename: "RightPanelHost.tsx",
      babelrc: false,
      configFile: false,
      plugins: [shellRequire.resolve("babel-plugin-react-compiler")],
      presets: [[shellRequire.resolve("@babel/preset-typescript"), { isTSX: true, allExtensions: true }]],
      parserOpts: { plugins: ["jsx", "typescript"] },
    })!.code ?? "";
    const tabCount = out.slice(out.indexOf("function TabCount"), out.indexOf("function", out.indexOf("function TabCount") + 10));
    expect(tabCount).toMatch(/useTabCount\(context\)/);
    // A memo cache in TabCount would mean the hook result is reused across renders.
    expect(tabCount).not.toMatch(/_c\(\d+\)/);
  });
});
