import { describe, expect, it } from "vitest";

import { capacityCards, MobileCapacitySchema, reclaimRequestFor } from "../../packages/contracts/src/mobile.js";

const GB = 1024 ** 3;
const CAPACITY = MobileCapacitySchema.parse({
  reclaim: [
    { id: "rp_done", computerId: "a:mac", computerName: "This Mac", pressure: "warn", signal: "", items: [], neverTouched: [], state: "done", revision: 3 },
    { id: "rp_1", computerId: "a:mac", computerName: "This Mac", pressure: "critical", signal: "RAM 94%", items: [
      { id: "ri_1", kind: "orphaned_dev_server", label: "vite dev server (4h idle)", bytes: Math.round(2.2 * GB), undo: "restart" },
      { id: "ri_2", kind: "stale_build_cache", label: ".next cache", bytes: Math.round(1.5 * GB), undo: "rebuilds" },
      { id: "ri_3", kind: "finished_worktree", label: "ws4 worktree", bytes: Math.round(1.5 * GB), undo: "re-clone" },
      { id: "ri_4", kind: "agent_process_tree", label: "idle codex", bytes: GB, undo: "resume" },
    ], neverTouched: ["active agents"], state: "proposed", revision: 7 },
  ],
  jobComputers: [],
  pausedComputerIds: [],
  plan: { goalId: "goal_1", goalLabel: "Studio v2", basis: "", reservePct: 10, rows: [], suggestion: {
    jobLabel: "ws9-race", title: "ws9-race needs 7.5 GB", budgetLeftMinor: 1_970, budgetMinor: 2_000,
    options: [
      { id: "opt_job", kind: "job_computer", title: "16 GB job computer", detail: "16 GB job computer · ~$0.30 · 90d archive.", recommended: true },
      { id: "opt_wait", kind: "wait", title: "Wait", detail: "Starts when memory frees up", recommended: false },
    ],
  } },
});

describe("M17.9 reclaim memory and a job-computer suggestion (Figma 3372:297789)", () => {
  it("shows the open reclaim proposal and the job-computer suggestion as cards", () => {
    expect(capacityCards(CAPACITY)).toEqual({
      reclaim: {
        proposalId: "rp_1",
        title: "Memory pressure · This Mac",
        detail: "Reclaim 6.2 GB (4 idle items) · active work untouched.",
        button: "Reclaim 6.2 GB",
        items: [
          { id: "ri_1", label: "vite dev server (4h idle)", size: "2.2 GB", undo: "restart" },
          { id: "ri_2", label: ".next cache", size: "1.5 GB", undo: "rebuilds" },
          { id: "ri_3", label: "ws4 worktree", size: "1.5 GB", undo: "re-clone" },
          { id: "ri_4", label: "idle codex", size: "1 GB", undo: "resume" },
        ],
      },
      job: { goalId: "goal_1", jobLabel: "ws9-race", title: "ws9-race needs 7.5 GB", detail: "16 GB job computer · ~$0.30 · 90d archive." },
    });
  });

  it("reclaims all items, or the ones the owner chose", () => {
    expect(reclaimRequestFor(CAPACITY.reclaim[1]!, null)).toEqual({ proposalId: "rp_1", itemIds: ["ri_1", "ri_2", "ri_3", "ri_4"], baseRevision: 7 });
    expect(reclaimRequestFor(CAPACITY.reclaim[1]!, ["ri_2"])).toEqual({ proposalId: "rp_1", itemIds: ["ri_2"], baseRevision: 7 });
  });

  it("shows nothing when there is no pressure and no suggestion", () => {
    expect(capacityCards(MobileCapacitySchema.parse({ reclaim: [], jobComputers: [], pausedComputerIds: [], plan: null }))).toEqual({ reclaim: null, job: null });
  });
});
