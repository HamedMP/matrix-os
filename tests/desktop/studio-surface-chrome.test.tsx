// @vitest-environment jsdom
// D38 (interfaces.md): the Studio Chat tab hosts WorkTab through SurfaceChromeContext and renders the
// Figma 3b.2 subheader (`3036:826`): title, project · computer context, and WorkTab's own actions.
import React, { useLayoutEffect } from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useSurfaceChromeHost, type SurfaceChromeSpec } from "@desktop/renderer/src/features/desktop-shell/SurfaceChrome";
import { StudioSurfaceChrome } from "@desktop/renderer/src/features/studio/StudioSurfaceChrome";

afterEach(cleanup);

function Work({ chrome }: { chrome: SurfaceChromeSpec | null }) {
  const host = useSurfaceChromeHost();
  useLayoutEffect(() => {
    if (!host || !chrome) return;
    host.setChrome(chrome);
    return () => host.setChrome(null);
  }, [host, chrome]);
  // WorkTab hides its own Chat navigation and inspector gutters only when a host exists.
  return <div data-testid="work">{host ? "hosted" : "standalone"}</div>;
}

describe("Studio Chat tab chrome (D38)", () => {
  // Fault: Studio rendered WorkTab with no chrome host, so the tab showed the standalone Chat
  // navigation (a second sidebar) and no Studio subheader.
  it("gives WorkTab a chrome host and renders its title, actions and the project · computer context", () => {
    const chrome = { title: "Plan my week", rightActions: <button type="button">Show inspector</button> };
    render(<StudioSurfaceChrome fallbackTitle="Chat" context={["matrix-os", "Main computer"]}><Work chrome={chrome} /></StudioSurfaceChrome>);
    expect(screen.getByTestId("work")).toHaveTextContent("hosted");
    const header = screen.getByRole("group", { name: "Chat" });
    expect(header).toHaveTextContent("Plan my week");
    expect(header).toHaveTextContent("matrix-os · Main computer");
    expect(screen.getByRole("button", { name: "Show inspector" })).toBeInTheDocument();
  });

  it("shows the fallback title for a new draft and drops empty context parts", () => {
    render(<StudioSurfaceChrome fallbackTitle="New chat" context={[null, "Main computer"]}><Work chrome={null} /></StudioSurfaceChrome>);
    const header = screen.getByRole("group", { name: "Chat" });
    expect(header).toHaveTextContent("New chat");
    expect(header).toHaveTextContent("Main computer");
    expect(header).not.toHaveTextContent("·");
  });

  it("hides the title when WorkTab asks and keeps actions clear of an open inspector", () => {
    const chrome = { title: "Hidden", hideTitle: true, rightActions: <button type="button">Hide inspector</button>, actionsBeforeRightPane: true, rightPaneWidth: 320 };
    render(<StudioSurfaceChrome fallbackTitle="Chat" context={["kiki", "This Mac"]}><Work chrome={chrome} /></StudioSurfaceChrome>);
    const header = screen.getByRole("group", { name: "Chat" });
    expect(header).not.toHaveTextContent("Hidden");
    expect(header.style.right).toBe("320px");
  });
});
