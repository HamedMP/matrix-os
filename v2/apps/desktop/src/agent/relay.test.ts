import { describe, expect, test } from "vite-plus/test";

import { AgentRelay } from "./relay.ts";

const setup = () => {
  const sent: Record<string, unknown>[] = [];
  let up = true;
  const relay = new AgentRelay({
    send: (message) => {
      if (!up) return false;
      sent.push({ ...message });
      return true;
    },
  });
  const port = () => {
    const posted: unknown[] = [];
    const link = relay.attach({ post: (message) => posted.push(message), close: () => undefined });
    if (!link) throw new Error("no link");
    return { posted, link };
  };
  return { relay, sent, port, down: () => (up = false) };
};

const sessionId = "ses_abc";
const frame = (seq: number) =>
  JSON.stringify({ jsonrpc: "2.0", method: "stream", params: { sessionId, item: { kind: "synced", seq } } });

describe("agent relay", () => {
  test("routes each reply back to the window that asked, with its own id", () => {
    const { relay, sent, port } = setup();
    const first = port();
    const second = port();
    first.link.receive({ id: 1, method: "harnesses", params: { computerId: "cmp_local" } });
    second.link.receive({ id: 1, method: "harnesses", params: { computerId: "cmp_local" } });
    expect(sent.map((message) => message["id"])).toEqual(["1:1", "2:1"]);
    relay.fromHost(JSON.stringify({ jsonrpc: "2.0", id: "2:1", result: ["ok"] }));
    expect(second.posted).toEqual([{ id: 1, result: ["ok"] }]);
    expect(first.posted).toEqual([]);
  });

  test("sends stream frames only to windows watching that chat", () => {
    const { relay, port } = setup();
    const watching = port();
    const other = port();
    watching.link.receive({ id: 1, method: "subscribe", params: { sessionId, afterSeq: null } });
    relay.fromHost(frame(1));
    expect(watching.posted).toHaveLength(1);
    expect(other.posted).toHaveLength(0);
  });

  test("keeps the host subscription while another window still watches", () => {
    const { sent, port } = setup();
    const first = port();
    const second = port();
    first.link.receive({ id: 1, method: "subscribe", params: { sessionId } });
    second.link.receive({ id: 1, method: "subscribe", params: { sessionId } });
    first.link.receive({ id: 2, method: "unsubscribe", params: { sessionId } });
    expect(first.posted).toEqual([{ id: 2, result: { ok: true } }]);
    expect(sent.filter((message) => message["method"] === "unsubscribe")).toHaveLength(0);
    second.link.detach();
    expect(sent.filter((message) => message["method"] === "unsubscribe")).toHaveLength(1);
  });

  test("rejects unknown methods, bad sessions and oversized requests without reaching the host", () => {
    const { sent, port } = setup();
    const { posted, link } = port();
    link.receive({ id: 1, method: "shutdown" });
    link.receive({ id: 2, method: "subscribe", params: { sessionId: "../etc" } });
    link.receive({ id: 3, method: "startChat", params: { text: "x".repeat(700_000) } });
    link.receive({ id: "4", method: "harnesses" });
    expect(sent).toEqual([]);
    expect(posted).toHaveLength(3);
  });

  test("lets an image upload through but caps it, while other methods keep the small cap", () => {
    const { sent, port } = setup();
    const { posted, link } = port();
    link.receive({ id: 1, method: "uploadAttachment", params: { data: "A".repeat(5_000_000) } });
    link.receive({ id: 2, method: "uploadAttachment", params: { data: "A".repeat(16_000_000) } });
    link.receive({ id: 3, method: "searchFiles", params: { query: "x".repeat(700_000) } });
    expect(sent.map((message) => message["method"])).toEqual(["uploadAttachment"]);
    expect(posted).toEqual([
      { id: 2, error: { message: "Images can be up to 10 MB." } },
      { id: 3, error: { message: "That message is too long." } },
    ]);
  });

  test("fails pending requests when the host goes down and tells windows when it is back", () => {
    const { relay, port, down } = setup();
    const { posted, link } = port();
    link.receive({ id: 7, method: "startChat", params: {} });
    relay.hostDown();
    relay.hostRestarted();
    relay.fromHost(JSON.stringify({ jsonrpc: "2.0", id: "1:7", result: {} }));
    expect(posted).toEqual([
      { id: 7, error: { message: "The chat engine stopped. Try again." } },
      { method: "restarted" },
    ]);
    down();
    link.receive({ id: 8, method: "harnesses" });
    expect(posted.at(-1)).toEqual({ id: 8, error: { message: "The chat engine is restarting. Try again." } });
  });
});
