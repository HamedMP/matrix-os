import { describe, expect, it, vi } from "vitest";
import { openSheetSession } from "../../../../home/apps/sheets/src/session";
import { harness, sampleXlsx } from "./fakes";

describe("a save in place reaches the office home", () => {
  // Fault (Codex P1): saving a workbook over its own path (manual or autosave) never told the office
  // home, so the Continue card kept crediting the Assistant after the owner edited and saved.
  it("reports it as a save, at most once a minute per file, and an open as an open", async () => {
    const h = harness();
    h.files.put("Budget.xlsx", await sampleXlsx());
    const mirror = vi.fn(async () => undefined);
    const session = await openSheetSession({ ...h.deps, recentsMirror: mirror }, "Budget.xlsx");
    const sheet = session.getState().activeSheetId;
    session.setInputs(sheet, { row: 5, col: 0 }, [["7"]]);
    expect(await session.save()).toMatchObject({ status: "saved" });
    session.setInputs(sheet, { row: 6, col: 0 }, [["8"]]);
    expect(await session.save()).toMatchObject({ status: "saved" });
    const saves = mirror.mock.calls.filter(([, kind]) => kind === "saved");
    expect(saves.map(([path, kind]) => [path, kind])).toEqual([["Budget.xlsx", "saved"]]);
    // The write's own time goes with the report (Codex P1: a late report never outdates a newer edit).
    expect(saves[0]![2]).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    h.clock.now += 61_000;
    session.setInputs(sheet, { row: 7, col: 0 }, [["9"]]);
    expect(await session.save()).toMatchObject({ status: "saved" });
    expect(mirror.mock.calls.filter(([, kind]) => kind === "saved")).toHaveLength(2);
  });

  // Fault (Codex P1): a save inside the minute was dropped for good when the workbook was left.
  it("reports the last throttled save when the workbook is closed", async () => {
    const h = harness();
    h.files.put("Budget.xlsx", await sampleXlsx());
    const mirror = vi.fn(async () => undefined);
    const session = await openSheetSession({ ...h.deps, recentsMirror: mirror }, "Budget.xlsx");
    const sheet = session.getState().activeSheetId;
    session.setInputs(sheet, { row: 5, col: 0 }, [["7"]]);
    await session.save();
    session.setInputs(sheet, { row: 6, col: 0 }, [["8"]]);
    await session.save();
    expect(mirror.mock.calls.filter(([, kind]) => kind === "saved")).toHaveLength(1);
    session.dispose();
    expect(mirror.mock.calls.filter(([, kind]) => kind === "saved")).toHaveLength(2);
  });
});
