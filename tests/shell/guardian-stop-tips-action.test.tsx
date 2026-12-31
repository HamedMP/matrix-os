// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GuardianStopTipsAction } from "../../shell/src/components/chat/GuardianStopTipsAction";

vi.mock("@clerk/nextjs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@clerk/nextjs")>()),
  useOrganization: () => ({ organization: null }),
  useAuth: () => ({ userId: null, sessionId: null }),
}));
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({
  ChatProviderOnboarding: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// Web Desktop, Web Canvas and Web Mobile chat: "Stop these tips" under a Guardian tip.

const TIP_ID = `msg_guardian_${"ab12".repeat(8)}`;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("Guardian chat stop action", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    ["an ordinary assistant message", "msg_0123456789abcdef"],
    ["an agent reply in the Guardian chat", "msg_guardian_reply"],
    ["a look-alike ID", `msg_guardian_${"A".repeat(32)}`],
  ])("is not shown on %s", (_label, messageId) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<GuardianStopTipsAction messageId={messageId} />);
    expect(container.textContent).toBe("");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("mutes tips from a Guardian tip and confirms", async () => {
    const fetchMock = vi.fn(async () => json({ muted: true }));
    vi.stubGlobal("fetch", fetchMock);
    render(<GuardianStopTipsAction messageId={TIP_ID} />);
    fireEvent.click(screen.getByRole("button", { name: "Stop these tips" }));
    await act(async () => {});
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${window.location.origin}/api/guardian/mute`);
    expect(init).toMatchObject({ method: "POST", credentials: "include" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body))).toEqual({ muted: true });
    expect(screen.getByRole("status").textContent).toBe("Tips are off. You can turn them back on in Settings.");
    expect(screen.queryByRole("button", { name: "Stop these tips" })).toBeNull();
  });

  it("disables the button while the request is in flight", async () => {
    let answer!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
    render(<GuardianStopTipsAction messageId={TIP_ID} />);
    const button = screen.getByRole("button", { name: "Stop these tips" });
    fireEvent.click(button);
    expect(button.hasAttribute("disabled")).toBe(true);
    await act(async () => answer(json({ muted: true })));
  });

  it("does not claim tips stopped when the account did not save the mute (gateway 502)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: "Not saved" }, 502)));
    render(<GuardianStopTipsAction messageId={TIP_ID} />);
    fireEvent.click(screen.getByRole("button", { name: "Stop these tips" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't stop tips. Try again.");
    expect(screen.queryByText("Tips are off. You can turn them back on in Settings.")).toBeNull();
  });

  it("shows a generic error and lets the owner retry when muting fails", async () => {
    const fetchMock = vi.fn(async () => json({ error: "platform 10.0.0.4 timed out" }, 503));
    vi.stubGlobal("fetch", fetchMock);
    render(<GuardianStopTipsAction messageId={TIP_ID} />);
    fireEvent.click(screen.getByRole("button", { name: "Stop these tips" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't stop tips. Try again.");
    expect(document.body.textContent).not.toMatch(/10\.0\.0\.4|platform/);
    const retry = screen.getByRole("button", { name: "Stop these tips" });
    expect(retry.hasAttribute("disabled")).toBe(false);
  });
});

describe("Guardian stop action in the Web chat transcript", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("appears once, under the Guardian tip only", async () => {
    const [{ ChatApp }, { createCanonicalProviderCatalogFixture }] = await Promise.all([
      import("../../shell/src/components/ChatApp.js"),
      import("../contracts/fixtures/canonical-chat.js"),
    ]);
    const catalog = createCanonicalProviderCatalogFixture();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(catalog)));
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {}, clear() {} });
    const messages = [
      { id: TIP_ID, role: "assistant" as const, content: "Your apps are still building. Give it a minute.", timestamp: 1 },
      { id: "msg_user_1", role: "user" as const, content: "ok", timestamp: 2 },
      { id: "msg_guardian_reply", role: "assistant" as const, content: "Happy to help.", timestamp: 3 },
    ];
    render(<ChatApp messages={messages} busy={false} connected conversations={[]} sessionId="chat_guardian_x"
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={vi.fn(async () => true)}
      providerSelection={catalog.instances[0]!.defaultSelection} />);
    expect(await screen.findByText("Happy to help.")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Stop these tips" })).toHaveLength(1);
  });
});

describe("Guardian tip from the canonical Chat projection", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps a turnless Guardian tip with its canonical id, so the Web transcript shows Stop these tips", async () => {
    const [{ ChatApp }, { projectCanonicalTranscript }, { createCanonicalProviderCatalogFixture }] = await Promise.all([
      import("../../shell/src/components/ChatApp.js"),
      import("../../shell/src/lib/canonical-chat-terminal-notices.js"),
      import("../contracts/fixtures/canonical-chat.js"),
    ]);
    const date = "2026-12-04T10:00:00.000Z";
    const detail = {
      messages: [
        { id: "msg_owner_1", chatId: "chat_guardian_x", seq: 1, role: "user", state: "committed", turnId: "cturn_1",
          parts: [{ type: "text", text: "Hello" }], createdAt: date },
        { id: TIP_ID, chatId: "chat_guardian_x", seq: 2, role: "assistant", state: "committed", purpose: "assistant",
          parts: [{ type: "text", text: "Your apps are still building." }], createdAt: date },
      ],
      turns: [{ id: "cturn_1", inputMessageId: "msg_owner_1" }],
      runs: [],
      activities: [],
    } as unknown as import("@matrix-os/contracts").CanonicalChatDetailResponse;
    const messages = projectCanonicalTranscript(detail);
    expect(messages.find((message) => message.id === TIP_ID)).toMatchObject({ role: "assistant", content: "Your apps are still building." });

    const catalog = createCanonicalProviderCatalogFixture();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(catalog)));
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {}, clear() {} });
    render(<ChatApp messages={messages} busy={false} connected conversations={[]} sessionId="chat_guardian_x"
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={vi.fn(async () => true)}
      providerSelection={catalog.instances[0]!.defaultSelection} />);
    expect(await screen.findByText("Your apps are still building.")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Stop these tips" })).toHaveLength(1);
  });
});
