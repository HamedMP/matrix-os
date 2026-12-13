// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import React from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const requireFromShell = createRequire(join(process.cwd(), "shell/package.json"));

const posthogMock = vi.hoisted(() => ({
  init: vi.fn(),
  capture: vi.fn(),
  identify: vi.fn(),
  reset: vi.fn(),
  captureException: vi.fn(),
  register: vi.fn(),
  setPersonProperties: vi.fn(),
  has_opted_out_capturing: vi.fn(() => false),
  opt_in_capturing: vi.fn(),
}));

vi.mock("posthog-js", () => ({
  default: posthogMock,
}));

const TEST_CONFIG = {
  token: "phc_test",
  apiHost: "/relay",
  uiHost: "https://eu.posthog.com",
};

async function importShellPostHog() {
  vi.resetModules();
  return import("../../shell/src/lib/posthog-client");
}

describe("shell session replay init", () => {
  beforeEach(() => {
    posthogMock.init.mockClear();
    posthogMock.register.mockClear();
    posthogMock.setPersonProperties.mockClear();
    posthogMock.has_opted_out_capturing.mockReset();
    posthogMock.has_opted_out_capturing.mockReturnValue(false);
    posthogMock.opt_in_capturing.mockReset();
    window.localStorage.removeItem("matrix_posthog_cookie_consent");
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("enables masked session recording without console log capture", async () => {
    const { initializeShellPostHog } = await importShellPostHog();

    initializeShellPostHog(TEST_CONFIG);

    expect(posthogMock.init).toHaveBeenCalledTimes(1);
    const [, options] = posthogMock.init.mock.calls[0] as [string, Record<string, unknown>];
    expect(options.disable_session_recording).toBe(false);
    // Terminal/agent surfaces can log tokens; console output stays out of
    // shell replays.
    expect(options.enable_recording_console_log).toBe(false);
    expect(options.session_recording).toEqual({
      maskAllInputs: true,
      maskTextSelector: "[data-ph-mask]",
      blockSelector: ".ph-no-capture",
      recordBody: false,
    });
  });

  it("keeps Academy response bodies out of replay when remote configuration enables capture", async () => {
    // Load the installed recorder's config and observer without initializing the real PostHog client.
    const { buildNetworkRequestOptions } = requireFromShell("posthog-js/lib/src/extensions/replay/external/config.js");
    const { getRecordNetworkPlugin } = requireFromShell("posthog-js/lib/src/extensions/replay/external/network-plugin.js");
    const { initializeShellPostHog } = await importShellPostHog();
    initializeShellPostHog(TEST_CONFIG);

    const url = "https://app.example.test/vm/qa/api/v1/academy.tracks.get";
    const body = { projectName: "Synthetic private project", computerName: "Synthetic computer", branch: "synthetic-branch" };
    const [, clientConfig] = posthogMock.init.mock.calls[0]!;
    const networkOptions = buildNetworkRequestOptions(clientConfig, { recordHeaders: true, recordBody: true });
    const { observer, options } = getRecordNetworkPlugin(networkOptions);
    class SyntheticPerformanceObserver {
      static supportedEntryTypes = ["resource"];
      observe() {}
      disconnect() {}
    }
    const timing = { entryType: "resource", initiatorType: "fetch", name: url, startTime: 1, responseEnd: 1 };
    const browser = {
      PerformanceObserver: SyntheticPerformanceObserver,
      XMLHttpRequest: class {},
      performance: {
        now: () => 1,
        getEntriesByName: () => [{ ...timing, toJSON: () => timing }],
      },
      fetch: vi.fn(async (_url: string) => Response.json(body)),
    };
    const capture = vi.fn();
    vi.stubGlobal("PerformanceObserver", SyntheticPerformanceObserver);
    const stopRecording = observer(capture, browser, options);
    try {
      const response = await browser.fetch(url);
      expect(await response.json()).toEqual(body);
      await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(1));
      const [{ requests }] = capture.mock.calls[0]!;
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({ name: url, status: 200 });
      expect(requests[0].responseBody).toBeUndefined();
    } finally {
      stopRecording();
      vi.unstubAllGlobals();
    }
  });

  it("migrates profiles that declined the removed Matrix consent banner", async () => {
    window.localStorage.setItem("matrix_posthog_cookie_consent", "declined");
    posthogMock.has_opted_out_capturing.mockReturnValue(true);
    const { initializeShellPostHog } = await importShellPostHog();

    initializeShellPostHog(TEST_CONFIG);

    expect(posthogMock.opt_in_capturing).toHaveBeenCalledWith({ captureEventName: false });
    expect(window.localStorage.getItem("matrix_posthog_cookie_consent")).toBeNull();
  });

  it("removes an accepted legacy consent marker without changing capture state", async () => {
    window.localStorage.setItem("matrix_posthog_cookie_consent", "accepted");
    const { initializeShellPostHog } = await importShellPostHog();

    initializeShellPostHog(TEST_CONFIG);

    expect(posthogMock.opt_in_capturing).not.toHaveBeenCalled();
    expect(window.localStorage.getItem("matrix_posthog_cookie_consent")).toBeNull();
  });

  it("preserves PostHog opt-outs that did not come from the removed Matrix banner", async () => {
    posthogMock.has_opted_out_capturing.mockReturnValue(true);
    const { initializeShellPostHog } = await importShellPostHog();

    initializeShellPostHog(TEST_CONFIG);

    expect(posthogMock.opt_in_capturing).not.toHaveBeenCalled();
  });

  it("sets onboarding attribution as a first-touch person property", async () => {
    const { setPostHogPersonPropertiesOnce } = await importShellPostHog();

    setPostHogPersonPropertiesOnce(
      {
        acquisition_source: "tiktok",
        acquisition_source_question: "acquisition_source_v1",
      },
      TEST_CONFIG,
    );

    expect(posthogMock.setPersonProperties).toHaveBeenCalledWith(
      {},
      {
        acquisition_source: "tiktok",
        acquisition_source_question: "acquisition_source_v1",
      },
    );
  });

  it("keeps session recording disabled when NEXT_PUBLIC_POSTHOG_DISABLE_REPLAY is set", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_DISABLE_REPLAY", "1");
    const { initializeShellPostHog } = await importShellPostHog();

    initializeShellPostHog(TEST_CONFIG);

    expect(posthogMock.init).toHaveBeenCalledTimes(1);
    const [, options] = posthogMock.init.mock.calls[0] as [string, Record<string, unknown>];
    expect(options.disable_session_recording).toBe(true);
  });

  it("honors the runtime kill switch exposed via the layout data attribute", async () => {
    document.documentElement.dataset.posthogDisableReplay = "1";
    try {
      const { initializeShellPostHog } = await importShellPostHog();

      initializeShellPostHog(TEST_CONFIG);

      expect(posthogMock.init).toHaveBeenCalledTimes(1);
      const [, options] = posthogMock.init.mock.calls[0] as [string, Record<string, unknown>];
      expect(options.disable_session_recording).toBe(true);
    } finally {
      delete document.documentElement.dataset.posthogDisableReplay;
    }
  });

  it("exposes the runtime kill switch from the shell layout", () => {
    const layout = readFileSync(join(process.cwd(), "shell/src/app/layout.tsx"), "utf8");
    expect(layout).toMatch(/data-posthog-disable-replay=\{process\.env\.POSTHOG_DISABLE_REPLAY/);
  });

  it("does not initialize replay or queue identity on the exact Dev Slack OAuth page", async () => {
    posthogMock.identify.mockClear();
    const { identifyPostHogUser, initializeShellPostHog } = await importShellPostHog();
    vi.stubGlobal("window", {
      location: new URL("https://app.matrix-os.com/vm/fixture-dev/slack/oauth/complete#state=synthetic&code=synthetic"),
    });
    try {
      initializeShellPostHog(TEST_CONFIG);
      identifyPostHogUser("user_fixture", {}, TEST_CONFIG);
      expect(posthogMock.init).not.toHaveBeenCalled();
      expect(posthogMock.identify).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

describe("ph-no-capture privacy surfaces", () => {
  it("blocks chat transcripts from session recording via the shared Conversation container", async () => {
    globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;
    const { Conversation, ConversationContent } = await import(
      "../../shell/src/components/ai-elements/conversation.js"
    );

    render(
      <Conversation>
        <ConversationContent>
          <div data-testid="chat-message">hello</div>
        </ConversationContent>
      </Conversation>,
    );

    const message = screen.getByTestId("chat-message");
    expect(message.closest(".ph-no-capture")).not.toBeNull();
    // The recording-blocked container is the transcript log itself.
    expect(screen.getByRole("log").classList.contains("ph-no-capture")).toBe(true);
  });

});
