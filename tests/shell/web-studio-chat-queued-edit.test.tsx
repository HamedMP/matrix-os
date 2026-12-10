// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanonicalChatQueuedTurn } from "@matrix-os/contracts";
import { createCanonicalChatFixture, createCanonicalProviderCatalogFixture } from "../contracts/fixtures/canonical-chat";
import { stubLegacyChatFetch } from "./legacy-navigation-fetch-fixture";

// Queued-row Edit on Web Studio Chat at parity with Electron Desktop (Figma 5.12 pencil): the pencil puts the queued
// turn's text in the composer and edits the turn in place; Enter saves it through the same queued-turn update route
// Electron uses (PATCH /api/chats/:id/queued-turns/:queuedTurnId), keeping its references. A failed save keeps the row
// as it was with the generic error; if the run claims the turn meanwhile, edit mode ends and the draft stays.

vi.mock("@/hooks/useSocket", () => ({ useSocket: () => ({ connected: true }) }));
vi.mock("@clerk/nextjs", () => ({ useOrganization: () => ({ organization: null }), useAuth: () => ({ userId: null, sessionId: null }) }));
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({ ChatProviderOnboarding: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => true }));
vi.mock("../../shell/src/components/chat/web-projects", async (original) => ({
  ...await original<typeof import("../../shell/src/components/chat/web-projects")>(),
  useWebProjects: () => ({ identity: "owner", projects: [], loading: false, error: false, retry: () => {} }),
}));

const { WebChatTabSurface } = await import("../../shell/src/components/chat/WebChatTabSurface");
const { useCanonicalChatState } = await import("../../shell/src/hooks/useCanonicalChatState");

function Harness() {
  const chat = useCanonicalChatState();
  return <WebChatTabSurface chat={chat} active visible computerLabel="Main computer" />;
}

const resource = { kind: "file" as const, id: "file_notes", label: "notes.md" };

function queuedChatServer({ failSave = false }: { failSave?: boolean } = {}) {
  const { snapshot } = createCanonicalChatFixture("running");
  const { activeRun, providerBinding, project, ...chat } = snapshot.chat;
  const queued: CanonicalChatQueuedTurn = {
    id: "qturn_edit_1", chatId: chat.id, clientRequestId: "req_edit_1", position: 1,
    parts: [{ type: "text", text: "Also update the docs page" }, { type: "resource_reference", resource }],
    selection: { instanceId: "codex_fixture", model: "gpt-5.6-sol" }, interactionMode: "default", permissionMode: "supervised",
    createdAt: chat.createdAt, updatedAt: chat.updatedAt,
  };
  const state = { queued: [queued], revision: chat.revision, claimed: false };
  const record = () => ({ chat: { ...chat, revision: state.revision }, providerBinding, projectId: project?.projectId, ...(state.claimed ? {} : { activeRun }) });
  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url, "https://matrix.test").pathname;
    if (url.includes("/api/chat-providers")) return Response.json(createCanonicalProviderCatalogFixture());
    if (url.includes("/api/chats/events?")) return new Response(new ReadableStream(), { headers: { "content-type": "text/event-stream" } });
    if (path === `/api/chats/${chat.id}/queued-turns/${queued.id}` && init?.method === "PATCH") {
      if (failSave) return Response.json({ error: { code: "conflict" } }, { status: 409 });
      const body = JSON.parse(String(init.body));
      state.revision += 1;
      state.queued = [{ ...queued, parts: body.parts, updatedAt: chat.updatedAt }];
      return Response.json({ queuedTurn: state.queued[0] });
    }
    if (url.includes("/api/chats?")) return Response.json({ items: [record()] });
    if (path === `/api/chats/${chat.id}`) return Response.json({
      record: record(), messages: snapshot.messages, turns: snapshot.turns, runs: snapshot.runs, activities: [], queuedTurns: state.queued,
    });
    if (init?.method && init.method !== "GET") throw new Error(`Unexpected write in queued-edit fixture: ${init.method} ${path}`);
    return new Promise<Response>(() => {});
  });
  stubLegacyChatFetch(fetchFn);
  const writes = () => fetchFn.mock.calls.filter(([, init]) => init?.method && init.method !== "GET");
  return {
    state, chatId: chat.id,
    patches: () => writes().filter(([, init]) => init?.method === "PATCH"),
    otherWrites: () => writes().filter(([, init]) => init?.method !== "PATCH"),
    /** The run ends and claims the queued turn. */
    claim() { state.claimed = true; state.queued = []; state.revision += 1; },
  };
}

const editor = () => screen.getByRole("textbox", { name: "Message chat" }) as HTMLTextAreaElement;
const row = (label: string) => within(screen.getByRole("region", { name: "Queued turns" })).getByText(label).closest("li")!;

async function openWithQueue() {
  render(<Harness />);
  await waitFor(() => expect(editor()).toHaveAttribute("placeholder", "Queue a follow-up…"), { timeout: 5_000 });
  return row("Also update the docs page");
}

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Web Studio Chat queued-row Edit (parity with Electron Desktop)", () => {
  // Fault: Web had no queued-turn edit, so the pencil never showed there.
  it("shows the Edit pencil before Steer now, revealed on row hover or keyboard focus", async () => {
    queuedChatServer();
    const queuedRow = await openWithQueue();
    const edit = within(queuedRow).getByRole("button", { name: "Edit queued message" });
    expect(within(queuedRow).getAllByRole("button").map((button) => button.getAttribute("aria-label")))
      .toEqual(["Edit queued message", "Steer Also update the docs page", "Cancel Also update the docs page"]);
    expect(edit.className).toContain("group-hover/queue-row:opacity-100");
    expect(edit.className).toContain("group-focus-within/queue-row:opacity-100");
    edit.focus();
    expect(edit).toHaveFocus();
  });

  // Fault: the edit did not reach the composer, or a save queued a second turn instead of replacing the first.
  it("drafts the queued text, then saves it in place through the queued-turn update route, keeping its reference", async () => {
    const server = queuedChatServer();
    const queuedRow = await openWithQueue();
    fireEvent.click(within(queuedRow).getByRole("button", { name: "Edit queued message" }));
    await waitFor(() => expect(editor()).toHaveValue("Also update the docs page"));
    expect(editor()).toHaveAttribute("placeholder", "Edit queued message…");
    // The row stays while it is being edited (Electron's rule), with its actions held.
    expect(within(row("Also update the docs page")).getByRole("button", { name: "Cancel Also update the docs page" })).toBeDisabled();

    fireEvent.change(editor(), { target: { value: "Also update the docs page and the changelog" } });
    fireEvent.keyDown(editor(), { key: "Enter" });
    await waitFor(() => expect(server.patches()).toHaveLength(1));
    expect(JSON.parse(String(server.patches()[0]![1]!.body)).parts).toEqual([
      { type: "resource_reference", resource }, { type: "text", text: "Also update the docs page and the changelog" },
    ]);
    await waitFor(() => expect(row("Also update the docs page and the changelog")).toBeInTheDocument());
    expect(server.otherWrites()).toHaveLength(0);
    await waitFor(() => expect(editor()).toHaveValue(""));
    expect(editor()).toHaveAttribute("placeholder", "Queue a follow-up…");
  });

  // Fault: a failed save changed the queued row or lost the edit.
  it("keeps the queued row and the edit, with the generic error, when the save fails", async () => {
    const server = queuedChatServer({ failSave: true });
    const queuedRow = await openWithQueue();
    fireEvent.click(within(queuedRow).getByRole("button", { name: "Edit queued message" }));
    await waitFor(() => expect(editor()).toHaveValue("Also update the docs page"));
    fireEvent.change(editor(), { target: { value: "Rewritten" } });
    fireEvent.keyDown(editor(), { key: "Enter" });
    await waitFor(() => expect(server.patches()).toHaveLength(1));
    expect(await screen.findByText("The queued message could not be saved. Refresh and try again.")).toBeInTheDocument();
    expect(row("Also update the docs page")).toBeInTheDocument();
    expect(server.otherWrites()).toHaveLength(0);
  });

  // Fault: after the run claimed the turn, the composer still claimed to edit it.
  it("ends edit mode when the run claims the queued turn, keeping the draft", async () => {
    const server = queuedChatServer();
    const queuedRow = await openWithQueue();
    fireEvent.click(within(queuedRow).getByRole("button", { name: "Edit queued message" }));
    await waitFor(() => expect(editor()).toHaveAttribute("placeholder", "Edit queued message…"));
    server.claim();
    await waitFor(() => expect(screen.queryByRole("region", { name: "Queued turns" })).toBeNull(), { timeout: 5_000 });
    expect(editor()).toHaveValue("Also update the docs page");
    expect(editor().getAttribute("placeholder")).not.toBe("Edit queued message…");
    expect(server.patches()).toHaveLength(0);
  });
});
