// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { BtwSheet } from "../../../packages/ui/src/chat/BtwSheet.js";
import { MemoryRememberedNotices } from "../../../packages/ui/src/chat/MemoryRememberedNotices.js";
import { ReplyChip } from "../../../packages/ui/src/chat/composer/ReplyChip.js";
import { createMemoryClient } from "../../../packages/ui/src/memory/memory-client.js";
import { MemoryRepository } from "../../../packages/gateway/src/memory/repository.js";
import { createWs5TestApp } from "../../gateway/ws5/ws5-test-app.js";

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
beforeEach(async () => { h = await createWs5TestApp(); });
afterEach(async () => { cleanup(); await h?.destroy(); });

// Fault (privacy): remembered facts, quoted messages and side-chat text render outside the replay-blocked
// transcript, so session replay could record their plaintext.
it("keeps memory notices, the reply chip and the /btw sheet out of session replay", async () => {
  await new MemoryRepository(h.fixture.db as never).remember(h.owner(), {
    content: "Salary is 90k", kind: "fact", source: { kind: "chat", ref: "chat_mask", label: "x" }, state: "active",
  });
  render(<MemoryRememberedNotices client={createMemoryClient(h.request)} chatId="chat_mask" refreshKey={1} />);
  const notices = await screen.findByTestId("memory-remembered-notices");
  expect(notices.closest(".ph-no-capture")).not.toBeNull();
  cleanup();

  render(<ReplyChip label="Step 2: my private plan" onClear={() => {}} />);
  expect(screen.getByTestId("reply-chip").closest(".ph-no-capture")).not.toBeNull();
  cleanup();

  const client = { getSideChat: async () => ({ chatId: "chat_mask", messages: [], busy: false }), createSideChat: async () => ({}), askSideChat: async () => ({}) };
  render(<BtwSheet open asking={false} error={null} revision={0} chatId="chat_mask" client={client as never} onClose={() => {}} onSendToMain={() => {}} />);
  expect(screen.getByTestId("btw-sheet").closest(".ph-no-capture")).not.toBeNull();
});
