import { describe, expect, it } from "vitest";
import { scanDeterministicSecrets } from "../../../packages/contracts/src/store/index.js";
import { findingId } from "../../../packages/gateway/src/store/publish-state.js";
import { rewriteRemovedFindings } from "../../../packages/gateway/src/store/rewrite.js";

/** Greptile #4109: removing a finding must keep the app's code and JSON valid. */
describe("rewriteRemovedFindings", () => {
  const removeAll = (file: string, text: string) => rewriteRemovedFindings(file, text, new Set(scanDeterministicSecrets(text).map(hit => findingId(file, hit))));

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

  it("changes nothing for an id that matches no finding", () => {
    expect(rewriteRemovedFindings("a.ts", 'const token = "abcdefghijklmnopqrstuvwx";', new Set(["0".repeat(24)])).rewritten).toBe(0);
  });
});
