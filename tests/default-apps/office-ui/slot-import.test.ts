import { describe, expect, it, vi } from "vitest";
import { importSlotOnce } from "../../../home/apps/_shared/office-ui/home/slot-import";

describe("importSlotOnce", () => {
  // Fault: a second caller (StrictMode's second effect) gets null and never reloads the imported rows.
  it("gives every concurrent caller the same import result, and imports once", async () => {
    const kv = new Map<string, unknown>();
    const importFn = vi.fn(async (entries: unknown[]) => ({ imported: entries.length }));
    const bridge = {
      officeHome: { import: importFn } as never,
      readData: async (key: string) => kv.get(key) ?? null,
      writeData: async (key: string, value: string) => { kv.set(key, value); },
    };
    const list = async () => [{ path: "Documents/a.docx", openedAt: "2026-11-01T00:00:00.000Z" }];
    const [first, second] = await Promise.all([importSlotOnce(bridge, list), importSlotOnce(bridge, list)]);
    expect([first, second]).toEqual([1, 1]);
    expect(importFn).toHaveBeenCalledTimes(1);
  });

  // Fault: a failed slot read marks the migration done and the old recents are never imported.
  it("leaves the marker unset when the slot cannot be read", async () => {
    const kv = new Map<string, unknown>();
    const bridge = {
      officeHome: { import: vi.fn() } as never,
      readData: async (key: string) => kv.get(key) ?? null,
      writeData: async (key: string, value: string) => { kv.set(key, value); },
    };
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await importSlotOnce(bridge, async () => { throw new Error("db down"); })).toBeNull();
    expect(kv.has("office_home_migrated")).toBe(false);
  });
});
