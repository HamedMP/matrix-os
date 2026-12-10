// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useWindowManager } from "../../shell/src/hooks/useWindowManager.js";
import { ShellRabbitsTab } from "../../shell/src/components/rabbits/RabbitsTab.js";

const { createClient } = vi.hoisted(() => ({ createClient: vi.fn(() => ({})) }));
vi.mock("@/stores/chat-context", () => ({ useChatContext: () => undefined }));
vi.mock("@matrix-os/ui/rabbits", async (original) => {
  const { useState } = await import("react");
  return {
    ...await original<typeof import("@matrix-os/ui/rabbits")>(),
    createRabbitsClient: createClient,
    RabbitsHome: ({ initialView }: { initialView: string }) => {
      const [view, setView] = useState(initialView);
      return <button type="button" onClick={() => setView("profile")}>{view}</button>;
    },
  };
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Web Hatch window", () => {
  it("reopens Hatch in the existing window while retaining its same-computer draft client", () => {
    vi.stubGlobal("React", React);
    const now = vi.spyOn(Date, "now").mockReturnValue(100);
    const { openWindow } = useWindowManager.getState();
    openWindow("Rabbits", "__rabbits__", 0);
    openWindow("New rabbit", "__rabbit-hatch__", 0);
    const hatch = useWindowManager.getState().windows.find(({ path }) => path === "__rabbit-hatch__")!;
    render(<ShellRabbitsTab windowId={hatch.id} initialView="hatch" />);

    fireEvent.click(screen.getByRole("button", { name: "hatch" }));
    expect(screen.getByRole("button", { name: "profile" })).toBeTruthy();
    now.mockReturnValue(200);
    act(() => openWindow("New rabbit", "__rabbit-hatch__", 0));

    expect(screen.getByRole("button", { name: "hatch" })).toBeTruthy();
    expect(createClient).toHaveBeenCalledOnce();
    expect(useWindowManager.getState().focusedWindowId).toBe(hatch.id);
    expect(useWindowManager.getState().windows).toHaveLength(2);
  });
});
