// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WebChatProjectPicker } from "../../shell/src/components/chat/WebChatProjectPicker.js";
import { projectContext } from "../../desktop/src/renderer/src/features/chat/canonical-project-context.js";

afterEach(cleanup);
const RAW_ID = "proj_9b281d89-728b-4dbe-afa9-7f354f29ebeb";

// Fault (QA :3890, fid-chat): before the project list loaded, the Studio context row showed the raw project id.
it.each([
  ["while the project list loads", { projects: [], loading: true, error: null, retry: vi.fn() }],
  ["when the list no longer has the project", { projects: [], loading: false, error: null, retry: vi.fn() }],
])("Web never shows a raw project id %s", (_case, projects) => {
  render(<WebChatProjectPicker projectId={RAW_ID} projects={projects as never} connected disabled={false} onSelect={vi.fn()} />);
  expect(document.body.textContent).not.toContain(RAW_ID);
  expect(document.body.textContent).toContain("Project");
});

it("Web shows the project's name once the list has it", () => {
  render(<WebChatProjectPicker projectId={RAW_ID} connected disabled={false} onSelect={vi.fn()}
    projects={{ projects: [{ id: RAW_ID, slug: "matrix-os", name: "matrix-os", kind: "git" }], loading: false, error: null, retry: vi.fn() } as never} />);
  expect(screen.getByText("matrix-os")).toBeTruthy();
});

it("Electron never labels a project by its raw id", () => {
  expect(projectContext(RAW_ID, [])?.projectName).toBe("Project");
  expect(projectContext(RAW_ID, [], "matrix-os")?.projectName).toBe("matrix-os");
});
