import { describe, expect, it, vi } from "vitest";

vi.mock("@/platform/client", () => ({ currentBearer: async () => "token" }));

const { appLists } = await import("./connect-apps");

const apps = [
  { id: "slack", name: "Slack", category: "chat" },
  { id: "gmail", name: "Gmail", category: "email" },
  { id: "zendesk", name: "Zendesk", category: "support" },
  { id: "github", name: "GitHub", category: "dev" },
];
const connection = (service: string, status = "active") => ({ id: `c_${service}`, service, accountLabel: service, accountEmail: null, status, connectedAt: "" });

describe("Connect apps lists", () => {
  it("puts active connections in Connected and ranks the rest in Figma's popular order", () => {
    const lists = appLists(apps, [connection("gmail"), connection("slack", "expired")], "");
    expect(lists.connected.map((row) => row.app.name)).toEqual(["Gmail"]);
    expect(lists.popular.map((app) => app.id)).toEqual(["github", "slack", "zendesk"]);
  });

  it("filters both lists by the search and keeps a connection whose app the catalog lacks", () => {
    const lists = appLists(apps, [connection("custom_crm")], "crm");
    expect(lists.connected.map((row) => row.app.id)).toEqual(["custom_crm"]);
    expect(lists.popular).toEqual([]);
  });
});
