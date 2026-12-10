// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ComputeOnboardingFlow, createComputeNodesFixtureClient } from "../../../packages/ui/src/compute-onboarding/index.js";
import { ComputePlatformHttpError, computeNodesClientFromPlatform } from "../../../packages/ui/src/compute-onboarding/platform-client.js";

afterEach(cleanup);

async function review(options: { offer?: boolean; conflict?: boolean } = {}) {
  const fixture = createComputeNodesFixtureClient({ claimAfterLookups: 0 });
  const userCode = "ABCD-EFGH";
  const pending = await fixture.enrollments.lookup({ userCode });
  const command = await fixture.installCommand({ os: "linux", footprint: "lightweight", transport: "tailscale", browserSidecar: false, keepAwake: true });
  const send = vi.fn(async (_method: string, path: string, input: unknown) => {
    if (path.endsWith("/install-command")) return command;
    if (path.endsWith("/lookup")) return options.offer === false ? pending : { ...pending, networkMode: "matrix_headscale" };
    if (path.endsWith("/decide")) {
      if (options.conflict) throw new ComputePlatformHttpError(409);
      const denied = (input as { decision: string }).decision === "deny";
      return { status: denied ? "denied" : "approved", nodeId: denied ? null : "node-abc" };
    }
    return fixture.readiness({ nodeId: "node-abc" });
  });
  render(<ComputeOnboardingFlow client={computeNodesClientFromPlatform({ send })} />);
  fireEvent.click(await screen.findByRole("button", { name: "Show QR" }));
  fireEvent.change(screen.getByLabelText("Pairing code"), { target: { value: userCode } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByRole("region", { name: "Approve this computer" });
  const decisions = () => send.mock.calls.filter(call => call[1].endsWith("/decide")).map(call => call[2]);
  if (options.offer !== false) fireEvent.click(screen.getByRole("button", { name: "Review network" }));
  return { send, userCode, decisions };
}

it("masks the pairing code and computer identity from session replay throughout consent", async () => {
  const { userCode } = await review();
  expect(screen.getByText(new RegExp(userCode)).closest(".ph-no-capture")?.contains(
    screen.getByRole("region", { name: "Terminal plan" }),
  )).toBe(true);
});

it("sends the managed grant only when the owner confirms the named network", async () => {
  const { userCode, decisions } = await review();
  expect(decisions()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Approve Matrix network" }));
  await screen.findByRole("region", { name: "Readiness checks" });
  expect(decisions()).toEqual([{ userCode, decision: "approve", networkMode: "matrix_headscale" }]);
});

it("keeps the owner's Tailscale choice after a refused ordinary approval", async () => {
  const { userCode, decisions } = await review({ conflict: true });
  fireEvent.click(screen.getByRole("radio", { name: /My own Tailscale/ }));
  fireEvent.click(screen.getByRole("button", { name: "Approve pairing" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/new pairing code/);
  expect(decisions()).toEqual([{ userCode, decision: "approve" }]);
  expect((screen.getByRole("radio", { name: /My own Tailscale/ }) as HTMLInputElement).checked).toBe(true);
});

it("returns to identity review without a decision, then starts SSH with a fresh request", async () => {
  const { userCode, decisions, send } = await review();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(decisions()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Review network" }));
  fireEvent.click(screen.getByRole("radio", { name: /SSH only/ }));
  fireEvent.click(screen.getByRole("button", { name: "Start SSH pairing" }));
  await waitFor(() => expect(send.mock.calls.filter(call => call[1].endsWith("/install-command")).at(-1)?.[2]).toMatchObject({ transport: "ssh" }));
  expect(decisions()).toEqual([{ userCode, decision: "deny" }]);
});

it("uses ordinary approval when lookup returns no network offer", async () => {
  const { userCode, decisions } = await review({ offer: false });
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  expect(decisions()).toEqual([{ userCode, decision: "approve" }]);
});
