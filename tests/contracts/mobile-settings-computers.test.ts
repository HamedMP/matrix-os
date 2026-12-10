import { describe, expect, it } from "vitest";

import {
  settingsComputerDetail,
  settingsComputerOf,
  settingsComputersSubtitle,
  settingsComputerStatus,
  type SettingsComputer,
} from "../../packages/contracts/src/mobile.js";

const row = (over: Partial<SettingsComputer> = {}): SettingsComputer => ({ id: "a:primary", label: "Main computer", kind: "customer", state: "online", ...over });

describe("M12.4 Computers rows (Figma 3233:10646)", () => {
  it("maps inventory availability to a row state", () => {
    expect(settingsComputerOf({ id: "a:p", label: "Main computer", kind: "customer", availability: "unavailable" }).state).toBe("offline");
    expect(settingsComputerOf({ id: "a:p", label: "Main computer", kind: "customer", availability: "starting" }).state).toBe("starting");
  });

  it("never reads asleep or retrying as Offline", () => {
    expect(settingsComputerStatus(row({ state: "asleep" }))).toEqual({ word: "Asleep", tone: "waiting" });
    expect(settingsComputerStatus(row({ state: "retrying", retryCount: 3 }))).toEqual({ word: "Retry 3", tone: "waiting" });
    expect(settingsComputerStatus(row({ state: "offline" }))).toEqual({ word: "Offline", tone: "offline" });
  });

  it("describes the kind, sleep and last contact", () => {
    expect(settingsComputerDetail(row(), () => "")).toBe("Matrix cloud");
    expect(settingsComputerDetail(row({ plan: "free", state: "asleep" }), () => "")).toBe("Free · sleeps when idle");
    expect(settingsComputerDetail(row({ kind: "owned", state: "offline", lastSeenAt: 1 }), () => "3d ago")).toBe("Paired · last seen 3d ago");
  });

  it("counts computers and free cloud computers", () => {
    expect(settingsComputersSubtitle([row()])).toBe("1 computer");
    expect(settingsComputersSubtitle([row(), row({ plan: "free" }), row()])).toBe("3 computers · 1 free cloud computer");
  });
});
