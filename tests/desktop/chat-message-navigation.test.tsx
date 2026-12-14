// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MessageResponse } from "@desktop/renderer/src/components/conversation/message";
import { ConversationTranscript } from "@desktop/renderer/src/components/conversation/transcript";
import { messagePresentation } from "@desktop/renderer/src/features/chat/canonical-chat-message-presentation";
import { CanonicalChatMessageSchema, resolveChatMessageLink } from "@matrix-os/contracts";

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("classifies links consistently and rejects unsafe file and protocol inputs", () => {
  expect(resolveChatMessageLink("https://example.com")).toEqual({ kind: "web", url: "https://example.com/" });
  expect(resolveChatMessageLink("/home/matrix/home/reports/file.md:12")).toEqual({ kind: "file", path: "reports/file.md" });
  for (const input of ["javascript:alert(1)", "../secrets", "file:///etc/passwd", "https://user:password@example.com"]) expect(resolveChatMessageLink(input)).toBeNull();
});

it("routes web links and file references through separate Chat actions", () => {
  const openFile = vi.fn(() => true);
  const openWebLink = vi.fn(() => true);
  render(<MessageResponse copyText={vi.fn()} openFile={openFile} openWebLink={openWebLink}>
    {"[Website](https://example.com/docs) and [Report](reports/result.md)"}
  </MessageResponse>);
  fireEvent.click(screen.getByRole("link", { name: "Website" }));
  expect(openWebLink).toHaveBeenCalledWith("https://example.com/docs");
  expect(openFile).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("link", { name: "Report" }));
  expect(openFile).toHaveBeenCalledWith("reports/result.md");
});

it("hands off a remote Markdown image to the browser through the existing native bridge", () => {
  const invoke = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("operator", { invoke });
  render(<MessageResponse copyText={vi.fn()}>{"![Remote image](https://example.com/chart.png)"}</MessageResponse>);
  fireEvent.click(screen.getByRole("button", { name: "Open image Remote image" }));
  fireEvent.click(screen.getByRole("button", { name: "Open in browser" }));
  expect(invoke).toHaveBeenCalledWith("shell:open-external", { url: "https://example.com/chart.png" });
});

it("opens an automatic summary's exact Slack reply and preserves its thread context", () => {
  const openWebLink = vi.fn(() => true);
  const url = "https://app.slack.com/client/T123/C456/thread/C456-1795161601.000001/1795161602.000001";
  const message = CanonicalChatMessageSchema.parse({
    id: "msg_slack_summary", chatId: "chat_agent", seq: 2, role: "assistant", state: "committed",
    turnId: "cturn_slack_summary", runId: "run_slack_summary", createdAt: "2026-11-20T08:00:03.000Z",
    parts: [{ type: "text", text: "The release notes are ready." }, { type: "text", text: `\n\n[View Slack message](${url})` }],
  });
  render(<ConversationTranscript callbacks={{ copyText: vi.fn(), openWebLink }} turns={[{
    id: "cturn_slack_summary", startedAt: 1, endedAt: 2, active: false, work: [], final: messagePresentation(message, "final"),
  }]} />);
  const link = screen.getByRole("link", { name: "View Slack message" });
  expect(link.getAttribute("href")).toBe(url);
  fireEvent.click(link);
  expect(openWebLink).toHaveBeenCalledExactlyOnceWith(url);
});

it("turns a local Markdown image into File Preview navigation instead of a broken image", () => {
  const openFile = vi.fn(() => true);
  render(<MessageResponse copyText={vi.fn()} openFile={openFile}>{"![Generated whale](data/chat-artifacts/whale.png)"}</MessageResponse>);
  expect(screen.queryByRole("img", { name: "Generated whale" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Preview image Generated whale" }));
  expect(openFile).toHaveBeenCalledWith("data/chat-artifacts/whale.png");
});

it("renders a local Markdown image using the authenticated loader", async () => {
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:chart"), revokeObjectURL: vi.fn() }));
  const loadFileImage = vi.fn(async () => new Blob(["png"], { type: "image/png" }));
  const openFile = vi.fn(() => true);
  render(<MessageResponse copyText={vi.fn()} openFile={openFile} loadFileImage={loadFileImage}>{"![Chart](apps/ai-adoption/chart-light.png)"}</MessageResponse>);
  expect(await screen.findByRole("img", { name: "Chart" })).toBeTruthy();
  expect(loadFileImage).toHaveBeenCalledWith("apps/ai-adoption/chart-light.png");
  fireEvent.click(screen.getByRole("button", { name: "Open image Chart" }));
  fireEvent.click(screen.getByRole("button", { name: "Open Chart in File Preview" }));
  expect(openFile).toHaveBeenCalledWith("apps/ai-adoption/chart-light.png");
});

it("launches a catalog-backed app directory rather than treating it as a passive folder", () => {
  const openApp = vi.fn(() => true);
  const openFile = vi.fn(() => true);
  render(<MessageResponse copyText={vi.fn()} openFile={openFile} openApp={openApp}
    resolveApp={(path) => resolveChatMessageLink(path)?.kind === "file" && path === "~/apps/ai-adoption" ? { name: "AI Adoption" } : null}>
    {"Open `~/apps/ai-adoption`; inspect `apps/ai-adoption/src/App.tsx`."}
  </MessageResponse>);
  fireEvent.click(screen.getByRole("button", { name: "Open app AI Adoption" }));
  expect(openApp).toHaveBeenCalledWith("~/apps/ai-adoption");
  expect(openFile).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Open App.tsx" }));
  expect(openFile).toHaveBeenCalledWith("apps/ai-adoption/src/App.tsx");
});

it.each(["[Chart](apps/ai-adoption/chart.png)", "`apps/ai-adoption/chart.png`"])("shows an image reference inline: %s", async (markdown) => {
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:chart"), revokeObjectURL: vi.fn() }));
  const loadFileImage = vi.fn(async () => new Blob(["png"], { type: "image/png" }));
  render(<MessageResponse copyText={vi.fn()} openFile={vi.fn()} loadFileImage={loadFileImage}>{markdown}</MessageResponse>);
  expect(await screen.findByRole("img")).toBeTruthy();
  expect(loadFileImage).toHaveBeenCalledWith("apps/ai-adoption/chart.png");
});

it("shows a retryable image failure instead of loading forever", async () => {
  const loadImage = vi.fn(async () => { throw new Error("Missing"); });
  render(<ConversationTranscript callbacks={{ copyText: vi.fn(), loadImage }} turns={[{
    id: "turn", startedAt: 1, endedAt: 2, active: false, work: [],
    user: { kind: "message", id: "message", role: "user", phase: "final", markdown: "", copyText: "", timestamp: 1,
      content: [{ kind: "image", id: "attachment", label: "Image.png", src: "/api/files/blob?path=uploads/image.png" }],
    },
  }]} />);
  fireEvent.click(await screen.findByRole("button", { name: "Retry Image.png" }));
  expect(loadImage).toHaveBeenCalledTimes(2);
});

it("preserves the persisted run root for app resolution and launch without remounting on equivalent roots", () => {
  const resolveApp = vi.fn(() => ({ name: "Chart" }));
  const openApp = vi.fn(() => true);
  const props = () => ({ callbacks: { copyText: vi.fn(), resolveApp, openApp }, turns: [{
    id: "turn", startedAt: 1, endedAt: 2, active: false, work: [],
    executionRoot: { kind: "worktree" as const, projectId: "project_1", worktreeId: "wt_1" },
    final: { kind: "message" as const, id: "assistant", role: "assistant" as const, phase: "final" as const, markdown: "`~/apps/chart`", copyText: "", timestamp: 2 },
  }] });
  const { rerender } = render(<ConversationTranscript {...props()} />);
  const button = screen.getByRole("button", { name: "Open app Chart" });
  rerender(<ConversationTranscript {...props()} />);
  expect(screen.getByRole("button", { name: "Open app Chart" })).toBe(button);
  fireEvent.click(button);
  expect(openApp).toHaveBeenCalledWith("~/apps/chart", { kind: "worktree", projectId: "project_1", worktreeId: "wt_1" });
});

it("opens an attached file using its owner reference instead of its display label", () => {
  const openAttachment = vi.fn(() => true);
  render(<ConversationTranscript callbacks={{ copyText: vi.fn(), openAttachment }} turns={[{
    id: "turn", startedAt: 1, endedAt: 2, active: false, work: [],
    user: { kind: "message", id: "message", role: "user", phase: "final", markdown: "", copyText: "", timestamp: 1,
      content: [{ kind: "reference", id: "attachment", referenceKind: "file", label: "Report.pdf", path: "uploads/report.pdf" }],
    },
  }]} />);
  fireEvent.click(screen.getByRole("button", { name: "Preview Report.pdf" }));
  expect(openAttachment).toHaveBeenCalledWith("uploads/report.pdf");
});

it("renders assistant artifacts and opens their owner reference in File Preview", () => {
  const openAttachment = vi.fn(() => true);
  render(<ConversationTranscript callbacks={{ copyText: vi.fn(), openAttachment }} turns={[{
    id: "turn", startedAt: 1, endedAt: 2, active: false, work: [],
    final: { kind: "message", id: "assistant", role: "assistant", phase: "final", markdown: "", copyText: "", timestamp: 2,
      content: [
        { kind: "image", id: "image", label: "Generated.png", src: "/api/file-previews/content?kind=home&path=data%2Fimage.png", path: "data/image.png" },
        { kind: "reference", id: "report", referenceKind: "file", label: "Report.pdf", path: "data/report.pdf" },
      ],
    },
  }]} />);
  expect(screen.getByRole("button", { name: "Open image Generated.png" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Preview Report.pdf" }));
  expect(openAttachment).toHaveBeenCalledWith("data/report.pdf");
});

it("shows a glare image placeholder while image generation is running", () => {
  render(<ConversationTranscript callbacks={{ copyText: vi.fn() }} turns={[{
    id: "turn", startedAt: Date.now(), endedAt: Date.now(), active: true,
    work: [{
      kind: "activity-group", id: "generation", activities: [{
        id: "image-generation", kind: "image_generation", state: "running", label: "Generating image",
      }],
    }],
  }]} />);
  const placeholder = screen.getByRole("status", { name: "Generating image" });
  expect(placeholder.className).toContain("image-generation-glare");
  expect(placeholder.getAttribute("data-state")).toBe("running");
});

it("preserves the source root when opening an absolute message file link", () => {
  const openFile = vi.fn(() => true);
  const path = "/home/matrix/home/apps/games/chess/src/App.tsx";
  render(<MessageResponse copyText={vi.fn()} openFile={openFile}>{`[App.tsx](${path})`}</MessageResponse>);
  fireEvent.click(screen.getByRole("link", { name: "App.tsx" }));
  expect(openFile).toHaveBeenCalledWith(path);
});

it("does not treat package names or API members as local files", () => {
  const openFile = vi.fn(() => true);
  render(<MessageResponse copyText={vi.fn()} openFile={openFile}>{"Uses `chess.js` and `MatrixOS.db`; see `src/main.ts`."}</MessageResponse>);
  expect(screen.queryByRole("button", { name: "Open chess.js" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Open MatrixOS.db" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open main.ts" }));
  expect(openFile).toHaveBeenCalledWith("src/main.ts");
});

it("keeps file links mounted when navigation callbacks refresh", () => {
  const previous = vi.fn(() => true);
  const current = vi.fn(() => true);
  const { rerender } = render(<MessageResponse copyText={vi.fn()} openFile={previous}>{"[App.tsx](src/App.tsx)"}</MessageResponse>);
  const link = screen.getByRole("link", { name: "App.tsx" });
  rerender(<MessageResponse copyText={vi.fn()} openFile={current}>{"[App.tsx](src/App.tsx)"}</MessageResponse>);
  expect(screen.getByRole("link", { name: "App.tsx" })).toBe(link);
  fireEvent.click(link);
  expect(current).toHaveBeenCalledWith("src/App.tsx");
  expect(previous).not.toHaveBeenCalled();
});

it("preserves a bot workspace root when resolving and opening its app artifact", () => {
  const resolveApp = vi.fn(() => ({ name: "Bot Chart" }));
  const openApp = vi.fn(() => true);
  const root = { kind: "bot_workspace" as const, botId: "bot_abcdefgh" };
  render(<ConversationTranscript callbacks={{ copyText: vi.fn(), resolveApp, openApp }} turns={[{
    id: "turn_bot", startedAt: 1, endedAt: 2, active: false, work: [], executionRoot: root,
    final: { kind: "message", id: "assistant", role: "assistant", phase: "final", markdown: "`apps/chart`", copyText: "", timestamp: 2 },
  }]} />);
  fireEvent.click(screen.getByRole("button", { name: "Open app Bot Chart" }));
  expect(resolveApp).toHaveBeenCalledWith("apps/chart", root);
  expect(openApp).toHaveBeenCalledWith("apps/chart", root);
});

it("opens bare file names listed under the directory that introduces them", () => {
  const openFile = vi.fn(() => true);
  render(<MessageResponse copyText={vi.fn()} openFile={openFile}>
    {"Files are in `specs/2709-actor-bound-execution/`:\n\n- `spec.md`\n- **`research.md`**: findings\n- `plan.md` and `tasks.md`"}
  </MessageResponse>);
  fireEvent.click(screen.getByRole("button", { name: "Open spec.md" }));
  expect(openFile).toHaveBeenLastCalledWith("specs/2709-actor-bound-execution/spec.md");
  fireEvent.click(screen.getByRole("button", { name: "Open research.md" }));
  expect(openFile).toHaveBeenLastCalledWith("specs/2709-actor-bound-execution/research.md");
  fireEvent.click(screen.getByRole("button", { name: "Open plan.md" }));
  expect(openFile).toHaveBeenLastCalledWith("specs/2709-actor-bound-execution/plan.md");
  // Only the name that leads an item is a listing entry; later mentions stay prose.
  expect(screen.queryByRole("button", { name: "Open tasks.md" })).toBeNull();
});

it("resolves listed file names against a home directory and a nested list's own directory", () => {
  const openFile = vi.fn(() => true);
  render(<MessageResponse copyText={vi.fn()} openFile={openFile}>
    {"Moved from `old/notes/` to `~/dev/demo/specs`:\n\n- `plan.md`\n- `packages/ui/`:\n  - `SharedAppViewer.tsx`"}
  </MessageResponse>);
  fireEvent.click(screen.getByRole("button", { name: "Open plan.md" }));
  expect(openFile).toHaveBeenLastCalledWith("~/dev/demo/specs/plan.md");
  fireEvent.click(screen.getByRole("button", { name: "Open SharedAppViewer.tsx" }));
  expect(openFile).toHaveBeenLastCalledWith("packages/ui/SharedAppViewer.tsx");
});

it("keeps listed names as plain code when no directory introduces the list", () => {
  const openFile = vi.fn(() => true);
  render(<MessageResponse copyText={vi.fn()} openFile={openFile}>
    {"Dependencies:\n\n- `chess.js`\n- `MatrixOS.db`\n\nSee `src/`.\n\nUnrelated paragraph.\n\n- `notes.md`"}
  </MessageResponse>);
  for (const name of ["chess.js", "MatrixOS.db", "notes.md"]) {
    expect(screen.queryByRole("button", { name: `Open ${name}` })).toBeNull();
    expect(screen.getByText(name).tagName).toBe("CODE");
  }
});

it("treats a trailing slash as a directory, even with a dot or a single segment", () => {
  const openFile = vi.fn(() => true);
  render(<MessageResponse copyText={vi.fn()} openFile={openFile}>
    {"Compare `docs/` with `releases/v1.2/`:\n\n- `plan.md`\n\nSettings live in `system/`:\n\n- `theme.json`"}
  </MessageResponse>);
  fireEvent.click(screen.getByRole("button", { name: "Open plan.md" }));
  expect(openFile).toHaveBeenLastCalledWith("releases/v1.2/plan.md");
  fireEvent.click(screen.getByRole("button", { name: "Open theme.json" }));
  expect(openFile).toHaveBeenLastCalledWith("system/theme.json");
});
