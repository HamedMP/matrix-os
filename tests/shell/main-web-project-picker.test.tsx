// @vitest-environment gateway-renderer

import React from "react";
import { execFileSync } from "node:child_process";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CHAT_EXPECTED_TARGET_HEADER, parseChatExpectedTargetHeader } from "@matrix-os/contracts";
import { useComputerBinding } from "@matrix-os/ui/computers";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { afterEach, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../packages/gateway/src/request-principal.js";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { createWorkspaceRoutes } from "../../packages/gateway/src/workspace-routes.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

vi.mock("@/components/Desktop", () => ({ Desktop: () => null }));
vi.mock("@/components/Settings", () => ({ Settings: () => null }));
vi.mock("@/components/studio/use-web-studio-startup", () => ({ useWebStudioStartup: () => undefined }));
vi.mock("@/lib/posthog-client", () => ({ getShellFeatureFlagSource: () => undefined }));

const ownerId = "project-picker-owner";
const token = "fixture-owner-token";
const main = { handle: "owner", runtimeSlot: "primary", machineId: "fixture-main" };
const laptop = { handle: "owner", runtimeSlot: "owned-aabbccdd", machineId: "fixture-laptop" };
const mainRoute = "/vm/owner/~runtime/primary";
const laptopRoute = "/vm/owner/~runtime/owned-aabbccdd";
const documentPath = "/vm/owner?runtime=owned-aabbccdd";
const chosenPath = "studio-checkout";
const address = window.location.href;

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", address);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function initializeCheckout(path: string, branch: string) {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: path, stdio: "pipe" });
  git("init", "--initial-branch", branch);
  git("-c", "user.name=Studio Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false",
    "-c", "core.hooksPath=/dev/null", "commit", "--allow-empty", "-m", "Checkout fixture");
}

interface FixtureOptions {
  soleComputer?: boolean;
  holdCheckoutBody?: Promise<void>;
  refuseFirstFolderList?: boolean;
  refuseFirstLocation?: boolean;
  holdMainProof?: Promise<void>;
  inventoryUnavailable?: boolean;
}

async function fixture(options: FixtureOptions = {}) {
  vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "studio_v2,studio_v2_shell");
  vi.stubEnv("MATRIX_USER_ID", ownerId);
  vi.stubEnv("MATRIX_MACHINE_ID", main.machineId);
  vi.stubEnv("MATRIX_RUNTIME_SLOT", main.runtimeSlot);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  window.history.replaceState(null, "", documentPath);
  localStorage.clear();
  const { WebViewHost } = await import("../../shell/src/components/studio/WebViewHost");
  const { WebComputerBindingProvider, useWebHostedComputerBindingFactory } = await import(
    "../../shell/src/components/settings/sections/WebComputerBindingProvider"
  );
  const { useWebStudioShell } = await import("../../shell/src/stores/studio/studio-shell");
  const { useWindowManager } = await import("../../shell/src/hooks/useWindowManager");
  (await import("@matrix-os/ui/studio")).registerStudioBuiltins();
  useWebStudioShell.setState({ active: true });
  useWindowManager.setState({ windows: [], focusedWindowId: null });

  const temp = await mkdtemp(join(tmpdir(), "main-web-project-picker-"));
  onTestFinished(() => rm(temp, { recursive: true, force: true }));
  const home = await mkdtemp(join(temp, "home-"));
  const checkout = await mkdtemp(join(temp, "checkout-"));
  const replacement = await mkdtemp(join(temp, "replacement-"));
  initializeCheckout(checkout, "release-first");
  initializeCheckout(replacement, "release-second");
  await rename(checkout, join(home, chosenPath));

  const db = new Kysely({ dialect: (await createTestPGlite()).dialect });
  onTestFinished(() => db.destroy());
  const gateway = new Hono().use("*", (context, next) => {
    if (context.req.header("authorization") !== `Bearer ${token}`) return context.body(null, 401);
    markAuthContextReady(context);
    setPlatformVerifiedPrincipal(context, ownerId);
    return next();
  });
  registerFileRoutes(gateway, { homePath: home });
  gateway.route("/", createWorkspaceRoutes({ homePath: home, folderRuntimeOwnerId: ownerId, folderOwnerDatabase: () => db }));

  const items = [
    { handle: "owner", runtimeSlot: main.runtimeSlot, gatewayPath: "/vm/owner", kind: "customer", label: "Main Computer", availability: "available", capabilities: [] },
    { handle: "owner", runtimeSlot: laptop.runtimeSlot, gatewayPath: documentPath, kind: "owned", label: "Laptop", availability: "available", capabilities: [] },
  ];
  const forwarded: { url: URL; init?: RequestInit; response: Response }[] = [];
  let mainMachineId = main.machineId;
  let shouldHold = Boolean(options.holdCheckoutBody);
  let refuseFirstFolderList = options.refuseFirstFolderList;
  let refuseFirstLocation = options.refuseFirstLocation;
  let awaitingCheckoutBody = false;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, window.location.origin);
    if (url.pathname === "/api/auth/computers") return options.inventoryUnavailable ? Response.json({}, { status: 503 }) :
      Response.json({ items: options.soleComputer ? items.slice(0, 1) : items, selectedSlot: null, hasMore: false, limit: 20 });
    if (url.pathname === `${laptopRoute}/api/system/info`) return Response.json({ runtime: laptop });
    if (url.pathname === `${mainRoute}/api/system/info`) {
      await options.holdMainProof;
      return Response.json({ runtime: { ...main, machineId: mainMachineId } });
    }
    if (refuseFirstFolderList && url.searchParams.get("view") === "folders") {
      refuseFirstFolderList = false;
      const response = Response.json({ status: "error", code: "unavailable" }, { status: 503 });
      forwarded.push({ url, init, response: response.clone() });
      return response;
    }
    if (refuseFirstLocation && url.pathname.endsWith("/files-location")) {
      refuseFirstLocation = false;
      const response = Response.json({ error: "Location temporarily unavailable" }, { status: 503 });
      forwarded.push({ url, init, response: response.clone() });
      return response;
    }
    const response = url.pathname.startsWith(`${mainRoute}/api/`)
      ? await gateway.request(url.pathname.slice(mainRoute.length) + url.search, init)
      : Response.json({ error: "Not found" }, { status: 404 });
    if (url.searchParams.get("view") === "folders" || /\/(folder-open|files-location|studio-checkout)$/.test(url.pathname)) {
      forwarded.push({ url, init, response: response.clone() });
    }
    if (shouldHold && url.pathname.endsWith("/studio-checkout")) {
      shouldHold = false;
      const body = await response.arrayBuffer();
      return new Response(new ReadableStream({
        async pull(controller) {
          awaitingCheckoutBody = true;
          await options.holdCheckoutBody;
          controller.enqueue(new Uint8Array(body));
          controller.close();
        },
      }), { status: response.status, headers: response.headers });
    }
    return response;
  }));

  let factory: ReturnType<typeof useWebHostedComputerBindingFactory> = null;
  let displayed: ReturnType<typeof useComputerBinding>;
  function BindingProbe() {
    factory = useWebHostedComputerBindingFactory();
    displayed = useComputerBinding();
    return null;
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const session = { key: "fixture-session", isCurrent: () => true, token: async () => token };
  render(<QueryClientProvider client={client}>
    <WebComputerBindingProvider gatewayUrl={window.location.origin + laptopRoute} ownerId={ownerId} session={session}>
      <BindingProbe />
      <WebViewHost sessionId={session.key} />
    </WebComputerBindingProvider>
  </QueryClientProvider>);
  await waitFor(() => expect(displayed).toMatchObject({ status: "bound", binding: { target: { machineId: laptop.machineId } } }));
  return {
    bindMain: () => factory?.("primary", new AbortController().signal),
    forwarded,
    useWindowManager,
    awaitingCheckoutBody: () => awaitingCheckoutBody,
    changeMachine(machineId: string, visibility: "both" | "gateway" = "both") {
      if (visibility === "both") mainMachineId = machineId;
      vi.stubEnv("MATRIX_MACHINE_ID", machineId);
    },
    async replaceCheckout() {
      await rename(join(home, chosenPath), join(temp, "retired"));
      await rename(replacement, join(home, chosenPath));
    },
  };
}

const mainTarget = { ownerId, machineId: main.machineId, runtimeSlot: main.runtimeSlot };

it("keeps repeat registration and location on explicitly bound Main while the Web document uses Laptop", async () => {
  const { bindMain, forwarded } = await fixture();
  const binding = await bindMain();
  expect(binding?.target).toEqual(mainTarget);
  if (!binding) throw new Error("Main fixture binding unavailable");
  const open = async () => {
    const response = await binding.request("/api/projects/folder-open", { method: "POST", body: { path: chosenPath } });
    expect(response.status).toBe(200);
    return response.json();
  };
  const first = await open();
  expect(first).toMatchObject({ path: chosenPath, projectId: expect.stringMatching(/^proj_/), projectSlug: expect.any(String) });
  expect(await open()).toEqual(first);
  const location = await binding.request(`/api/projects/${first.projectSlug}/files-location?projectId=${first.projectId}`, { expectedTarget: true });
  expect(location.status).toBe(200);
  expect(await location.json()).toEqual({ path: chosenPath });
  expect(forwarded).toHaveLength(3);
  for (const { init } of forwarded) {
    const header = new Headers(init?.headers).get(CHAT_EXPECTED_TARGET_HEADER);
    expect(parseChatExpectedTargetHeader(header ?? undefined)).toEqual({ status: "present", target: mainTarget });
  }
  expect(window.location.search).toBe("?runtime=owned-aabbccdd");
});

it("reads the physical checkout and its branch through the selected Main binding", async () => {
  const { bindMain, replaceCheckout } = await fixture();
  const binding = await bindMain();
  expect(binding?.target).toEqual(mainTarget);
  if (!binding) throw new Error("Main fixture binding unavailable");
  const readOptions = { expectedTarget: true };

  async function accept(branch: string) {
    const folders = await binding!.request("/api/files/list?view=folders&computerId=computer%3Aprimary&path=", readOptions);
    expect(folders.status).toBe(200);
    expect(await folders.json()).toMatchObject({ status: "ok", computerId: "computer:primary", path: "", entries: [
      { name: chosenPath, isDir: true, isGitRepo: true, branch },
    ] });
    const opened = await binding!.request("/api/projects/folder-open", { method: "POST", body: { path: chosenPath } });
    expect(opened.status).toBe(200);
    const receipt = await opened.json();
    const catalog = await binding!.request(`/api/projects/${receipt.projectId}/studio-checkout`, readOptions);
    expect(catalog.status).toBe(200);
    const { project } = await catalog.json();
    expect(project.checkouts).toEqual([expect.objectContaining({
      path: chosenPath, computerId: "computer:primary", projectId: receipt.projectId,
      checkoutId: expect.stringMatching(/^checkout_/), git: expect.objectContaining({ branch }),
    })]);
    return { projectId: receipt.projectId, checkoutId: project.checkouts[0].checkoutId };
  }

  const first = await accept("release-first");
  expect(await accept("release-first")).toEqual(first);
  await replaceCheckout();
  const next = await accept("release-second");
  expect(next.projectId).toBe(first.projectId);
  expect(next.checkoutId).not.toBe(first.checkoutId);
  expect(window.location.search).toBe("?runtime=owned-aabbccdd");
});

it("opens the exact Main checkout, reuses its Project window and shows the reselected physical checkout", async () => {
  const { forwarded, replaceCheckout, useWindowManager } = await fixture();
  expect(screen.getByTestId("web-studio")).toBeVisible();

  async function openFromPicker(branch: string) {
    const previousWrites = forwarded.filter(({ url }) => url.pathname.endsWith("/folder-open")).length;
    const projects = within(screen.getByRole("region", { name: "Projects", exact: true }));
    fireEvent.click((await projects.findAllByRole("button", { name: "Open folder…", exact: true }))[0]!);
    const dialog = within(await screen.findByRole("dialog", { name: "Open folder", exact: true }));
    fireEvent.click(await dialog.findByRole("button", { name: /Main computer.*Online/i }));
    fireEvent.click(dialog.getByRole("button", { name: "Browse Main computer", exact: true }));
    fireEvent.click(await dialog.findByRole("option", { name: chosenPath, exact: true }));
    expect(forwarded.filter(({ url }) => url.pathname.endsWith("/folder-open"))).toHaveLength(previousWrites);
    fireEvent.click(dialog.getByRole("button", { name: "Open as project", exact: true }));

    const overview = within(await screen.findByRole("tabpanel", { name: "Overview", exact: true }));
    expect(await overview.findByText(branch, { exact: true })).toBeVisible();
    expect(overview.getByRole("heading", { name: "Opened on Main computer" })).toBeVisible();
    expect(overview.getByText(`~/${chosenPath}`, { exact: true })).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Open folder", exact: true })).not.toBeInTheDocument());

    const catalog = forwarded.findLast(({ url }) => url.pathname.endsWith("/studio-checkout"));
    expect(catalog?.response.status).toBe(200);
    const { project } = await catalog!.response.clone().json();
    const write = forwarded.findLast(({ url }) => url.pathname.endsWith("/folder-open"));
    expect(write?.response.status).toBe(200);
    const receipt = await write!.response.clone().json();
    expect(receipt).toMatchObject({ projectId: project.projectId, path: chosenPath });
    const location = forwarded.findLast(({ url }) => url.pathname.endsWith("/files-location"));
    expect(location?.url.searchParams.get("projectId")).toBe(project.projectId);
    expect(await location?.response.clone().json()).toEqual({ path: chosenPath });
    expect(project.checkouts).toEqual([expect.objectContaining({
      computerId: "computer:primary", projectId: project.projectId, path: chosenPath,
      checkoutId: expect.stringMatching(/^checkout_/), git: expect.objectContaining({ branch }),
    })]);
    const { focusedWindowId, windows } = useWindowManager.getState();
    expect(windows).toHaveLength(1);
    expect(focusedWindowId).toBe(windows[0]!.id);
    const title = windows[0]!.title;
    const projectTab = screen.getByRole("tab", { selected: true, name: (name) => name.includes(title) });
    const close = screen.getByRole("button", { name: `Close ${title}`, exact: true });
    const label = within(projectTab).getByText(title, { exact: true });
    const tooltip = projectTab.closest("[title]");
    expect(tooltip).toHaveAttribute("title", expect.stringContaining(title));
    expect(tooltip?.closest(".ph-no-capture")).toBeTruthy();
    expect(label.closest(".ph-no-capture")).toBeTruthy();
    expect(close.closest(".ph-no-capture")).toBeTruthy();
    return { windowId: focusedWindowId, projectId: project.projectId, checkoutId: project.checkouts[0].checkoutId };
  }

  const first = await openFromPicker("release-first");
  expect(await openFromPicker("release-first")).toEqual(first);
  fireEvent.click(screen.getByRole("tab", { name: "Checkouts", exact: true }));
  await replaceCheckout();
  const next = await openFromPicker("release-second");
  expect(next).toMatchObject({ windowId: first.windowId, projectId: first.projectId });
  expect(next.checkoutId).not.toBe(first.checkoutId);

  const writes = forwarded.filter(({ url }) => url.pathname.endsWith("/folder-open"));
  expect(writes).toHaveLength(3);
  for (const { init } of writes) expect(JSON.parse(String(init?.body))).toEqual({ path: chosenPath });
  for (const { url, init } of forwarded) {
    expect(url.pathname.startsWith(`${mainRoute}/api/`)).toBe(true);
    const header = new Headers(init?.headers).get(CHAT_EXPECTED_TARGET_HEADER);
    expect(parseChatExpectedTargetHeader(header ?? undefined)).toEqual({ status: "present", target: mainTarget });
  }
  expect(window.location.search).toBe("?runtime=owned-aabbccdd");
});


async function openFolderPicker() {
  const projects = within(screen.getByRole("region", { name: "Projects", exact: true }));
  fireEvent.click(await projects.findByRole("button", { name: "Open folder…", exact: true }));
  return within(await screen.findByRole("dialog", { name: "Open folder", exact: true }));
}

async function browseMain(dialog: Awaited<ReturnType<typeof openFolderPicker>>) {
  fireEvent.click(await dialog.findByRole("button", { name: /Main computer.*Online/i }));
  fireEvent.click(dialog.getByRole("button", { name: "Browse Main computer", exact: true }));
}

it("requires a new choice when the displayed computer was replaced before first Browse", async () => {
  const { changeMachine, forwarded, useWindowManager } = await fixture();
  const dialog = await openFolderPicker();
  const mainOption = await dialog.findByRole("button", { name: /Main computer.*Online/i });
  fireEvent.click(mainOption);
  const browse = dialog.getByRole("button", { name: "Browse Main computer", exact: true });
  changeMachine("replacement-machine");
  fireEvent.click(browse);
  const rechoose = await dialog.findByRole("button", { name: "Choose computer", exact: true });
  expect(forwarded).toHaveLength(0);
  expect(useWindowManager.getState().windows).toHaveLength(0);
  fireEvent.click(rechoose);
  await browseMain(dialog);
  expect(await dialog.findByRole("option", { name: chosenPath, exact: true })).toBeVisible();
  expect(forwarded[0]?.url.pathname).toBe(`${mainRoute}/api/files/list`);
  const header = new Headers(forwarded[0]?.init?.headers).get(CHAT_EXPECTED_TARGET_HEADER);
  expect(parseChatExpectedTargetHeader(header ?? undefined)).toEqual({ status: "present", target: { ...mainTarget, machineId: "replacement-machine" } });
});

it("keeps the picker open when a held final checkout body comes from a retired machine", async () => {
  const held = Promise.withResolvers<void>();
  const { awaitingCheckoutBody, changeMachine, forwarded, useWindowManager } = await fixture({ holdCheckoutBody: held.promise });
  try {
    const dialog = await openFolderPicker();
    await browseMain(dialog);
    fireEvent.click(await dialog.findByRole("option", { name: chosenPath, exact: true }));
    fireEvent.click(dialog.getByRole("button", { name: "Open as project", exact: true }));
    await waitFor(() => expect(awaitingCheckoutBody()).toBe(true));
    expect(forwarded.findLast(({ url }) => url.pathname.endsWith("/studio-checkout"))?.response.status).toBe(200);
    changeMachine("replacement-machine");
    held.resolve();
    expect(await dialog.findByRole("button", { name: "Choose computer", exact: true })).toBeVisible();
    expect(screen.getByRole("dialog", { name: "Open folder", exact: true })).toBeVisible();
    expect(useWindowManager.getState()).toMatchObject({ windows: [], focusedWindowId: null });
    expect(forwarded.filter(({ url }) => url.pathname.endsWith("/folder-open"))).toHaveLength(1);
  } finally { held.resolve(); }
});

it("retires a guarded refusal and requires a fresh root choice even if the sole old computer returns", async () => {
  const { forwarded, changeMachine, useWindowManager } = await fixture({ soleComputer: true });
  const dialog = await openFolderPicker();
  fireEvent.click(await dialog.findByRole("option", { name: chosenPath, exact: true }));
  changeMachine("replacement-machine", "gateway");
  fireEvent.click(dialog.getByRole("button", { name: "Open as project", exact: true }));
  await waitFor(() => expect(forwarded.findLast(({ url }) => url.pathname.endsWith("/folder-open"))?.response.status).toBe(409));
  const denial = forwarded.findLast(({ url }) => url.pathname.endsWith("/folder-open"))?.response;
  expect(await denial?.json()).toMatchObject({ error: { code: "target_changed" } });
  changeMachine(main.machineId);
  fireEvent.click(await dialog.findByRole("button", { name: "Choose computer", exact: true }));
  expect(dialog.queryByRole("option", { name: chosenPath })).toBeNull();
  expect(useWindowManager.getState().windows).toHaveLength(0);
  const reads = forwarded.length;
  await browseMain(dialog);
  expect(await dialog.findByRole("option", { name: chosenPath, exact: true })).toBeVisible();
  expect(forwarded[reads]?.url.searchParams.get("path")).toBe("");
  expect(dialog.getByRole("button", { name: "Open as project", exact: true })).toBeDisabled();
  expect(forwarded.filter(({ url }) => url.pathname.endsWith("/folder-open"))).toHaveLength(1);
});

it("retries a recoverable Files error on the same captured choice", async () => {
  const { forwarded } = await fixture({ refuseFirstFolderList: true });
  const dialog = await openFolderPicker();
  await browseMain(dialog);
  fireEvent.click(await dialog.findByRole("button", { name: "Retry", exact: true }));
  expect(await dialog.findByRole("option", { name: chosenPath, exact: true })).toBeVisible();
  expect(forwarded.map(({ response }) => response.status)).toEqual([503, 200]);
  expect(dialog.queryByRole("button", { name: "Choose computer", exact: true })).toBeNull();
});


it("retries Open after a recoverable location read without rechoosing or clearing the folder", async () => {
  const { forwarded, useWindowManager } = await fixture({ refuseFirstLocation: true });
  const dialog = await openFolderPicker();
  await browseMain(dialog);
  fireEvent.click(await dialog.findByRole("option", { name: chosenPath, exact: true }));
  fireEvent.click(dialog.getByRole("button", { name: "Open as project", exact: true }));
  await dialog.findByRole("alert");
  expect(dialog.queryByRole("button", { name: "Choose computer", exact: true })).toBeNull();
  expect(useWindowManager.getState().windows).toHaveLength(0);
  fireEvent.click(dialog.getByRole("button", { name: "Open as project", exact: true }));
  expect(await screen.findByRole("tabpanel", { name: "Overview", exact: true })).toBeVisible();
  const writes = forwarded.filter(({ url }) => url.pathname.endsWith("/folder-open"));
  expect(writes.map(({ init }) => JSON.parse(String(init?.body)))).toEqual([{ path: chosenPath }, { path: chosenPath }]);
});


it("distinguishes a pending chooser proof from an empty inventory", async () => {
  const held = Promise.withResolvers<void>();
  const { forwarded } = await fixture({ holdMainProof: held.promise });
  try {
    const dialog = await openFolderPicker();
    expect(await dialog.findByText("Checking which computers are available…")).toBeVisible();
    expect(dialog.queryByText("No computers are available to browse.")).toBeNull();
    expect(dialog.getByRole("button", { name: "Browse folders", exact: true })).toBeDisabled();
    expect(forwarded).toHaveLength(0);
    held.resolve();
    expect(await dialog.findByRole("button", { name: /Main computer.*Online/i })).toBeVisible();
  } finally { held.resolve(); }
});

it("reports failed computer inventory separately from a confirmed empty list", async () => {
  const { forwarded } = await fixture({ inventoryUnavailable: true });
  const dialog = await openFolderPicker();
  expect(await dialog.findByText("Couldn’t load computers.")).toBeVisible();
  expect(dialog.queryByText("No computers are available to browse.")).toBeNull();
  expect(dialog.getByRole("button", { name: "Browse folders", exact: true })).toBeDisabled();
  expect(forwarded).toHaveLength(0);
});


it("reports a paused offline computer lookup as unavailable instead of empty", async () => {
  const { forwarded } = await fixture();
  const online = onlineManager.isOnline();
  onlineManager.setOnline(false);
  try {
    const dialog = await openFolderPicker();
    expect(await dialog.findByText("Couldn’t load computers.")).toBeVisible();
    expect(dialog.queryByText("No computers are available to browse.")).toBeNull();
    expect(dialog.getByRole("button", { name: "Browse folders", exact: true })).toBeDisabled();
    expect(forwarded).toHaveLength(0);
  } finally { onlineManager.setOnline(online); }
});
