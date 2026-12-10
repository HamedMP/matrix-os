import { describe, expect, it } from "vitest";
import { presentsDoorOrigin } from "./dev-proxy";

describe("presentsDoorOrigin (dev proxy)", () => {
  it("presents the door origin for API, socket and file requests", () => {
    expect(presentsDoorOrigin("/api/v1/computers.list")).toBe(true);
    expect(presentsDoorOrigin("/ws/terminal/tab?client=cli")).toBe(true);
    expect(presentsDoorOrigin("/vm/studio-qa/api/chats?runtime=owned-1")).toBe(true);
    expect(presentsDoorOrigin("/files/system/icons/docs.png")).toBe(true);
  });

  it("keeps the browser's Origin for app files, so a sandboxed app's module scripts load", () => {
    expect(presentsDoorOrigin("/apps/notes/")).toBe(false);
    expect(presentsDoorOrigin("/apps/notes/assets/index-abc.js")).toBe(false);
    expect(presentsDoorOrigin("/vm/studio-qa/apps/notes/?runtime=owned-1")).toBe(false);
    expect(presentsDoorOrigin("/icons/docs.png")).toBe(false);
  });

  it("does not mistake an API path that mentions apps for an app file", () => {
    expect(presentsDoorOrigin("/api/apps/notes")).toBe(true);
    expect(presentsDoorOrigin("/apps-catalog")).toBe(true);
  });
});
