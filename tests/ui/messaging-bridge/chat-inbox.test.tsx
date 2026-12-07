// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { createMessagingBridgeClient } from "../../../packages/ui/src/messaging/bridge-client";
import { ChatInbox } from "../../../packages/ui/src/messaging/ChatInbox";
import type { MessagingBridgeSubscribe } from "../../../packages/ui/src/messaging/use-bridge-changes";
import { conversation, conversations, deferred, fakeGateway, message, messages } from "./fixtures";

afterEach(() => cleanup());

const BASE = "/api/messages/bridge/conversations";
const ROOM_A = "!room-a:bridge.example";
const ROOM_B = "!room-b:bridge.example";
const room = (id: string) => `${BASE}/${encodeURIComponent(id)}`;
const ADA = conversation({ roomId: ROOM_A, network: "whatsapp", displayName: "Ada", lastMessagePreview: "See you", unreadCount: 3, lastEventAt: "2026-11-22T10:05:00.000Z" });
const BOB = conversation({ roomId: ROOM_B, network: "telegram", displayName: "Bob", lastEventAt: "2026-11-22T09:00:00.000Z" });

function socket() {
  const listeners = new Set<(frame: unknown) => void>();
  const subscribe: MessagingBridgeSubscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  return { subscribe, emit: (frame: unknown) => act(() => { for (const l of listeners) l(frame); }) };
}

function renderInbox(routes: Parameters<typeof fakeGateway>[0], subscribe?: MessagingBridgeSubscribe) {
  const gateway = fakeGateway(routes);
  render(<ChatInbox client={createMessagingBridgeClient(gateway.fetch)} networks={["whatsapp", "telegram", "linkedin"]} subscribe={subscribe ?? (() => () => {})} />);
  return gateway;
}

function bubbles() {
  return Array.from(screen.getByRole("log").querySelectorAll("[data-direction]")).reverse().map((el) => `${el.getAttribute("data-direction")}:${el.querySelector("p")?.textContent}`);
}

describe("chat inbox", () => {
  it("lists conversations with network, preview and unread count, filters by network and pages by cursor", async () => {
    const gateway = renderInbox({
      [`GET ${BASE}`]: (request) => {
        if (request.path.includes("network=telegram")) return { body: conversations([BOB]) };
        if (request.path.includes("cursor=page-2")) return { body: conversations([BOB]) };
        return { body: conversations([ADA], "page-2") };
      },
    });
    const ada = await screen.findByRole("button", { name: "Ada, WhatsApp, 3 unread" });
    expect(within(ada).getByText("See you")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await screen.findByRole("button", { name: "Bob, Telegram" });
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Telegram" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Ada/ })).toBeNull());
    expect(screen.getByRole("button", { name: "Bob, Telegram" })).toBeTruthy();
    expect(gateway.requests.map((r) => r.path)).toEqual([`${BASE}?limit=50`, `${BASE}?cursor=page-2&limit=50`, `${BASE}?network=telegram&limit=50`]);
  });

  it("shows an actionable empty state", async () => {
    renderInbox({ [`GET ${BASE}`]: () => ({ body: conversations([]) }) });
    expect(await screen.findByText("No conversations yet")).toBeTruthy();
  });

  it("shows the thread oldest to newest with direction, and loads older messages", async () => {
    renderInbox({
      [`GET ${BASE}`]: () => ({ body: conversations([ADA]) }),
      [`GET ${room(ROOM_A)}/messages`]: (request) =>
        request.path.includes("cursor=older")
          ? { body: messages([message({ eventId: "$0", body: "first ever", occurredAt: "2026-11-22T08:00:00.000Z" })]) }
          : {
              body: messages(
                [
                  message({ eventId: "$2", body: "See you", direction: "outgoing", senderName: "Me", delivery: "sent", occurredAt: "2026-11-22T10:05:00.000Z" }),
                  message({ eventId: "$1", body: "Lunch?", occurredAt: "2026-11-22T10:00:00.000Z" }),
                ],
                "older",
              ),
            },
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Ada/ }));
    await waitFor(() => expect(bubbles()).toEqual(["incoming:Lunch?", "outgoing:See you"]));
    expect(within(screen.getByRole("log")).getByText("Sent")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Load older messages" }));
    await waitFor(() => expect(bubbles()).toEqual(["incoming:first ever", "incoming:Lunch?", "outgoing:See you"]));
  });

  it("sends optimistically and settles to sent", async () => {
    const reply = deferred<{ body: unknown }>();
    const gateway = renderInbox({
      [`GET ${BASE}`]: () => ({ body: conversations([ADA]) }),
      [`GET ${room(ROOM_A)}/messages`]: () => ({ body: messages([]) }),
      [`POST ${room(ROOM_A)}/send`]: () => reply.promise,
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Ada/ }));
    await screen.findByText("No messages yet");
    const composer = screen.getByLabelText("Message Ada") as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: "  On my way  " } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(bubbles()).toEqual(["outgoing:On my way"]);
    expect(within(screen.getByRole("log")).getByText("Sending…")).toBeTruthy();
    expect(composer.value).toBe("");
    const sent = gateway.requests.find((r) => r.method === "POST")!.body as { body: string; clientTxnId: string };
    expect(sent.body).toBe("On my way");
    expect(sent.clientTxnId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    await act(async () => reply.resolve({ body: message({ eventId: "$sent", direction: "outgoing", senderName: "Me", body: "On my way", delivery: "sent" }) }));
    await waitFor(() => expect(within(screen.getByRole("log")).getByText("Sent")).toBeTruthy());
    expect(bubbles()).toEqual(["outgoing:On my way"]);
  });

  it("marks a failed send and retries with the same clientTxnId without losing the text", async () => {
    let attempt = 0;
    const gateway = renderInbox({
      [`GET ${BASE}`]: () => ({ body: conversations([ADA]) }),
      [`GET ${room(ROOM_A)}/messages`]: () => ({ body: messages([]) }),
      [`POST ${room(ROOM_A)}/send`]: () => {
        attempt += 1;
        return attempt === 1
          ? { status: 503, body: { error: { code: "bridge_unavailable", message: "x" } } }
          : { body: message({ eventId: "$ok", direction: "outgoing", senderName: "Me", body: "Are you there?", delivery: "sent" }) };
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Ada/ }));
    await screen.findByText("No messages yet");
    fireEvent.change(screen.getByLabelText("Message Ada"), { target: { value: "Are you there?" } });
    fireEvent.keyDown(screen.getByLabelText("Message Ada"), { key: "Enter" });
    expect(await within(screen.getByRole("log")).findByText("Failed")).toBeTruthy();
    expect(bubbles()).toEqual(["outgoing:Are you there?"]);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(within(screen.getByRole("log")).getByText("Sent")).toBeTruthy());
    const sends = gateway.requests.filter((r) => r.method === "POST").map((r) => r.body as { body: string; clientTxnId: string });
    expect(sends).toHaveLength(2);
    expect(sends[1]).toEqual(sends[0]);
  });

  it("retries a send the server recorded as failed with its original clientTxnId", async () => {
    const gateway = renderInbox({
      [`GET ${BASE}`]: () => ({ body: conversations([ADA]) }),
      [`GET ${room(ROOM_A)}/messages`]: () => ({
        body: messages([message({ clientTxnId: "txn-earlier-01", direction: "outgoing", senderName: "Me", body: "Sent yesterday?", delivery: "failed" })]),
      }),
      [`POST ${room(ROOM_A)}/send`]: () => ({
        body: message({ clientTxnId: "txn-earlier-01", eventId: "$late", direction: "outgoing", senderName: "Me", body: "Sent yesterday?", delivery: "sent" }),
      }),
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Ada/ }));
    expect(await within(screen.getByRole("log")).findByText("Failed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(within(screen.getByRole("log")).getByText("Sent")).toBeTruthy());
    expect(bubbles()).toEqual(["outgoing:Sent yesterday?"]);
    expect(gateway.requests.find((r) => r.method === "POST")?.body).toEqual({ body: "Sent yesterday?", clientTxnId: "txn-earlier-01" });
  });

  it("never shows a slow response from the previous conversation in the newly opened one", async () => {
    const slowA = deferred<{ body: unknown }>();
    renderInbox({
      [`GET ${BASE}`]: () => ({ body: conversations([ADA, BOB]) }),
      [`GET ${room(ROOM_A)}/messages`]: () => slowA.promise,
      [`GET ${room(ROOM_B)}/messages`]: () => ({ body: messages([message({ eventId: "$b1", senderName: "Bob", body: "from Bob" })]) }),
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Ada/ }));
    fireEvent.click(screen.getByRole("button", { name: "Back to conversations" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Bob/ }));
    await waitFor(() => expect(bubbles()).toEqual(["incoming:from Bob"]));
    await act(async () => slowA.resolve({ body: messages([message({ eventId: "$a1", body: "from Ada" })]) }));
    expect(bubbles()).toEqual(["incoming:from Bob"]);
    expect(screen.getByRole("log", { name: "Messages with Bob" })).toBeTruthy();
  });

  it("refetches the open thread on a messages:changed event for that room only", async () => {
    let threadReads = 0;
    let listReads = 0;
    const ws = socket();
    renderInbox(
      {
        [`GET ${BASE}`]: () => {
          listReads += 1;
          return { body: conversations([ADA]) };
        },
        [`GET ${room(ROOM_A)}/messages`]: () => {
          threadReads += 1;
          return {
            body: messages(
              threadReads === 1
                ? [message({ eventId: "$1", body: "Lunch?" })]
                : [message({ eventId: "$2", body: "Now?", occurredAt: "2026-11-22T10:10:00.000Z" }), message({ eventId: "$1", body: "Lunch?" })],
            ),
          };
        },
      },
      ws.subscribe,
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Ada/ }));
    await waitFor(() => expect(bubbles()).toEqual(["incoming:Lunch?"]));
    ws.emit({ type: "messages:changed", scope: "messages", roomId: ROOM_B, updatedAt: "2026-11-22T10:10:00.000Z" });
    await waitFor(() => expect(listReads).toBe(2));
    expect(threadReads).toBe(1);
    ws.emit({ type: "messages:changed", scope: "messages", roomId: ROOM_A, updatedAt: "2026-11-22T10:10:00.000Z" });
    await waitFor(() => expect(bubbles()).toEqual(["incoming:Lunch?", "incoming:Now?"]));
    expect(threadReads).toBe(2);
  });

  it("shows every conversation after refresh when more arrive than one page holds, even interleaved with loaded ones", async () => {
    // Server-side list with offset cursors of 50, newest first.
    const at = (minutes: number) => new Date(Date.parse("2026-11-22T00:00:00.000Z") + minutes * 60_000).toISOString();
    let server = Array.from({ length: 100 }, (_unused, index) => conversation({ roomId: `!old${index}:x`, displayName: `Old ${index}`, lastEventAt: at(1_000 - index * 2) }));
    const page = (path: string) => {
      const sorted = [...server].sort((a, b) => Date.parse(b.lastEventAt!) - Date.parse(a.lastEventAt!));
      const offset = Number(/cursor=(\d+)/.exec(path)?.[1] ?? 0);
      const items = sorted.slice(offset, offset + 50);
      return { body: conversations(items, offset + 50 < sorted.length ? String(offset + 50) : undefined) };
    };
    const ws = socket();
    renderInbox({ [`GET ${BASE}`]: (request) => page(request.path) }, ws.subscribe);
    await screen.findByRole("button", { name: /^Old 0,/ });
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await screen.findByRole("button", { name: /^Old 99,/ });
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();

    // Linking another app adds 60 conversations: 20 newer than everything, 40 interleaved with the loaded ones.
    server = [
      ...server,
      ...Array.from({ length: 60 }, (_unused, index) => conversation({ roomId: `!new${index}:x`, displayName: `New ${index}`, lastEventAt: index < 20 ? at(2_000 + index) : at(1_001 - (index - 20) * 4) })),
    ];
    ws.emit({ type: "messages:changed", scope: "conversations", updatedAt: "2026-11-22T10:00:00.000Z" });
    await screen.findByRole("button", { name: /^New 0,/ });
    while (screen.queryByRole("button", { name: "Show more" })) {
      fireEvent.click(screen.getByRole("button", { name: "Show more" }));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Loading…" })).toBeNull());
    }
    const shown = new Set(screen.getAllByRole("button", { name: /^(Old|New) \d+,/ }).map((button) => button.getAttribute("aria-label")!.split(",")[0]));
    expect(shown.size).toBe(160);
  }, 60_000); // renders 160 rows over several pages; slow on a loaded runner

  it("keeps messages that arrived during an outage reachable when the owner's own reply is the only overlap", async () => {
    let clientTxnId = "";
    let reads = 0;
    const reply = () => message({ clientTxnId, eventId: "$reply", direction: "outgoing", senderName: "Me", body: "On my way", occurredAt: "2026-11-22T11:00:00.000Z", delivery: "sent" });
    const ws = socket();
    renderInbox(
      {
        [`GET ${BASE}`]: () => ({ body: conversations([ADA]) }),
        [`POST ${room(ROOM_A)}/send`]: (request) => {
          clientTxnId = (request.body as { clientTxnId: string }).clientTxnId;
          return { body: reply() };
        },
        [`GET ${room(ROOM_A)}/messages`]: (request) => {
          if (request.path.includes("cursor=c-gap")) {
            return { body: messages([message({ eventId: "$gap", body: "missed", occurredAt: "2026-11-22T10:30:00.000Z" })]) };
          }
          reads += 1;
          // More than a page arrived while the socket was down: the newest page reaches back only to the owner's reply.
          return reads === 1
            ? { body: messages([message({ eventId: "$1", body: "one", occurredAt: "2026-11-22T10:01:00.000Z" })]) }
            : { body: messages([reply(), message({ eventId: "$new", body: "newest", occurredAt: "2026-11-22T11:05:00.000Z" })], "c-gap") };
        },
      },
      ws.subscribe,
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Ada/ }));
    await waitFor(() => expect(bubbles()).toEqual(["incoming:one"]));
    fireEvent.change(screen.getByLabelText("Message Ada"), { target: { value: "On my way" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(within(screen.getByRole("log")).getByText("Sent")).toBeTruthy());

    ws.emit({ type: "messages:changed", scope: "messages", roomId: ROOM_A, updatedAt: "2026-11-22T11:05:00.000Z" });
    await waitFor(() => expect(bubbles()).toContain("incoming:newest"));
    fireEvent.click(await screen.findByRole("button", { name: "Load older messages" }));
    await waitFor(() => expect(bubbles()).toContain("incoming:missed"));
  });

  it("drops an older-messages page whose cursor a refresh replaced meanwhile", async () => {
    const olderPage = deferred<{ body: unknown }>();
    const refreshPage = deferred<{ body: unknown }>();
    let reads = 0;
    const ws = socket();
    const gateway = renderInbox(
      {
        [`GET ${BASE}`]: () => ({ body: conversations([ADA]) }),
        [`GET ${room(ROOM_A)}/messages`]: (request) => {
          if (request.path.includes("cursor=c-old")) return olderPage.promise;
          reads += 1;
          return reads === 1
            ? { body: messages([message({ eventId: "$2", body: "two", occurredAt: "2026-11-22T10:02:00.000Z" })], "c-old") }
            : refreshPage.promise;
        },
      },
      ws.subscribe,
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Ada/ }));
    await waitFor(() => expect(bubbles()).toEqual(["incoming:two"]));
    // A refresh is in flight when the owner asks for older messages.
    ws.emit({ type: "messages:changed", scope: "messages", roomId: ROOM_A, updatedAt: "2026-11-22T11:30:00.000Z" });
    await waitFor(() => expect(reads).toBe(2));
    fireEvent.click(screen.getByRole("button", { name: "Load older messages" }));
    // Many messages arrived: page one no longer reaches the loaded history, so it replaces history and cursor.
    await act(async () => refreshPage.resolve({ body: messages([message({ eventId: "$90", body: "ninety", occurredAt: "2026-11-22T11:30:00.000Z" })], "c-new") }));
    await waitFor(() => expect(bubbles()).toEqual(["incoming:ninety"]));

    await act(async () => olderPage.resolve({ body: messages([message({ eventId: "$1", body: "one", occurredAt: "2026-11-22T10:01:00.000Z" })], "c-stale") }));
    expect(bubbles()).toEqual(["incoming:ninety"]);
    fireEvent.click(await screen.findByRole("button", { name: "Load older messages" }));
    await waitFor(() => expect(gateway.requests.some((r) => r.path.includes("cursor=c-new"))).toBe(true));
    expect(gateway.requests.some((r) => r.path.includes("cursor=c-stale"))).toBe(false);
  });

  it("keeps a reply Sent when a thread read started before the send finishes after it", async () => {
    const lateRead = deferred<{ body: unknown }>();
    const sendReply = deferred<{ body: unknown }>();
    let reads = 0;
    let clientTxnId = "";
    const copy = (delivery: "sending" | "sent") =>
      message({ clientTxnId, ...(delivery === "sent" ? { eventId: "$mine" } : {}), direction: "outgoing", senderName: "Me", body: "On my way", occurredAt: "2026-11-22T11:00:00.000Z", delivery });
    const ws = socket();
    renderInbox(
      {
        [`GET ${BASE}`]: () => ({ body: conversations([ADA]) }),
        [`POST ${room(ROOM_A)}/send`]: (request) => {
          clientTxnId = (request.body as { clientTxnId: string }).clientTxnId;
          return sendReply.promise;
        },
        [`GET ${room(ROOM_A)}/messages`]: () => ((reads += 1) === 1 ? { body: messages([message({ eventId: "$1", body: "one" })]) } : lateRead.promise),
      },
      ws.subscribe,
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Ada/ }));
    await waitFor(() => expect(bubbles()).toEqual(["incoming:one"]));
    fireEvent.change(screen.getByLabelText("Message Ada"), { target: { value: "On my way" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    // A read starts while the server still holds the reply as sending...
    ws.emit({ type: "messages:changed", scope: "messages", roomId: ROOM_A, updatedAt: "2026-11-22T11:00:00.000Z" });
    await waitFor(() => expect(reads).toBe(2));
    // ...the send settles first...
    await act(async () => sendReply.resolve({ body: copy("sent") }));
    await waitFor(() => expect(within(screen.getByRole("log")).getByText("Sent")).toBeTruthy());
    // ...and the late page must not turn it back into Sending.
    await act(async () => lateRead.resolve({ body: messages([copy("sending"), message({ eventId: "$1", body: "one" })]) }));
    expect(bubbles()).toEqual(["incoming:one", "outgoing:On my way"]);
    expect(within(screen.getByRole("log")).queryByText("Sending…")).toBeNull();
    expect(within(screen.getByRole("log")).getByText("Sent")).toBeTruthy();
  });

  it("keeps the page a Show more clicked during a refresh loads, continuing from the refreshed cursor", async () => {
    const refreshPage = deferred<{ body: unknown }>();
    let reads = 0;
    const ws = socket();
    const carol = conversation({ roomId: "!carol:x", displayName: "Carol", lastEventAt: "2026-11-01T00:00:00.000Z" });
    const dave = conversation({ roomId: "!dave:x", displayName: "Dave", lastEventAt: "2026-10-01T00:00:00.000Z" });
    const gateway = renderInbox(
      {
        [`GET ${BASE}`]: (request) => {
          if (request.path.includes("cursor=l-old")) return { body: conversations([carol], "l-stale") };
          if (request.path.includes("cursor=l-new")) return { body: conversations([dave]) };
          reads += 1;
          return reads === 1 ? { body: conversations([ADA], "l-old") } : refreshPage.promise;
        },
      },
      ws.subscribe,
    );
    await screen.findByRole("button", { name: /^Ada/ });
    // A refresh is in flight when the owner asks for more.
    ws.emit({ type: "messages:changed", scope: "conversations", updatedAt: "2026-11-22T11:30:00.000Z" });
    await waitFor(() => expect(reads).toBe(2));
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getByRole("button", { name: "Loading…" })).toBeTruthy();
    await act(async () => refreshPage.resolve({ body: conversations([BOB, ADA], "l-new") }));

    // The extra page loads from the refreshed cursor and stays.
    await screen.findByRole("button", { name: /^Dave/ });
    expect(screen.getByRole("button", { name: /^Bob/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Ada/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    expect(gateway.requests.some((r) => r.path.includes("cursor=l-old"))).toBe(false);
  });

  it("keeps a selected app filter clearable when the offered apps shrink to one", async () => {
    const gateway = fakeGateway({ [`GET ${BASE}`]: () => ({ body: conversations([ADA]) }) });
    const client = createMessagingBridgeClient(gateway.fetch);
    const subscribe: MessagingBridgeSubscribe = () => () => {};
    // During an outage every app is offered; afterwards only WhatsApp is.
    const view = render(<ChatInbox client={client} networks={["whatsapp", "telegram", "linkedin"]} subscribe={subscribe} />);
    await screen.findByRole("button", { name: /^Ada/ });
    fireEvent.click(screen.getByRole("button", { name: "Telegram" }));
    view.rerender(<ChatInbox client={client} networks={["whatsapp"]} subscribe={subscribe} />);

    fireEvent.click(screen.getByRole("button", { name: "All" }));
    await screen.findByRole("button", { name: /^Ada/ });
    expect(gateway.requests.at(-1)?.path).toBe(`${BASE}?limit=50`);
    // Back on All with one app, the filter row goes away again.
    expect(screen.queryByRole("group", { name: "Filter conversations by app" })).toBeNull();
  });

  it("keeps All reachable when the selected app is the only one still offered", async () => {
    const gateway = fakeGateway({ [`GET ${BASE}`]: () => ({ body: conversations([ADA]) }) });
    const client = createMessagingBridgeClient(gateway.fetch);
    const subscribe: MessagingBridgeSubscribe = () => () => {};
    const view = render(<ChatInbox client={client} networks={["whatsapp", "telegram", "linkedin"]} subscribe={subscribe} />);
    await screen.findByRole("button", { name: /^Ada/ });
    fireEvent.click(screen.getByRole("button", { name: "WhatsApp" }));
    view.rerender(<ChatInbox client={client} networks={["whatsapp"]} subscribe={subscribe} />);
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    await waitFor(() => expect(gateway.requests.at(-1)?.path).toBe(`${BASE}?limit=50`));
  });
});
