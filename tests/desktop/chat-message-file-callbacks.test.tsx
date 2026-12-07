// @vitest-environment jsdom
import React from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";
import { useChatMessageFileCallbacks } from "@desktop/renderer/src/features/chat/use-chat-message-file-callbacks";
import { ChatFileNavigationProvider } from "@desktop/renderer/src/features/work/ChatFileNavigation";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";

vi.mock("@desktop/renderer/src/features/files/use-file-download", () => ({ useDesktopFileDownload: () => ({ download: vi.fn(), pending: false }) }));

function homeDetail(): CanonicalChatDetailResponse {
  const fixture = createCanonicalChatFixture("completed").snapshot;
  return {
    record: { chat: { id: fixture.chat.id, ownerScope: fixture.chat.ownerScope, title: fixture.chat.title, lifecycle: fixture.chat.lifecycle,
      attention: fixture.chat.attention, revision: fixture.chat.revision, messageCount: fixture.chat.messageCount, createdAt: fixture.chat.createdAt, updatedAt: fixture.chat.updatedAt } },
    messages: [], turns: [], runs: [], activities: [],
  } as CanonicalChatDetailResponse;
}

beforeEach(() => {
  const transport = { get: vi.fn(), getBlob: vi.fn() };
  useConnection.setState({ ...useConnection.getInitialState(), api: { ...transport, forRuntime: () => transport } as never, runtimeSlot: "primary", authGeneration: 1 }, true);
});
afterEach(cleanup);

function callbacks() {
  const wrapper = ({ children }: { children: React.ReactNode }) => <ChatFileNavigationProvider reveal={vi.fn()}>{children}</ChatFileNavigationProvider>;
  return renderHook(() => useChatMessageFileCallbacks(homeDetail(), []), { wrapper }).result.current;
}

it("offers no Download and no sidebar preview for a folder path in a message", () => {
  const actions = callbacks().fileActions!("apps/notes", "directory");
  expect(actions).not.toBeNull();
  expect(actions!.onDownload).toBeUndefined();
  expect(actions!.onOpenInEditor).toBeUndefined();
  expect(actions!.onOpenInSidebar).toBeUndefined();
  expect(actions!.onOpenInFiles).toBeDefined();
});

it("resolves a folder path written with a trailing slash", () => {
  const actions = callbacks().fileActions!("apps/notes/", "directory");
  expect(actions?.name).toBe("notes");
});

it("still offers Download for a file path in a message", () => {
  expect(callbacks().fileActions!("apps/notes/todo.md", "file")?.onDownload).toBeDefined();
});
