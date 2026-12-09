import { describe, expect, it } from "vitest";
import { afterProbe, diagnostics, fixtureSshBridge, parseForm, targetLabel, type SshForm } from "./ssh";

const form = (patch: Partial<SshForm> = {}): SshForm => ({ name: "build-server", host: "build-server.local", user: "matrix", port: "22", signIn: "agent", keyPath: "", password: "", ...patch });

describe("3a.2 form", () => {
  it("accepts a host, user and port and names the machine after the host when the name is empty", () => {
    expect(parseForm(form({ name: "" }))).toEqual({ ok: true, target: { name: "build-server", host: "build-server.local", user: "matrix", port: 22, signIn: "agent" } });
  });
  it("rejects option-like or spaced hosts, bad ports and missing credentials", () => {
    expect(parseForm(form({ host: "-oProxyCommand=x" }))).toMatchObject({ ok: false, field: "host" });
    expect(parseForm(form({ host: "a b" }))).toMatchObject({ ok: false, field: "host" });
    expect(parseForm(form({ port: "70000" }))).toMatchObject({ ok: false, field: "port" });
    expect(parseForm(form({ signIn: "key", keyPath: "id_ed25519" }))).toMatchObject({ ok: false, field: "keyPath" });
    expect(parseForm(form({ signIn: "password" }))).toMatchObject({ ok: false, field: "password" });
  });
  it("only carries the credential for the chosen sign-in", () => {
    const parsed = parseForm(form({ signIn: "key", keyPath: "~/.ssh/id_ed25519", password: "leftover" }));
    expect(parsed.ok && parsed.target).toEqual({ name: "build-server", host: "build-server.local", user: "matrix", port: 22, signIn: "key", keyPath: "~/.ssh/id_ed25519" });
  });
});

describe("3a.3-3a.5 routing", () => {
  it("sends a timeout to unreachable, a rejected key to auth failed, and a pass to install", () => {
    expect(afterProbe({ reach: { ok: false, address: "10.0.0.12", timeoutS: 10 } }).step).toBe("unreachable");
    expect(afterProbe({ reach: { ok: true, ms: 38, hostKey: "k", tofu: true }, auth: { ok: false, tried: "2 keys" } }).step).toBe("auth-failed");
    expect(afterProbe({ reach: { ok: true, ms: 42, hostKey: "k", tofu: true }, auth: { ok: true, method: "ssh-agent", keyType: "ed25519" } }).step).toBe("install");
  });
  it("labels targets and never puts a password in diagnostics", () => {
    const parsed = parseForm(form({ signIn: "password", password: "hunter2", port: "2222" }));
    if (!parsed.ok) throw new Error("form");
    expect(targetLabel(parsed.target)).toBe("matrix@build-server.local:2222");
    expect(diagnostics(parsed.target, { step: "checking" })).not.toContain("hunter2");
  });
  it("fixture bridge walks the Figma outcomes", async () => {
    const signal = new AbortController().signal;
    const target = { name: "x", host: "203.0.113.7", user: "matrix", port: 22, signIn: "agent" as const };
    expect((await fixtureSshBridge.probe(target, signal)).reach.ok).toBe(false);
    expect((await fixtureSshBridge.probe({ ...target, host: "h.local", user: "nokey" }, signal)).auth?.ok).toBe(false);
  });
});
