import { link, lstat, mkdir, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { APP_FILE_HOME_DIR } from "../../../packages/contracts/src/app-files";
import { createHarness, errorCode, type AppFileHarness } from "./helpers";

// Fault detected: app code reads or changes the owner's approvals, or another protected place, by another name for it.
let harness: AppFileHarness;
beforeEach(async () => { harness = await createHarness(); });
afterEach(() => harness.cleanup());

const contentBase64 = Buffer.from("planted").toString("base64");
async function code(input: object): Promise<string> {
  const response = await harness.post(input);
  return response.status === 200 ? "ok" : await errorCode(response);
}
const outcomes = (path: string, dir: string) => Promise.all([
  { kind: "files.read", path }, { kind: "files.stat", path }, { kind: "files.list", dir },
  { kind: "files.write", path, contentBase64, ifVersion: null }, { kind: "files.write", path: `${dir}/planted.json`, contentBase64, ifVersion: null },
  { kind: "files.mkdir", path: `${dir}/planted` },
].map(code));
/** Two names for one directory, as on a disk that ignores case or with a second mount. */
async function alias(name: string, other: string): Promise<void> {
  await mkdir(join(harness.home, name), { recursive: true });
  await rename(join(harness.home, name), join(harness.home, other));
  await symlink(join(harness.home, other), join(harness.home, name));
}

it.each([["system", "app-os-grants.json"], ["system", "app-os-installations.json"], ["agents", "custom.md"]])(
  "refuses %s/%s behind another name for the directory, and does not list it", async (directory, file) => {
    await mkdir(join(harness.home, directory), { recursive: true });
    await writeFile(join(harness.home, directory, file), "secret");
    await alias(directory, "other");
    expect(await outcomes(`other/${file}`, "other")).toEqual(Array.from({ length: 6 }, () => "forbidden"));
    expect(await readFile(join(harness.home, "other", file), "utf8")).toBe("secret");
    await expect(lstat(join(harness.home, "other/planted"))).rejects.toMatchObject({ code: "ENOENT" });
    const home = await (await harness.post({ kind: "files.list", dir: APP_FILE_HOME_DIR })).json() as { entries: { name: string }[] };
    expect(home.entries.map(entry => entry.name)).not.toContain("other");
  });

it("answers not found for a denied place behind another name", async () => {
  await alias("data/browser-profiles", "data/other");
  await writeFile(join(harness.home, "data/other/cookies"), "c");
  expect(await outcomes("data/other/cookies", "data/other")).toEqual(Array.from({ length: 6 }, () => "not_found"));
});

it.each(["app-os-grants.json", "app-os-installations.json"])("refuses a hard link to system/%s", async (file) => {
  await writeFile(join(harness.home, "system", file), "secret");
  await mkdir(join(harness.home, "docs"));
  await link(join(harness.home, "system", file), join(harness.home, "docs/copy.json"));
  const path = "docs/copy.json";
  expect([await code({ kind: "files.read", path }), await code({ kind: "files.stat", path })]).toEqual(["forbidden", "forbidden"]);
  expect(await (await harness.post({ kind: "files.list", dir: "docs" })).json()).toMatchObject({ entries: [] });
});

it("keeps another directory usable whose name differs only in case from an existing one", async () => {
  await mkdir(join(harness.home, "System"));
  expect(await code({ kind: "files.write", path: "System/a.txt", contentBase64, ifVersion: null })).toBe("ok");
  // "agents" is missing here, and creating "Agents" would create it on a disk that ignores case.
  expect(await code({ kind: "files.mkdir", path: "Agents/custom" })).toBe("forbidden");
});
