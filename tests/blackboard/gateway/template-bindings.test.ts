// Spec 2797 → Data layer → Source rules ("project to the fields the view
// binds"). Faults caught: a block's owner-facing label (`label: "Apps"`) read
// as a field name, so every row reaches the block as `{}` (the Settings view's
// app grid drew 22 empty tiles); a filtered list keeping only the filter's
// field; a row action's `{{ id }}` dropped; a binding naming a field its
// source never returns, which draws nothing and passes validation; and any
// OS template shipping with one of those.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_OS_OPERATIONS, isAppOsOperationName } from "@matrix-os/contracts/app-os";
import { parseShape, type BlackboardView, type DataShape, type ViewNode } from "@matrix-os/contracts/blackboard";
import { boundFields, projectBound } from "../../../packages/gateway/src/blackboard/transforms.js";
import { createBlockCatalog, validateView } from "../../../packages/gateway/src/blackboard/validate.js";

const TEMPLATES = resolve(__dirname, "../../../home/shell-templates");
const catalog = createBlockCatalog();

function view(root: ViewNode, sources: BlackboardView["sources"]): BlackboardView {
  return { id: "view_01JFTEMP1ATEAAAAAAAAAAAAAA", kind: "app", name: "Test", apps: [], sources, root };
}

function templateFiles(dir = TEMPLATES): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return templateFiles(path);
    return name.endsWith(".json") && name !== "space.json" ? [path] : [];
  });
}

/** The row fields an operation declares, or null when it declares no row record. */
function declaredFields(op: string): string[] | null {
  if (!isAppOsOperationName(op)) return null;
  const declared = APP_OS_OPERATIONS[op].shape;
  if (!declared) return null;
  const shape: DataShape = parseShape(declared);
  if ((shape.kind !== "rows" && shape.kind !== "series") || shape.of.kind !== "record") return null;
  return Object.keys(shape.of.fields);
}

describe("bound-field projection", () => {
  const apps = { apps: { op: "apps.list" } } as BlackboardView["sources"];
  const row = { slug: "notes", name: "Notes", description: "Write things down", category: "productivity" };

  it("never reads a block's label as a field: the app grid keeps every field", () => {
    const fields = boundFields(view({ id: "n_apps", type: "app.grid", props: { label: "Apps" }, bind: { apps: "apps" },
      actions: { open: { op: "apps.open", input: { slug: "{{ slug }}" } } } }, apps));
    expect(projectBound([row], fields.get("apps"))).toEqual([row]);
  });

  it("keeps the rows a filtered list draws, not only the filter's field", () => {
    const fields = boundFields(view({ id: "n_dock", type: "app.shelf", bind: { apps: "apps | filter:category=productivity" } }, apps));
    expect(projectBound([row], fields.get("apps"))).toEqual([row]);
  });

  it("keeps the fields a list names and a row action reads, and drops the rest", () => {
    const fields = boundFields(view({ id: "n_list", type: "list", props: { label: "Apps", primary: "name" }, bind: { rows: "apps" },
      actions: { select: { op: "apps.open", input: { slug: "{{ slug }}" } } } }, apps));
    expect(projectBound([row], fields.get("apps"))).toEqual([{ slug: "notes", name: "Notes" }]);
  });
});

describe("bindings to fields a source does not return", () => {
  it("is a rule the validator enforces", () => {
    const usage = { usage: { op: "usage.summary" } } as BlackboardView["sources"];
    const wrong = view({ id: "n_spend", type: "usage.meter", props: { label: "Spend" }, bind: { used: "usage | sum:cost" } }, usage);
    expect(validateView(wrong, { catalog, author: "owner" })).toContainEqual(expect.objectContaining({ rule: "binding-field", nodeId: "n_spend" }));
    const right = view({ id: "n_spend", type: "usage.meter", props: { label: "Spend" }, bind: { used: "usage | sum:amount" } }, usage);
    expect(validateView(right, { catalog, author: "owner" }).filter((issue) => issue.rule === "binding-field")).toEqual([]);
  });
});

describe("OS templates", () => {
  const files = templateFiles();

  it("are all found", () => {
    expect(files.map((file) => relative(TEMPLATES, file)).sort()).toEqual(expect.arrayContaining(["settings.json", "chats.json", "suggested/money.json"]));
  });

  for (const file of files) {
    const name = relative(TEMPLATES, file);
    it(`${name} binds only fields its sources return, and its blocks receive them`, () => {
      const template = JSON.parse(readFileSync(file, "utf8")) as Omit<BlackboardView, "id">;
      const full = { apps: [], ...template, id: "view_01JFTEMP1ATEAAAAAAAAAAAAAA" } as BlackboardView;
      expect(validateView(full, { catalog, author: "owner" }).filter((issue) => issue.rule === "binding-field")).toEqual([]);
      const bound = boundFields(full);
      for (const [source, spec] of Object.entries(full.sources ?? {})) {
        const fields = bound.get(source);
        const declared = "op" in spec ? declaredFields(spec.op) : null;
        // A binding that only counts rows needs none of their fields.
        if (!fields || !declared || (fields !== "all" && fields.size === 0)) continue;
        const sample = Object.fromEntries(declared.map((field) => [field, `${field}-value`]));
        expect(projectBound([sample], fields), `${name}: ${source}`).not.toEqual([{}]);
      }
    });
  }
});
