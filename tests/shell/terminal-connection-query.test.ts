import { describe, expect, it } from "vitest";
import { buildTerminalConnectionQuery } from "../../shell/src/components/terminal/terminal-connection-query.js";

const terminalRef = {
  workspaceId: "tws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  tabId: "tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
};

describe("Terminal connection query", () => {
  it("requests binary input, native scroll and credit flow control without changing an older client's optional fields", () => {
    expect(buildTerminalConnectionQuery({ terminalRef, fromSeq: 42, mobile: false })).toEqual({
      workspaceId: terminalRef.workspaceId,
      tabId: terminalRef.tabId,
      fromSeq: "42",
      client: "browser",
      inputCapability: "binary-input-v1",
      scrollCapability: "native-scroll-v1",
      creditCapability: "credit-v1",
    });
  });

  it("includes mobile ownership and measured size when provided", () => {
    expect(buildTerminalConnectionQuery({
      terminalRef, fromSeq: 0, mobile: true, lease: "observe", size: { cols: 120, rows: 36 },
    })).toMatchObject({
      client: "mobile", lease: "observe", cols: "120", rows: "36",
    });
  });
  it("binds a chat-only terminal socket to its chat", () => {
    expect(buildTerminalConnectionQuery({ terminalRef, fromSeq: 0, mobile: false, chatId: "chat_one" })).toMatchObject({ chat: "chat_one" });
  });
});
