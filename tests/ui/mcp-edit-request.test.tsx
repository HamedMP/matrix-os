// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { McpServerSummarySchema } from "@matrix-os/contracts/public-api/mcp";
import { McpEditRequestProvider, McpServerStatus, useMcpEditRequest } from "../../packages/ui/src/mcp-settings";
import { McpConnectionInventory } from "../../packages/ui/src/integrations/McpConnectionInventory";

// WS-2 3g.19 (requests/ws2-fid-settings-mcp-controls.md): Edit config opens the existing edit view for the server,
// i.e. its row in Connected services, expanded and scrolled into view. Without a page that lists connected servers
// there is nowhere to edit, so the button is hidden. Faults: Edit config that does nothing; one that opens the wrong
// row; a button offered where no edit view exists.
afterEach(cleanup);

const failed = McpServerSummarySchema.parse({ id: "pg", name: "postgres", host: null, status: "unavailable", enabled: true, toolCount: null, reason: "unreachable" });

function Status() {
  const edit = useMcpEditRequest();
  return <McpServerStatus coreToolCount={19} servers={[failed]} onRetry={vi.fn()} onEditConfig={edit?.open} />;
}
function Inventory() {
  const edit = useMcpEditRequest();
  return <McpConnectionInventory openRequest={edit?.request ?? null}
    entries={[{ kind: "mcp", id: "linear", name: "Linear", statusLabel: "Connected" }, { kind: "mcp", id: "pg", name: "postgres", statusLabel: "Degraded" }]}
    renderDetails={(entry) => <p>Edit {entry.name}</p>} />;
}

it("opens the server's row in Connected services from Edit config", () => {
  const scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView;
  render(<McpEditRequestProvider><Status /><Inventory /></McpEditRequestProvider>);
  expect(screen.queryByText("Edit postgres")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit config" }));
  expect(screen.getByText("Edit postgres")).toBeTruthy();
  expect(screen.queryByText("Edit Linear")).toBeNull();
  expect(scrollIntoView).toHaveBeenCalled();
  // Asking again after closing reopens it.
  fireEvent.click(screen.getByRole("button", { name: "Tools for postgres" }));
  expect(screen.queryByText("Edit postgres")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit config" }));
  expect(screen.getByText("Edit postgres")).toBeTruthy();
});

it("offers no Edit config without a page that can edit", () => {
  render(<Status />);
  expect(screen.queryByRole("button", { name: "Edit config" })).toBeNull();
});
