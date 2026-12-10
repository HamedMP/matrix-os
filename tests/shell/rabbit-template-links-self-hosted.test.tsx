// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("../../shell/src/lib/self-host-mode", () => ({ isSelfHostedRuntime: () => true }));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => { throw new Error("This document has no Clerk provider"); },
  useClerk: () => { throw new Error("This document has no Clerk provider"); },
}));

import { useRabbitTemplateLinksSource } from "../../shell/src/components/organization/use-rabbit-template-links-source";

it("leaves the Store source absent in a self-hosted document without Clerk", () => {
  expect(renderHook(useRabbitTemplateLinksSource).result.current).toBeNull();
});
