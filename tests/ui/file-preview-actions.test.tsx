// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FilePreviewActions } from "../../packages/ui/src/files/FilePreviewActions";
import { ChatContextMenu } from "../../packages/ui/src/chat/ChatContextMenu";
afterEach(async () => {
  cleanup();
  // Radix restores focus on a deferred timer after unmount; let it run before jsdom is torn down.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
});
it("offers path copying and Files navigation with safe error feedback", async () => {
  const copyPath = vi.fn(async () => {});
  const openFiles = vi.fn().mockRejectedValueOnce(new Error("private location")).mockResolvedValue(undefined);
  render(<FilePreviewActions name="report.md" onCopyPath={copyPath} onOpenInFiles={openFiles}><div>Report</div></FilePreviewActions>);
  fireEvent.contextMenu(screen.getByText("Report"));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Copy path report.md" }));
  await waitFor(() => expect(copyPath).toHaveBeenCalled());
  await waitFor(() => expect(screen.getByRole("menuitem", { name: "Open in Files report.md" }).hasAttribute("data-disabled")).toBe(false));
  fireEvent.click(screen.getByRole("menuitem", { name: "Open in Files report.md" }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Could not open Files. Try again.");
  expect(screen.queryByText("private location")).toBeNull();
});
it("offers image actions only on right click with safe retry and completion feedback", async () => {
  const download = vi.fn(async () => {});
  const copy = vi.fn().mockRejectedValueOnce(new Error("private failure")).mockResolvedValue(undefined);
  render(<FilePreviewActions name="chart.png" onDownload={download} onCopyImage={copy}><img alt="Chart" src="blob:chart" /></FilePreviewActions>);
  expect(screen.queryByRole("button", { name: /Download|Copy image/ })).toBeNull();
  expect(screen.queryByRole("menuitem")).toBeNull();
  fireEvent.contextMenu(screen.getByRole("img", { name: "Chart" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Download chart.png" }));
  expect(download).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.getByRole("menuitem", { name: "Copy image chart.png" }).hasAttribute("data-disabled")).toBe(false));
  fireEvent.click(screen.getByRole("menuitem", { name: "Copy image chart.png" }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Could not copy image. Try again.");
  expect(screen.queryByText("private failure")).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "Copy image chart.png" }));
  expect(await screen.findByRole("status")).toHaveProperty("textContent", "Image copied");
});
it("disables duplicate actions while a native download is pending", async () => {
  const download = vi.fn();
  render(<FilePreviewActions name="chart.png" pending onDownload={download}><img alt="Chart" src="blob:chart" /></FilePreviewActions>);
  fireEvent.contextMenu(screen.getByRole("img", { name: "Chart" }));
  const item = await screen.findByRole("menuitem", { name: "Download chart.png" });
  expect(item.hasAttribute("data-disabled")).toBe(true);
  fireEvent.click(item);
  expect(download).not.toHaveBeenCalled();
});
it("lists every file action in a fixed order", async () => {
  const noop = vi.fn(async () => {});
  render(<FilePreviewActions name="a.ts" onOpenInSidebar={vi.fn()} onOpenInEditor={noop} onOpenInFiles={noop} onCopyFullPath={noop}
    onCopyPath={noop} onCopyImage={noop} onDownload={noop} onMoveToTrash={vi.fn()}><span>File</span></FilePreviewActions>);
  fireEvent.contextMenu(screen.getByText("File"));
  await screen.findByRole("menu");
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Open in sidebar", "Open in Editor", "Open in Files", "Copy full path", "Copy relative path", "Copy image", "Download", "Move to Trash",
  ]);
});
it("labels the relative copy as Copy path when no full path is offered", async () => {
  render(<FilePreviewActions name="a.ts" onCopyPath={vi.fn(async () => {})}><span>File</span></FilePreviewActions>);
  fireEvent.contextMenu(screen.getByText("File"));
  expect(await screen.findByRole("menuitem", { name: "Copy path a.ts" })).toBeTruthy();
});
it("copies the full path and reports Editor failures safely", async () => {
  const fullPath = vi.fn(async () => {});
  const editor = vi.fn().mockRejectedValue(new Error("/home/matrix/home secret"));
  render(<FilePreviewActions name="a.ts" onCopyFullPath={fullPath} onOpenInEditor={editor}><span>File</span></FilePreviewActions>);
  fireEvent.contextMenu(screen.getByText("File"));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Copy full path a.ts" }));
  await waitFor(() => expect(fullPath).toHaveBeenCalled());
  expect(await screen.findByRole("status")).toHaveProperty("textContent", "Path copied");
  fireEvent.click(screen.getByRole("menuitem", { name: "Open in Editor a.ts" }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Could not open Editor. Try again.");
});
it("opens in the sidebar and closes the menu", async () => {
  const sidebar = vi.fn();
  render(<FilePreviewActions name="a.ts" onOpenInSidebar={sidebar}><span>File</span></FilePreviewActions>);
  fireEvent.contextMenu(screen.getByText("File"));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Open in sidebar a.ts" }));
  expect(sidebar).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
});
it("takes precedence over the surrounding chat menu", async () => {
  render(<ChatContextMenu chatId="chat_1"><div><FilePreviewActions name="a.ts" onCopyPath={vi.fn(async () => {})}><span>File</span></FilePreviewActions></div></ChatContextMenu>);
  fireEvent.contextMenu(screen.getByText("File"));
  expect(await screen.findByRole("menuitem", { name: "Copy path a.ts" })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: /Copy chat ID/i })).toBeNull();
});
