import { readFileSync } from "node:fs";
import { test, expect } from "vite-plus/test";
import type { ComponentMeta } from "../packages/ui/src/meta.ts";
import { readDesign, renderTheme } from "./ds-theme.ts";
import { createValidator, reconcile, themeDrift, isUiFile } from "./ds-validate.ts";

const action: ComponentMeta = {
  component: "Action",
  aliases: ["Shortcut", "section"],
  replaces: ["button"],
  whenNotToUse: [{ when: "Long label", why: "Space is limited", instead: "Shorten it" }],
  limits: { maxLabelChars: 4, maxPerView: { prop: "tone", value: "major", max: 1 } },
  allowedClasses: ["m-2", "mt-*"],
  allowedStyles: ["width"],
  example: "<Action>Save</Action>",
};
const design = readDesign();
const scan = await createValidator(design, [action]);

for (const name of ["bad.tsx", "classes.ts", "styles.css"]) {
  test(`only flagged lines violate design rules in ${name}`, () => {
    const source = readFileSync(new URL(`./fixtures/ds/${name}`, import.meta.url), "utf8");
    const expected = source.split("\n").flatMap((line, i) => {
      const match = /\/\/ flag ([\w-]+)/.exec(line);
      return match ? [[i + 1, match[1]]] : [];
    });
    expect(scan(name, source).map(({ line, rule }) => [line, rule])).toEqual(expected);
  });
}

test("raw elements are allowed inside primitives and metadata explains violations", () => {
  const jsx = "const a = <button>Go</button>";
  expect(scan("packages/ui/src/components/action.tsx", jsx)).toEqual([]);
  expect(scan("apps/web/src/app.tsx", jsx)[0]?.message).toContain("Action");
  expect(scan("app.tsx", "const x = <Action>Too long</Action>")[0]?.message).toMatch(/Space is limited.*Shorten it/);
});

test("suggestions prioritize exact matches, distinguish tints and disclose ambiguity", () => {
  const hint = (color: string) => scan("example.css", `p { color: ${color}; }`)[0]?.message;
  expect(hint("#3b82f6")).toContain("status-working");
  expect(hint("#3b82f6")).not.toContain("tint");
  expect(hint("#3b82f61a")).toContain("status-working-tint");
  expect(hint("oklch(62.3% 0.198 259.8)")).toContain("status-working");
  expect(hint("oklch(62.3% 0.214 259.8)")).not.toContain("status-working");
  expect(hint("hsl(0 0% 100%)")).toMatch(/background.*card.*popover.*choose by job/);
  expect(hint("rgb(255 0 255)")).not.toMatch(/status-|brand|choose by job/);
});

test("theme drift follows design changes and cannot be baselined", () => {
  const css = renderTheme(design);
  expect(themeDrift(design, css)).toEqual([]);
  const changed = structuredClone(design);
  changed.colors.light.chrome = "#abcdef";
  const findings = themeDrift(changed, css);
  expect(findings[0]?.rule).toBe("theme-drift");
  expect(reconcile(findings, { "packages/ui/src/styles/theme.css|theme-drift|": 1 }).errors).toEqual(findings);
});

test("baseline counts identical source lines across moves and shrinks without accepting additions", () => {
  const line = '  "bg-surface-base",';
  const findings = scan("a.ts", `export const x = [\n\n${line}\n${line}\n];`);
  const key = `a.ts|unknown-token|${line.trim()}`;
  expect(reconcile(findings, { [key]: 1 }).errors.map((f) => f.line)).toEqual([4]);
  const stale = reconcile(findings, { [key]: 3, "old.ts|raw-color|gone": 1 });
  expect(stale.remaining).toEqual({ [key]: 2 });
  expect(stale.stale).toHaveLength(2);
  expect(stale.errors).toEqual([]);
});

test("only production UI sources are scanned by the workspace validator", () => {
  expect(isUiFile("apps/web/src/app.tsx")).toBe(true);
  for (const name of ["theme.css", "button.meta.ts", "app.spec.tsx", "a.test.ts", "__tests__/a.ts"]) {
    expect(isUiFile(`packages/ui/src/${name}`)).toBe(false);
  }
  expect(isUiFile("scripts/fixtures/ds/bad.tsx")).toBe(false);
});
