import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "../..");
const STUDIO_DIRS = ["components/m", "components/studio", "app/(studio)", "lib/studio"];
const FORBIDDEN = /from\s+["'](?:@\/lib\/gateway-client|@\/lib\/requests(?:\/[^"']*)?|(?:\.\.\/)+lib\/(?:gateway-client|requests(?:\/[^"']*)?))["']/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe("Studio v2 import boundary (MB-F4)", () => {
  it("keeps Studio v2 code off the old gateway client and request modules", () => {
    const scanned = STUDIO_DIRS.flatMap((dir) => files(join(ROOT, dir)));
    expect(scanned.length).toBeGreaterThan(10);
    const offenders = scanned.filter((path) => FORBIDDEN.test(readFileSync(path, "utf8"))).map((path) => relative(ROOT, path));
    expect(offenders).toEqual([]);
  });

  it("the ESLint config carries the same rule for those folders", () => {
    const config = readFileSync(join(ROOT, "eslint.config.js"), "utf8");
    expect(config).toContain('"app/(studio)/**"');
    expect(config).toContain("@/lib/gateway-client");
  });

  it("detects a forbidden import", () => {
    expect(FORBIDDEN.test('import { fetchComputers } from "@/lib/requests/computers";')).toBe(true);
    expect(FORBIDDEN.test('import { GatewayClient } from "../../lib/gateway-client";')).toBe(true);
    expect(FORBIDDEN.test('import { useMobileClient } from "@/lib/client";')).toBe(false);
  });
});
