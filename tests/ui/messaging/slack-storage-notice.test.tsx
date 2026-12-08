// @vitest-environment jsdom
/**
 * User outcome: an admin reading Settings > Messaging learns exactly what Matrix keeps from Slack,
 * and only when Messaging v2 is on. Faults: the notice claiming thread replies are stored (Q13),
 * or showing while either flag is off or still loading.
 */
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SlackStorageNotice, SLACK_STORAGE_NOTICE_COPY } from "../../../packages/ui/src/messaging/SlackStorageNotice";
import { useMessagingV2 } from "../../../packages/ui/src/messaging/use-messaging-v2";
import type { FeatureFlagListener, FeatureFlagSource } from "../../../packages/ui/src/feature-flags";

afterEach(cleanup);

function Gate({ source }: { source?: FeatureFlagSource }) {
  const enabled = useMessagingV2(source);
  return <div data-testid="gate">{enabled === null ? "loading" : enabled ? <SlackStorageNotice /> : "off"}</div>;
}

function flagSource() {
  const listeners = new Map<string, FeatureFlagListener>();
  return { source: { subscribe: (key: string, listener: FeatureFlagListener) => { listeners.set(key, listener); return () => listeners.delete(key); } },
    set: (key: string, value: boolean | undefined) => act(() => listeners.get(key)?.(value)) };
}

describe("SlackStorageNotice (R-S8, Figma 3141:87643 / B8)", () => {
  it("says only messages sent to Matrix are stored and never mentions thread replies", () => {
    render(<SlackStorageNotice />);
    expect(screen.getByRole("region", { name: SLACK_STORAGE_NOTICE_COPY.title })).toBeTruthy();
    expect(screen.getByText(SLACK_STORAGE_NOTICE_COPY.stored)).toBeTruthy();
    expect(screen.getByText(SLACK_STORAGE_NOTICE_COPY.transient)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/thread it/i);
  });

  it("shows only when both studio-v2 and studio-v2-messaging are on", () => {
    const flags = flagSource();
    render(<Gate source={flags.source} />);
    expect(screen.getByTestId("gate").textContent).toBe("loading");
    flags.set("studio-v2", true);
    flags.set("studio-v2-messaging", false);
    expect(screen.getByTestId("gate").textContent).toBe("off");
    flags.set("studio-v2-messaging", undefined);
    expect(screen.getByTestId("gate").textContent).toBe("off");
    flags.set("studio-v2-messaging", true);
    expect(screen.queryByRole("region", { name: SLACK_STORAGE_NOTICE_COPY.title })).toBeTruthy();
  });

  it("is on in local dev with no flag source", () => {
    render(<Gate />);
    expect(screen.queryByRole("region", { name: SLACK_STORAGE_NOTICE_COPY.title })).toBeTruthy();
  });
});
