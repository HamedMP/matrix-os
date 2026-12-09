// @vitest-environment jsdom
// Outcome (D38, Figma 3b.2 `3036:826`): in Web Studio the Chat tab has exactly one subheader, rendered by
// the host with the title, "project · computer" and the surface's actions, the same markup as Electron.
// Faults detected: no subheader (or two), a stale title after the surface changes it, a subheader left
// behind with the previous chat's actions after the surface unmounts.
import React, { useEffect } from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useWebChatTabChromeHost, type WebChatTabChromeSpec } from "@/components/chat/web-chat-tab-chrome";
import { WebStudioChatChrome } from "@/components/studio/WebStudioChatChrome";

afterEach(() => cleanup());

function Surface({ spec }: { spec: WebChatTabChromeSpec | null }) {
  const host = useWebChatTabChromeHost();
  useEffect(() => {
    host?.setChrome(spec);
    return () => host?.setChrome(null);
  }, [host, spec]);
  return <div>chat body</div>;
}

const subheaders = () => screen.queryAllByRole("group", { name: "Chat" });

describe("Web Studio Chat subheader (D38)", () => {
  it("renders the surface's title, project · computer and actions in one subheader", () => {
    const spec = { title: "Fix CI", context: "matrix-os · Main computer", rightActions: <button type="button">Files</button> };
    render(<WebStudioChatChrome><Surface spec={spec} /></WebStudioChatChrome>);
    expect(subheaders()).toHaveLength(1);
    const header = subheaders()[0]!;
    expect(header).toHaveTextContent("Fix CI");
    expect(header).toHaveTextContent("matrix-os · Main computer");
    expect(screen.getByRole("button", { name: "Files" })).toBeInTheDocument();
    expect(screen.getByText("chat body")).toBeInTheDocument();
  });

  it("follows a changed title and falls back to New chat when the surface clears it", () => {
    const { rerender } = render(<WebStudioChatChrome><Surface spec={{ title: "First" }} /></WebStudioChatChrome>);
    rerender(<WebStudioChatChrome><Surface spec={{ title: "Second" }} /></WebStudioChatChrome>);
    expect(subheaders()[0]).toHaveTextContent("Second");
    rerender(<WebStudioChatChrome><Surface spec={null} /></WebStudioChatChrome>);
    expect(subheaders()[0]).toHaveTextContent("New chat");
    expect(subheaders()[0]).not.toHaveTextContent("Second");
  });

  it("drops the previous surface's actions when it unmounts", () => {
    const spec = { title: "Fix CI", rightActions: <button type="button">Files</button> };
    const { rerender } = render(<WebStudioChatChrome><Surface spec={spec} /></WebStudioChatChrome>);
    rerender(<WebStudioChatChrome><div>empty</div></WebStudioChatChrome>);
    expect(screen.queryByRole("button", { name: "Files" })).toBeNull();
  });
});
