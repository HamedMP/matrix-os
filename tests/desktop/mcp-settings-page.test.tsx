// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { settingsPages } from "@matrix-os/ui/settings";

// Parity with Web's Core MCP view (Figma 3g.19): Electron's MCP page starts with the Matrix MCP card (built-ins,
// connected-server status and failure cards), then servers and approvals. Fault (dev-build resolution d47a20e8d4):
// the card dropped from Electron while Web kept it, so Electron had no built-in switches or failure cards.
vi.mock("../../desktop/src/renderer/src/features/plugins/McpStatusPanel", () => ({ McpStatusPanel: () => <section aria-label="Matrix MCP" /> }));
vi.mock("../../desktop/src/renderer/src/features/plugins/McpServersSection", () => ({ default: () => <section aria-label="Servers" /> }));
vi.mock("../../desktop/src/renderer/src/features/plugins/ExternalMcpApprovalsSection", () => ({ default: () => <section aria-label="External" /> }));
vi.mock("../../desktop/src/renderer/src/features/settings/DesktopMcpApprovals", () => ({ default: () => <section aria-label="Approvals" /> }));

afterEach(cleanup);

it("puts the Matrix MCP card first on Electron's MCP page", async () => {
  const { ensureDesktopSettingsPages } = await import("../../desktop/src/renderer/src/features/settings/studio-settings-pages");
  ensureDesktopSettingsPages();
  const Page = await settingsPages.get("mcp")!.load();
  render(<Page />);
  expect(screen.getAllByRole("region").map((region) => region.getAttribute("aria-label"))).toEqual(["Matrix MCP", "Servers", "Approvals", "External"]);
});
