import { describe, expect, it } from "vitest";
import {
  CanonicalChatDetailResponseSchema,
  type CanonicalChatDetailResponse,
  type CanonicalChatRunActivity,
} from "@matrix-os/contracts";
import { wrapExternalContent } from "@matrix-os/kernel/security/external-content";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";
import {
  terminalSelectionReply,
  terminalDiscoveryChoices,
} from "../../packages/ui/src/herdr-sessions/terminal-discovery-choices";

const LABEL = "Use matrix-terminal.terminal_discover";
const RECOMMEND = "Use matrix-terminal.terminal_recommend";
const DEVICE = "a".repeat(64);

function inventoryDetail(result: unknown, label = LABEL, body = "Try 2 for desktop:made-up/t2."): CanonicalChatDetailResponse {
  const { snapshot } = createCanonicalChatFixture("completed");
  const run = snapshot.runs[0]!;
  const { project, providerBinding, activeRun: _activeRun, ...chat } = snapshot.chat;
  const base = { chatId: run.chatId, runId: run.id, occurredAt: run.createdAt };
  return CanonicalChatDetailResponseSchema.parse({
    record: { chat: { ...chat, messageCount: 2 }, projectId: project?.projectId, providerBinding },
    messages: [...snapshot.messages, {
      id: "msg_discovery", chatId: run.chatId, runId: run.id, turnId: run.turnId,
      seq: 2, role: "assistant", state: "committed", createdAt: run.createdAt,
      parts: [{ type: "text", text: body }],
    }],
    turns: snapshot.turns,
    runs: snapshot.runs,
    activities: [
      { ...base, id: "activity_start", sequence: 1, type: "run.status", status: "running" },
      { ...base, id: "activity_discover", sequence: 2, type: "tool.progress", label, toolCallId: "tool_discover", status: "running" },
      { ...base, id: "activity_output", sequence: 3, type: "tool.output", toolCallId: "tool_discover",
        text: wrapExternalContent(JSON.stringify(result), { source: "terminal" }), truncated: false },
      { ...base, id: "activity_done", sequence: 4, type: "tool.progress", label, toolCallId: "tool_discover", status: "completed" },
      { ...base, id: "activity_finish", sequence: 5, type: "run.status", status: "completed" },
    ],
  });
}

const studio = {
  machine: "matrix:Build_DEV", name: "Build Preview", status: "online", nextOffset: null,
  terminals: [
    { address: "matrix:Build_DEV/t1", title: "Tests", status: "idle" },
    { address: "matrix:Build_DEV/t2", title: "Review", status: "working" },
  ],
};
const other = { machine: "matrix:Other", name: "Other Preview", status: "online", nextOffset: null,
  terminals: [{ address: "matrix:Other/t1", title: "Other tests", status: "idle" }] };

function appendInventory(detail: CanonicalChatDetailResponse, result: unknown, label = LABEL) {
  const finished = detail.activities.pop()!;
  const key = "activity_page_" + detail.activities.length;
  const base = { chatId: finished.chatId, runId: finished.runId, occurredAt: finished.occurredAt, toolCallId: key };
  const seq = detail.activities.length;
  detail.activities.push(
    { ...base, id: key + "_start", type: "tool.progress", label, status: "running", sequence: seq + 1 },
    { ...base, id: key + "_output", type: "tool.output", truncated: false, sequence: seq + 2,
      text: wrapExternalContent(JSON.stringify(result), { source: "terminal" }) },
    { ...base, id: key + "_complete", type: "tool.progress", label, status: "completed", sequence: seq + 3 },
    { ...finished, sequence: seq + 4 },
  );
}

describe("current owner-authorized terminal discovery", () => {
  it("retains exact selectable addresses from separate computers discovered in the same run", () => {
    const detail = inventoryDetail(studio, LABEL, "1. Tests on Build Preview `matrix:Build_DEV/t1`\n2. Checks on Other Preview `matrix:Other/t1`");
    appendInventory(detail, other);
    const page = terminalDiscoveryChoices(detail, "web");
    expect(terminalSelectionReply("Use matrix:Build_DEV/t1 and run its tests", page, "web")?.address).toBe("matrix:Build_DEV/t1");
    expect(terminalSelectionReply("Use #2 and run its tests", page, "web")?.address).toBe("matrix:Other/t1");
    expect(terminalSelectionReply("Use #1 and run its tests", page, "web")?.address).toBe("matrix:Build_DEV/t1");
  });

  it("keeps a bounded same-Computer continuation across interleaved discovery", () => {
    const scope = "a".repeat(64);
    const first = { ...studio, total: 6, nextOffset: 5, pagination: { scope, offset: 0 }, terminals: Array.from({ length: 5 }, (_, index) => ({
      address: `matrix:Build_DEV/t${index + 1}`, title: `Session ${index + 1}`, status: "idle",
    })) };
    const second = { ...studio, total: 6, nextOffset: null, pagination: { scope, offset: 5 },
      terminals: [{ address: "matrix:Build_DEV/t6", title: "Session 6", status: "idle" }] };
    const orderedTerminals = [...first.terminals, ...second.terminals, ...other.terminals];
    const detail = inventoryDetail(first, LABEL,
      orderedTerminals.map((row, index) => `${index + 1}. ${row.title} \`${row.address}\``).join("\n"));
    appendInventory(detail, other);
    appendInventory(detail, second);
    const page = terminalDiscoveryChoices(detail, "web");
    expect(terminalSelectionReply("Use #1 and run tests", page, "web")?.address).toBe("matrix:Build_DEV/t1");
    expect(terminalSelectionReply("Use #6 and run tests", page, "web")?.address).toBe("matrix:Build_DEV/t6");
    expect(terminalSelectionReply("Use #7 and run tests", page, "web")?.address).toBe("matrix:Other/t1");
    expect(page?.choices).toHaveLength(7);

    appendInventory(detail, { ...second, total: 1, pagination: { scope, offset: 0 } });
    const fresh = terminalDiscoveryChoices(detail, "web");
    expect(terminalSelectionReply("Use matrix:Build_DEV/t1 and run tests", fresh, "web")?.address).toBeUndefined();
    expect(terminalSelectionReply("Use matrix:Build_DEV/t6 and run tests", fresh, "web")?.address).toBe("matrix:Build_DEV/t6");

    const changedQuery = inventoryDetail(first);
    appendInventory(changedQuery, { ...second, pagination: { scope: "b".repeat(64), offset: 5 } });
    expect(terminalDiscoveryChoices(changedQuery, "web")?.choices.map(choice => choice.address)).toEqual(["matrix:Build_DEV/t6"]);

    const multiComputerSearch = inventoryDetail({ ...first, machine: undefined, status: undefined, total: 7 });
    appendInventory(multiComputerSearch, { ...second, machine: undefined, status: undefined, total: 7,
      terminals: [...second.terminals, ...other.terminals] });
    expect(terminalDiscoveryChoices(multiComputerSearch, "web")?.choices).toHaveLength(7);
  });

  it("fences only the machine superseded by a newer offline discovery", () => {
    const detail = inventoryDetail(studio);
    appendInventory(detail, other);
    appendInventory(detail, { machine: studio.machine, status: "offline" });
    const page = terminalDiscoveryChoices(detail, "web");
    expect(page?.choices.map(choice => choice.address)).toEqual(["matrix:Other/t1"]);
    expect(terminalSelectionReply("Use matrix:Build_DEV/t1 and run the tests", page, "web")).toMatchObject({ selectionOnly: false });
    expect(terminalSelectionReply("Use matrix:Build_DEV/t1 and run the tests", page, "web")?.address).toBeUndefined();
  });

  it("treats a known zero terminal count as a refresh and an unknown count as presence only", () => {
    const detail = inventoryDetail(studio);
    appendInventory(detail, other);
    appendInventory(detail, { machines: [
      { id: studio.machine, name: studio.name, online: true, terminalCount: 0 },
      { id: other.machine, name: other.name, online: true, terminalCount: null },
    ] });
    expect(terminalDiscoveryChoices(detail, "web")?.choices.map(choice => choice.address)).toEqual(["matrix:Other/t1"]);
  });

  it("uses the latest scoped page per machine and preserves a separate machine's earlier page", () => {
    const detail = inventoryDetail(studio);
    appendInventory(detail, other);
    appendInventory(detail, { ...studio, terminals: [{ ...studio.terminals[1], title: "Fresh tests" }] });
    const page = terminalDiscoveryChoices(detail, "web");
    expect(page?.choices.map(({ address, title }) => ({ address, title }))).toEqual([
      { address: "matrix:Build_DEV/t2", title: "Fresh tests" },
      { address: "matrix:Other/t1", title: "Other tests" },
    ]);
  });

  it("does not recover a superseded recommendation through its exact address", () => {
    const recommendation = { address: "matrix:Build_DEV/t2", title: "Review", revision: "b".repeat(64) };
    const detail = inventoryDetail({ recommendation }, RECOMMEND);
    appendInventory(detail, { ...studio, terminals: studio.terminals.slice(0, 1) });
    const page = terminalDiscoveryChoices(detail, "web");
    expect(page?.recommendation).toBeUndefined();
    expect(terminalSelectionReply("Use matrix:Build_DEV/t2 and run tests", page, "web")?.address).toBeUndefined();
  });

  it.each([RECOMMEND, LABEL])("rejects a numbered reply if %s identified a previous process at the same address", label => {
    const original = { address: "matrix:Build_DEV/t2", title: "Review", revision: "b".repeat(64) };
    const replacement = { ...original, revision: "c".repeat(64) };
    const stable = { address: "matrix:Build_DEV/t1", title: "Tests", revision: "d".repeat(64) };
    const first = label === RECOMMEND ? { recommendation: original } : { ...studio, terminals: [stable, original] };
    const detail = inventoryDetail(first, label, "1. Review at `matrix:Build_DEV/t2`\n2. Tests at `matrix:Build_DEV/t1`");
    appendInventory(detail, { ...studio, terminals: [stable, replacement] });

    const page = terminalDiscoveryChoices(detail, "web");
    expect(terminalSelectionReply("Use #1 and run its tests", page, "web")).toEqual({ selectionOnly: false });
    expect(terminalSelectionReply("1", page, "web")).toEqual({ selectionOnly: true });
    expect(terminalSelectionReply("Use #2 and run its tests", page, "web")?.choice?.revision).toBe(stable.revision);
    expect(terminalSelectionReply("Use matrix:Build_DEV/t2 and run tests", page, "web")?.choice?.revision).toBe(replacement.revision);
    expect(terminalSelectionReply("Use the recommended terminal", page, "web")).toEqual({ selectionOnly: true });
  });

  it("does not revive a changed ordinal when another terminal is recommended later", () => {
    const original = { address: "matrix:Build_DEV/t2", title: "Review", revision: "b".repeat(64) };
    const replacement = { ...original, revision: "c".repeat(64) };
    const latest = { address: "matrix:Build_DEV/t1", title: "Tests", revision: "d".repeat(64) };
    const detail = inventoryDetail({ recommendation: original }, RECOMMEND, "1. Review at `matrix:Build_DEV/t2`");
    appendInventory(detail, { ...studio, terminals: [latest, replacement] });
    appendInventory(detail, { recommendation: latest }, RECOMMEND);

    const page = terminalDiscoveryChoices(detail, "web");
    expect(terminalSelectionReply("Use #1 and run its tests", page, "web")).toEqual({ selectionOnly: false });
    expect(terminalSelectionReply("Use the recommended terminal", page, "web")?.choice).toEqual(latest);
  });

  it("retains the process mismatch across a withheld desktop inventory without reviving old choices", () => {
    const machine = `desktop:${DEVICE}`;
    const original = { address: machine + "/t1", title: "Build", revision: "a".repeat(64) };
    const replacement = { ...original, revision: "b".repeat(64) };
    const detail = inventoryDetail({ machine, terminals: [original, { ...original, address: machine + "/t2" }] },
      LABEL, "1. Build at `" + original.address + "`");
    appendInventory(detail, {});
    const withheld = detail.activities.at(-3);
    if (withheld?.type !== "tool.output") throw new Error("Missing inventory");
    withheld.truncated = true;
    appendInventory(detail, { machine, terminals: [replacement] });

    const page = terminalDiscoveryChoices(detail, "desktop");
    expect(terminalSelectionReply("用第 1 个，跑测试", page, "desktop")).toEqual({ selectionOnly: false });
    expect(page?.choices).toEqual([replacement]);
    expect(terminalSelectionReply("Use " + replacement.address, page, "desktop")?.choice).toEqual(replacement);
  });

  it("keeps the recommendation when discovery confirms the same revision", () => {
    const recommendation = { address: "matrix:Build_DEV/t2", title: "Review", revision: "b".repeat(64) };
    const detail = inventoryDetail({ recommendation }, RECOMMEND, "1. Review at `matrix:Build_DEV/t2`");
    appendInventory(detail, { ...studio, terminals: [recommendation] });

    const page = terminalDiscoveryChoices(detail, "web");
    expect(terminalSelectionReply("Use the recommended terminal", page, "web")?.choice).toEqual(recommendation);
    expect(terminalSelectionReply("Use #1 and run its tests", page, "web")?.choice?.revision).toBe(recommendation.revision);
  });

  it("still checks withheld inventory between a full choice list and its recommendation", () => {
    const detail = inventoryDetail({ recommendation: { address: "matrix:Older/t1", title: "Older", revision: "b".repeat(64) } }, RECOMMEND);
    appendInventory(detail, {});
    const suppressed = detail.activities.at(-3);
    if (suppressed?.type !== "tool.output") throw new Error("Missing suppressed inventory output");
    suppressed.truncated = true;
    for (let index = 1; index <= 5; index++) {
      const machine = `matrix:Computer${index}`;
      appendInventory(detail, { machine, status: "online", terminals: Array.from({ length: 5 }, (_, row) => ({
        address: `${machine}/t${row + 1}`, title: `Shell ${row + 1}`,
      })) });
    }
    const page = terminalDiscoveryChoices(detail, "web");
    expect(page?.choices).toHaveLength(25);
    expect(page?.recommendation).toBeUndefined();
  });

  it("projects an exact agent recommendation only from the current recommendation tool, separately from numbered choices", () => {
    const recommended = { address: "matrix:Build_DEV/t2", title: "Review", revision: "b".repeat(64) };
    const detail = inventoryDetail({ recommendation: recommended }, RECOMMEND);
    expect(terminalDiscoveryChoices(detail, "web")).toMatchObject({ choices: [], recommendation: recommended });
    expect(terminalDiscoveryChoices(detail, "desktop")).toBeUndefined();
    expect(terminalDiscoveryChoices(inventoryDetail({ recommendation: recommended }), "web")).toBeUndefined();
    expect(terminalDiscoveryChoices(inventoryDetail({
      recommendation: { address: recommended.address, title: recommended.title },
    }, RECOMMEND), "web")).toBeUndefined();
    expect(terminalDiscoveryChoices(inventoryDetail({
      recommendation: { ...recommended, revision: "invalid" },
    }, RECOMMEND), "web")).toBeUndefined();
  });

  it("discards a prior recommendation when the newest recommendation fails or is withheld", () => {
    const result = { recommendation: { address: "gateway/t2", title: "Existing tests", revision: "b".repeat(64) } };
    const detail = inventoryDetail(result, RECOMMEND);
    expect(terminalDiscoveryChoices(detail, "desktop")?.recommendation).toMatchObject(result.recommendation);
    const final = detail.activities.pop()!;
    const later = { chatId: final.chatId, runId: final.runId, occurredAt: final.occurredAt, toolCallId: "tool_later" };
    detail.activities.push(
      { ...later, id: "activity_rec_start", sequence: 5, type: "tool.progress", label: RECOMMEND, status: "running" },
      { ...later, id: "activity_rec_withheld", sequence: 6, type: "tool.output", text: "Output withheld", truncated: true },
      { ...later, id: "activity_rec_finish", sequence: 7, type: "tool.progress", label: RECOMMEND, status: "completed" },
      { ...final, sequence: 8 },
    );
    expect(terminalDiscoveryChoices(detail, "desktop")).toBeUndefined();
  });

  it("binds numbers to verified addresses in the visible reply even when the agent reorders them", () => {
    const page = terminalDiscoveryChoices(inventoryDetail(studio, LABEL,
      "1. Review at `matrix:Build_DEV/t2`\n2. Tests at `matrix:Build_DEV/t1`"), "web");
    expect(page?.choices).toEqual([
      { address: "matrix:Build_DEV/t1", title: "Tests", computer: "Build Preview" },
      { address: "matrix:Build_DEV/t2", title: "Review", computer: "Build Preview" },
    ]);
    for (const reply of ["2", "Use #2", "Use #2, run the tests", "Use #2 to run the checks.", "用第2个", "用第 2 个，跑测试", "用第2个跑测试"]) {
      expect(terminalSelectionReply(reply, page, "web")?.address).toBe("matrix:Build_DEV/t1");
    }
    for (const reply of ["3", "20", "2 tests failed", "Use 2 factors", "Use #21", "第20个", "第2个例子", "2.5",
      "Use #2 or #1 to run tests", "Use #2, or #1", "The log says use #2", "yes", "Use matrix:other/t1 to run tests"]) {
      expect(terminalSelectionReply(reply, page, "web")?.address).toBeUndefined();
    }
    expect(terminalSelectionReply("2", undefined, "web")).toBeUndefined();
  });

  it("does not bind a number with repeated labels, unknown addresses, or two distinct addresses", () => {
    const page = terminalDiscoveryChoices(inventoryDetail(studio, LABEL,
      "1. a `matrix:Build_DEV/t1` or `matrix:Build_DEV/t2`\n2. b `matrix:unknown/t1`\n3. c `matrix:Build_DEV/t1`\n3. d `matrix:Build_DEV/t2`"), "web");
    for (const text of ["1", "2", "3"]) expect(terminalSelectionReply(text, page, "web")?.address).toBeUndefined();
    expect(terminalSelectionReply("Use matrix:Build_DEV/t2 to inspect tests", page, "web")?.address).toBe("matrix:Build_DEV/t2");
  });

  it("declines numbered rows with an unverified comparison, even when another address is selectable", () => {
    const page = terminalDiscoveryChoices(inventoryDetail(studio, LABEL,
      "1. Review at `matrix:unknown/t1` (compare with `matrix:Build_DEV/t1`)\n"
      + "2. Tests at gateway/t9 (compare with `matrix:Build_DEV/t2`)\n"
      + "3. Review at `matrix:Build_DEV/t2`"), "web");
    for (const reply of ["Use #1 and run tests", "Use #2 and run tests"]) {
      expect(terminalSelectionReply(reply, page, "web")?.address).toBeUndefined();
    }
    expect(terminalSelectionReply("Use #3 and run tests", page, "web")?.address).toBe("matrix:Build_DEV/t2");
  });

  it("declines ordinals when Markdown would show a different list number", () => {
    const page = terminalDiscoveryChoices(inventoryDetail(studio, LABEL,
      "1. Overview\n3. Review at `matrix:Build_DEV/t2`\n2. Tests at `matrix:Build_DEV/t1`"), "web");
    expect(terminalSelectionReply("Use #2 and run the tests", page, "web")?.address).toBeUndefined();
    expect(terminalSelectionReply("Use matrix:Build_DEV/t2 to inspect tests", page, "web")?.address).toBe("matrix:Build_DEV/t2");
  });

  it("distinguishes staging a recommendation from confirming it together with a real task", () => {
    const recommendation = { address: "matrix:Build_DEV/t2", title: "Review", revision: "b".repeat(64) };
    const page = terminalDiscoveryChoices(inventoryDetail({ recommendation }, RECOMMEND), "web");
    for (const text of ["Use the recommended terminal", "用你推荐的终端"]) {
      expect(terminalSelectionReply(text, page, "web")).toEqual({ address: recommendation.address, choice: recommendation, selectionOnly: true });
    }
    for (const text of ["Use the recommended terminal and run tests", "用你推荐的终端跑测试"]) {
      expect(terminalSelectionReply(text, page, "web")?.selectionOnly).toBe(false);
    }
    expect(terminalSelectionReply("Use the recommended terminals", page, "web")).toBeUndefined();
  });

  it("shows only surface-addressable entries and ignores inventory-only computers", () => {
    const detail = inventoryDetail({
      machines: [
        { id: "gateway", name: "Source", online: true, terminals: [{ address: "gateway/t8", title: "Local" }] },
        { id: `desktop:${DEVICE}`, name: "Studio", online: true, terminals: [{ address: `desktop:${DEVICE}/t9`, title: "Paired" }] },
        { id: `desktop:${DEVICE}/machine:lab`, name: "Lab", online: true,
          terminals: [{ address: `desktop:${DEVICE}/machine:lab/t3`, title: "Lab run" }] },
        { id: "herdr:old", name: "Backup", online: true, terminals: [{ address: "herdr:old/t1", title: "Backup run" }] },
        { id: "matrix:remote", name: "Remote", online: true, terminals: [{ address: "matrix:remote/t2", title: "Remote run" }] },
      ],
    });
    expect(terminalDiscoveryChoices(detail, "desktop")?.choices.map(choice => choice.address))
      .toEqual(["gateway/t8", `desktop:${DEVICE}/t9`, `desktop:${DEVICE}/machine:lab/t3`, "machine:old/t1"]);
    expect(terminalDiscoveryChoices(detail, "web")?.choices.map(choice => choice.address)).toEqual(["matrix:remote/t2"]);

    const inventoryOnly = inventoryDetail({
      machines: [{ id: "matrix:remote", name: "Remote", online: true, inventoryOnly: true,
        terminals: [{ address: "matrix:remote/t2", title: "Unavailable" }] }],
    });
    expect(terminalDiscoveryChoices(inventoryOnly, "web")).toBeUndefined();
  });

  it("rejects malformed routes, mismatched machine addresses and fetched output from non-discovery tools", () => {
    const badRoute = inventoryDetail({
      ...studio, terminals: [{ address: "matrix:dest/t1/../t2", title: "Route rejected" }],
    });
    expect(terminalDiscoveryChoices(badRoute, "web")).toBeUndefined();
    const wrongMachine = inventoryDetail({
      ...studio, terminals: [{ address: "matrix:other/t1", title: "Address rejected" }],
    });
    expect(terminalDiscoveryChoices(wrongMachine, "web")).toBeUndefined();

    const detail = inventoryDetail(studio);
    detail.activities = detail.activities.map(activity =>
      activity.type === "tool.progress" ? { ...activity, label: "Use imported.terminal_discover" } : activity);
    expect(terminalDiscoveryChoices(detail, "web")).toBeUndefined();
  });

  it("rejects non-owner projections, older messages, and later failed runs", () => {
    const detail = inventoryDetail(studio);
    const chat = detail.record.chat;
    expect(terminalDiscoveryChoices({
      ...detail, record: { ...detail.record, chat: { ...chat, ownerScope: { type: "org", ownerId: "org_other" } } },
    }, "web")).toBeUndefined();
    expect(terminalDiscoveryChoices({
      ...detail, messages: [...detail.messages, { ...detail.messages[0]!, seq: 3, id: "msg_later" }],
    }, "web")).toBeUndefined();
    expect(terminalDiscoveryChoices({
      ...detail, runs: [...detail.runs, { ...detail.runs[0]!, id: "run_later", status: "failed", outcome: "failed" }],
    }, "web")).toBeUndefined();

    detail.activities = detail.activities.map(activity =>
      activity.type === "tool.output" ? { ...activity, chatId: "chat_other" } : activity);
    expect(terminalDiscoveryChoices(detail, "web")).toBeUndefined();
  });

  it("does not let a slower previous call replace a newer failed lookup", () => {
    const detail = inventoryDetail(studio);
    const [start, discover, output, done, final] = detail.activities;
    if (!start || !discover || !output || !done || !final) throw new Error("Discovery fixture is incomplete");
    const later = { chatId: final.chatId, runId: final.runId, occurredAt: final.occurredAt, toolCallId: "tool_later" };
    detail.activities = [
      start,
      discover,
      { ...later, id: "activity_later_start", sequence: 3, type: "tool.progress", label: LABEL, status: "running" },
      { ...later, id: "activity_later_failure", sequence: 4, type: "tool.progress", label: LABEL, status: "failed" },
      { ...output, sequence: 5 },
      { ...done, sequence: 6 },
      { ...final, sequence: 7 },
    ];
    expect(terminalDiscoveryChoices(detail, "web")).toBeUndefined();
  });

  it.each([true, false])("does not reuse an earlier inventory if the latest call has no usable output (truncated=%s)", (truncated) => {
    const detail = inventoryDetail(studio);
    const final = detail.activities.pop()!;
    const later = { chatId: final.chatId, runId: final.runId, occurredAt: final.occurredAt, toolCallId: "tool_later" };
    detail.activities.push(
      { ...later, id: "activity_later_start", sequence: 5, type: "tool.progress", label: LABEL, status: "running" },
      ...(truncated ? [{
        ...later, id: "activity_later_output", sequence: 6, type: "tool.output",
        text: "Output withheld because it may contain private data.", truncated: true,
      } satisfies CanonicalChatRunActivity] : []),
      { ...later, id: "activity_later_done", sequence: truncated ? 7 : 6,
        type: "tool.progress", label: LABEL, status: "completed" },
      { ...final, sequence: truncated ? 8 : 7 },
    );
    expect(terminalDiscoveryChoices(detail, "web")).toBeUndefined();
  });
});
