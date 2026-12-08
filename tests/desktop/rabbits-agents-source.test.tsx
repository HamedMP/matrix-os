// @vitest-environment gateway-renderer
import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rabbitInventoryCount } from "../../packages/ui/src/rabbits/use-rabbits.js";
import RabbitsTab, { useDesktopRabbitsSource } from "../../desktop/src/renderer/src/features/rabbits/RabbitsTab";
import { createApiClient } from "../../desktop/src/renderer/src/lib/api";
import { DESKTOP_REQUEST_SESSION_HEADER, desktopRequestSessionKey } from "../../desktop/src/shared/request-session";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import { createRabbitPublicApiHarness, OWNER } from "../gateway/rabbits/support.js";

// User outcome (Agents 3c.1, Electron Desktop): the Rabbits badge and the embedded gallery come from ONE session-bound
// inventory subscription, and the gallery shows no second Rabbits navigation inside Agents.

function setupApi(fetch: (url: string, init?: RequestInit) => Promise<Response>) {
  const fetchFn = vi.fn(fetch);
  const api = createApiClient({ baseUrl: "https://app.matrix-os.com/vm/alice", getRuntimeSlot: () => "primary", fetchFn });
  return { api, fetchFn };
}

function AgentsLike() {
  const rabbits = useDesktopRabbitsSource();
  const badge = rabbitInventoryCount(rabbits.inventory);
  return <div>
    <span data-testid="badge">{badge.state === "unavailable" ? "" : String(badge.count)}</span>
    <RabbitsTab source={rabbits} navigation="none" />
  </div>;
}

afterEach(() => { cleanup(); useConnection.setState(useConnection.getInitialState(), true); });

describe("Electron Agents Rabbits source (3c.1)", () => {
  it("shares the selected build computer’s SDK inventory between the badge and the embedded tab", async () => {
    const gateway = await createRabbitPublicApiHarness();
    try {
      await gateway.createAgent(OWNER, "Build rabbit", 1);
      const session = { runtimeSlot: "build", authGeneration: 1 };
      const { api, fetchFn } = setupApi(async (input, init) => {
        const url = new URL(input);
        if (url.searchParams.get("runtime") !== "build" || !url.pathname.startsWith("/vm/alice/api/v1/rabbits.")
          || new Headers(init?.headers).get(DESKTOP_REQUEST_SESSION_HEADER) !== desktopRequestSessionKey(session)) {
          return new Response(null, { status: 404 });
        }
        return gateway.request(url.pathname.slice("/vm/alice".length), init);
      });
      useConnection.setState({ status: "signed-in", api, userId: "user_1", platformHost: "https://app.matrix-os.com", ...session });
      render(<AgentsLike />);
      await waitFor(() => expect(screen.getByTestId("badge").textContent).toBe("2"));
      expect(await screen.findByRole("button", { name: /^Build rabbit/ })).toBeTruthy();
      const listCalls = fetchFn.mock.calls.filter(([url]) => new URL(url).pathname.endsWith("/api/v1/rabbits.list"));
      expect(listCalls).toHaveLength(1);
      expect(listCalls[0]?.[0]).toBe("https://app.matrix-os.com/vm/alice/api/v1/rabbits.list?runtime=build");
      expect(listCalls[0]?.[1]?.method).toBe("POST");
      expect(screen.queryByRole("searchbox", { name: "Search rabbits" })).toBeNull();
    } finally {
      cleanup();
      await gateway.close();
    }
  });

  it("cancels the selected computer’s in-flight inventory request when the host closes", async () => {
    const { api, fetchFn } = setupApi((url, init) => {
      if (url.includes("rabbits.warrens.list")) return Promise.resolve(Response.json({ ok: true, result: { warrens: [] } }));
      if (url.includes("rabbits.templates.list")) return Promise.resolve(Response.json({ ok: true, result: { templates: [] } }));
      if (!url.includes("rabbits.list")) return Promise.resolve(new Response(null, { status: 404 }));
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    });
    useConnection.setState({ status: "signed-in", api, runtimeSlot: "build", authGeneration: 1 });
    const host = render(<AgentsLike />);
    await waitFor(() => expect(fetchFn.mock.calls.some(([url]) => url.endsWith("/api/v1/rabbits.list?runtime=build"))).toBe(true));
    const pending = fetchFn.mock.calls.find(([url]) => url.endsWith("/api/v1/rabbits.list?runtime=build"))?.[1]?.signal;
    expect(pending?.aborted).toBe(false);
    host.unmount();
    expect(pending?.aborted).toBe(true);
  });

  it("has no computers and shows no count before sign-in", () => {
    useConnection.setState({ status: "signed-out", api: null });
    render(<AgentsLike />);
    expect(screen.getByTestId("badge").textContent).toBe("");
  });
});
