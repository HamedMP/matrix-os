import { describe, expect, it } from "vitest";
import { deepLinkFromArgv, parseDeepLink } from "./deep-links";

describe("parseDeepLink", () => {
  it("reads the device-auth callback as a focus signal", () => {
    expect(parseDeepLink("matrixos://auth?status=approved")).toEqual({ kind: "auth", status: "approved" });
    expect(parseDeepLink("matrixos://auth?status=evil")).toEqual({ kind: "auth", status: "unknown" });
    expect(parseDeepLink("matrix-os://device-auth")).toEqual({ kind: "auth", status: "unknown" });
  });

  it("keeps the legacy scheme narrowed to device-auth without params", () => {
    expect(parseDeepLink("matrix-os://device-auth?status=approved")).toBeNull();
    expect(parseDeepLink("matrix-os://open/chat/abc")).toBeNull();
  });

  it("opens chats, terminals and apps by safe id", () => {
    expect(parseDeepLink("matrixos://open/chat/c_123")).toEqual({ kind: "open", target: "chat", id: "c_123" });
    expect(parseDeepLink("matrixos://open/terminal/t7?computer=primary")).toEqual({ kind: "open", target: "terminal", id: "t7", computer: "primary" });
  });

  it("refuses unknown targets, unsafe ids, slots and other schemes", () => {
    expect(parseDeepLink("matrixos://open/shell/x")).toBeNull();
    expect(parseDeepLink("matrixos://open/chat/..%2Fetc")).toBeNull();
    expect(parseDeepLink("matrixos://open/chat/a/b")).toBeNull();
    expect(parseDeepLink("matrixos://open/chat/a?computer=Bad%20Slot")).toBeNull();
    expect(parseDeepLink("https://matrix-os.com/open/chat/a")).toBeNull();
    expect(parseDeepLink(`matrixos://open/chat/${"a".repeat(3000)}`)).toBeNull();
    expect(parseDeepLink(42)).toBeNull();
  });

  it("finds a link among process arguments", () => {
    expect(deepLinkFromArgv(["/app", "--flag", "matrixos://auth?status=approved"])).toBe("matrixos://auth?status=approved");
    expect(deepLinkFromArgv(["/app", "--flag"])).toBeNull();
  });
});
