import { describe, expect, it } from "vitest";
import { isGatewayPath, joinGatewayPath } from "./gateway-path";

describe("joinGatewayPath (second computers route by ?runtime=)", () => {
  it("keeps the API path in the path and the runtime in the query", () => {
    expect(joinGatewayPath("/vm/studio-qa?runtime=owned-9a7e0001", "/api/chats?limit=100&lifecycle=active"))
      .toBe("/vm/studio-qa/api/chats?limit=100&lifecycle=active&runtime=owned-9a7e0001");
    expect(joinGatewayPath("/vm/studio-qa?runtime=owned-9a7e0001", "/api/terminal/workspaces")).toBe("/vm/studio-qa/api/terminal/workspaces?runtime=owned-9a7e0001");
  });

  it("leaves the primary and this-origin paths alone", () => {
    expect(joinGatewayPath("/vm/studio-qa", "/api/chats?limit=1")).toBe("/vm/studio-qa/api/chats?limit=1");
    expect(joinGatewayPath("", "/api/chats")).toBe("/api/chats");
  });

  it("never lets an API path re-route to another computer", () => {
    expect(joinGatewayPath("/vm/h?runtime=owned-1", "/api/x?runtime=owned-2")).toBe("/vm/h/api/x?runtime=owned-1");
  });

  it("refuses shapes the platform doesn't hand out", () => {
    expect(isGatewayPath("https://evil.example/vm/h")).toBe(false);
    expect(isGatewayPath("/vm/h?runtime=../x")).toBe(false);
    expect(isGatewayPath("/vm/h?other=1")).toBe(false);
    expect(() => joinGatewayPath("/etc/passwd", "/api/x")).toThrow();
  });
});
