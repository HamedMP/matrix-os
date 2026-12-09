import { describe, expect, it } from "vitest";
import { runStarted, runTone, runTook } from "../../../packages/ui/src/rabbits/run-format.js";

// 3d.3 Runs table (live Figma 3043:7531). Faults caught: every run dated in full instead of Today/weekday, minutes
// rounded away ("2 min" for 2m 10s), and a run waiting on its owner drawn like a finished one.

const now = new Date(2026, 11, 9, 12, 0);
const at = (days: number, hour: number, minute: number) => new Date(2026, 11, 9 - days, hour, minute).toISOString();
const time = (hour: number, minute: number) => new Date(2026, 0, 1, hour, minute).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

describe("run-format", () => {
  it("reads today, a weekday within the week, and the date beyond it", () => {
    expect(runStarted(at(0, 8, 30), now)).toBe(`Today ${time(8, 30)}`);
    expect(runStarted(at(2, 16, 2), now)).toMatch(new RegExp(`^\\S+ ${time(16, 2)}$`));
    expect(runStarted(at(2, 16, 2), now)).not.toMatch(/^Today/);
    const older = new Date(2026, 10, 29).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    expect(runStarted(at(10, 8, 30), now)).toBe(`${older} ${time(8, 30)}`);
  });

  it("keeps the seconds a run took", () => {
    expect(runTook(null)).toBe("—");
    expect(runTook(4_000)).toBe("4s");
    expect(runTook(130_000)).toBe("2m 10s");
    expect(runTook(3_900_000)).toBe("1h 5m");
  });

  it("marks waiting, failed and finished runs apart", () => {
    const run = { taskId: "task_run000001", startedAt: at(0, 8, 30), tookMs: 1, trigger: "schedule" as const, pendingApproval: false };
    expect(runTone({ ...run, status: "completed" })).toBe("ok");
    expect(runTone({ ...run, status: "failed" })).toBe("failed");
    expect(runTone({ ...run, status: "completed", pendingApproval: true })).toBe("waiting");
    expect(runTone({ ...run, status: "running" })).toBe("quiet");
  });
});
