// @vitest-environment jsdom
// Spec 2797 → Today's Matrix, rebuilt with views: Chats as a `kind: chat`
// view (D2, T093-T094). Faults caught: the default Chats view breaking a
// rule; its thread not reading `chats.stream`, dropping or doubling streamed
// messages, or showing another Chat's messages; the composer still starting
// compose turns while a Chat is open (or sending past the view's scopes
// instead of through its `chats.send` action); an agent's approval answered
// by anything but the host's prompt, or the prompt vanishing before the Chat
// confirms; picking another Chat in the list not switching the open Chat
// (or showing the first Chat's streamed lines in the second); server words
// reaching the owner.
import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BlackboardView } from "@matrix-os/contracts/blackboard";
import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";
import { createBlockCatalog, validateView } from "../../packages/gateway/src/blackboard/validate.js";
import { useDesktopMode } from "../../shell/src/stores/desktop-mode";
import { useBlackboardAvailability } from "../../shell/src/blackboard/availability";
import { BlackboardSurface } from "../../shell/src/blackboard/BlackboardSurface";
import { useOpenView } from "../../shell/src/blackboard/host/open-view";
import { foldStream, MAX_THREAD_MESSAGES } from "../../shell/src/blackboard/chats/stream";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";
import { FakeSocket } from "./shell/realtime-fakes";

vi.mock("../../shell/src/components/Settings", () => ({ Settings: () => null }));
vi.mock("../../shell/src/components/AppViewer", () => ({ AppViewer: () => null }));
vi.mock("../../shell/src/lib/websocket-auth", () => ({
  buildAuthenticatedWebSocketUrl: async () => "ws://gateway/ws/blackboard?token=t",
}));

const CHATS_ID = "view_01JFCHATSAAAAAAAAAAAAAAAAA";
const CHAT_A = "chat_fixture_approval_required";
const CHAT_B = "chat_b";
const TEMPLATE = JSON.parse(readFileSync(resolve(__dirname, "../../home/shell-templates/chats.json"), "utf8")) as Omit<BlackboardView, "id">;

const message = (id: string, text: string, role = "assistant") => ({ id, chatId: CHAT_A, role, text, at: "2026-12-15T09:00:00.000Z" });

function respond(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function approvalDetail(pending: boolean): CanonicalChatDetailResponse {
  const { snapshot } = createCanonicalChatFixture("approval_required");
  const run = snapshot.runs[0]!;
  // The detail's chat record carries no project field.
  const { providerBinding, activeRun, project: _project, ...chat } = snapshot.chat as typeof snapshot.chat & { project?: unknown };
  return {
    record: { chat, providerBinding, activeRun },
    messages: snapshot.messages,
    turns: snapshot.turns,
    runs: snapshot.runs,
    activities: pending ? [{
      id: "activity_merge", chatId: snapshot.chat.id, runId: run.id, occurredAt: run.updatedAt,
      type: "approval.requested", approvalId: "approval_merge", title: "Merge feat-import into main",
      risk: "high", allowedDecisions: ["approve", "decline", "cancel"],
    }] : [],
  } as CanonicalChatDetailResponse;
}

describe("the default Chats view", () => {
  it("is a kind: chat view that passes every rule as the owner's own", () => {
    const view = { ...TEMPLATE, id: CHATS_ID } as BlackboardView;
    expect(view.kind).toBe("chat");
    expect(validateView(view, { catalog: createBlockCatalog(), author: "owner" })).toEqual([]);
  });

  it("reads its thread from chats.stream for the open Chat and sends with chats.send", () => {
    const thread = TEMPLATE.root.children!.find((node) => node.type === "chat.thread")!;
    const source = TEMPLATE.sources[thread.bind!.messages!] as { op: string; input: Record<string, unknown>; live: boolean };
    expect(source).toMatchObject({ op: "chats.stream", live: true, input: { chatId: "{{ state.chat }}" } });
    expect(thread.actions?.send).toEqual({ op: "chats.send", input: { chatId: "{{ state.chat }}", text: "{{ params.text }}" } });
  });
});

describe("folding a chat stream", () => {
  it("replaces on a snapshot, appends each message once, keeps the last 200", () => {
    const snapshot = foldStream(undefined, { ok: true, data: { type: "snapshot", messages: [message("m1", "Hi")] } });
    const next = foldStream(snapshot, { ok: true, data: { type: "message", message: message("m2", "Done") } });
    expect(next).toEqual({ ok: true, data: [message("m1", "Hi"), message("m2", "Done")] });
    expect(foldStream(next, { ok: true, data: { type: "message", message: message("m2", "Done") } })).toBe(next);
    let long = snapshot;
    for (let index = 0; index < MAX_THREAD_MESSAGES + 5; index += 1) {
      long = foldStream(long, { ok: true, data: { type: "message", message: message(`x${index}`, "x") } });
    }
    expect((long as { data: unknown[] }).data).toHaveLength(MAX_THREAD_MESSAGES);
    // A stream that drops keeps what it delivered.
    expect(foldStream(next, { ok: false })).toBe(next);
  });
});

describe("Chats on the blackboard", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let stored: Record<string, unknown>;
  let revision: number;
  let pending: boolean;
  let actionStatus: number;
  let patches: Array<{ ops: unknown; summary: string }>;

  const chatsView = (): BlackboardView => ({ ...TEMPLATE, id: CHATS_ID, state: stored } as BlackboardView);
  const calls = (method: string, suffix: string) =>
    fetchMock.mock.calls.filter(([url, init]) => ((init as RequestInit | undefined)?.method ?? "GET") === method && new URL(String(url)).pathname.endsWith(suffix));

  beforeEach(() => {
    stored = { chat: null };
    revision = 1;
    pending = false;
    actionStatus = 200;
    patches = [];
    FakeSocket.reset();
    useOpenView.setState({ opened: null, trail: [] });
    useBlackboardAvailability.setState({ available: true });
    useDesktopMode.setState({ mode: "blackboard", previousMode: null, _hydrated: true });
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const { pathname } = new URL(url);
      const method = init?.method ?? "GET";
      if (pathname === "/api/blackboard/space") return respond({ revision: 1, space: { home: null, views: [], theme: { preset: "night" }, composer: { rest: "bottom", voice: "tap", model: "auto" } } });
      if (pathname === "/api/blackboard/builtins/chats" && method === "POST") return respond({ viewId: CHATS_ID, created: true }, 201);
      if (pathname === `/api/blackboard/views/${CHATS_ID}` && method === "GET") return respond({ view: chatsView(), revision });
      if (pathname === `/api/blackboard/views/${CHATS_ID}` && method === "PATCH") {
        const body = JSON.parse(String(init!.body)) as { ops: Array<{ path: string; value: unknown }>; summary: string };
        patches.push(body);
        for (const op of body.ops) if (op.path === "/state/chat") stored = { ...stored, chat: op.value };
        revision += 1;
        return respond({ revision });
      }
      if (pathname === `/api/blackboard/views/${CHATS_ID}/data`) {
        const chat = stored.chat;
        return respond({
          chats: { ok: true, data: [
            { id: CHAT_A, title: "Import recipes", preview: "Done", lifecycle: "active", attention: "none", status: "idle", messageCount: 2, updatedAt: "2026-12-15T09:00:00.000Z" },
            { id: CHAT_B, title: "Weekly review", preview: "", lifecycle: "active", attention: "none", status: "idle", messageCount: 0, updatedAt: "2026-12-14T09:00:00.000Z" },
          ] },
          thread: chat === CHAT_A
            ? { ok: true, data: { type: "snapshot", messages: [message("m1", "Add an import button", "user"), message("m2", "Done. The form fills in.")] } }
            : chat === CHAT_B
              ? { ok: true, data: { type: "snapshot", messages: [message("b1", "The weekly numbers are in.")] } }
              : { ok: false, error: { code: "invalid_request", message: "pg: relation 10.0.0.5" } },
        });
      }
      if (pathname === `/api/blackboard/views/${CHATS_ID}/actions`) {
        return actionStatus === 202
          ? respond({ ok: false, code: "approval_required", trustId: "tr_0123456789abcdef" }, 202)
          : respond({ ok: true, result: { turnId: "cturn_1" } }, actionStatus);
      }
      if (pathname === `/api/chats/${CHAT_A}` && method === "GET") return respond(approvalDetail(pending));
      if (pathname.startsWith(`/api/chats/${CHAT_A}/runs/`) && method === "POST") {
        pending = false;
        return respond({ approvalId: "approval_merge", decision: "approve", submission: "accepted" });
      }
      if (pathname === "/api/blackboard/compose") return respond({ turnId: "turn_0123456789", status: "running" }, 202);
      return respond({ error: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("WebSocket", FakeSocket);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function surface() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <BlackboardSurface gatewayUrl="http://gateway" />
      </QueryClientProvider>,
    );
  }

  async function openChats() {
    const utils = surface();
    fireEvent.pointerDown(await screen.findByRole("button", { name: "System" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Chats" }));
    return utils;
  }

  it("opens the owner's Chats view from the system button and opens the latest Chat in it", async () => {
    const { container } = await openChats();
    expect(calls("POST", "/api/blackboard/builtins/chats")).toHaveLength(1);
    const views = container.querySelector<HTMLElement>("[data-blackboard-views]")!;
    expect(await within(views).findByText("Weekly review")).toBeTruthy();
    // The latest Chat is saved into the view as an owner edit, then its stream is read.
    await waitFor(() => expect(patches).toEqual([{ baseRevision: 1, mutationId: expect.any(String), ops: [{ op: "add", path: "/state/chat", value: CHAT_A }], summary: "Opened a chat" }]), { timeout: 3000 });
    expect(await within(views).findByText("Done. The form fills in.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/10\.0\.0\.5|pg:/);
  });

  it("adds each message the Chat streams once, as it arrives", async () => {
    stored = { chat: CHAT_A };
    const { container } = await openChats();
    const views = container.querySelector<HTMLElement>("[data-blackboard-views]")!;
    await within(views).findByText("Done. The form fills in.");
    act(() => FakeSocket.latest().accept());
    const frame = { type: "source.changed", viewId: CHATS_ID, source: "thread", result: { ok: true, data: { type: "message", message: message("m3", "Reviewer has a look next") } } };
    act(() => FakeSocket.latest().emit(frame));
    act(() => FakeSocket.latest().emit(frame));
    expect(await within(views).findAllByText("Reviewer has a look next")).toHaveLength(1);
    expect(within(views).getByText("Done. The form fills in.")).toBeTruthy();
    expect(patches).toEqual([]);
  });

  it("switches the open Chat when the owner picks another in the list, in the shell", async () => {
    stored = { chat: CHAT_A };
    const { container } = await openChats();
    const views = container.querySelector<HTMLElement>("[data-blackboard-views]")!;
    await within(views).findByText("Done. The form fills in.");
    act(() => FakeSocket.latest().accept());
    act(() => FakeSocket.latest().emit({ type: "source.changed", viewId: CHATS_ID, source: "thread", result: { ok: true, data: { type: "snapshot", messages: [message("m9", "A line from the first Chat")] } } }));
    await within(views).findByText("A line from the first Chat");
    fireEvent.click(within(views).getByRole("button", { name: /Weekly review/ }));
    // state.set is an owner edit to the view's state; it never goes to the actions route.
    await waitFor(() => expect(patches).toEqual([{ baseRevision: 1, mutationId: expect.any(String), ops: [{ op: "add", path: "/state/chat", value: CHAT_B }], summary: "Changed what the view shows" }]), { timeout: 3000 });
    expect(calls("POST", `/views/${CHATS_ID}/actions`)).toHaveLength(0);
    expect(await within(views).findByText("The weekly numbers are in.")).toBeTruthy();
    expect(within(views).queryByText("A line from the first Chat")).toBeNull();
    expect(within(views).getByRole("button", { name: /Weekly review/ }).getAttribute("aria-current")).toBe("page");
    const field = screen.getByRole("textbox", { name: /tell matrix/i });
    await waitFor(() => expect(field.getAttribute("placeholder")).toBe("Message Weekly review"));
  });

  it("makes the composer the open Chat's input, sending through the view's chats.send action", async () => {
    stored = { chat: CHAT_A };
    await openChats();
    const field = await screen.findByRole("textbox", { name: /tell matrix/i });
    await waitFor(() => expect(field.getAttribute("placeholder")).toBe("Message Import recipes"));
    expect(screen.getByRole("button", { name: "Stop acting on Import recipes" })).toBeTruthy();
    fireEvent.change(field, { target: { value: "Ship it" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(calls("POST", `/views/${CHATS_ID}/actions`)).toHaveLength(1));
    const init = calls("POST", `/views/${CHATS_ID}/actions`)[0]![1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ nodeId: "n_thread", event: "send", state: { chat: CHAT_A }, params: { text: "Ship it" } });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(calls("POST", "/api/blackboard/compose")).toHaveLength(0);

    // Leaving the Chat makes the composer talk to Matrix about the view again.
    fireEvent.click(screen.getByRole("button", { name: "Stop acting on Import recipes" }));
    const again = screen.getByRole("textbox", { name: /tell matrix/i });
    expect(again.getAttribute("placeholder")).toBe("Talk to your Matrix");
    fireEvent.change(again, { target: { value: "make the list wider" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(calls("POST", "/api/blackboard/compose")).toHaveLength(1));
    expect(calls("POST", `/views/${CHATS_ID}/actions`)).toHaveLength(1);
  });

  it("asks through the host's trust prompt before a view may send as the owner", async () => {
    stored = { chat: CHAT_A };
    actionStatus = 202;
    const { container } = await openChats();
    act(() => FakeSocket.latest().accept());
    const field = await screen.findByRole("textbox", { name: /tell matrix/i });
    await waitFor(() => expect(field.getAttribute("placeholder")).toBe("Message Import recipes"));
    fireEvent.change(field, { target: { value: "Ship it" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(calls("POST", `/views/${CHATS_ID}/actions`)).toHaveLength(1));
    act(() => FakeSocket.latest().emit({ type: "trust.request", request: { kind: "permission", id: "tr_0123456789abcdef", view: "Chats", scope: "chats.send" } }));
    const prompt = await screen.findByRole("alertdialog");
    expect(container.querySelector("[data-blackboard-host]")!.contains(prompt)).toBe(true);
    expect(container.querySelector("[data-blackboard-views]")!.hasAttribute("inert")).toBe(true);
  });

  it("answers an agent's approval only through the host's prompt, which stays until the Chat confirms", async () => {
    stored = { chat: CHAT_A };
    pending = true;
    const { container } = await openChats();
    const prompt = await screen.findByRole("alertdialog");
    expect(container.querySelector("[data-blackboard-host]")!.contains(prompt)).toBe(true);
    expect(container.querySelector("[data-blackboard-views]")!.hasAttribute("inert")).toBe(true);
    expect(within(prompt).getByText(/Merge feat-import into main/)).toBeTruthy();
    // The Chat does not offer "for this chat", so the host does not either.
    expect(within(prompt).queryByRole("button", { name: "Approve for this chat" })).toBeNull();
    fireEvent.click(within(prompt).getByRole("button", { name: "Approve" }));
    fireEvent.click(within(prompt).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    const answers = calls("POST", "/approvals/approval_merge");
    expect(answers).toHaveLength(1);
    expect(new URL(String(answers[0]![0])).pathname).toBe(`/api/chats/${CHAT_A}/runs/run_fixture_approval_required/approvals/approval_merge`);
    expect(JSON.parse(String((answers[0]![1] as RequestInit).body))).toMatchObject({ decision: "approve", clientRequestId: expect.stringMatching(/^req_/) });
  });
});
