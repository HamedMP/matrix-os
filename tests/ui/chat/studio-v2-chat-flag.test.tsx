// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { parseStudioFlagList, useStudioV2Chat } from "../../../packages/ui/src/chat/studio-v2-chat-flag.js";
import type { FeatureFlagSource } from "../../../packages/ui/src/feature-flags.js";

const posthog = (values: Record<string, boolean>): FeatureFlagSource => ({ subscribe: (key, listener) => { listener(values[key] ?? false); return () => undefined; } });

// Fault: WS-5 UI shows on self-hosted or PostHog-less builds where nobody turned the flags on.
it("is off without a flag list or PostHog, and follows MATRIX_FLAGS and PostHog otherwise", () => {
  expect(renderHook(() => useStudioV2Chat(undefined)).result.current).toBe(false);
  expect(renderHook(() => useStudioV2Chat(undefined, parseStudioFlagList("all"))).result.current).toBe(true);
  expect(renderHook(() => useStudioV2Chat(undefined, parseStudioFlagList("all,-studio_v2_chat"))).result.current).toBe(false);
  expect(renderHook(() => useStudioV2Chat(undefined, parseStudioFlagList("studio_v2,studio_v2_chat"))).result.current).toBe(true);
  expect(renderHook(() => useStudioV2Chat(posthog({ studio_v2: true, studio_v2_chat: true }))).result.current).toBe(true);
  expect(renderHook(() => useStudioV2Chat(posthog({ studio_v2: true }))).result.current).toBe(false);
  expect(renderHook(() => useStudioV2Chat(posthog({}), parseStudioFlagList("all"))).result.current).toBe(true);
  expect([...parseStudioFlagList("all, -x_kill ,BAD NAME,studio_v2")]).toEqual([["all", true], ["x_kill", false], ["studio_v2", true]]);
});
