import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HC_TERMINAL_ADDRESS_PATTERN, HcTerminalSchema } from "@matrix-os/herdr-core-client/terminal";
import { HerdrSessionIdSchema } from "@matrix-os/contracts/herdr-terminals";
import { AttentionItemRefSchema, StudioSpaceItemSchema } from "@matrix-os/contracts/studio";
import { LocalTerminalAddressSchema } from "@desktop/shared/local-terminals";

const PACKAGE_SRC = join(__dirname, "../../packages/herdr-core-client/src");
// Bidirectional overrides/isolates and zero-width marks render as nothing, so a
// reviewer cannot see them in source (the "Trojan Source" class of defect).
const INVISIBLE_CONTROLS = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u;

const terminal = (statusMessage: string) => ({ id: "t1", title: "build", status: "blocked", statusMessage });

describe("herdr-core terminal status messages", () => {
  it.each([
    ["left-to-right mark", "\u200e"],
    ["right-to-left mark", "\u200f"],
    ["right-to-left override", "\u202e"],
    ["first strong isolate", "\u2068"],
    ["C0 control", "\u0007"],
    ["C1 control", "\u009b"],
  ])("rejects a status message carrying a %s", (_name, control) => {
    expect(HcTerminalSchema.safeParse(terminal(`approve ${control}migration?`)).success).toBe(false);
  });

  it("accepts ordinary text, including non-Latin scripts", () => {
    expect(HcTerminalSchema.safeParse(terminal("approve the migration? — שלום")).success).toBe(true);
  });

  it("keeps blocked characters as readable escapes in the package source", () => {
    for (const file of readdirSync(PACKAGE_SRC).filter((name) => name.endsWith(".ts"))) {
      expect({ file, invisible: INVISIBLE_CONTROLS.test(readFileSync(join(PACKAGE_SRC, file), "utf8")) })
        .toEqual({ file, invisible: false });
    }
  });
});

describe("Herdr native addresses", () => {
  it.each(["t1j0", "t3m4", "t15j", "t2x4", "mac/t15j", "t6kf3jk5"])("accepts interleaved Herdr address %s through its supported consumers", (address) => {
    const sshHost = address.includes("/") ? address.split("/")[0]! : null;
    expect.soft(HC_TERMINAL_ADDRESS_PATTERN.test(address)).toBe(true);
    expect.soft(LocalTerminalAddressSchema.safeParse(address).success).toBe(true);
    expect.soft(AttentionItemRefSchema.safeParse({
      kind: "native-terminal", address, computerId: sshHost ? `ssh:${sshHost}` : "local",
    }).success).toBe(true);
    expect.soft(StudioSpaceItemSchema.safeParse({
      kind: "native-terminal", address, createdAtMs: 1712345678901,
      computer: { kind: "native", deviceId: "c25c1b02-8e4a-474b-8652-9908a340c220", sshHost },
    }).success).toBe(true);
    expect.soft(HerdrSessionIdSchema.safeParse(address).success).toBe(!sshHost);
    expect.soft(HcTerminalSchema.safeParse({ ...terminal("ready"), id: address }).success).toBe(!sshHost);
  });

  it.each(["t", "tmp", "t0", "t1a", "t1l", "tA", "t12345678", "../t1j0", "mac/../t1j0", "mac/t1j0\n"])("rejects malformed or oversized addresses %j", (address) => {
    expect.soft(HerdrSessionIdSchema.safeParse(address).success).toBe(false);
    expect.soft(LocalTerminalAddressSchema.safeParse(address).success).toBe(false);
  });
});
