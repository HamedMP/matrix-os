// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatForkProvenance } from "../../../packages/ui/src/chat/ForkProvenanceBanner.js";
import { createWs5ChatClient } from "../../../packages/ui/src/chat/ws5-chat-client.js";
import { createWs5TestApp, seedChatMessages } from "../../gateway/ws5/ws5-test-app.js";

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
beforeEach(async () => { h = await createWs5TestApp(); });
afterEach(async () => { cleanup(); await h?.destroy(); });

// Fault: a forked chat gives no way back to the chat it came from (R1 information scent).
it("shows where a fork came from, through the real routes, and opens the parent", async () => {
  const parent = await h.chats.create(h.owner(), { id: "chat_prov_parent", clientRequestId: "req_prov_parent", title: "Plan my week" });
  const ids = await seedChatMessages(h.fixture.db, parent.chat.id, 4);
  const forked = await createWs5ChatClient(h.request).fork(parent.chat.id, { clientRequestId: "req_prov_fork", throughMessageId: ids[1]! });
  const onOpenParent = vi.fn();
  render(<ChatForkProvenance request={h.request} chatId={forked.record.chat.id} onOpenParent={onOpenParent} />);
  fireEvent.click(await screen.findByRole("button", { name: "Plan my week" }, { timeout: 5_000 }));
  expect(onOpenParent).toHaveBeenCalledWith(parent.chat.id);
  cleanup();
  const { container } = render(<ChatForkProvenance request={h.request} chatId={parent.chat.id} onOpenParent={onOpenParent} />);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(container.textContent).toBe("");
});
