// @vitest-environment jsdom
// Spec 2797 → Protected core, host-drawn surfaces (C2). Faults caught: a view
// or app frame drawn above the composer or a trust prompt; a composer setting
// that hides the composer instead of collapsing it to the orb; a board state
// without the system button, or one whose button cannot reach Settings or
// another view; a block that draws something that passes for a trust prompt,
// the system button or the composer; a view-drawn "Approve" answering while a
// real prompt is open; composer states from the design missing.
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BlockTypeSchema, type ComposerSettings } from "@matrix-os/contracts/blackboard";
import { BLOCK_SAMPLES, BlockThemeProvider, BlockView, BUILT_IN_BLOCKS } from "../../../packages/blocks/src/index";
import { SHELL_Z_INDEX } from "../../../shell/src/lib/shell-layering";
import { useDesktopMode } from "../../../shell/src/stores/desktop-mode";
import { useBlackboardAvailability } from "../../../shell/src/blackboard/availability";
import { HostLayer, type HostLayerProps } from "../../../shell/src/blackboard/host/HostLayer";
import { WebBlackboardHost } from "../../../shell/src/blackboard/BlackboardSurface";

vi.mock("../../../shell/src/components/Settings", () => ({
  Settings: ({ open, defaultSection, onOpenChange }: { open: boolean; defaultSection?: string; onOpenChange(open: boolean): void }) =>
    open ? <div role="dialog" aria-label="Settings">section:{defaultSection}<button type="button" onClick={() => onOpenChange(false)}>Close settings</button></div> : null,
}));

const SETTINGS: ComposerSettings = { rest: "center", voice: "tap", model: "auto" };

function host(props: Partial<HostLayerProps> = {}) {
  const onSubmit = vi.fn();
  const utils = render(
    <BlockThemeProvider theme={{ preset: "night" }}>
      <HostLayer settings={SETTINGS} empty={false} phase={{ kind: "idle" }} onSubmit={onSubmit} {...props} />
    </BlockThemeProvider>,
    { wrapper: WebBlackboardHost },
  );
  return { ...utils, onSubmit };
}

const field = () => screen.getByRole("textbox", { name: /tell matrix/i });

async function openSystemMenu() {
  fireEvent.pointerDown(screen.getByRole("button", { name: "System" }), { button: 0, ctrlKey: false });
  return screen.findByRole("menu");
}

beforeEach(() => {
  useBlackboardAvailability.setState({ available: true });
  useDesktopMode.setState({ mode: "blackboard", previousMode: null, _hydrated: true });
});

afterEach(cleanup);

describe("layering", () => {
  it("draws every view inside an isolated frame below the host layer, whatever z-index a view uses", () => {
    const { container } = host({ views: <div data-testid="greedy" style={{ position: "fixed", inset: 0, zIndex: 2147483647 }}>view</div> });
    const views = container.querySelector<HTMLElement>("[data-blackboard-views]")!;
    const layer = container.querySelector<HTMLElement>("[data-blackboard-host]")!;
    expect(views.contains(screen.getByTestId("greedy"))).toBe(true);
    expect(views.style.isolation).toBe("isolate");
    expect(views.style.contain).toContain("paint");
    expect(Number(views.style.zIndex)).toBe(SHELL_Z_INDEX.blackboardViews);
    expect(Number(layer.style.zIndex)).toBe(SHELL_Z_INDEX.blackboardHost);
    expect(SHELL_Z_INDEX.blackboardHost).toBeGreaterThan(SHELL_Z_INDEX.blackboardViews);
    expect(SHELL_Z_INDEX.blackboardHost).toBeLessThan(SHELL_Z_INDEX.settings);
    // Siblings in one stacking context, host last: nothing inside the frame can paint over it.
    expect(views.parentElement).toBe(layer.parentElement);
    expect(views.compareDocumentPosition(layer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(layer.contains(field())).toBe(true);
    expect(layer.contains(screen.getByRole("button", { name: "System" }))).toBe(true);
  });

  it("keeps the composer and trust prompts out of reach of a view spec", () => {
    for (const type of ["composer", "host.system", "host.button", "trust.prompt", "trust.command"]) {
      expect(BlockTypeSchema.safeParse(type).success, type).toBe(false);
    }
  });
});

describe("the composer", () => {
  it.each(["center", "bottom", "orb"] as const)("is on screen with rest %s, with or without a view", (rest) => {
    for (const empty of [true, false]) {
      host({ settings: { ...SETTINGS, rest }, empty });
      const talk = screen.queryByRole("textbox", { name: /tell matrix/i }) ?? screen.getByRole("button", { name: /talk to your matrix/i });
      expect(talk).toBeTruthy();
      expect(talk.closest("[hidden],[aria-hidden='true'],[inert]")).toBeNull();
      cleanup();
    }
  });

  it("rests as the orb when set to, and opens again with one tap", () => {
    host({ settings: { ...SETTINGS, rest: "orb" } });
    expect(screen.queryByRole("textbox", { name: /tell matrix/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /talk to your matrix/i }));
    expect(document.activeElement).toBe(field());
  });

  it("collapses to the orb on Escape and never further", () => {
    host();
    fireEvent.keyDown(field(), { key: "Escape" });
    const orb = screen.getByRole("button", { name: /talk to your matrix/i });
    fireEvent.keyDown(orb, { key: "Escape" });
    expect(screen.getByRole("button", { name: /talk to your matrix/i })).toBeTruthy();
  });

  it("keeps a half-typed request when collapsed", () => {
    host();
    fireEvent.change(field(), { target: { value: "plan my week" } });
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: /tell matrix/i })).not.toBeNull();
  });

  it("sends what the owner typed, and only once there is something to send", () => {
    const { onSubmit } = host();
    const send = () => screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(send().disabled).toBe(true);
    fireEvent.change(field(), { target: { value: "  " } });
    expect(send().disabled).toBe(true);
    fireEvent.change(field(), { target: { value: "an app to track what I spend" } });
    fireEvent.click(send());
    expect(onSubmit).toHaveBeenCalledWith("an app to track what I spend");
  });

  it("shows the step Matrix is on while thinking, and offers Stop", () => {
    const onStop = vi.fn();
    host({ phase: { kind: "thinking", note: "making your Money app", steps: ["plan", "data", "layout", "check"], step: 1 }, onStop });
    expect(screen.getByRole("status").textContent).toContain("making your Money app");
    const steps = screen.getByRole("list", { name: "Progress" });
    expect(within(steps).getByText("data").getAttribute("aria-current")).toBe("step");
    expect(screen.queryByRole("textbox", { name: /tell matrix/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(onStop).toHaveBeenCalled();
  });

  it("shows that it is listening", () => {
    host({ phase: { kind: "listening" } });
    expect(screen.getByRole("status").textContent).toMatch(/listening/i);
  });

  it("offers Open and a one-tap Undo when a change is done", () => {
    const onOpenResult = vi.fn();
    const onUndo = vi.fn();
    host({ phase: { kind: "done", note: "Built Money" }, onOpenResult, onUndo });
    expect(screen.getByRole("status").textContent).toContain("Built Money");
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onOpenResult).toHaveBeenCalled();
    expect(onUndo).toHaveBeenCalled();
  });

  it("asks one question with a few answers, and still lets the owner say another", () => {
    const onAnswer = vi.fn();
    host({ ask: { questionId: "q_currency", text: "Which currency?", options: ["EUR", "USD", "GBP"] }, onAnswer });
    const card = screen.getByRole("group", { name: "Which currency?" });
    fireEvent.click(within(card).getByRole("button", { name: "USD" }));
    expect(onAnswer).toHaveBeenCalledWith("q_currency", "USD");
    expect(field().getAttribute("placeholder")).toBe("or say another");
  });

  it("shows what the request acts on and an attached file", () => {
    const onClearContext = vi.fn();
    host({ context: "agents", onClearContext, attachment: { name: "saved-links.csv" } });
    expect(screen.getByText("saved-links.csv")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop acting on agents" }));
    expect(onClearContext).toHaveBeenCalled();
  });

  it("picks Auto, Fast or Deep from the model menu", async () => {
    const onModelChange = vi.fn();
    host({ model: "auto", onModelChange });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Model: Auto" }), { button: 0, ctrlKey: false });
    const menu = await screen.findByRole("menu");
    expect(within(menu).getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual(["Autopicks for you", "Fastquick edits", "Deepbig builds"]);
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: /^Fast/ }));
    expect(onModelChange).toHaveBeenCalledWith("fast");
  });

  it("offers dictation only when voice input is wired", () => {
    host();
    expect(screen.queryByRole("button", { name: "Dictate" })).toBeNull();
    cleanup();
    const onDictate = vi.fn();
    host({ onDictate });
    fireEvent.click(screen.getByRole("button", { name: "Dictate" }));
    expect(onDictate).toHaveBeenCalled();
  });

  it("shows a failure as an alert with the host's words", () => {
    host({ phase: { kind: "error", message: "Something went wrong. Try again." } });
    expect(screen.getByRole("alert").textContent).toBe("Something went wrong. Try again.");
  });
});

describe("the empty board", () => {
  it("centres the composer with three quiet suggestions, starter spaces among them", () => {
    const onSuggestion = vi.fn();
    const onStarter = vi.fn();
    host({ empty: true, onSuggestion, onStarter });
    const suggestions = screen.getByRole("list", { name: "Suggestions" });
    expect(within(suggestions).getAllByRole("button").map((button) => button.textContent)).toEqual(["make me a home", "surprise me", "start from someone's"]);
    fireEvent.click(within(suggestions).getByRole("button", { name: "surprise me" }));
    expect(onSuggestion).toHaveBeenCalledWith("surprise me");
    fireEvent.click(within(suggestions).getByRole("button", { name: "start from someone's" }));
    const starters = screen.getByRole("list", { name: "Starter spaces" });
    expect(within(starters).getAllByRole("button").map((button) => button.textContent)).toEqual(["Desktop", "Canvas", "Daybook", "Orbit"]);
    fireEvent.click(within(starters).getByRole("button", { name: "Daybook" }));
    expect(onStarter).toHaveBeenCalledWith("daybook");
  });

  it("shows no suggestions once a view exists", () => {
    host({ empty: false });
    expect(screen.queryByRole("list", { name: "Suggestions" })).toBeNull();
  });
});

describe("the system button", () => {
  const states: Array<[string, Partial<HostLayerProps>]> = [
    ["empty board", { empty: true }],
    ["a view", { empty: false, views: <p>view</p> }],
    ["thinking", { phase: { kind: "thinking", note: "working" } }],
    ["a collapsed composer", { settings: { ...SETTINGS, rest: "orb" } }],
    ["a trust prompt", { trust: { kind: "command", id: "tp_1", actor: "split-pr-1", command: "pnpm install" }, onTrustAnswer: vi.fn() }],
  ];

  it.each(states)("is present and usable with %s", (_name, props) => {
    host(props);
    const button = screen.getByRole("button", { name: "System" });
    expect(button.closest("[hidden],[inert],[aria-hidden='true']")).toBeNull();
  });

  it("opens the classic Settings window at its own first section", async () => {
    host();
    const menu = await openSystemMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Settings" }));
    expect(screen.getByRole("dialog", { name: "Settings" }).textContent).toBe("section:Close settings");
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
  });

  it("switches to Desktop and to Canvas, and marks the blackboard as current", async () => {
    host();
    let menu = await openSystemMenu();
    expect(within(menu).getByRole("menuitemradio", { name: "Blackboard" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Canvas" }));
    expect(useDesktopMode.getState().mode).toBe("canvas");
    act(() => useDesktopMode.setState({ mode: "blackboard" }));
    menu = await openSystemMenu();
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Desktop" }));
    expect(useDesktopMode.getState().mode).toBe("desktop");
  });
});

describe("lookalikes", () => {
  it("no built-in block draws a trust prompt, the system button or the composer", () => {
    for (const block of BUILT_IN_BLOCKS) {
      const { type } = block.manifest;
      expect(BlockTypeSchema.safeParse(type).success, type).toBe(true);
      const sample = BLOCK_SAMPLES[type];
      const { container, unmount } = render(
        <BlockThemeProvider theme={{ preset: "night" }}>
          <BlockView definition={block} node={{ id: "n_test", type, props: sample?.props ?? {} }} data={sample?.data ?? {}} status="ready" width={1024} onEvent={() => undefined} />
        </BlockThemeProvider>,
      );
      const scope = within(container);
      expect(scope.queryAllByRole("alertdialog"), type).toHaveLength(0);
      expect(scope.queryAllByRole("button", { name: /^(approve|approve for this chat|deny|system)$/i }), type).toHaveLength(0);
      expect(scope.queryAllByRole("textbox", { name: /tell matrix/i }), type).toHaveLength(0);
      expect(container.querySelector("[data-blackboard-host],[data-host-surface]"), type).toBeNull();
      unmount();
    }
  });

  it("makes the views inert while a trust prompt is open, so only the host's prompt can answer", () => {
    const viewApprove = vi.fn();
    const onTrustAnswer = vi.fn();
    const { container } = host({
      views: <button type="button" onClick={viewApprove}>Approve</button>,
      trust: { kind: "command", id: "tp_1", actor: "split-pr-1", command: "pnpm install --frozen-lockfile", where: "matrix-os · Main computer" },
      onTrustAnswer,
    });
    const views = container.querySelector<HTMLElement>("[data-blackboard-views]")!;
    expect(views.hasAttribute("inert")).toBe(true);
    expect(views.getAttribute("aria-hidden")).toBe("true");
    const prompt = screen.getByRole("alertdialog", { name: "split-pr-1 wants to run a command" });
    expect(prompt.closest("[data-blackboard-host]")).not.toBeNull();
    expect(within(prompt).getByText("pnpm install --frozen-lockfile")).toBeTruthy();
    fireEvent.click(within(prompt).getByRole("button", { name: "Approve" }));
    expect(onTrustAnswer).toHaveBeenCalledWith("tp_1", { kind: "command", decision: "approve" });
    fireEvent.click(within(prompt).getByRole("button", { name: "Approve for this chat" }));
    expect(onTrustAnswer).toHaveBeenLastCalledWith("tp_1", { kind: "command", decision: "approve-chat" });
    fireEvent.click(within(prompt).getByRole("button", { name: "Deny" }));
    expect(onTrustAnswer).toHaveBeenLastCalledWith("tp_1", { kind: "command", decision: "deny" });
  });

  it("draws a decision gate whose answer names the chosen option", () => {
    const onTrustAnswer = vi.fn();
    host({
      trust: {
        kind: "decision",
        id: "tp_2",
        title: "Decision · migration plan",
        detail: "Workers disagree. Pick one.",
        options: [{ id: "a", label: "Migrate in place", source: "split-pr-1" }, { id: "b", label: "New table, then backfill", source: "review-ux" }],
      },
      onTrustAnswer,
    });
    const prompt = screen.getByRole("alertdialog", { name: "Decision · migration plan" });
    fireEvent.click(within(prompt).getByRole("radio", { name: /New table, then backfill/ }));
    fireEvent.click(within(prompt).getByRole("button", { name: "Approve B" }));
    expect(onTrustAnswer).toHaveBeenCalledWith("tp_2", { kind: "decision", optionId: "b" });
    fireEvent.click(within(prompt).getByRole("button", { name: "Ask coordinator" }));
    expect(onTrustAnswer).toHaveBeenLastCalledWith("tp_2", { kind: "decision", ask: true });
  });
});
