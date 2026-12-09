// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";
import { matrixAgentStore } from "@matrix-os/ui/matrix-agent";
import { RightPanelHost, rightPanelTabs, studioCommands } from "@matrix-os/ui/studio";
import { ShellMatrixAgentHost } from "../../../shell/src/components/matrix-agent/ShellMatrixAgentHost";
import { registerVoiceStudio } from "../../../shell/src/components/matrix-agent/studio-registrations";
import type { ChatState } from "../../../shell/src/hooks/useChatState";

vi.mock("../../../shell/src/components/matrix-agent/use-shell-matrix-agent-enabled", () => ({ useShellMatrixAgentEnabled: () => true }));
vi.mock("../../../shell/src/components/matrix-agent/shell-matrix-agent-feed", () => ({ useShellMatrixAgentFeed: () => undefined, openTarget: vi.fn() }));
vi.mock("../../../shell/src/components/voice/voice-settings-page", () => ({ registerShellVoiceSettingsPage: () => undefined }));

afterEach(() => {
  cleanup();
  matrixAgentStore.reset();
  rightPanelTabs.clear();
  studioCommands.clear();
});

const commandId = "ws14.matrix-agent.dock";

it.each(["palette", "keyboard"])("docks Web Studio chat from the %s when its panel mounts, preserving the draft and setup action", (method) => {
  const openRightPanel = vi.fn();
  const host = { openTab: vi.fn(), openSettings: vi.fn(), openRightPanel };
  registerVoiceStudio(host);
  const openChat = vi.fn();
  const requestComposerDraft = vi.fn();
  const chat = { messages: [], requestComposerDraft } as unknown as ChatState;
  const resume = vi.fn();
  const context = { computerId: "local", projectPath: null, activeTab: null, openFile: vi.fn() };
  function mounted(tabId?: string) {
    return <><ShellMatrixAgentHost view="studio" chat={chat} openChat={openChat} openModelSettings={vi.fn()}
      onboardingContent={<button onClick={resume}>Resume setup</button>} />
      {tabId && <RightPanelHost {...{ context }} tabId={tabId} onTabChange={vi.fn()} width={360} isFlagOn={() => true} />}</>;
  }
  const { rerender } = render(mounted());
  act(() => matrixAgentStore.open());
  const draft = screen.getByRole("textbox", { name: "Message Matrix" });
  fireEvent.change(draft, { target: { value: "keep this draft" } });
  if (method === "palette") act(() => studioCommands.get(commandId)!.run());
  else fireEvent.keyDown(draft, { key: "j", code: "KeyJ", ctrlKey: true, altKey: true });
  expect(openRightPanel).toHaveBeenCalledExactlyOnceWith("voice-dock");
  expect(screen.getByRole("dialog", { name: "Matrix" })).toContainElement(draft);
  rerender(mounted("voice-dock"));
  const panel = screen.getByRole("region", { name: "Matrix" });
  expect(screen.queryByRole("dialog", { name: "Matrix" })).toBeNull();
  expect(screen.getAllByRole("textbox", { name: "Message Matrix" })).toHaveLength(1);
  expect(within(panel).getByRole("textbox")).toHaveValue("keep this draft");
  fireEvent.click(within(panel).getByRole("button", { name: "Resume setup" }));
  expect(resume).toHaveBeenCalledOnce();
  fireEvent.click(within(panel).getByRole("button", { name: "Open as chat tab" }));
  expect(requestComposerDraft).toHaveBeenCalledWith("keep this draft", { merge: true });
  expect(openChat).toHaveBeenCalledOnce();
});

it("restores the draft to the overlay after leaving the panel and ignores the dock key outside Studio", () => {
  const openRightPanel = vi.fn();
  registerVoiceStudio({ openTab: vi.fn(), openSettings: vi.fn(), openRightPanel });
  const props = { chat: { messages: [] } as unknown as ChatState, openChat: vi.fn(), openModelSettings: vi.fn() };
  const context = { computerId: "local", projectPath: null, activeTab: null, openFile: vi.fn() };
  const { rerender } = render(<><ShellMatrixAgentHost view="studio" {...props} /><RightPanelHost {...{ context }} tabId="voice-dock" onTabChange={vi.fn()} width={360} isFlagOn={() => true} /></>);
  fireEvent.change(screen.getByRole("textbox", { name: "Message Matrix" }), { target: { value: "switch views" } });
  rerender(<ShellMatrixAgentHost view="desktop" {...props} />);
  expect(screen.queryByRole("region", { name: "Matrix" })).toBeNull();
  fireEvent.keyDown(window, { key: "j", code: "KeyJ", ctrlKey: true, altKey: true });
  expect(openRightPanel).not.toHaveBeenCalled();
  act(() => matrixAgentStore.toggle());
  expect(within(screen.getByRole("dialog", { name: "Matrix" })).getByRole("textbox")).toHaveValue("switch views");
});

it("keeps docking out of the Web palette on hosts without a panel outlet", () => {
  registerVoiceStudio({ openTab: vi.fn(), openSettings: vi.fn() });
  expect(studioCommands.get(commandId)).toBeUndefined();
  expect(studioCommands.get("ws14.matrix-agent.open")).toBeDefined();
});
