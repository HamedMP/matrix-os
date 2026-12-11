import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const M_DIRS = [join(__dirname, "../../components/m"), join(__dirname, "../../components/studio")];

describe("M components read colours from tokens", () => {
  it("has no hex colour literals under components/m and components/studio", () => {
    const offenders: string[] = [];
    let scanned = 0;
    for (const dir of M_DIRS) {
      for (const file of readdirSync(dir)) {
        if (!/\.(ts|tsx)$/.test(file)) continue;
        scanned += 1;
        const source = readFileSync(join(dir, file), "utf8");
        if (/#[0-9a-fA-F]{3,8}\b/.test(source)) offenders.push(file);
      }
    }
    expect(scanned).toBeGreaterThan(3);
    expect(offenders).toEqual([]);
  });
});
