import { describe, expect, it } from "vitest";
import { scanDeterministicSecrets } from "../../../packages/contracts/src/store/index.js";
import { applyFileHashes, applyScan, emptyScrubState, findingId } from "../../../packages/gateway/src/store/publish-state.js";
import { rewriteRemovedFindings } from "../../../packages/gateway/src/store/rewrite.js";

function checkedFile(file: string, text: string) {
  const state = applyFileHashes(emptyScrubState(), { [file]: "checked-hash" });
  return applyScan(state, file, "checked-hash", scanDeterministicSecrets(text));
}

function removeAll(file: string, text: string) {
  const checked = checkedFile(file, text);
  return rewriteRemovedFindings(file, text, new Set(checked.findings.map(f => f.id)), checked.files[file]!.findingStarts!);
}

/** Greptile #4109: removing a finding must keep the app's code and JSON valid. */
describe("rewriteRemovedFindings", () => {
  it("keeps an assignment's name, separator and quotes and empties only the value", () => {
    const out = removeAll("src/app.ts", 'const token = "abcdefghijklmnopqrstuvwx";\nconsole.log(token);');
    expect(out.rewritten).toBeGreaterThan(0);
    expect(out.text).toContain('token = ""');
    expect(out.text).toContain("console.log(token);");
  });

  it("keeps JSON parseable", () => {
    const json = JSON.stringify({ api_key: "abcdefghijklmnopqrstuvwx", owner: "sam@gardens.example.org.uk" });
    const out = removeAll("config.json", json);
    const parsed = JSON.parse(out.text) as Record<string, string>;
    expect(parsed.api_key).toBe("");
    expect(parsed.owner).toBe("someone@example.com");
  });

  it("blocks when a selected removal cannot be applied", () => {
    expect(() => rewriteRemovedFindings("a.ts", 'const token = "abcdefghijklmnopqrstuvwx";', new Set(["0".repeat(24)]), {})).toThrow(expect.objectContaining({ code: "conflict" }));
  });

  it("removes the selected email occurrence without changing a kept path or identical email", () => {
    const file = "a.ts";
    const line = 'const values = ["🌱", "/home/sam/sam@gardens.co", "sam@gardens.co", "sam@gardens.co"];';
    const checked = checkedFile(file, line);
    const [email] = checked.findings.filter(hit => hit.ruleId === "personal.email");
    const out = rewriteRemovedFindings(file, line, new Set([email!.id]), checked.files[file]!.findingStarts!);
    expect(out.text).toBe('const values = ["🌱", "/home/sam/sam@gardens.co", "someone@example.com", "sam@gardens.co"];');
  });

  it("replays a legacy removal at the standalone match on the checked line", () => {
    const text = '["/home/sam/sam@gardens.co", "sam@gardens.co"]';
    const id = findingId("a.ts", { ruleId: "personal.email", line: 1, match: "sam@gardens.co" });
    expect(rewriteRemovedFindings("a.ts", text, new Set([id]), null).text).toBe('["/home/sam/sam@gardens.co", "someone@example.com"]');
  });
});

describe("shownFindings (Greptile #4174)", () => {
  it("drops left-out files first and shows every blocked file at least once", async () => {
    const { shownFindings } = await import("../../../packages/gateway/src/store/drafts.js");
    const many = (file: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${file}-${i}`, file, kind: "secret" as const, state: "blocked" }));
    const findings = [...many("a.js", 600), ...many("b.js", 600), ...many("c.js", 5)];
    const shown = shownFindings(findings, ["a.js"]);
    expect(shown.some(f => f.file === "a.js")).toBe(false);
    expect(new Set(shown.map(f => f.file))).toEqual(new Set(["b.js", "c.js"]));
    const all = shownFindings(findings, []);
    expect(all).toHaveLength(1000);
    expect(new Set(all.map(f => f.file))).toEqual(new Set(["a.js", "b.js", "c.js"]));
  });
});

describe("rewriteRemovedFindings across lines and key blocks (Greptile #4174)", () => {
  it("removes an assignment whose value is on the next line", () => {
    const json = '{\n  "api_key":\n    "abcdefghijklmnopqrstuvwx"\n}';
    const out = removeAll("config.json", json);
    expect(out.text).not.toContain("abcdefghijklmnopqrstuvwx");
    expect((JSON.parse(out.text) as Record<string, string>).api_key).toBe("");
  });
  it("removes a private key's whole PEM block", () => {
    const pem = ["-----BEGIN", "PRIVATE KEY-----"].join(" ") + "\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n" + ["-----END", "PRIVATE KEY-----"].join(" ") + "\nafter";
    const out = removeAll("certs/server.pem", pem);
    expect(out.text).toBe("\nafter");
  });
  it("blocks when a key block has no end marker", () => {
    const pem = ["-----BEGIN", "PRIVATE KEY-----"].join(" ") + "\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC";
    expect(() => removeAll("certs/server.pem", pem)).toThrow();
  });
});

describe("repeated secrets and chunk edges (Greptile #4174 round 5)", () => {
  it("removes every occurrence of the same secret on one line", () => {
    const line = 'a = { token: "abcdefghijklmnopqrstuvwx", backup: { token: "abcdefghijklmnopqrstuvwx" } }';
    expect(removeAll("a.ts", line).text).not.toContain("abcdefghijklmnopqrstuvwx");
  });
});

describe("submit keeps bytes it does not need to change (Greptile #4174 round 6)", () => {
  it("leaves a Latin-1 file without findings byte for byte", () => {
    const latin1 = Buffer.from([0x3c, 0x70, 0x3e, 0x63, 0x61, 0x66, 0xe9, 0x3c, 0x2f, 0x70, 0x3e]);
    const out = rewriteRemovedFindings("index.html", latin1.toString("utf8"), new Set(), {});
    expect(out.rewritten).toBe(0);
  });
});
