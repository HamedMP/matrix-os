// @vitest-environment jsdom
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
});
