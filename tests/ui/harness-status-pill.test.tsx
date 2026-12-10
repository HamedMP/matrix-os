// @vitest-environment jsdom
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { HarnessStatusPill } from "../../packages/ui/src/agents-providers/HarnessStatusPill";

// Figma 93.6 (3511:248548) and 93.7 share one status vocabulary: Ready green, Shared blue, sign-in orange, checking
// with a spinner, install failures red, the rest neutral. Fault: the two tables drifting (93.6 grey while 93.7 green).
afterEach(cleanup);

it.each([
  ["Ready", "done", false], ["Shared", "info", false], ["Sign in", "needs-you", false], ["Needs sign-in", "needs-you", false],
  ["Not connected", "needs-you", false], ["Checking", "working", true], ["Checking installation", "working", true],
  ["Discovering", "working", true], ["Not installed", "failed", false], ["Install failed", "failed", false], ["Disabled", "neutral", false],
])("draws %s as %s", (status, tone, spins) => {
  const { container } = render(<HarnessStatusPill status={status} />);
  const pill = container.querySelector(".st-pill");
  expect(pill?.getAttribute("data-tone")).toBe(tone);
  expect(pill?.textContent).toBe(status);
  expect(pill?.querySelector("svg") !== null).toBe(spins);
});
