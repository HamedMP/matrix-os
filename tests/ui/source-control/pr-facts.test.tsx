// @vitest-environment jsdom
// The Review shelf's `pr` fact from packages/ui (t14m, ENG-761): fid-shell calls useStudioPrFacts(computer, folders)
// on both hosts. Faults detected: one gateway call per item instead of one batch, a stale answer kept forever (a
// merge never auto-settles) or refetched on every render, a computer with no gateway or a failed / off-contract
// answer showing a PR instead of none, and a host that never wires the gateway route.
import React from "react";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetStudioPrFactsForTests, setStudioPrFactsLoader, useStudioPrFacts } from "../../../packages/ui/src/source-control/pr-facts.js";
import { rightPanelTabs, studioCommands, tabSurfaces } from "../../../packages/ui/src/studio/index.js";
import { registerWebSourceControlStudio } from "../../../shell/src/components/source-control/register-source-control-studio.js";
import { registerDesktopSourceControlStudio } from "../../../desktop/src/renderer/src/features/source-control/register-source-control-studio.js";

const PR = { state: "open", number: 7, title: "Wait for close", url: "https://github.com/o/r/pull/7" };
const CHECKOUT = { root: "projects/sample", repositoryRoot: "projects/sample", head: "1".repeat(40), githubRepository: "o/r" };
const answer = (folders: readonly string[], prFor: (folder: string) => unknown) => ({
  facts: folders.map((folder) => ({ folder, branch: "fix-ci", checkout: CHECKOUT, pr: prFor(folder) })),
});

function Facts({ computerId, folders, cacheScope }: { computerId: string | null; folders: string[]; cacheScope?: string }) {
  const facts = useStudioPrFacts(computerId, folders, cacheScope);
  return <ul>{folders.map((folder) => <li key={folder} data-folder={folder} data-branch={facts.get(folder)?.branch}>{facts.get(folder)?.pr?.state ?? "none"}</li>)}</ul>;
}
const stateOf = (folder: string) => document.querySelector(`[data-folder='${folder}']`)?.textContent;

beforeEach(() => resetStudioPrFactsForTests());
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); rightPanelTabs.clear(); tabSurfaces.clear(); studioCommands.clear(); });

describe("useStudioPrFacts", () => {
  it("asks once for all folders and gives each its PR, none while loading and none where there is no PR", async () => {
    let release!: () => void;
    const loader = vi.fn((_computer: string, folders: readonly string[]) => new Promise<unknown>((done) => {
      release = () => done(answer(folders, (folder) => (folder === "/h/a" ? PR : null)));
    }));
    setStudioPrFactsLoader(loader);
    render(<Facts computerId="computer:primary" folders={["/h/a", "/h/b", "/h/a"]} />);
    expect(stateOf("/h/a")).toBe("none");
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(1));
    expect(loader.mock.calls[0]).toEqual(["computer:primary", ["/h/a", "/h/b"]]);
    release();
    await waitFor(() => expect(stateOf("/h/a")).toBe("open"));
    expect(stateOf("/h/b")).toBe("none");
    expect(document.querySelector('[data-folder="/h/b"]')?.getAttribute("data-branch")).toBe("fix-ci");
  });

  it("passes home-relative folders through as given and keys the answer by them", async () => {
    const loader = vi.fn(async (_computer: string, folders: readonly string[]) => answer(folders, () => PR));
    setStudioPrFactsLoader(loader);
    render(<Facts computerId="computer:primary" folders={["projects/matrix-os", "", "../escape"]} />);
    await waitFor(() => expect(stateOf("projects/matrix-os")).toBe("open"));
    expect(loader.mock.calls[0]![1]).toEqual(["", "projects/matrix-os"]);
  });

  it("shares the answer across components for a minute, then asks again (so a merge shows)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let state = "open";
    const loader = vi.fn(async (_computer: string, folders: readonly string[]) => answer(folders, () => ({ ...PR, state })));
    setStudioPrFactsLoader(loader);
    const first = render(<Facts computerId="computer:primary" folders={["/h/a"]} />);
    await waitFor(() => expect(stateOf("/h/a")).toBe("open"));
    first.unmount();
    render(<Facts computerId="computer:primary" folders={["/h/a"]} />);
    expect(stateOf("/h/a")).toBe("open");
    expect(loader).toHaveBeenCalledTimes(1);
    cleanup();
    state = "merged";
    vi.setSystemTime(Date.now() + 61_000);
    render(<Facts computerId="computer:primary" folders={["/h/a"]} />);
    await waitFor(() => expect(stateOf("/h/a")).toBe("merged"));
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("reads no loader, no gateway for the computer, a failed call and an off-contract answer as no PR", async () => {
    render(<Facts computerId="computer:primary" folders={["/h/a"]} />);
    expect(stateOf("/h/a")).toBe("none");
    cleanup();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setStudioPrFactsLoader((computer) => (computer === "local" ? null : Promise.reject(new Error("offline"))));
    render(<><Facts computerId="local" folders={["/l/a"]} /><Facts computerId="computer:primary" folders={["/h/x"]} /></>);
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(stateOf("/l/a")).toBe("none");
    expect(stateOf("/h/x")).toBe("none");
    cleanup();
    resetStudioPrFactsForTests();
    setStudioPrFactsLoader(async (_computer, folders) => answer(folders, () => ({ ...PR, url: "https://evil.example/pull/7" })));
    render(<Facts computerId="computer:primary" folders={["/h/y"]} />);
    await waitFor(() => expect(warn.mock.calls.length).toBeGreaterThan(1));
    expect(stateOf("/h/y")).toBe("none");
    warn.mockRestore();
  });

  it("does not reuse a PR fact for a different account with the same slot and folder", async () => {
    let active = true;
    const loader = vi.fn(async (_computer: string, folders: readonly string[]) => answer(folders, () => active ? PR : null));
    setStudioPrFactsLoader(loader);
    const props = { computerId: "computer:primary", folders: ["/h/a"] };
    const host = render(<Facts {...props} cacheScope="owner-a" />);
    await waitFor(() => expect(stateOf("/h/a")).toBe("open"));
    active = false;
    host.rerender(<Facts {...props} cacheScope="owner-b" />);
    expect(stateOf("/h/a")).toBe("none");
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
    expect(stateOf("/h/a")).toBe("none");
  });
});

describe("PR facts on both hosts", () => {
  it("Web asks this page's gateway for a Matrix computer, never for This computer", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify(answer(JSON.parse(String(init?.body)).folders, () => PR)), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    registerWebSourceControlStudio({ openTab: vi.fn(), openSettings: vi.fn() });
    render(<><Facts computerId="computer:primary" folders={["/home/u/projects/a/repo"]} /><Facts computerId="local" folders={["/Users/u/a"]} /><Facts computerId="computer:other" folders={["/home/other/projects/b/repo"]} /></>);
    await waitFor(() => expect(stateOf("/home/u/projects/a/repo")).toBe("open"));
    expect(stateOf("/Users/u/a")).toBe("none");
    expect(stateOf("/home/other/projects/b/repo")).toBe("none");
    const prCalls = fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/api/studio/source-control/pr-facts"));
    expect(prCalls).toHaveLength(1);
    expect(prCalls[0]![1]).toMatchObject({ method: "POST", credentials: "include" });
    expect(JSON.parse(String(prCalls[0]![1]!.body))).toEqual({ folders: ["/home/u/projects/a/repo"] });
  });

  it("Electron asks the selected computer's gateway only", async () => {
    const { useConnection } = await import("../../../desktop/src/renderer/src/stores/connection.js");
    const { createApiClient } = await import("../../../desktop/src/renderer/src/lib/api.js");
    const { DESKTOP_REQUEST_SESSION_HEADER } = await import("../../../desktop/src/shared/request-session.js");
    const send = vi.fn(async (_url: string, init?: RequestInit) =>
      new Response(JSON.stringify(answer(JSON.parse(String(init?.body)).folders, () => ({ ...PR, state: "merged" })))));
    useConnection.setState({
      runtimeSlot: "second", authGeneration: 7,
      api: createApiClient({ baseUrl: "https://studio.test", getRuntimeSlot: () => "primary", fetchFn: send }),
    });
    registerDesktopSourceControlStudio({ openTab: vi.fn(), openSettings: vi.fn() });
    render(<><Facts computerId="computer:second" folders={["/home/u/a"]} /><Facts computerId="computer:primary" folders={["/home/u/b"]} /></>);
    await waitFor(() => expect(stateOf("/home/u/a")).toBe("merged"));
    expect(stateOf("/home/u/b")).toBe("none");
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toBe("https://studio.test/api/studio/source-control/pr-facts?runtime=second");
    expect(new Headers(send.mock.calls[0]![1]?.headers).get(DESKTOP_REQUEST_SESSION_HEADER)).toBe('[7,"second"]');
  });
});
