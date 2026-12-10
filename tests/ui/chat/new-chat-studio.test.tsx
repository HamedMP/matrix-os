// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ChatNewChatContent } from "../../../packages/ui/src/chat/new-chat/ChatNewChatContent.js";
import { ComposerContextRow } from "../../../packages/ui/src/chat/composer/ComposerContextRow.js";

afterEach(cleanup);
const composer = <textarea aria-label="Message" />;

// Fault: the Studio empty state drifts from 3b.2 (question, escape hatch, three starters) or loses the composer.
it("asks one question about the project, offers a chat without a project, and three starters", () => {
  const onSelect = vi.fn();
  const onStartWithoutProject = vi.fn();
  render(<ChatNewChatContent logo={null} layout="wide" composer={composer} onSelect={onSelect}
    studio={{ projectName: "matrix-os", onStartWithoutProject, contextRow: <ComposerContextRow projectName="matrix-os" branch="fix-ci" permissionLabel="Ask before commands" /> }} />);
  expect(screen.getByRole("heading").textContent).toBe("What should we build in matrix-os?");
  fireEvent.click(screen.getByText("or start a chat without a project"));
  expect(onStartWithoutProject).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Message")).toBeTruthy();
  expect(screen.getByTestId("composer-context-row").textContent).toBe("matrix-osfix-ciAsk before commands");
  const starters = Array.from(document.querySelectorAll('[data-slot="chat-studio-starters"] button')).map((b) => b.textContent);
  expect(starters).toEqual(["Fix failing tests", "Explain this repo", "Review my last PR"]);
  expect(document.querySelectorAll('[data-slot="chat-studio-starters"] button > svg[aria-hidden="true"]')).toHaveLength(3);
  fireEvent.click(screen.getByText("Review my last PR"));
  expect(onSelect).toHaveBeenCalledWith("Review my last PR");
});

it("keeps the shipped screen without Studio, and a generic question without a project", () => {
  render(<ChatNewChatContent logo={null} layout="wide" composer={composer} onSelect={vi.fn()} />);
  expect(screen.getByRole("heading").textContent).toBe("What should we build today?");
  cleanup();
  render(<ChatNewChatContent logo={null} layout="wide" composer={composer} onSelect={vi.fn()} studio={{}} />);
  expect(screen.getByRole("heading").textContent).toBe("What should we build?");
  expect(screen.queryByText("or start a chat without a project")).toBeNull();
  cleanup();
  const { container } = render(<ComposerContextRow />);
  expect(container.innerHTML).toBe("");
});

// Fault: a pending transcript replaces the Studio hero and remounts the composer, clearing its local state.
it("keeps the composer mounted when a pending transcript replaces the Studio hero", () => {
  function Composer() {
    const [count, setCount] = React.useState(0);
    return <button type="button" onClick={() => setCount((value) => value + 1)}>Typed {count}</button>;
  }
  const props = { logo: null, layout: "wide" as const, composer: <Composer />, onSelect: () => {}, studio: {} };
  const view = render(<ChatNewChatContent {...props} />);
  fireEvent.click(screen.getByText("Typed 0"));
  view.rerender(<ChatNewChatContent {...props} body={<p>Pending reply</p>} />);
  expect(screen.getByText("Typed 1")).toBeTruthy();
});

// Fault (QA :3890): the host's connection-recovery line, added by wrapHero next to the hero, became a direct child of
// the full-width Studio column and rendered against the sidebar instead of inside the centred 716 px hero column.
it("keeps whatever the host adds around the Studio hero inside the centred hero column", () => {
  render(<ChatNewChatContent logo={null} layout="wide" composer={composer} onSelect={vi.fn()} studio={{}}
    wrapHero={(hero) => <>{hero}<section aria-label="Chat connection recovery">Check connection</section></>} />);
  const recovery = screen.getByRole("region", { name: "Chat connection recovery" });
  const column = recovery.parentElement!;
  expect(column.getAttribute("data-slot")).toBe("chat-studio-hero");
  expect(column.className).toContain("mx-auto");
  expect(column.className).toContain("max-w-[716px]");
  expect(column.contains(screen.getByRole("heading"))).toBe(true);
});
