import { afterEach, expect, it } from "vitest";
import { createBrainHarness, type BrainHarness } from "./brain-test-support.js";

let h: BrainHarness;
afterEach(async () => { await h?.close(); });

async function put(path: string, content: string) {
  expect((await h.request("/notes", { method: "PUT", body: JSON.stringify({ path, content, baseEtag: null }) })).status).toBe(200);
}
const search = async (q: string) => (await h.request(`/search?q=${encodeURIComponent(q)}`)).json();

it("applies a negated word to the whole note even when another passage matches", async () => {
  h = await createBrainHarness({ watchVault: false });
  await put("Inbox/Excluded.md", `signal at the start\n${"plain filler ".repeat(6000)}\nflare at the end`);
  await put("Inbox/Included.md", "a signal without the excluded word");
  const { groups: [group] } = await search("signal -flare");
  expect(group.total).toBe(1);
  expect(group.results.map((row: { path: string }) => row.path)).toEqual(["Inbox/Included.md"]);
});

it("finds late phrases even below 64 KiB and with repeated terms in a single passage", async () => {
  h = await createBrainHarness({ watchVault: false });
  const short = `${"signal warning flare warning\n".repeat(300)}xylophone signal flare by the bay`;
  const dense = `${"go run ".repeat(350)}sealed go runbook`.replace("go runbook", "go signal");
  expect(Buffer.byteLength(short)).toBeLessThan(64 * 1024);
  await put("Inbox/Repeat.md", short);
  await put("Inbox/Dense.md", dense);
  expect((await search('"signal flare"')).groups[0]?.results[0]?.snippet.text).toContain("signal flare");
  expect((await search('"go signal"')).groups[0]?.results[0]?.snippet.text).toContain("go signal");
});
