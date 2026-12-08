import { expect, it, vi } from "vitest";
import { listenForBtw, routeBtw } from "../../../shell/src/components/chat/web-btw-requests.js";

// Fault: a /btw question is sent to the main chat, or reaches another chat's side panel.
it("routes /btw only to the side chat of the same open chat", () => {
  const mine = vi.fn();
  const other = vi.fn();
  const stopMine = listenForBtw("chat_mine", mine);
  listenForBtw("chat_other", other);
  expect(routeBtw("chat_mine", "/btw is this safe?")).toBe(true);
  expect(mine).toHaveBeenCalledWith("is this safe?");
  expect(other).not.toHaveBeenCalled();
  expect(routeBtw("chat_mine", "a normal message")).toBe(false);
  stopMine();
  expect(routeBtw("chat_mine", "/btw anyone?")).toBe(false);
  expect(routeBtw(undefined, "/btw no chat")).toBe(false);
});

// Fault (Codex P1-13): a second window on the same chat replaced the first window's listener; closing the second
// left the first sending /btw to the main agent.
it("keeps every open window's /btw listener for a chat", () => {
  const first = vi.fn();
  const second = vi.fn();
  listenForBtw("chat_two_windows", first);
  const closeSecond = listenForBtw("chat_two_windows", second);
  expect(routeBtw("chat_two_windows", "/btw newest?")).toBe(true);
  expect(second).toHaveBeenCalledWith("newest?");
  closeSecond();
  expect(routeBtw("chat_two_windows", "/btw still side?")).toBe(true);
  expect(first).toHaveBeenCalledWith("still side?");
});

it("keeps at most 32 listeners", () => {
  const first = vi.fn();
  listenForBtw("chat_cap_0", first);
  for (let i = 1; i <= 40; i++) listenForBtw(`chat_cap_${i}`, vi.fn());
  expect(routeBtw("chat_cap_0", "/btw evicted?")).toBe(false);
  expect(routeBtw("chat_cap_40", "/btw kept?")).toBe(true);
});
