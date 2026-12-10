// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SETTINGS_GROUPS,
  SETTINGS_LISTENER_CAP,
  SETTINGS_REGISTRY_CAP,
  SettingsEmptyCard,
  SettingsFrame,
  SettingsPageArea,
  registerSettingsPage,
  resolveSettingsSectionId,
  settingsPages,
  visibleSettingsPages,
  type SettingsPage,
  type SettingsPageProps,
  useSettingsSubpage,
} from "../../../packages/ui/src/settings/index.js";

afterEach(() => {
  cleanup();
  settingsPages.clear();
});

const Icon = () => <svg aria-hidden="true" />;

function page(id: string, overrides: Partial<SettingsPage> = {}): SettingsPage {
  return {
    id,
    group: "ai",
    label: id,
    icon: Icon,
    load: async () => function Page() { return <p>{`${id} page`}</p>; },
    ...overrides,
  };
}

// Spec 2792 LC-11/LC-12, Figma 3g.1 (3048:9886), 18.9 (3088:38737), L6.7
// (3185:130865). User outcomes: one Settings nav built only from registered
// pages, old links land on the canonical page, hovering prefetches, and an
// empty list keeps its title with one action. Faults caught: an unregistered
// (hidden) page rendering, a stale id landing on a blank page, a duplicate
// registration silently replacing another owner's page, unbounded growth.
describe("Settings registry", () => {
  it("lists only registered pages whose flag is on, grouped in the 18.9 order", () => {
    registerSettingsPage(page("account", { group: "account", label: "Account" }));
    registerSettingsPage(page("agents-providers", { label: "Agents & providers", order: 0 }));
    registerSettingsPage(page("usage", { label: "AI usage", order: 1 }));
    registerSettingsPage(page("secret", { label: "Secret", flag: "studio_v2_store" }));
    const visible = visibleSettingsPages(settingsPages.list(), (flag) => flag !== "studio_v2_store");
    expect(visible.map((entry) => entry.id)).toEqual(["agents-providers", "usage", "account"]);
    expect(SETTINGS_GROUPS.map((group) => group.id)).toEqual(["ai", "connect", "workspace", "interface", "account", "advanced"]);
  });

  it("refuses duplicate and invalid ids and caps the registry", () => {
    registerSettingsPage(page("one"));
    expect(() => registerSettingsPage(page("one"))).toThrow(/duplicate/);
    expect(() => registerSettingsPage(page("Bad Id"))).toThrow(/invalid/);
    for (let index = 1; index < SETTINGS_REGISTRY_CAP; index += 1) registerSettingsPage(page(`p${index}`));
    expect(() => registerSettingsPage(page("overflow"))).toThrow(/full/);
  });

  it("refuses a subscriber past the cap instead of evicting a live one", () => {
    const offs = Array.from({ length: SETTINGS_LISTENER_CAP }, () => settingsPages.subscribe(() => undefined));
    expect(() => settingsPages.subscribe(() => undefined)).toThrow(/too many/);
    offs.forEach((off) => off());
    expect(() => settingsPages.subscribe(() => undefined)()).not.toThrow();
  });

  it("unregisters only its own entry", () => {
    const off = registerSettingsPage(page("one"));
    off();
    registerSettingsPage(page("one", { label: "again" }));
    off();
    expect(settingsPages.get("one")?.label).toBe("again");
  });

  it("redirects old section ids and Figma pointers to the canonical id", () => {
    expect(resolveSettingsSectionId("agent")).toBe("agents-providers");
    expect(resolveSettingsSectionId("providers")).toBe("agents-providers");
    expect(resolveSettingsSectionId("services")).toBe("integrations");
    expect(resolveSettingsSectionId("mcps")).toBe("mcp");
    expect(resolveSettingsSectionId("ai-usage")).toBe("usage");
    expect(resolveSettingsSectionId("21.1")).toBe("appearance");
    expect(resolveSettingsSectionId("18.1")).toBe("voice");
    expect(resolveSettingsSectionId("billing")).toBe("billing");
  });

  // Fault caught: the browser first-use prompt (Figma 84.8) and the rabbit
  // profile link (84.10) landing on Browser without opening Agent access.
  it("opens a deep link on its page and hands the page the tab it names", async () => {
    expect(resolveSettingsSectionId("browser-agent-access")).toBe("browser");
    registerSettingsPage(page("browser", {
      label: "Browser",
      load: async () => ({ tab }: { tab?: string }) => <p>browser tab {tab ?? "none"}</p>,
    }));
    const { unmount } = render(<SettingsFrame activeId="browser-agent-access" onNavigate={() => undefined} context={{}} />);
    expect(await screen.findByText("browser tab agent-access")).toBeTruthy();
    unmount();
    render(<SettingsFrame activeId="browser" onNavigate={() => undefined} context={{}} />);
    expect(await screen.findByText("browser tab none")).toBeTruthy();
  });
});

describe("SettingsFrame", () => {
  it("renders the active page, never an unregistered one, and falls back to the first page", async () => {
    registerSettingsPage(page("agents-providers", { label: "Agents & providers" }));
    registerSettingsPage(page("account", { group: "account", label: "Account" }));
    render(<SettingsFrame activeId="skills" onNavigate={() => undefined} context={{}} />);
    expect(await screen.findByText("agents-providers page")).toBeTruthy();
    expect(screen.queryByText("skills page")).toBeNull();
    expect(screen.getByRole("navigation", { name: "Settings" }).textContent).toContain("Account");
  });

  it("follows a redirected id and reports navigation", async () => {
    registerSettingsPage(page("agents-providers", { label: "Agents & providers" }));
    registerSettingsPage(page("usage", { label: "AI usage" }));
    const onNavigate = vi.fn();
    render(<SettingsFrame activeId="ai-usage" onNavigate={onNavigate} context={{}} />);
    expect(await screen.findByText("usage page")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Agents & providers" }));
    expect(onNavigate).toHaveBeenCalledWith("agents-providers");
    expect(screen.getByText("Settings").closest("header")?.textContent).toContain("AI usage");
  });

  // Integration lead (87.3 call A): a page can send the owner to another page, so the header and nav move with
  // it instead of the page drawing a second location (Add a computer > "Your computers" opens Computers).
  it("lets a page open another Settings page through the frame and a host-controlled page area", async () => {
    const Linking = ({ onNavigate }: SettingsPageProps) => <button type="button" onClick={() => onNavigate?.("runtime")}>Open computers</button>;
    registerSettingsPage(page("add-computer", { group: "workspace", label: "Add a computer", load: async () => Linking }));
    registerSettingsPage(page("runtime", { group: "workspace", label: "Computers" }));
    const onNavigate = vi.fn();
    const { unmount } = render(<SettingsFrame activeId="add-computer" onNavigate={onNavigate} context={{}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open computers" }));
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith("runtime");
    unmount();
    const hostNavigate = vi.fn();
    render(<SettingsPageArea activeId="add-computer" onNavigate={hostNavigate} context={{}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open computers" }));
    expect(hostNavigate).toHaveBeenCalledExactlyOnceWith("runtime");
  });

  it("prefetches a page's load() on hover and focus, once", async () => {
    const load = vi.fn(async () => function Later() { return <p>later page</p>; });
    registerSettingsPage(page("agents-providers"));
    registerSettingsPage(page("later", { label: "Later", load }));
    render(<SettingsFrame activeId="agents-providers" onNavigate={() => undefined} context={{}} />);
    const item = screen.getByRole("button", { name: "Later" });
    fireEvent.mouseEnter(item);
    fireEvent.focus(item);
    await act(async () => undefined);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("lets the active page's group collapse and open again", () => {
    registerSettingsPage(page("agents-providers", { label: "Agents & providers" }));
    render(<SettingsFrame activeId="agents-providers" onNavigate={() => undefined} context={{}} />);
    const head = screen.getByRole("button", { name: /^AI\s*1/ });
    expect(head.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "Agents & providers" })).toBeNull();
    fireEvent.click(head);
    expect(screen.getByRole("button", { name: "Agents & providers" })).toBeTruthy();
  });

  it("filters the nav by search and shows an honest empty result", () => {
    registerSettingsPage(page("agents-providers", { label: "Agents & providers" }));
    registerSettingsPage(page("account", { group: "account", label: "Account", keywords: ["sign out"] }));
    render(<SettingsFrame activeId="agents-providers" onNavigate={() => undefined} context={{}} />);
    const search = screen.getByRole("searchbox", { name: "Search settings" });
    fireEvent.change(search, { target: { value: "sign out" } });
    const nav = screen.getByRole("navigation", { name: "Settings" });
    expect(nav.textContent).toContain("Account");
    expect(nav.textContent).not.toContain("Agents & providers");
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(nav.textContent).toContain("No settings match");
  });

  it("passes the host context to the page", async () => {
    registerSettingsPage(page("ctx", {
      load: async () => function Ctx({ context }: { context: Record<string, unknown> }) { return <p>{String(context.mode)}</p>; },
    }));
    render(<SettingsFrame activeId="ctx" onNavigate={() => undefined} context={{ mode: "provisioning" }} />);
    expect(await screen.findByText("provisioning")).toBeTruthy();
  });

  it("shows a page that failed to load as an error with Retry, not a blank page", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let fail = true;
    registerSettingsPage(page("flaky", {
      load: async () => {
        if (fail) throw new Error("chunk failed");
        return function Ok() { return <p>flaky page</p>; };
      },
    }));
    render(<SettingsFrame activeId="flaky" onNavigate={() => undefined} context={{}} />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("flaky page")).toBeTruthy();
    warn.mockRestore();
  });

  it("shows the empty-state onboarding card when nothing is registered", () => {
    render(<SettingsFrame activeId="x" onNavigate={() => undefined} context={{}} />);
    expect(screen.getByText("No settings yet")).toBeTruthy();
  });
});

describe("SettingsEmptyCard", () => {
  it("keeps the card title and shows icon, headline, description and one action", () => {
    const onAction = vi.fn();
    render(
      <SettingsEmptyCard
        title="Skills"
        icon={Icon}
        headline="No skills yet"
        description="Skills teach your agents repeatable work."
        action={{ label: "Add a skill", onClick: onAction }}
      />,
    );
    expect(screen.getByRole("heading", { name: "Skills" })).toBeTruthy();
    expect(screen.getByText("No skills yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add a skill" }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });
});

// Lead qa19 (Figma 93.7 3512:248904 'Settings / Harnesses'): a page's sub-view names itself in the frame's
// breadcrumb, and the breadcrumb is the way back. Faults: the parent page's name shown on a sub-view; no way back
// once the body's back pill is gone; a stale sub-view crumb after leaving it.
describe("Settings sub-view breadcrumb", () => {
  it("shows the page's sub-view in the breadcrumb, goes back from it and clears it", async () => {
    const onBack = vi.fn();
    function SubPage() {
      const [open, setOpen] = React.useState(true);
      useSettingsSubpage(open ? { label: "Harnesses", onBack: () => { onBack(); setOpen(false); } } : null);
      return <p>{open ? "sub view" : "main view"}</p>;
    }
    registerSettingsPage(page("agents-providers", { label: "Agents & providers", load: async () => SubPage }));
    render(<SettingsPageArea activeId="agents-providers" context={{}} />);
    await screen.findByText("sub view", {}, { timeout: 5000 });
    // The sub-view announces itself in an effect after the lazily loaded page mounts.
    await waitFor(() => expect(screen.getByRole("banner").textContent).toBe("Settings / Harnesses"), { timeout: 5000 });
    const crumb = screen.getByRole("banner");
    fireEvent.click(within(crumb).getByRole("button", { name: "Back to Agents & providers" }));
    expect(onBack).toHaveBeenCalledOnce();
    await screen.findByText("main view", {}, { timeout: 5000 });
    await waitFor(() => expect(screen.getByRole("banner").textContent).toBe("Settings / Agents & providers"));
  });
});
