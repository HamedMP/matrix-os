// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BRAIN_CAPTURE_TEXT_MAX_BYTES, type BrainDetection } from "../../../packages/contracts/src/brain/index";
import { CaptureOverlay } from "../../../packages/ui/src/brain/CaptureOverlay";
import { isCaptureShortcut } from "../../../packages/ui/src/brain/use-brain-capture";

const stamp = () => ({ localDate: "2026-12-08", localTime: "09:15" });
const detection: BrainDetection = { people: ["Sara Kim"], tags: ["gifts"], dates: [{ text: "tomorrow", date: "2026-12-09" }], suggestedTarget: { kind: "note", path: "People/Sara Kim.md" } };

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal() { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function close() { this.removeAttribute("open"); };
  vi.useFakeTimers();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

function setup() {
  const detect = vi.fn(async () => detection);
  const onSubmit = vi.fn();
  const onClose = vi.fn();
  const onAsk = vi.fn();
  render(<CaptureOverlay client={{ captures: { detect, create: vi.fn(), undo: vi.fn() } }} onSubmit={onSubmit} onClose={onClose} onAsk={onAsk} stamp={stamp} />);
  const input = screen.getByRole("textbox", { name: "Capture text" });
  return { detect, onSubmit, onClose, onAsk, input };
}

describe("Brain CaptureOverlay", () => {
  it("⏎ closes first and saves to Today with the local date and time", () => {
    const h = setup();
    fireEvent.change(h.input, { target: { value: "Gift idea for Sara #gifts" } });
    fireEvent.keyDown(h.input, { key: "Enter" });
    expect(h.onClose).toHaveBeenCalledOnce();
    expect(h.onSubmit).toHaveBeenCalledWith({ text: "Gift idea for Sara #gifts", target: { kind: "daily" }, localDate: "2026-12-08", localTime: "09:15" });
    expect(h.onClose.mock.invocationCallOrder[0]).toBeLessThan(h.onSubmit.mock.invocationCallOrder[0]!);
    expect(h.onAsk).not.toHaveBeenCalled();
  });

  it("does nothing on ⏎ with empty text, and Esc closes without saving", () => {
    const h = setup();
    fireEvent.keyDown(h.input, { key: "Enter" });
    expect(h.onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(h.input, { key: "Escape" });
    expect(h.onClose).toHaveBeenCalledOnce();
    expect(h.onSubmit).not.toHaveBeenCalled();
  });

  it("shows detection chips after a 200 ms debounce and Tab switches to the suggested note", async () => {
    const h = setup();
    fireEvent.change(h.input, { target: { value: "Gift for Sara Kim tomorrow #gifts" } });
    act(() => { vi.advanceTimersByTime(199); });
    expect(h.detect).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(h.detect).toHaveBeenCalledWith({ text: "Gift for Sara Kim tomorrow #gifts", localDate: "2026-12-08" });
    expect(screen.getByText("#gifts")).toBeInTheDocument();
    expect(screen.getByText("Sara Kim")).toBeInTheDocument();
    expect(screen.getByText("tomorrow · 2026-12-09")).toBeInTheDocument();
    expect(screen.getByTestId("capture-target")).toHaveTextContent("Today");
    fireEvent.keyDown(h.input, { key: "Tab" });
    expect(screen.getByTestId("capture-target")).toHaveTextContent("Sara Kim");
    fireEvent.keyDown(h.input, { key: "Enter", metaKey: true });
    expect(h.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ target: { kind: "note", path: "People/Sara Kim.md" } }));
    expect(h.onAsk).toHaveBeenCalledWith("Gift for Sara Kim tomorrow #gifts");
  });

  it("keeps a native modal and formats Save and ask for Linux", () => {
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    try {
      setup();
      expect(screen.getByRole("dialog", { name: "Capture to Brain" }).tagName).toBe("DIALOG");
      expect(screen.getByText("Ctrl+Enter")).toBeInTheDocument();
    } finally {
      platform.mockRestore();
    }
  });

  it("saves new text to Today when the previously selected suggestion is stale", async () => {
    const h = setup();
    fireEvent.change(h.input, { target: { value: "Gift for Sara Kim tomorrow #gifts" } });
    await act(async () => { vi.advanceTimersByTime(200); });
    fireEvent.keyDown(h.input, { key: "Tab" });
    expect(screen.getByTestId("capture-target")).toHaveTextContent("Sara Kim");

    fireEvent.change(h.input, { target: { value: "Separate thought" } });
    fireEvent.keyDown(h.input, { key: "Enter" });

    expect(h.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ text: "Separate thought", target: { kind: "daily" } }));
  });

  it("keeps over-limit UTF-8 capture text available to edit", () => {
    const h = setup();
    const text = "é".repeat(4097);
    fireEvent.change(h.input, { target: { value: text } });
    fireEvent.keyDown(h.input, { key: "Enter" });

    expect(screen.getByRole("alert")).toHaveTextContent("Shorten this capture");
    expect(h.input).toHaveValue(text);
    expect(h.onSubmit).not.toHaveBeenCalled();
    expect(h.onClose).not.toHaveBeenCalled();
  });

  it("leaves native input unrestricted so an oversized ASCII draft can be shortened before saving", () => {
    const h = setup();
    const withinLimit = "x".repeat(BRAIN_CAPTURE_TEXT_MAX_BYTES);
    const fullDraft = `${withinLimit}ending`;
    expect(h.input).not.toHaveAttribute("maxlength");
    fireEvent.change(h.input, { target: { value: fullDraft } });
    fireEvent.keyDown(h.input, { key: "Enter" });
    expect(h.input).toHaveValue(fullDraft);
    expect(screen.getByRole("alert")).toHaveTextContent("Shorten this capture");
    expect(h.onSubmit).not.toHaveBeenCalled();

    fireEvent.change(h.input, { target: { value: withinLimit } });
    fireEvent.keyDown(h.input, { key: "Enter" });
    expect(h.onSubmit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: withinLimit }));
  });

  it("uses ⌘⇧C as the capture shortcut, not ⌘⇧Space", () => {
    expect(isCaptureShortcut({ key: "C", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false })).toBe(true);
    expect(isCaptureShortcut({ key: "c", metaKey: false, ctrlKey: true, shiftKey: true, altKey: false })).toBe(true);
    expect(isCaptureShortcut({ key: " ", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false })).toBe(false);
    expect(isCaptureShortcut({ key: "c", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false })).toBe(false);
  });
});
