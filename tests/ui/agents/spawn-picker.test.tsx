// @vitest-environment gateway-renderer
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { SpawnPicker } from "../../../packages/ui/src/agents/SpawnPicker";
import { defaultSpawnForm, spawnRequestFrom } from "../../../packages/ui/src/agents/spawn-form";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services";
import type { SpawnRunner } from "../../../packages/gateway/src/agents/spawn-service";
import { createAgentsTestDb, OWNER } from "../../gateway/agents/support";
import { gatewayTransport } from "./support";

// jsdom has no modal dialogs; the real browser behaviour is covered by the e2e lane.
HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };

describe("spawn picker (80.1)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  const runs: Array<Parameters<SpawnRunner["run"]>[0]> = [];

  beforeEach(async () => {
    runs.length = 0;
    fixture = await createAgentsTestDb();
    const runner: SpawnRunner = {
      async run(input) {
        runs.push(input);
        const ref = { workspaceId: "w1", tabId: `t${runs.length}` };
        input.onStarted?.({ ref, tab: { name: input.name } });
        return { ref };
      },
    };
    services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix" });
  });
  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    await services.close();
    await fixture.close();
  });

  it("builds a request with the defaults: background, outlives, recoverable", () => {
    const built = spawnRequestFrom({ ...defaultSpawnForm(), name: "site-redesign", labels: ["frontend", "ticket=eng-812"], cwd: "~/projects/site" });
    expect(built.ok && built.request).toMatchObject({ target: "split_right", harness: "claude", background: true, lifetime: "outlive", keep: true, cwd: "projects/site", labels: { frontend: "", ticket: "eng-812" } });
    expect(spawnRequestFrom({ ...defaultSpawnForm(), name: "" })).toEqual({ ok: false, field: "name" });
    expect(spawnRequestFrom({ ...defaultSpawnForm(), name: "x", labels: ["Bad Label"] })).toEqual({ ok: false, field: "labels" });
    expect(spawnRequestFrom({ ...defaultSpawnForm("computer"), name: "x" })).toEqual({ ok: false, field: "target" });
  });

  it.each([
    ["Linux x86_64", "Ctrl+D", "Ctrl+Shift+D", "Ctrl+T", "Ctrl+K", "Ctrl+Enter"],
    ["MacIntel", "⌘D", "⌘⇧D", "⌘T", "⌘K", "⌘↵"],
  ])("labels the picker shortcuts for %s", (platform, right, below, tab, palette, submit) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    render(<SpawnPicker open onClose={vi.fn()} client={createAgentsClient(gatewayTransport(services))} onSpawned={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Split right/ })).toHaveTextContent(right);
    expect(screen.getByRole("button", { name: /Split below/ })).toHaveTextContent(below);
    expect(screen.getByRole("button", { name: /New tab/ })).toHaveTextContent(tab);
    expect(screen.getByText(/Also in /)).toHaveTextContent(palette);
    expect(screen.getByTestId("spawn-submit")).toHaveTextContent(submit);
  });

  it("spawns through the gateway and keeps inputs when the server refuses", async () => {
    const onSpawned = vi.fn();
    const client = createAgentsClient(gatewayTransport(services));
    render(<SpawnPicker open onClose={vi.fn()} client={client} onSpawned={onSpawned} />);
    fireEvent.click(screen.getByTestId("spawn-submit"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Give it a name");
    fireEvent.change(screen.getByPlaceholderText("site-redesign"), { target: { value: "lint-fix" } });
    fireEvent.change(screen.getByPlaceholderText("~/projects/site"), { target: { value: "../../etc" } });
    fireEvent.click(screen.getByTestId("spawn-submit"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Check the folder and labels");
    expect(screen.getByPlaceholderText("site-redesign")).toHaveValue("lint-fix");
    fireEvent.change(screen.getByPlaceholderText("~/projects/site"), { target: { value: "~/projects/site" } });
    fireEvent.click(screen.getByRole("button", { name: /New tab/ }));
    fireEvent.click(screen.getByTestId("spawn-submit"));
    await waitFor(() => expect(onSpawned).toHaveBeenCalled());
    expect(onSpawned.mock.calls[0]![0]).toMatchObject({ name: "lint-fix", placement: "tab", focus: false });
    expect(runs[0]).toMatchObject({ cwd: "/home/matrix/projects/site", argv: ["claude"] });
    expect(screen.getByRole("button", { name: /Computer…/ })).toBeDisabled();
  });

  // Fault detected (Codex R2 P1-3): the agent started but its answer was lost; Retry sent a new
  // request id, so the gateway started a second agent for the same submission.
  it("retries a submission whose answer was lost under the same request id, so only one agent starts", async () => {
    const onSpawned = vi.fn();
    const real = createAgentsClient(gatewayTransport(services));
    let answersLost = 1;
    const client = {
      ...real,
      spawn: async (request: Parameters<typeof real.spawn>[0]) => {
        const answer = await real.spawn(request);
        if (answersLost > 0) { answersLost -= 1; throw new Error("connection lost"); }
        return answer;
      },
    };
    render(<SpawnPicker open onClose={vi.fn()} client={client} onSpawned={onSpawned} />);
    fireEvent.change(screen.getByPlaceholderText("site-redesign"), { target: { value: "lint-fix" } });
    fireEvent.click(screen.getByTestId("spawn-submit"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong · Retry");
    fireEvent.click(screen.getByTestId("spawn-submit"));
    await waitFor(() => expect(onSpawned).toHaveBeenCalledTimes(1));
    expect(runs).toHaveLength(1);
    // The next submission is a new one.
    fireEvent.change(screen.getByPlaceholderText("site-redesign"), { target: { value: "docs" } });
    fireEvent.click(screen.getByTestId("spawn-submit"));
    await waitFor(() => expect(onSpawned).toHaveBeenCalledTimes(2));
    expect(runs.map((run) => run.name)).toEqual(["lint-fix", "docs"]);
  });
});
