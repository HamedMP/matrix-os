// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { studioTabKey, StudioProjectCheckoutError, type StudioCloneHereInput, type StudioCloneResult, type StudioProject } from "@matrix-os/contracts/studio";
import * as studio from "@matrix-os/ui/studio";

const projectId = "proj_matrix";
const local = "local";
const ci = "ssh:ci";
const cloud = "computer:primary";
const localRef = { projectId, checkoutId: "checkout_hmp", computerId: local };
const localCheckout = { ...localRef, path: "/home/hmp/code/matrix-os",
  git: { branch: "main", ahead: 2, behind: 0, status: "dirty" as const } };
const remoteCheckout = { projectId, checkoutId: "checkout_ci", computerId: ci, path: "/home/ci/projects/matrix-os",
  git: { branch: "release", ahead: 0, behind: 1, status: "clean" as const } };
const destination = { parentFolder: "/home/ci/projects", name: "matrix-os", recipeLabel: "github.com/acme/matrix-os" };
const remoteRef = { projectId, checkoutId: remoteCheckout.checkoutId, computerId: ci };
const initial: StudioProject = {
  projectId, name: "matrix-os", homeComputerId: local, homeState: "ready", checkouts: [localCheckout],
  targets: [
    { computerId: local, state: { status: "ready", checkouts: [localRef] } },
    { computerId: ci, state: { status: "ready", checkouts: [], cloneDestination: destination } },
    { computerId: cloud, state: { status: "offline" } },
  ],
};

const twoCheckouts: StudioProject = {
  ...initial,
  checkouts: [localCheckout, remoteCheckout],
  targets: initial.targets.map((target) => target.computerId === ci
    ? { computerId: ci, state: { status: "ready", checkouts: [remoteRef] } }
    : target),
};

function fixture(project: StudioProject = initial) {
  const owner = new AbortController();
  const target = new AbortController();
  const readProject = vi.fn(async () => project);
  const cloneHere = vi.fn<(input: StudioCloneHereInput, signal?: AbortSignal) => Promise<StudioCloneResult>>()
    .mockImplementation(async ({ projectId, computerId, clientRequestId }) => ({ projectId, computerId, clientRequestId, status: "pending" }));
  const getCloneHere = vi.fn();
  const openCheckout = vi.fn();
  const onCheckoutConfirmed = vi.fn();
  const fixComputer = vi.fn();
  const binding = { key: "owner-ci-generation-1", signal: target.signal, cloneHere, getCloneHere };
  const host: studio.StudioProjectPageHost = {
    catalog: { key: "owner-catalog-1", signal: owner.signal, readProject },
    computerFor: (id) => ({ name: id === ci ? "ci" : id === local ? "hmp" : "Main computer" }),
    cloneBindingFor: (id) => id === ci ? binding : null,
    openCheckout, onCheckoutConfirmed, fixComputer,
  };
  return { host, owner, target, readProject, cloneHere, getCloneHere, openCheckout, onCheckoutConfirmed, fixComputer };
}

function mount(host: studio.StudioProjectPageHost, computerId = local, unmountWhenInactive = false) {
  studio.registerStudioBuiltins();
  const ref = { kind: "builtin" as const, path: "__project__", computerId, instance: projectId };
  const registered = studio.resolveTabSurface(ref);
  expect(registered?.title).toBe("Project");
  if (!registered) throw new Error("Project tab has no registered surface");
  const Surface = registered.component;
  const page = (active: boolean, presenter = host) => <studio.StudioProjectPageContext.Provider value={presenter}>
    {active || !unmountWhenInactive ? <Surface tabId="project-window" tabRef={ref} active={active} /> : null}
  </studio.StudioProjectPageContext.Provider>;
  const view = render(page(true));
  return { activate: (active: boolean) => view.rerender(page(active)),
    replaceHost: (presenter: studio.StudioProjectPageHost) => view.rerender(page(true, presenter)) };
}

const computerCard = (name: string) => within(screen.getByRole("region", { name }));
const findProject = () => screen.findByRole("heading", { name: "matrix-os" });
const getAttempt = (cloneHere: ReturnType<typeof fixture>["cloneHere"]) => {
  const request = cloneHere.mock.calls[0]?.[0];
  if (!request) throw new Error("The confirmed target never received Clone here");
  const { projectId, computerId, clientRequestId } = request;
  return { projectId, computerId, clientRequestId };
};

afterEach(cleanup);

describe("V1 registered Project Checkouts and Clone here", () => {
  it("opens the verified checkout in Overview and keeps Checkouts available", async () => {
    const port = fixture(twoCheckouts);
    const selection = new AbortController();
    const startTerminal = vi.fn(async () => {});
    mount({ ...port.host, checkoutForTab: (id) => id === "project-window" ? { checkout: remoteRef, signal: selection.signal, startTerminal } : null });
    await findProject();

    expect(screen.getByRole("tab", { name: "Overview", selected: true })).toBeVisible();
    const overview = within(screen.getByRole("region", { name: "Opened on ci" }));
    expect(overview.getByText(remoteCheckout.path)).toBeVisible();
    expect(overview.getByText("release")).toBeVisible();
    expect(overview.queryByText(localCheckout.path)).not.toBeInTheDocument();
    fireEvent.click(overview.getByRole("button", { name: "New terminal" }));
    expect(startTerminal).toHaveBeenCalledExactlyOnceWith(remoteCheckout, expect.any(AbortSignal));

    fireEvent.click(screen.getByRole("tab", { name: "Checkouts" }));
    fireEvent.click(computerCard("hmp").getByRole("button", { name: "Open folder" }));
    expect(port.openCheckout).toHaveBeenCalledExactlyOnceWith(localCheckout, expect.any(AbortSignal));
  });

  it("shows the verified Overview without inventing terminal capability or a selection from Home", async () => {
    const { host } = fixture(twoCheckouts);
    const selection = new AbortController();
    const { replaceHost } = mount({ ...host, checkoutForTab: () => ({ checkout: remoteRef, signal: selection.signal }) });
    await findProject();
    expect(screen.getByRole("region", { name: "Opened on ci" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "New terminal" })).not.toBeInTheDocument();
    replaceHost({ ...host, checkoutForTab: () => ({ checkout: { ...remoteRef, checkoutId: "checkout_missing" }, signal: selection.signal }) });
    expect(screen.queryByRole("tab", { name: "Overview" })).not.toBeInTheDocument();
    expect(computerCard("hmp").getByText(localCheckout.path)).toBeVisible();
  });

  it("retires an outstanding launch with the accepted checkout occurrence", async () => {
    const port = fixture(twoCheckouts);
    const selection = new AbortController();
    const pending = Promise.withResolvers<void>();
    const startTerminal = vi.fn<NonNullable<studio.StudioProjectCheckoutOccurrence["startTerminal"]>>(() => pending.promise);
    const surface = mount({ ...port.host, checkoutForTab: () => ({ checkout: remoteRef, signal: selection.signal, startTerminal }) });
    await findProject();
    const launch = screen.getByRole("button", { name: "New terminal" });
    fireEvent.click(launch);
    expect(launch).toBeDisabled();
    act(() => selection.abort());
    expect(startTerminal.mock.calls[0]?.[1].aborted).toBe(true);
    expect(screen.queryByRole("region", { name: "Opened on ci" })).not.toBeInTheDocument();

    const next = new AbortController();
    const nextPending = Promise.withResolvers<void>();
    const startNext = vi.fn(() => nextPending.promise);
    surface.replaceHost({ ...port.host, checkoutForTab: () => ({ checkout: remoteRef, signal: next.signal, startTerminal: startNext }) });
    fireEvent.click(screen.getByRole("button", { name: "New terminal" }));
    expect(startNext).toHaveBeenCalledOnce();
    await act(async () => pending.reject(new Error("retired")));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Starting terminal…" })).toBeDisabled();
    await act(async () => nextPending.resolve());
    expect(screen.getByRole("button", { name: "New terminal" })).toBeEnabled();
  });

  it("shows a new accepted checkout after batched retirement and replacement in the same Project tab", async () => {
    const { host } = fixture(twoCheckouts);
    const previous = new AbortController();
    const next = new AbortController();
    const surface = mount({ ...host, checkoutForTab: () => ({ checkout: remoteRef, signal: previous.signal }) });
    expect(await screen.findByRole("region", { name: "Opened on ci" })).toBeVisible();
    act(() => {
      previous.abort();
      surface.replaceHost({ ...host, checkoutForTab: () => ({ checkout: localCheckout, signal: next.signal }) });
    });
    const overview = await screen.findByRole("region", { name: "Opened on hmp" });
    expect(within(overview).getByText(localCheckout.path)).toBeVisible();
  });

  it("keeps one launch claim through Checkouts, Project tab remount and same-identity readback", async () => {
    const port = fixture(twoCheckouts);
    const selection = new AbortController();
    const pending = Promise.withResolvers<void>();
    const startTerminal = vi.fn<NonNullable<studio.StudioProjectCheckoutOccurrence["startTerminal"]>>(() => pending.promise);
    const occurrence = { checkout: remoteRef, signal: selection.signal, startTerminal };
    const host = { ...port.host, checkoutForTab: () => occurrence };
    const surface = mount(host, local, true);
    const launch = () => screen.getByRole("button", { name: /New terminal|Starting terminal/ });
    await findProject();
    fireEvent.click(launch());

    fireEvent.click(screen.getByRole("tab", { name: "Checkouts" }));
    fireEvent.click(screen.getByRole("tab", { name: "Overview" }));
    expect(launch()).toBeDisabled();
    surface.activate(false);
    surface.activate(true);
    await findProject();
    expect(launch()).toBeDisabled();

    if (!host.catalog) throw new Error("Missing test catalog");
    surface.replaceHost({ ...host, catalog: { ...host.catalog, readProject: async () => ({ ...twoCheckouts,
      checkouts: [localCheckout, { ...remoteCheckout, git: { ...remoteCheckout.git, branch: "release/updated" } }],
    }) } });
    const overview = within(screen.getByRole("region", { name: "Opened on ci" }));
    expect(await overview.findByText("release/updated")).toBeVisible();
    expect(launch()).toBeDisabled();
    expect(startTerminal).toHaveBeenCalledOnce();
    expect(startTerminal.mock.calls[0]?.[1].aborted).toBe(false);
    await act(async () => pending.resolve());
    expect(launch()).toBeEnabled();
  });

  it.each(["release/next", null])("keeps SSH Git status explicit when branch is %s and divergence is unknown", async (branch) => {
    const remoteRef = { projectId, computerId: ci, checkoutId: remoteCheckout.checkoutId };
    const port = fixture({
      ...initial,
      checkouts: [localCheckout, { ...remoteCheckout, git: { branch, ahead: null, behind: null, status: "unavailable" } }],
      targets: initial.targets.map((target) => target.computerId === ci
        ? { computerId: ci, state: { status: "ready", checkouts: [remoteRef] } }
        : target),
    });
    mount(port.host);
    await findProject();

    const ssh = computerCard("ci");
    expect(ssh.getByText("Git status unavailable")).toBeVisible();
    if (branch !== null) expect(ssh.getByText(branch)).toBeVisible();
    expect(ssh.queryByText("Detached HEAD")).not.toBeInTheDocument();
    expect(ssh.queryByLabelText(/ahead, .*behind/)).not.toBeInTheDocument();
  });

  it("gives equal Project IDs separate native and hosted tab keys", () => {
    const native = studio.studioProjectPageRef(projectId);
    const hosted = studio.studioProjectPageRef(projectId, cloud);
    const preview = studio.studioProjectPageRef(projectId, "computer:preview");
    expect(native?.computerId).toBe(local);
    expect(hosted?.computerId).toBe(cloud);
    expect(preview?.computerId).toBe("computer:preview");
    if (!native || !hosted || !preview) throw new Error("Project references were not resolved");
    expect(new Set([native, hosted, preview].map(studioTabKey)).size).toBe(3);
    expect(studio.studioProjectPageId(hosted)).toBe(projectId);
    expect(studio.studioProjectPageId({ ...hosted, computerId: "computer:" })).toBeNull();
    expect(studio.studioProjectPageRef(projectId, ci)).toBeNull();
  });

  it("reads a hosted Project only from its matching catalog", async () => {
    const checkoutRef = { ...localRef, computerId: cloud };
    const checkout = { ...checkoutRef, runtimeProjectId: projectId, path: "projects/matrix-os", git: localCheckout.git };
    const hosted = fixture({ ...initial, name: "Hosted Matrix", homeComputerId: null, homeState: "unset",
      checkouts: [checkout], targets: [{ computerId: cloud, state: { status: "ready", checkouts: [checkoutRef] } }] });
    if (!hosted.host.catalog) throw new Error("Missing test catalog");
    mount({ ...hosted.host, catalog: { ...hosted.host.catalog, computerId: cloud } }, cloud);
    expect(await screen.findByRole("heading", { name: "Hosted Matrix" })).toBeVisible();
    expect(hosted.readProject).toHaveBeenCalledExactlyOnceWith(projectId, expect.any(AbortSignal));
  });

  it("does not fall back to an ambient hosted or native catalog", async () => {
    const { host, readProject } = fixture();
    if (!host.catalog) throw new Error("Missing test catalog");
    const { replaceHost } = mount(host, cloud);
    expect(screen.getByText("Project unavailable")).toBeVisible();
    replaceHost({ ...host, catalog: { ...host.catalog, computerId: "computer:preview" } });
    await act(async () => {});
    expect(screen.getByText("Project unavailable")).toBeVisible();
    expect(readProject).not.toHaveBeenCalled();
  });

  it("shows a verified checkout, an eligible absent checkout and an offline target distinctly", async () => {
    const port = fixture();
    mount(port.host);
    await findProject();

    expect(screen.getByText("Home: hmp")).toBeVisible();
    expect(computerCard("hmp").getByText(localCheckout.path)).toBeVisible();
    expect(computerCard("hmp").getByText("main")).toBeVisible();
    expect(computerCard("hmp").getByLabelText("2 ahead, 0 behind")).toBeVisible();
    expect(computerCard("hmp").getByText("Dirty")).toBeVisible();
    expect(computerCard("ci").getByText("No checkout yet")).toBeVisible();
    expect(computerCard("ci").getByRole("button", { name: "Clone here" })).toBeEnabled();
    expect(computerCard("Main computer").getByText("Offline")).toBeVisible();
    expect(computerCard("Main computer").queryByText("No checkout yet")).toBeNull();
    expect(computerCard("Main computer").queryByRole("button", { name: "Clone here" })).toBeNull();
    expect(port.cloneHere).not.toHaveBeenCalled();
  });

  it("keeps the target pending until the exact producer receipt confirms its checkout", async () => {
    const port = fixture();
    const receipt = Promise.withResolvers<StudioCloneResult>();
    port.getCloneHere.mockReturnValue(receipt.promise);
    mount(port.host);
    await findProject();

    const clone = computerCard("ci").getByRole("button", { name: "Clone here" });
    fireEvent.click(clone);
    fireEvent.click(clone);
    expect(port.cloneHere).toHaveBeenCalledOnce();
    const attempt = getAttempt(port.cloneHere);
    expect(port.cloneHere).toHaveBeenCalledWith(
      { ...attempt, parentFolder: destination.parentFolder, name: destination.name },
      expect.any(AbortSignal),
    );
    expect(attempt.computerId).toBe(ci);
    expect(computerCard("ci").getByText("Cloning…")).toBeVisible();
    expect(computerCard("ci").queryByText(remoteCheckout.path)).toBeNull();
    expect(computerCard("ci").queryByRole("button", { name: "Cancel" })).toBeNull();

    await act(async () => receipt.resolve({ ...attempt, status: "confirmed", checkout: remoteCheckout }));
    expect(await computerCard("ci").findByText(remoteCheckout.path)).toBeVisible();
    expect(computerCard("ci").getByText("release")).toBeVisible();
    expect(computerCard("ci").getByLabelText("0 ahead, 1 behind")).toBeVisible();
    expect(computerCard("ci").getByText("Clean")).toBeVisible();
    expect(screen.getByText("Home: hmp")).toBeVisible();
    expect(port.onCheckoutConfirmed).toHaveBeenCalledExactlyOnceWith(remoteCheckout);
    expect(port.openCheckout).not.toHaveBeenCalled();
    fireEvent.click(computerCard("ci").getByRole("button", { name: "Open folder" }));
    expect(port.openCheckout).toHaveBeenCalledExactlyOnceWith(remoteCheckout, expect.any(AbortSignal));
  });

  it("shows a terminal repository failure and explicitly retries the destination with a new receipt", async () => {
    const port = fixture();
    port.cloneHere.mockImplementation(async ({ projectId, computerId, clientRequestId }) => {
      const attempt = { projectId, computerId, clientRequestId };
      return clientRequestId === port.cloneHere.mock.calls[0]?.[0].clientRequestId
        ? { ...attempt, status: "failed", code: "repository_auth_required" }
        : { ...attempt, status: "confirmed", checkout: remoteCheckout };
    });
    mount(port.host);
    await findProject();
    fireEvent.click(computerCard("ci").getByRole("button", { name: "Clone here" }));

    expect(await computerCard("ci").findByText("Clone failed")).toBeVisible();
    expect(computerCard("ci").getByText(/repository authentication/i)).toBeVisible();
    expect(computerCard("ci").getByText(`${destination.parentFolder}/${destination.name}`)).toBeVisible();
    expect(computerCard("ci").queryByRole("button", { name: "Open folder" })).toBeNull();
    expect(port.onCheckoutConfirmed).not.toHaveBeenCalled();
    fireEvent.click(computerCard("ci").getByRole("button", { name: "Retry" }));
    expect(await computerCard("ci").findByText("Clean")).toBeVisible();
    expect(computerCard("ci").getByText(remoteCheckout.path)).toBeVisible();
    expect(port.cloneHere.mock.calls[1]?.[0]).toEqual({
      ...port.cloneHere.mock.calls[0]?.[0], clientRequestId: expect.any(String),
    });
    expect(port.cloneHere.mock.calls[1]?.[0].clientRequestId).not.toBe(getAttempt(port.cloneHere).clientRequestId);
  });

  it("distinguishes computer SSH authentication from a clone failure", async () => {
    const port = fixture({ ...initial, targets: [{ computerId: ci, state: { status: "auth_required", kind: "computer_ssh" } }] });
    mount(port.host);
    await findProject();
    expect(computerCard("ci").getByText("Can't reach ci")).toBeVisible();
    expect(computerCard("ci").queryByRole("button", { name: "Clone here" })).toBeNull();
    fireEvent.click(computerCard("ci").getByRole("button", { name: "Fix in Settings" }));
    expect(port.fixComputer).toHaveBeenCalledExactlyOnceWith(ci);
    expect(port.cloneHere).not.toHaveBeenCalled();
  });

  it("ignores a mismatched receipt and rechecks the exact attempt after the page returns", async () => {
    const port = fixture();
    const old = Promise.withResolvers<StudioCloneResult>();
    const next = Promise.withResolvers<StudioCloneResult>();
    port.getCloneHere.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    const page = mount(port.host);
    await findProject();
    fireEvent.click(computerCard("ci").getByRole("button", { name: "Clone here" }));
    const attempt = getAttempt(port.cloneHere);
    await act(async () => {});
    expect(port.getCloneHere).toHaveBeenCalledOnce();
    page.activate(false);
    await act(async () => old.resolve({ ...attempt, status: "confirmed", checkout: remoteCheckout }));
    expect(port.onCheckoutConfirmed).not.toHaveBeenCalled();
    page.activate(true);
    await act(async () => {});
    expect(port.getCloneHere).toHaveBeenCalledTimes(2);
    expect(port.getCloneHere).toHaveBeenLastCalledWith(attempt, expect.any(AbortSignal));
    await act(async () => next.resolve({
      ...attempt, status: "confirmed", checkout: { ...remoteCheckout, computerId: cloud },
    }));
    expect(computerCard("ci").queryByText(remoteCheckout.path)).toBeNull();
    expect(port.onCheckoutConfirmed).not.toHaveBeenCalled();
    expect(port.cloneHere).toHaveBeenCalledOnce();
  });

  it("uses the same receipt when the initial response is lost", async () => {
    const port = fixture();
    port.cloneHere.mockRejectedValue(new StudioProjectCheckoutError("unavailable"));
    port.getCloneHere.mockImplementation(async (attempt) => ({ ...attempt, status: "confirmed", checkout: remoteCheckout }));
    mount(port.host);
    await findProject();
    fireEvent.click(computerCard("ci").getByRole("button", { name: "Clone here" }));
    expect(await computerCard("ci").findByText(remoteCheckout.path)).toBeVisible();
    expect(port.getCloneHere).toHaveBeenCalledExactlyOnceWith(getAttempt(port.cloneHere), expect.any(AbortSignal));
    expect(port.cloneHere).toHaveBeenCalledOnce();
  });

  it("replays the original location and request ID after an absent receipt and catalog refresh", async () => {
    const port = fixture();
    port.cloneHere.mockRejectedValueOnce(new StudioProjectCheckoutError("unavailable"))
      .mockImplementationOnce(async ({ projectId, computerId, clientRequestId }) => (
        { projectId, computerId, clientRequestId, status: "confirmed", checkout: remoteCheckout }
      ));
    port.getCloneHere.mockImplementation(async (attempt) => ({ ...attempt, status: "not_found" }));
    const page = mount(port.host);
    await findProject();
    fireEvent.click(computerCard("ci").getByRole("button", { name: "Clone here" }));
    await computerCard("ci").findByRole("button", { name: "Retry" });

    const updatedDestination = { ...destination, parentFolder: "/home/ci/elsewhere", name: "renamed" };
    port.readProject.mockResolvedValue({
      ...initial, name: "matrix-os refreshed",
      targets: initial.targets.map((target) => target.computerId === ci && target.state.status === "ready"
        ? { ...target, state: { ...target.state, cloneDestination: updatedDestination } } : target),
    });
    page.replaceHost({ ...port.host, catalog: { ...port.host.catalog! } });
    expect(await screen.findByRole("heading", { name: "matrix-os refreshed" })).toBeVisible();
    expect(computerCard("ci").getByText(`${destination.parentFolder}/${destination.name}`)).toBeVisible();
    expect(computerCard("ci").queryByText(`${updatedDestination.parentFolder}/${updatedDestination.name}`)).toBeNull();
    expect(port.cloneHere).toHaveBeenCalledOnce();

    fireEvent.click(computerCard("ci").getByRole("button", { name: "Retry" }));
    expect(await computerCard("ci").findByText("Clean")).toBeVisible();
    expect(computerCard("ci").getByText(remoteCheckout.path)).toBeVisible();
    expect(port.cloneHere.mock.calls[1]?.[0]).toEqual(port.cloneHere.mock.calls[0]?.[0]);
  });

  it("does not recheck an old receipt through a replacement binding on the same row", async () => {
    const port = fixture();
    const reply = Promise.withResolvers<StudioCloneResult>();
    port.getCloneHere.mockReturnValue(reply.promise);
    const page = mount(port.host);
    await findProject();
    fireEvent.click(computerCard("ci").getByRole("button", { name: "Clone here" }));
    const attempt = getAttempt(port.cloneHere);
    await act(async () => {});
    expect(port.getCloneHere).toHaveBeenCalledOnce();
    const recheck = vi.fn(async () => ({ ...attempt, status: "confirmed" as const, checkout: remoteCheckout }));
    const replacement = { ...port.host.cloneBindingFor(ci)!, signal: new AbortController().signal, getCloneHere: recheck };
    port.target.abort();
    page.replaceHost({ ...port.host, cloneBindingFor: (id) => id === ci ? replacement : null });
    await act(async () => reply.resolve({ ...attempt, status: "confirmed", checkout: remoteCheckout }));
    expect(recheck).not.toHaveBeenCalled();
    expect(computerCard("ci").queryByText(remoteCheckout.path)).toBeNull();
    expect(port.onCheckoutConfirmed).not.toHaveBeenCalled();
  });
});
