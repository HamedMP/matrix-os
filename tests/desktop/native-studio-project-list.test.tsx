/** @vitest-environment jsdom */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, render, screen, waitFor } from "@testing-library/react";
import React, { useLayoutEffect } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import type { StudioCheckoutRef, StudioProjectHome } from "@matrix-os/contracts/studio";
import { createSenderPolicy } from "../../desktop/src/main/ipc/sender-policy";
import { registerLocalProjectCheckoutIpc } from "../../desktop/src/main/project-checkouts/register";
import { useNativeStudioProjects } from "../../desktop/src/renderer/src/features/studio/use-native-studio-projects";

const deviceA = "00000000-0000-4000-8000-000000000001";
const deviceB = "00000000-0000-4000-8000-000000000002";

async function profile(deviceId: string, name: string) {
  const directory = await mkdtemp(join(tmpdir(), "studio-native-project-list-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const home = join(directory, "home");
  await mkdir(join(home, name), { recursive: true });
  const url = "http://localhost:3000/";
  const mainFrame = {};
  const sender = { isDestroyed: () => false, getURL: () => url, mainFrame };
  const authorize = createSenderPolicy({
    mainUrl: url, terminalUrl: `${url}terminal`,
    mainWindow: () => ({ isDestroyed: () => false, webContents: sender }), terminalWindow: () => null,
  });
  const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
  registerLocalProjectCheckoutIpc({ handle: (channel, handler) => { handlers.set(channel, handler); } }, {
    authorize, home, directory, profileId: async () => deviceId, listMachines: async () => [],
  });
  const invoke = async (channel: string, payload: unknown) => handlers.get(channel)!({ sender, senderFrame: mainFrame }, payload);
  const resolve = async (): Promise<StudioCheckoutRef> => {
    const { result } = await invoke("studio:project-checkout-resolve", { computerId: "local", path: name }) as { result: StudioCheckoutRef };
    return { projectId: result.projectId, checkoutId: result.checkoutId, computerId: result.computerId };
  };
  const accept = async (checkout: StudioCheckoutRef): Promise<StudioProjectHome> => {
    const { result } = await invoke("studio:project-checkout-opened", checkout) as { result: StudioProjectHome };
    return result;
  };
  return { invoke, resolve, accept };
}

it("keeps pending and stale Project results out of the mounted native sidebar inventory", async () => {
  const a = await profile(deviceA, "Studio work A");
  const b = await profile(deviceB, "Studio work B");
  let bound = a;
  let delayA = false;
  const release = Promise.withResolvers<void>();
  const invoke = vi.fn(async (channel: string, payload: unknown) => {
    const captured = bound;
    const result = await captured.invoke(channel, payload);
    if (captured === a && delayA && channel === "studio:project-checkout-list") await release.promise;
    return result;
  });
  vi.stubGlobal("operator", { invoke });
  onTestFinished(() => vi.unstubAllGlobals());

  let current: ReturnType<typeof useNativeStudioProjects> | undefined;
  function Projects({ deviceId }: { deviceId?: string }) {
    const list = useNativeStudioProjects(deviceId);
    useLayoutEffect(() => { current = list; }, [list]);
    return <><output>{list.status}</output><ul>{list.projects.map(project => <li key={project.projectId}>{project.name}</li>)}</ul></>;
  }

  const view = render(<Projects />);
  expect(invoke).not.toHaveBeenCalled();
  view.rerender(<Projects deviceId={deviceA} />);
  await screen.findByText("ready");
  const checkoutA = await a.resolve();
  expect(screen.queryByText("Studio work A")).toBeNull();
  const acceptedA = await a.accept(checkoutA);
  const notifyA = current!.onAcceptedHome;
  await act(async () => { await notifyA(checkoutA, { ...acceptedA, projectId: "proj_other" }); });
  expect(invoke).toHaveBeenCalledTimes(1);
  await act(async () => { await notifyA(checkoutA, acceptedA); });
  expect(screen.getByText("Studio work A")).toBeTruthy();

  delayA = true;
  let slow: Promise<void> | undefined;
  act(() => { slow = notifyA(checkoutA, acceptedA); });
  const checkoutB = await b.resolve();
  await b.accept(checkoutB);
  bound = b;
  view.rerender(<Projects deviceId={deviceB} />);
  expect(screen.queryByText("Studio work A")).toBeNull();
  await screen.findByText("Studio work B");
  const count = invoke.mock.calls.length;
  await act(async () => {
    release.resolve();
    await slow;
    await notifyA(checkoutA, acceptedA);
  });
  await waitFor(() => expect(screen.queryByText("Studio work A")).toBeNull());
  expect(screen.getByText("Studio work B")).toBeTruthy();
  expect(invoke).toHaveBeenCalledTimes(count);
});
