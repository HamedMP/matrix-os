// @vitest-environment jsdom
import React from "react";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { expect, it, vi } from "vitest";
import { ChatCollaboration } from "../../packages/ui/src/collaboration/ChatCollaboration";

it("points a peer opening a shared app awaiting an owner check to the launcher", async () => {
  const scopeId = "10000000-0000-4000-8000-000000000001";
  const api = {
    baseUrl: "https://app.matrix-os.com",
    get: vi.fn(async () => ({
      scopeId, runtimeId: "runtime_owner", organizationId: "org_matrix_team", authorityGeneration: 1,
      appId: "team-tracker", catalogId: "30000000-0000-4000-8000-000000000001",
      readinessId: "40000000-0000-4000-8000-000000000001",
      registrationIncarnation: "a".repeat(64), buildId: "b".repeat(64), shareRevision: "2",
      owner: { actorId: "user_owner", displayName: "Owner" }, availability: "needs_recheck",
    })),
    post: vi.fn(),
    delete: vi.fn(),
  };
  render(<ChatCollaboration view={{ kind: "app", scopeId }} api={api} actorId="user_member" />);

  const notice = await screen.findByRole("alert");
  expect(notice).toHaveTextContent("Open the app from your launcher after the owner checks the update.");
  expect(api.post).not.toHaveBeenCalled();
});
