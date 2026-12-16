// @vitest-environment jsdom
// Spec 2797 → Sharing and publishing, Protected core (T107, host side).
// Faults caught: a publish sent before the owner presses Publish in the host
// prompt; a token sent for a prompt this shell did not open, or after a
// cancel; gateway words shown to the owner; a publish or import prompt that
// does not say what becomes public or what an import may do; a malformed
// prompt frame drawn at all.
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BlackboardSocket } from "../../../shell/src/blackboard/compose/socket";
import { parseFrame } from "../../../shell/src/blackboard/compose/frames";
import { PublishClient, PUBLISH_FAILED } from "../../../shell/src/blackboard/compose/publish";
import { TrustPrompt } from "../../../shell/src/blackboard/host/TrustPrompt";
import { FakeSocket, respond, VIEW_ID } from "./realtime-fakes";

const TRUST = "tr_0123456789abcdef";
const TOKEN = `pt_${"b".repeat(32)}`;
const PAGE = "https://matrix.page/b/pub_0123456789abcdef01234567";

async function setup(replies: Response[]) {
  const fetchMock = vi.fn(async () => replies.shift() ?? respond({}, 500));
  vi.stubGlobal("fetch", fetchMock);
  const socket = new BlackboardSocket({ url: async () => "ws://gateway/ws/blackboard?token=t", create: (url) => new FakeSocket(url) });
  const client = new PublishClient({ gatewayUrl: "http://gateway", socket });
  client.start();
  socket.start();
  await vi.waitFor(() => expect(FakeSocket.instances.length).toBe(1));
  FakeSocket.latest().accept();
  return { client, socket, fetchMock };
}

afterEach(() => {
  cleanup();
  FakeSocket.reset();
  vi.unstubAllGlobals();
});

describe("publish client", () => {
  it("sends the publish only with the token from the owner's press", async () => {
    const { client, fetchMock, socket } = await setup([respond({ ok: false, code: "approval_required", trustId: TRUST }, 202), respond({ id: "pub_0123456789abcdef01234567", url: PAGE }, 201)]);
    const outcome = client.view(VIEW_ID, "link");
    await vi.waitFor(() => expect(client.waiting).toBe(1));
    expect(JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ visibility: "link" });
    // A prompt this shell did not open resolves without a publish.
    FakeSocket.latest().emit({ type: "trust.resolved", id: "tr_ffffffffffffffff", outcome: "approved", token: TOKEN });
    FakeSocket.latest().emit({ type: "trust.resolved", id: TRUST, outcome: "approved", token: TOKEN });
    expect(await outcome).toEqual({ kind: "published", url: PAGE });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body))).toEqual({ visibility: "link", confirmToken: TOKEN });
    client.dispose();
    socket.close();
  });

  it("ends on cancel without sending, and shows only the host's own failure words", async () => {
    const { client, fetchMock, socket } = await setup([
      respond({ ok: false, code: "approval_required", trustId: TRUST }, 202),
      respond({ error: "pg: relation blackboard_publication at 10.0.0.5", code: "weird" }, 500),
      respond({ error: "x", code: "contrast" }, 400),
    ]);
    const cancelled = client.view(VIEW_ID, "gallery");
    await vi.waitFor(() => expect(client.waiting).toBe(1));
    FakeSocket.latest().emit({ type: "trust.resolved", id: TRUST, outcome: "denied" });
    expect(await cancelled).toEqual({ kind: "cancelled" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await client.view(VIEW_ID, "link")).toEqual({ kind: "failed", message: PUBLISH_FAILED });
    expect(await client.view(VIEW_ID, "link")).toEqual({ kind: "failed", message: expect.stringMatching(/too faint/) });
    client.dispose();
    socket.close();
  });
});

describe("publish and import prompts", () => {
  it("parse only bounded frames", () => {
    const publish = { type: "trust.request", request: { kind: "publish", id: TRUST, title: "Money", destination: "page", sources: ["byCategory"], sample: ["byCategory: {}"], risky: [] } };
    expect(parseFrame(JSON.stringify(publish))).not.toBeNull();
    expect(parseFrame(JSON.stringify({ ...publish, request: { ...publish.request, sample: Array(6).fill("x") } }))).toBeNull();
    expect(parseFrame(JSON.stringify({ type: "trust.resolved", id: TRUST, outcome: "approved", token: "not-a-token" }))).toBeNull();
  });

  it("say what becomes public before Publish, and answer only from the host's buttons", () => {
    const onAnswer = vi.fn();
    render(<TrustPrompt request={{ kind: "publish", id: TRUST, title: "Money", destination: "page", sources: ["byCategory"], sample: ["byCategory: {\"category\":\"Health\"}"], risky: [] }} onAnswer={onAnswer} />);
    expect(screen.getByRole("alertdialog", { name: "Publish Money to matrix.page?" })).toBeTruthy();
    expect(screen.getByText(/Anyone with the link will see: byCategory/)).toBeTruthy();
    expect(screen.getByText(/Health/)).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("Cancel");
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    expect(onAnswer).toHaveBeenCalledWith(TRUST, { kind: "publish", decision: "approve" });
  });

  it("list an import's risky scopes and block powers in the host's own words", () => {
    const onAnswer = vi.fn();
    render(<TrustPrompt request={{ kind: "import", id: TRUST, name: "Money", what: "view", risky: ["agents.run"], apps: ["money"], capabilities: ["proxyFetch"] }} onAnswer={onAnswer} />);
    expect(screen.getByRole("alertdialog", { name: "Install Money?" })).toBeTruthy();
    expect(screen.getByText(/from money/)).toBeTruthy();
    expect(screen.getByText(/Fetch pages from the web \(off until you allow it\)/)).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onAnswer).toHaveBeenCalledWith(TRUST, { kind: "import", decision: "deny" });
  });
});
