// @vitest-environment jsdom

import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const clerkState = vi.hoisted(() => ({
  isLoaded: true,
  isSignedIn: true,
  user: {
    fullName: null as string | null,
    username: "kongfupanda13",
    imageUrl: "",
    primaryEmailAddress: { emailAddress: "kongfupanda13@example.com" },
  },
  signOut: vi.fn(async () => undefined),
  getToken: vi.fn(async () => "fresh-clerk-proof"),
  openUserProfile: vi.fn(),
  organization: null as { id: string } | null,
  organizationsLoaded: true,
  memberships: [] as Array<{ organization: { id: string; name: string } }>,
  setActive: vi.fn(async (_params: { organization: string }) => undefined),
  hasNextPage: false,
  isFetching: false,
  isError: false,
  fetchNext: vi.fn(),
  // Like Clerk, the active organization is a subscription: changing it re-renders its readers, so a compiled parent
  // that reuses a child element cannot hide the change (fid-polish React Compiler finding).
  organizationListeners: new Set<() => void>(),
  setOrganization(next: { id: string } | null) {
    clerkState.organization = next;
    for (const listener of clerkState.organizationListeners) listener();
  },
}));

const replaceMock = vi.hoisted(() => vi.fn());

vi.mock("@clerk/nextjs", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    clerkState.organizationListeners.add(listener);
    return () => { clerkState.organizationListeners.delete(listener); };
  };
  return {
  useAuth: () => ({
    isLoaded: clerkState.isLoaded,
    isSignedIn: clerkState.isSignedIn,
    signOut: clerkState.signOut,
    getToken: clerkState.getToken,
  }),
  useUser: () => ({
    user: clerkState.user,
  }),
  useClerk: () => ({
    signOut: clerkState.signOut,
    openUserProfile: clerkState.openUserProfile,
  }),
  useOrganization: () => ({ organization: useSyncExternalStore(subscribe, () => clerkState.organization) }),
  useOrganizationList: () => ({
    isLoaded: clerkState.organizationsLoaded,
    setActive: clerkState.setActive,
    userMemberships: {
      data: clerkState.memberships,
      hasNextPage: clerkState.hasNextPage,
      isFetching: clerkState.isFetching,
      isError: clerkState.isError,
      fetchNext: clerkState.fetchNext,
    },
  }),
  };
});

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

describe("UserButton", () => {
  beforeAll(async () => {
    // Transform the UI dependency graph before timing the account interactions.
    await import("../../shell/src/components/UserButton.js");
  });

  beforeEach(() => {
    vi.resetModules();
    clerkState.getToken.mockReset().mockResolvedValue("fresh-clerk-proof");
    vi.restoreAllMocks();
    vi.useRealTimers();
    clerkState.isLoaded = true;
    clerkState.isSignedIn = true;
    clerkState.user.username = "kongfupanda13";
    clerkState.user.fullName = null;
    clerkState.signOut.mockResolvedValue(undefined);
    clerkState.organization = null;
    clerkState.organizationsLoaded = true;
    clerkState.memberships = [];
    clerkState.setActive.mockReset();
    clerkState.setActive.mockResolvedValue(undefined);
    clerkState.hasNextPage = false;
    clerkState.isFetching = false;
    clerkState.isError = false;
    clerkState.fetchNext.mockReset();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ cleared: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    replaceMock.mockReset();
    delete document.documentElement.dataset.matrixSelfHosted;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: Object.assign(new URL("http://localhost:3000/"), { replace: replaceMock }),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function openAccountMenu() {
    fireEvent.pointerDown(screen.getByRole("button", { name: "Account menu for kongfupanda13" }), {
      button: 0,
      ctrlKey: false,
    });
    return screen.findByRole("menuitem", { name: "Sign out" });
  }

  it("links account data and deletion to the platform flow", async () => {
    const { UserButton } = await import("../../shell/src/components/UserButton.js");
    render(<UserButton variant="settings" />);
    await openAccountMenu();
    expect(screen.getByRole("menuitem", { name: "Account data and deletion" }).getAttribute("href")).toBe("https://app.matrix-os.com/account/delete");
  });

  it("renders the settings account control as a left-aligned row with the user's name", async () => {
    const { UserButton } = await import("../../shell/src/components/UserButton.js");

    render(<UserButton variant="settings" />);

    const trigger = screen.getByRole("button", { name: "Account menu for kongfupanda13" });
    expect(trigger).toBeTruthy();
    expect(trigger.textContent).toContain("kongfupanda13");
    expect(screen.queryByText("Billing")).toBeNull();
  });

  it("renders the account menu on the shared popover layer", async () => {
    const { UserButton } = await import("../../shell/src/components/UserButton.js");
    const { SHELL_Z_INDEX } = await import("../../shell/src/lib/shell-layering.js");

    render(<UserButton variant="settings" />);

    const signOutItem = await openAccountMenu();
    const menu = signOutItem.closest("[role='menu']");

    expect(menu).toBeTruthy();
    expect((menu as HTMLElement).style.zIndex).toBe(String(SHELL_Z_INDEX.popover));
  });

  it("shows no organization section to a user who belongs to none", async () => {
    const { UserButton } = await import("../../shell/src/components/UserButton.js");

    render(<UserButton variant="settings" />);
    await openAccountMenu();

    expect(screen.queryByText("Organization")).toBeNull();
  });

  it("hides Shared with me when the membership list confirms no organizations", async () => {
    const { UserButton } = await import("../../shell/src/components/UserButton.js");
    const { OrganizationStateProvider } = await import("../../shell/src/lib/collaboration-organization-state.js");

    render(<OrganizationStateProvider value={{ status: "none", organizationId: null }}>
      <UserButton variant="dock" />
    </OrganizationStateProvider>);
    await openAccountMenu();

    expect(screen.queryByRole("menuitem", { name: "Shared with me" })).toBeNull();
  });

  it("shows no organization section until Clerk has loaded memberships", async () => {
    clerkState.organizationsLoaded = false;
    clerkState.memberships = [{ organization: { id: "org_a", name: "Finna" } }];
    const { UserButton } = await import("../../shell/src/components/UserButton.js");

    render(<UserButton variant="settings" />);
    await openAccountMenu();

    expect(screen.queryByText("Organization")).toBeNull();
    expect(screen.queryByRole("menuitemradio", { name: "Finna" })).toBeNull();
  });

  it("lists the member's organizations and activates the one they choose", async () => {
    // Sharing reads the *active* organization, and nothing else in the shell sets
    // one -- without this the share control stays in its loading state
    // for a user who already belongs to an organization.
    clerkState.memberships = [
      { organization: { id: "org_a", name: "Finna" } },
      { organization: { id: "org_b", name: "Matrix" } },
    ];
    const { UserButton } = await import("../../shell/src/components/UserButton.js");

    render(<UserButton variant="settings" />);
    await openAccountMenu();

    expect(screen.getByText("Organization")).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Matrix" }));
    expect(clerkState.setActive).toHaveBeenCalledWith({ organization: "org_b" });
  });

  it("keeps the menu open after a choice so the result is visible where it was made", async () => {
    clerkState.memberships = [
      { organization: { id: "org_a", name: "Finna" } },
      { organization: { id: "org_b", name: "Matrix" } },
    ];
    const { UserButton } = await import("../../shell/src/components/UserButton.js");

    render(<UserButton variant="settings" />);
    await openAccountMenu();
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Matrix" }));

    await waitFor(() => expect(clerkState.setActive).toHaveBeenCalled());
    expect(screen.getByRole("menuitemradio", { name: "Finna" })).toBeTruthy();
  });

  it("does not re-activate the organization that is already active", async () => {
    clerkState.organization = { id: "org_a" };
    clerkState.memberships = [{ organization: { id: "org_a", name: "Finna" } }];
    const { UserButton } = await import("../../shell/src/components/UserButton.js");

    render(<UserButton variant="settings" />);
    await openAccountMenu();
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Finna" }));

    expect(clerkState.setActive).not.toHaveBeenCalled();
  });

  it("announces the active organization to assistive technology, not only with a checkmark", async () => {
    clerkState.organization = { id: "org_b" };
    clerkState.memberships = [
      { organization: { id: "org_a", name: "Finna" } },
      { organization: { id: "org_b", name: "Matrix" } },
    ];
    const { UserButton } = await import("../../shell/src/components/UserButton.js");

    render(<UserButton variant="settings" />);
    await openAccountMenu();

    expect(screen.getByRole("menuitemradio", { name: "Matrix" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("menuitemradio", { name: "Finna" }).getAttribute("aria-checked")).toBe("false");
  });

  it("shows a visible failure instead of only logging when activation fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    clerkState.setActive.mockRejectedValue(new TypeError("network"));
    clerkState.memberships = [{ organization: { id: "org_a", name: "Finna" } }];
    const { UserButton } = await import("../../shell/src/components/UserButton.js");

    render(<UserButton variant="settings" />);
    await openAccountMenu();
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Finna" }));

    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't switch to Finna. Try again.");
    expect(warn).toHaveBeenCalledWith("[collaboration-organization] activation failed", "TypeError");
  });

  it("offers later pages of memberships instead of silently dropping them", async () => {
    clerkState.hasNextPage = true;
    clerkState.memberships = [{ organization: { id: "org_a", name: "Finna" } }];
    const { UserButton } = await import("../../shell/src/components/UserButton.js");

    render(<UserButton variant="settings" />);
    await openAccountMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "More organizations" }));

    expect(clerkState.fetchNext).toHaveBeenCalledTimes(1);
  });

  it("shows a failed page load and keeps the next-page item available to retry", async () => {
    clerkState.isError = true;
    clerkState.hasNextPage = true;
    clerkState.memberships = [{ organization: { id: "org_a", name: "Finna" } }];
    const { UserButton } = await import("../../shell/src/components/UserButton.js");

    render(<UserButton variant="settings" />);
    await openAccountMenu();

    expect(screen.getByRole("alert").textContent).toBe("Couldn't load more organizations. Try again.");
    fireEvent.click(screen.getByRole("menuitem", { name: "More organizations" }));
    expect(clerkState.fetchNext).toHaveBeenCalledTimes(1);
  });

  it("shows a failed first load instead of rendering as if the member had no organizations", async () => {
    clerkState.isError = true;
    clerkState.memberships = [];
    const { UserButton } = await import("../../shell/src/components/UserButton.js");

    render(<UserButton variant="settings" />);
    await openAccountMenu();

    expect(screen.getByText("Organization")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load your organizations.");
  });

  it("offers no further page once every membership is loaded", async () => {
    clerkState.memberships = [{ organization: { id: "org_a", name: "Finna" } }];
    const { UserButton } = await import("../../shell/src/components/UserButton.js");

    render(<UserButton variant="settings" />);
    await openAccountMenu();

    expect(screen.queryByRole("menuitem", { name: "More organizations" })).toBeNull();
  });

  it("offers hosted users both computer-management actions", async () => {
    const { UserButton } = await import("../../shell/src/components/UserButton.js");

    render(<UserButton variant="settings" />);
    await openAccountMenu();

    expect(screen.getByRole("menuitem", { name: "Switch computer" }).getAttribute("href")).toBe("/runtime");
    expect(screen.getByRole("menuitem", { name: "Get another computer" }).getAttribute("href")).toBe("/?billing=setup&handoff=add-computer");
  });

  it("restores the organization picker in the menubar and announces the active selection", async () => {
    clerkState.organization = { id: "org_a" };
    clerkState.memberships = [
      { organization: { id: "org_a", name: "Finna" } },
      { organization: { id: "org_b", name: "Matrix Main" } },
    ];
    const { UserButton } = await import("../../shell/src/components/UserButton.js");
    const view = render(<UserButton variant="menubar" />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Account menu for kongfupanda13" }), { button: 0, ctrlKey: false });
    await screen.findByRole("menuitem", { name: "Log out" });
    expect(screen.getByRole("menuitemradio", { name: "Finna" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Matrix Main" }));
    await waitFor(() => expect(clerkState.setActive).toHaveBeenCalledWith({ organization: "org_b" }));
    act(() => clerkState.setOrganization({ id: "org_b" }));
    view.rerender(<UserButton variant="menubar" />);
    expect(screen.getByRole("menuitemradio", { name: "Matrix Main" }).getAttribute("aria-checked")).toBe("true");
  });

  it("bounds a long menubar organization list and keeps account actions scrollable", async () => {
    clerkState.memberships = Array.from({ length: 20 }, (_, index) => ({ organization: { id: `org_${index}`, name: `Organization ${index}` } }));
    const { UserButton } = await import("../../shell/src/components/UserButton.js");
    render(<UserButton variant="menubar" onOpenSettings={vi.fn()} />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Account menu for kongfupanda13" }), { button: 0, ctrlKey: false });
    await screen.findByRole("menuitem", { name: "Log out" });
    const menu = screen.getByRole("menu");
    expect(menu.style.maxHeight).toBe("var(--radix-dropdown-menu-content-available-height)");
    expect(menu.style.overflowY).toBe("auto");
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(20);
    expect(screen.getByRole("menuitem", { name: "Settings" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Log out" })).toBeTruthy();
  });

  it("omits the menubar organization section for a confirmed individual", async () => {
    const { UserButton } = await import("../../shell/src/components/UserButton.js");
    render(<UserButton variant="menubar" />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Account menu for kongfupanda13" }), { button: 0, ctrlKey: false });
    await screen.findByRole("menuitem", { name: "Log out" });
    expect(screen.queryByText("Organization")).toBeNull();
    expect(screen.queryByRole("menuitemradio")).toBeNull();
  });

  it("opens agent setup from the account menu's Settings action", async () => {
    const onOpenSettings = vi.fn();
    const { UserButton } = await import("../../shell/src/components/UserButton.js");
    render(<UserButton variant="menubar" onOpenSettings={onOpenSettings} />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Account menu for kongfupanda13" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Settings" }));
    expect(onOpenSettings).toHaveBeenCalledWith("agents-providers");
  });

  it("matches the top-bar account menu and keeps billing functional", async () => {
    const onOpenSettings = vi.fn();
    const { UserButton } = await import("../../shell/src/components/UserButton.js");
    render(<UserButton variant="menubar" onOpenSettings={onOpenSettings} />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Account menu for kongfupanda13" }), { button: 0, ctrlKey: false });
    await screen.findByRole("menuitem", { name: "Log out" });
    expect(screen.getByText("PERSONAL ACCOUNT")).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Get help" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Switch computer" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "View plans" }));
    expect(onOpenSettings).toHaveBeenCalledWith("billing");
  });
  it("shows Getting started progress in the top-bar menu and opens the checklist from it", async () => {
    const { UserButton } = await import("../../shell/src/components/UserButton.js");
    const ui = await import("@matrix-os/ui");
    const open = vi.fn();
    function Publisher() {
      ui.usePublishGettingStartedProgress(React.useMemo(() => ({ completed: 2, total: 5, next: "Add billing", open }), []));
      return null;
    }
    render(<ui.GettingStartedVisibilityProvider scope="web"><Publisher /><UserButton variant="menubar" onOpenSettings={vi.fn()} /></ui.GettingStartedVisibilityProvider>);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Account menu for kongfupanda13" }), { button: 0, ctrlKey: false });
    const row = await screen.findByRole("menuitem", { name: /Getting started/ });
    expect(row.textContent).toContain("2 of 5");
    expect(row.textContent).toContain("Next: Add billing");
    expect(screen.queryByRole("menuitem", { name: /What's New/ })).toBeNull();
    const discord = screen.getByRole("menuitem", { name: /Join Discord/ });
    expect(discord.getAttribute("href")).toBe("https://discord.gg/WHbvTG33w");
    expect(discord.getAttribute("target")).toBe("_blank");
    fireEvent.click(row);
    expect(open).toHaveBeenCalledOnce();
  });

  it("hides the Getting started row once setup is complete", async () => {
    const { UserButton } = await import("../../shell/src/components/UserButton.js");
    const ui = await import("@matrix-os/ui");
    function Publisher() {
      ui.usePublishGettingStartedProgress(React.useMemo(() => ({ completed: 5, total: 5, next: null, open: vi.fn() }), []));
      return null;
    }
    render(<ui.GettingStartedVisibilityProvider scope="web"><Publisher /><UserButton variant="menubar" onOpenSettings={vi.fn()} /></ui.GettingStartedVisibilityProvider>);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Account menu for kongfupanda13" }), { button: 0, ctrlKey: false });
    await screen.findByRole("menuitem", { name: "Log out" });
    expect(screen.queryByRole("menuitem", { name: /Getting started/ })).toBeNull();
    expect(screen.getByRole("menuitem", { name: /Join Discord/ })).toBeTruthy();
  });

  it("excludes hosted computer actions in self-hosted mode", async () => {
    document.documentElement.dataset.matrixSelfHosted = "1";
    const { UserButton } = await import("../../shell/src/components/UserButton.js");

    render(<UserButton variant="settings" />);

    expect(screen.getByRole("button", { name: "Self-hosted Matrix OS" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Switch computer" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Get another computer" })).toBeNull();
  });

  it("clears the Matrix app session before signing out through Clerk", async () => {
    const { UserButton } = await import("../../shell/src/components/UserButton.js");

    render(<UserButton variant="settings" />);

    fireEvent.click(await openAccountMenu());

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/auth/app-session",
        expect.objectContaining({
          method: "DELETE",
          credentials: "include",
          signal: expect.any(AbortSignal),
        }),
      );
      expect(clerkState.signOut).toHaveBeenCalledWith({
        redirectUrl: "http://localhost:3000/sign-in",
      });
      expect(replaceMock).toHaveBeenCalledWith("http://localhost:3000/sign-in");
    });
  });

  it.each(["settings", "win11"])("uses fresh Clerk proof for %s account sign-out", async surface => {
    if (surface === "settings") {
      const { UserButton } = await import("../../shell/src/components/UserButton.js");
      render(<UserButton variant="settings" />);
      fireEvent.click(await openAccountMenu());
    } else {
      const { Win11ManagedAccountActions } = await import("../../shell/src/components/taskbar/Win11ManagedAccountActions.js");
      render(<Win11ManagedAccountActions onClose={vi.fn()} />);
      fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    }
    await waitFor(() => expect(clerkState.signOut).toHaveBeenCalled());
    expect(clerkState.getToken).toHaveBeenCalledWith({ skipCache: true });
    expect(globalThis.fetch).toHaveBeenCalledWith("/api/auth/app-session", expect.objectContaining({
      method: "DELETE", headers: { Authorization: "Bearer fresh-clerk-proof" },
    }));
  });

  it("keeps the Clerk session active when shared viewer revocation cannot complete", async () => {
    clerkState.signOut.mockClear();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "Session unavailable" }), {
        status: 503,
        headers: { "content-type": "application/json" },
      }),
    );
    const { UserButton } = await import("../../shell/src/components/UserButton.js");

    render(<UserButton variant="settings" />);

    fireEvent.click(await openAccountMenu());

    await waitFor(() => {
      expect(warnSpy).toHaveBeenCalled();
      expect(screen.getByRole("alert").textContent).toContain("Sign-out is temporarily unavailable");
    });
    expect(clerkState.signOut).not.toHaveBeenCalled();
    expect(replaceMock).not.toHaveBeenCalled();
  });

  it("redirects after platform cleanup when Clerk sign-out does not settle", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    clerkState.signOut.mockImplementation(() => new Promise(() => {}));
    const { UserButton } = await import("../../shell/src/components/UserButton.js");

    render(<UserButton variant="settings" />);

    const signOutItem = await openAccountMenu();
    vi.useFakeTimers();
    fireEvent.click(signOutItem);

    const pendingSignOutItem = screen.getByRole("menuitem", { name: "Signing out…" });
    expect(pendingSignOutItem.getAttribute("aria-disabled")).toBe("true");
    expect(pendingSignOutItem.getAttribute("aria-busy")).toBe("true");
    expect(pendingSignOutItem.querySelector("svg.animate-spin")).toBeTruthy();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(clerkState.signOut).toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(warnSpy).toHaveBeenCalledWith("[auth] Clerk sign-out timed out");
    expect(replaceMock).toHaveBeenCalledWith("http://localhost:3000/sign-in");
  });

  it("redirects after platform cleanup when Clerk sign-out rejects", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    clerkState.signOut.mockRejectedValue(new Error("boom"));
    const { UserButton } = await import("../../shell/src/components/UserButton.js");

    render(<UserButton variant="settings" />);

    fireEvent.click(await openAccountMenu());

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/auth/app-session",
        expect.objectContaining({ method: "DELETE" }),
      );
      expect(errorSpy).toHaveBeenCalledWith("[auth] Clerk sign-out failed", "Error");
      expect(replaceMock).toHaveBeenCalledWith("http://localhost:3000/sign-in");
    });
  });
});
