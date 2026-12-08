// @vitest-environment gateway-renderer
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RabbitProfileResponseSchema } from "../../packages/contracts/src/rabbits/index.js";
import { ShellRabbitsTab } from "../../shell/src/components/rabbits/RabbitsTab";
import { createRabbitPublicApiHarness, OWNER } from "../gateway/rabbits/support.js";

vi.mock("@/hooks/useWindowManager", () => ({ useWindowManager: { getState: () => ({ openWindow: vi.fn() }) } }));
vi.mock("@/stores/chat-context", () => ({ useChatContext: () => null }));

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("opens and edits a rabbit through the SDK on the selected Web document’s build computer", async () => {
  const gateway = await createRabbitPublicApiHarness();
  try {
    const rabbit = await gateway.createAgent(OWNER, "Build rabbit", 1);
    window.history.replaceState(null, "", "/vm/alice?runtime=build");
    const prefix = "/vm/alice/~runtime/build";
    const fetchGateway = vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input, window.location.origin).pathname;
      if (!path.startsWith(`${prefix}/api/v1/rabbits.`)) return new Response(null, { status: 404 });
      return gateway.request(path.slice(prefix.length), init);
    });
    vi.stubGlobal("fetch", fetchGateway);
    render(<ShellRabbitsTab />);
    const sidebar = screen.getByRole("navigation", { name: "Rabbits" });
    fireEvent.click(await within(sidebar).findByRole("button", { name: /^Build rabbit/ }));
    const role = await screen.findByLabelText("Role");
    fireEvent.change(role, { target: { value: "Build lead" } });
    await waitFor(async () => {
      const response = await gateway.request(`/api/rabbits/${rabbit.id}/profile`);
      expect(RabbitProfileResponseSchema.parse(await response.json()).profile.role).toBe("Build lead");
    });
    expect(fetchGateway.mock.calls.filter(([url]) => url.endsWith("/api/v1/rabbits.update"))).toHaveLength(1);
    for (const [url, init] of fetchGateway.mock.calls) {
      expect(url).toContain(`${prefix}/api/v1/rabbits.`);
      expect(init).toMatchObject({ method: "POST", credentials: "include" });
    }
  } finally {
    cleanup();
    await gateway.close();
  }
});
