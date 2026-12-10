// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SettingsPageArea } from "../../../packages/ui/src/settings/SettingsFrame.js";
import { studioHost } from "../../../packages/ui/src/studio/registry/studio-host.js";
import { bindSetupImportClient, SETUP_IMPORT_FLAG } from "../../../packages/ui/src/setup-import/default-client.js";
import { createSetupImportFixtureClient } from "../../../packages/ui/src/setup-import/fixture-client.js";
import { registerSetupImportStudio } from "../../../packages/ui/src/setup-import/studio-registration.js";

let unregister: () => void;
beforeEach(() => {
  unregister = registerSetupImportStudio(studioHost.host);
});

afterEach(() => {
  cleanup();
  bindSetupImportClient(null);
  unregister();
});

function bindFixture(stepsToFinish: number) {
  const client = createSetupImportFixtureClient({ stepsToFinish, latencyMs: 0 });
  const namespace = { ...client, targets: async () => ({ items: await client.targets() }) };
  bindSetupImportClient(() => namespace);
  return client;
}

async function startImport() {
  fireEvent.click(await screen.findByRole("button", { name: "Preview", exact: true }));
  fireEvent.click(await screen.findByRole("button", { name: "Import", exact: true }));
}

function openSettings(onReturnToApp: () => void) {
  return render(<SettingsPageArea activeId="bring-your-setup" context={{}} flagOn={(flag) => flag === SETUP_IMPORT_FLAG} onClose={onReturnToApp} />);
}

it("backgrounds the run and reattaches to fresh progress after returning to Settings", async () => {
  const client = bindFixture(5);
  const apply = vi.spyOn(client.runs, "apply");
  const onReturnToApp = vi.fn();
  const open = () => openSettings(onReturnToApp);

  const view = open();
  await startImport();
  const firstProgress = Number((await screen.findByRole("progressbar", { name: "Import progress" })).getAttribute("aria-valuenow"));
  fireEvent.click(screen.getByRole("button", { name: "Background", exact: true }));
  expect(onReturnToApp).toHaveBeenCalledOnce();
  view.unmount();

  const get = vi.spyOn(client.runs, "get").mockRejectedValueOnce(new Error("unavailable"));
  open();
  expect(await screen.findByText("Couldn't reopen this import")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry", exact: true }));
  const progress = await screen.findByRole("progressbar", { name: "Import progress" });
  expect(Number(progress.getAttribute("aria-valuenow"))).toBeGreaterThan(firstProgress);
  expect(get).toHaveBeenLastCalledWith({ runId: "run-1" }, { signal: expect.any(AbortSignal) });
  expect(apply).toHaveBeenCalledOnce();
});

it("returns from the report and restores it only for the same client", async () => {
  const client = bindFixture(1);
  const report = vi.spyOn(client.runs, "welcomeReport");
  const onReturnToApp = vi.fn();
  const open = () => openSettings(onReturnToApp);

  const view = open();
  await startImport();
  const welcome = await screen.findByRole("button", { name: "Welcome report", exact: true }, { timeout: 3500 });
  fireEvent.click(welcome);
  await screen.findByTestId("welcome-report");
  fireEvent.click(screen.getByRole("button", { name: "Open Studio", exact: true }));
  expect(onReturnToApp).toHaveBeenCalledOnce();
  view.unmount();

  const reopened = open();
  await screen.findByTestId("welcome-report");
  expect(report).toHaveBeenCalledTimes(2);
  reopened.unmount();

  const otherClient = bindFixture(1);
  const otherGet = vi.spyOn(otherClient.runs, "get");
  open();
  await screen.findByRole("button", { name: "Preview", exact: true });
  expect(otherGet).not.toHaveBeenCalled();
  expect(screen.queryByTestId("welcome-report")).toBeNull();
});

it("reattaches across transport refreshes only in the same authenticated runtime", async () => {
  const client = createSetupImportFixtureClient({ stepsToFinish: 5, latencyMs: 0 });
  const refreshedGet = vi.fn(client.runs.get);
  let namespace = { ...client, targets: async () => ({ items: await client.targets() }) };
  let runtimeGeneration = 3;
  bindSetupImportClient(() => namespace, () => runtimeGeneration);
  const returnToApp = vi.fn();

  const settings = openSettings(returnToApp);
  await startImport();
  await screen.findByRole("progressbar", { name: "Import progress" });
  fireEvent.click(screen.getByRole("button", { name: "Background", exact: true }));
  settings.unmount();

  namespace = { ...namespace, runs: { ...namespace.runs, get: refreshedGet } };
  const refreshed = openSettings(returnToApp);
  await screen.findByRole("progressbar", { name: "Import progress" });
  expect(refreshedGet).toHaveBeenLastCalledWith({ runId: "run-1" }, { signal: expect.any(AbortSignal) });
  refreshed.unmount();

  refreshedGet.mockClear();
  runtimeGeneration += 1;
  openSettings(returnToApp);
  await screen.findByRole("button", { name: "Preview", exact: true });
  expect(refreshedGet).not.toHaveBeenCalled();
});
