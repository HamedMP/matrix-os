// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { createCanonicalProviderCatalogFixture } from "../../../../../../tests/contracts/fixtures/canonical-chat.js";
import { LibraryChat, type LibraryChatProps } from "./Chat.js";
import type { LibraryChatDraft } from "./draft.js";

afterEach(cleanup);

const catalog = createCanonicalProviderCatalogFixture();
const computers = [
  { id: "computer:main", label: "Main computer" },
  { id: "local", label: "This computer" },
  { id: "ssh:build", label: "Build server" },
];

function mountChat(computerId: string, runtime?: LibraryChatProps["runtime"]) {
  const onSend = vi.fn<LibraryChatProps["onSend"]>(async () => ({ chatId: "chat_accepted" }));
  const onStarted = vi.fn();
  function MountedDraft() {
    const [draft, setDraft] = useState<LibraryChatDraft>({
      id: "draft", text: "", attachments: [],
      placement: { computerId, projectId: null, spaceId: null },
    });
    return <LibraryChat draft={draft} places={{ computers, projects: [], spaces: [] }}
      catalog={catalog} runtime={runtime} onChange={setDraft} onSend={onSend} onStarted={onStarted} />;
  }
  render(<MountedDraft />);
  fireEvent.change(screen.getByRole("textbox", { name: "Ask anything" }), { target: { value: "Keep this draft" } });
  return { onSend, onStarted };
}

test("a cloud draft submits to its selected computer", async () => {
  const { onSend, onStarted } = mountChat("computer:main");
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(onStarted).toHaveBeenCalledWith("chat_accepted", expect.any(Object)));
  expect(onSend.mock.calls[0]?.[0]).toMatchObject({
    text: "Keep this draft", placement: { computerId: "computer:main" },
  });
});

test.each(computers.slice(1))("$label without Matrix Node keeps its draft targeted and offers setup", ({ id, label }) => {
  const onSetup = vi.fn();
  const { onSend } = mountChat(id, { kind: "matrix-node-required", onSetup });
  expect(screen.getByText(`Chat on ${label} needs Matrix Node`)).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Computer" }).textContent).toContain(label);
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send" });
  expect(send.disabled).toBe(true);
  if (send.form) fireEvent.submit(send.form);
  fireEvent.click(screen.getByRole("button", { name: "Set up Matrix Node" }));
  expect(onSetup.mock.calls[0]?.[0]).toBe(id);
  expect(onSend).not.toHaveBeenCalled();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Ask anything" }).value).toBe("Keep this draft");
});
