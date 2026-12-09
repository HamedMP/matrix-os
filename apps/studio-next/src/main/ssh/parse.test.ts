import { describe, expect, it } from "vitest";
import { StudioSshTargetSchema } from "../../shared/ssh";
import { keyEventInit } from "../../shared/window-channels";
import {
  authFailureSummary, keyscanLines, knownHostsName, machineName, parseSshConfigHosts, parseSystemFacts, pickFingerprint,
} from "./parse";

describe("parseSshConfigHosts", () => {
  it("lists named hosts with user, HostName and port, skipping patterns", () => {
    const text = [
      "Host *", "  ServerAliveInterval 30",
      "Host build-server build", "  HostName 10.0.0.5", "  User matrix", "  Port 2222",
      "Host gpu # comment", "  HostName=gpu.example.com",
      "Host *.internal", "  User nobody",
      "Match host x", "  User y",
    ].join("\n");
    expect(parseSshConfigHosts(text)).toEqual([
      { name: "build-server", address: "matrix@10.0.0.5 -p 2222" },
      { name: "build", address: "matrix@10.0.0.5 -p 2222" },
      { name: "gpu", address: "gpu.example.com" },
    ]);
  });
  it("ignores values that could be read as options", () => {
    expect(parseSshConfigHosts("Host evil\n  HostName -oProxyCommand=x\n  User -x")).toEqual([{ name: "evil", address: "evil" }]);
  });
});

describe("host keys", () => {
  it("prefers the ED25519 fingerprint", () => {
    const out = "3072 SHA256:rsaPrint host (RSA)\n256 SHA256:Qm4abc+/= host (ED25519)\n";
    expect(pickFingerprint(out)).toEqual({ fingerprint: "SHA256:Qm4abc+/=", type: "ed25519" });
    expect(pickFingerprint("nothing")).toBeNull();
  });
  it("keeps only key lines from ssh-keyscan", () => {
    expect(keyscanLines("# host:22 SSH-2.0\nhost ssh-ed25519 AAAAC3Nz\n[host]:2222 ecdsa-sha2-nistp256 AAAAE2V=\ngarbage")).toEqual([
      "host ssh-ed25519 AAAAC3Nz", "[host]:2222 ecdsa-sha2-nistp256 AAAAE2V=",
    ]);
  });
  it("names non-standard ports the way known_hosts does", () => {
    expect(knownHostsName("box", 22)).toBe("box");
    expect(knownHostsName("box", 2222)).toBe("[box]:2222");
  });
});

describe("parseSystemFacts", () => {
  it("reads the facts script and strips control characters", () => {
    const facts = parseSystemFacts("os=Linux\narch=x86_64\ndistro=Ubuntu 24.04\u001b[31m\nfree=3027000\nuid=1000\ntool=zellij\ntool=git\nnoise");
    expect(facts).toEqual({ os: "Linux", arch: "x86_64", distro: "Ubuntu 24.04[31m", freeBytes: 3_099_648_000, tools: ["zellij", "git"], root: false });
    expect(parseSystemFacts("uid=0").root).toBe(true);
  });
});

describe("authFailureSummary", () => {
  it("says what was tried, never ssh's raw text", () => {
    expect(authFailureSummary("user@h: Permission denied (publickey,password).", "agent", 2)).toBe("Tried 2 keys in ssh-agent · accepts publickey, password.");
    expect(authFailureSummary("Permission denied (publickey).", "key", 0)).toBe("The key file was refused · accepts publickey.");
    expect(authFailureSummary("@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@", "agent", 1)).toMatch(/Host key changed/);
  });
});

describe("machineName", () => {
  it("fits herdr-core's machine name rules", () => {
    expect(machineName("Build-Server")).toBe("build-server");
    expect(machineName("my box!")).toBe("my-box-");
    expect(machineName("---")).toBeNull();
  });
});

describe("StudioSshTargetSchema", () => {
  const base = { name: "box", host: "box.local", user: "matrix", port: 22, signIn: "agent" as const };
  it("refuses hosts and users that could be ssh options", () => {
    expect(StudioSshTargetSchema.safeParse(base).success).toBe(true);
    expect(StudioSshTargetSchema.safeParse({ ...base, host: "-oProxyCommand=x" }).success).toBe(false);
    expect(StudioSshTargetSchema.safeParse({ ...base, user: "-l" }).success).toBe(false);
    expect(StudioSshTargetSchema.safeParse({ ...base, signIn: "key", keyPath: "~/../etc/x" }).success).toBe(false);
    expect(StudioSshTargetSchema.safeParse({ ...base, signIn: "key" }).success).toBe(false);
    expect(StudioSshTargetSchema.safeParse({ ...base, signIn: "password" }).success).toBe(false);
  });
});

describe("keyEventInit (menu key replay)", () => {
  it("builds keydowns the page's bindings match", () => {
    expect(keyEventInit("mod+shift+d", true)).toEqual({ key: "d", code: "KeyD", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false });
    expect(keyEventInit("mod+t", false)).toMatchObject({ ctrlKey: true, metaKey: false });
    expect(keyEventInit("mod+]", true)).toMatchObject({ key: "]", code: "BracketRight" });
    expect(keyEventInit("mod+1", true)).toMatchObject({ key: "1", code: "Digit1" });
    expect(keyEventInit("ctrl+shift+tab", true)).toMatchObject({ key: "Tab", ctrlKey: true, shiftKey: true, metaKey: false });
  });
});
