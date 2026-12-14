import { z } from "zod";

/** The inner pages of a place's overview, as in the prototype: one set per kind of place. */
const View = z.enum(["overview", "work", "projects", "spaces", "accounts", "checkouts", "tabs", "computers", "docs"]);
export type View = z.infer<typeof View>;

export const viewSearch = (search: Record<string, unknown>): { view?: View | undefined } => {
  const parsed = View.safeParse(search["view"]);
  return parsed.success ? { view: parsed.data } : {};
};

export type PlaceKind = "all" | "computer" | "project" | "space";

export const pagesOf: Readonly<Record<PlaceKind, readonly { readonly value: View; readonly label: string }[]>> = {
  all: [
    { value: "overview", label: "Overview" },
    { value: "work", label: "Work" },
    { value: "projects", label: "Projects" },
    { value: "spaces", label: "Spaces" },
    { value: "accounts", label: "AI accounts" },
  ],
  computer: [
    { value: "overview", label: "Overview" },
    { value: "work", label: "Work" },
    { value: "projects", label: "Projects" },
    { value: "spaces", label: "Spaces" },
    { value: "accounts", label: "AI accounts" },
  ],
  project: [
    { value: "overview", label: "Overview" },
    { value: "work", label: "Work" },
    { value: "docs", label: "Docs" },
    { value: "checkouts", label: "Checkouts" },
  ],
  space: [
    { value: "overview", label: "Overview" },
    { value: "tabs", label: "Tabs" },
    { value: "projects", label: "Projects" },
    { value: "computers", label: "Computers" },
  ],
};

export const pageFor = (kind: PlaceKind, view: View | undefined): View =>
  view && pagesOf[kind].some((page) => page.value === view) ? view : "overview";
