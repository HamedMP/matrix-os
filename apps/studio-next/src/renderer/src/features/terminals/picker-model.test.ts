import { describe, expect, it } from "vitest";
import { computerSlug, highlight, pickerGroups, snippet, type PickerItem } from "./picker-model";

const item = (over: Partial<PickerItem>): PickerItem => ({
  key: over.title ?? "k", computer: "primary", computerLabel: "Main computer", workspaceId: "w", tabId: "t",
  title: "t", address: "main:main/1", space: "main", status: "idle", ...over,
});

describe("terminal picker", () => {
  it("finds by name, address, space and screen text, names first", () => {
    const items = [
      item({ key: "a", title: "api-soak · shell", screen: "$ bun run deploy:preview" }),
      item({ key: "b", title: "deploy-check · claude", status: "needs-you", address: "main:matrix-os-site/3" }),
      item({ key: "c", title: "kiki · zsh", computer: "mac", computerLabel: "This Mac", address: "mac:kiki/2" }),
    ];
    const groups = pickerGroups(items, "deploy", ["primary", "mac"]);
    expect(groups.map((group) => group.items.map((entry) => entry.key))).toEqual([["b", "a"]]);
    expect(groups[0]!.items[1]!.detail).toEqual({ kind: "screen", text: "$ bun run deploy:preview" });
    expect(pickerGroups(items, "kiki/2", ["primary", "mac"])[0]!.label).toBe("This Mac");
  });

  it("lists everything by urgency with an empty query, grouped in computer order", () => {
    const items = [item({ key: "idle" }), item({ key: "mac", computer: "mac", status: "working" }), item({ key: "needs", status: "needs-you" })];
    const groups = pickerGroups(items, "", ["primary", "mac"]);
    expect(groups.map((group) => group.computer)).toEqual(["primary", "mac"]);
    expect(groups[0]!.items.map((entry) => entry.key)).toEqual(["needs", "idle"]);
  });

  it("highlights the first match and slugs computer names", () => {
    expect(highlight("deploy-check · claude", "DEPLOY")).toEqual(["", "deploy", "-check · claude"]);
    expect(highlight("x", "y")).toEqual(["x", "", ""]);
    expect(computerSlug("Main computer", "primary")).toBe("main");
    expect(computerSlug("build-server", "build-server")).toBe("build");
  });

  it("cuts long screen lines to the match", () => {
    expect(snippet("hamed@host:~/projects/studio-v2-swarm/devhome/projects$ echo hello", "hello")).toBe("…/devhome/projects$ echo hello");
    expect(snippet("run deploy", "deploy")).toBe("run deploy");
  });
});
