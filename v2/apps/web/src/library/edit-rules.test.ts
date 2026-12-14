import { expect, it } from "vite-plus/test";

import { nameProblem } from "./edit-rules";

const projects = [
  { id: "prj_site", name: "matrix-site" },
  { id: "prj_app", name: "App" },
];

it("blocks an empty name and a name another project already uses", () => {
  expect(nameProblem("   ", projects)).toBe("empty");
  expect(nameProblem("  MATRIX-SITE ", projects)).toBe("taken");
  expect(nameProblem("app", projects, "prj_site")).toBe("taken");
  expect(nameProblem("studio", projects)).toBeNull();
});

it("lets a project keep or recase its own name", () => {
  expect(nameProblem("Matrix-Site", projects, "prj_site")).toBeNull();
  expect(nameProblem("Release day", [])).toBeNull();
});
