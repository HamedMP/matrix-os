"use client";

import {
  useGettingStartedVisibility, useGettingStartedPopoverFocus, useGetStartedAnswers, useGetStartedEnded,
  GmailConnectionChoice, GettingStartedPill, gettingStartedColors, gettingStartedSummary, type GettingStartedColors, shouldShowGettingStartedPill, usePublishGettingStartedProgress,
  openGettingStartedBotChat, retryGettingStartedBots, useGettingStartedBots, gettingStartedRowAction, gettingStartedRowView, type GettingStartedRequest, type GettingStartedRowAction, type GettingStartedRowView,
} from "@matrix-os/ui";
import { SetupChecklist } from "@matrix-os/ui/studio";
import { useWebFirstRun } from "../../stores/studio/web-first-run";
import { useWebStudioShell } from "../../stores/studio/studio-shell";
import { onboardingChecklist } from "@matrix-os/brand";
import {
  deriveGettingStartedSnapshot,
  emptyGettingStartedSnapshot,
  getStartedAppGalleryLabel,
  gettingStartedRows,
  type GetStartedRecipeBotId,
  type GettingStartedRow,
  type GettingStartedSnapshot,
  type GettingStartedStepId,
  type GettingStartedStepStatus,
} from "@matrix-os/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { Bot, CheckIcon, CreditCard, DownloadIcon, Folder, Github, KeyRound, MailIcon, Plug, Sparkles } from "@/lib/hugeicons";
import { getGatewayUrl } from "@/lib/gateway";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { useGettingStartedConnections } from "./use-getting-started-connections";

const STATUS_TIMEOUT_MS = 10_000;

export const DESKTOP_APP_DOWNLOAD_URL = "https://matrix-os.com/desktop";
const DESKTOP_RELEASE_REDIRECT_URL = "https://matrix-os.com/api/desktop-release";
export const GETTING_STARTED_REFRESH_MS = 15_000;

type DesktopNavigatorIdentity = {
  platform?: string;
  userAgent?: string;
};

type DesktopDownloadSuggestion = {
  href: string;
  label: string;
  guidance?: string;
};

function directDesktopDownload(platform: "macArm64" | "macX64" | "windowsX64" | "linuxX64"): string {
  return `${DESKTOP_RELEASE_REDIRECT_URL}?platform=${platform}`;
}

export function resolveDesktopDownloadSuggestion(
  identity: DesktopNavigatorIdentity,
  architecture?: string,
): DesktopDownloadSuggestion {
  const platform = `${identity.platform ?? ""} ${identity.userAgent ?? ""}`.toLowerCase();
  const normalizedArchitecture = architecture?.toLowerCase();
  const isArm = normalizedArchitecture?.includes("arm") || normalizedArchitecture?.includes("aarch");
  const fallback = { href: DESKTOP_APP_DOWNLOAD_URL, label: "Choose desktop download" };

  if (/\b(android|iphone|ipad|ipod|mobile)\b/.test(platform)) {
    return fallback;
  }

  if (platform.includes("win")) {
    if (isArm) return fallback;
    return {
      href: directDesktopDownload("windowsX64"),
      label: "Download for Windows",
      guidance: "SmartScreen: select More info, verify Finna Labs Inc., then select Run anyway. Run as administrator does not bypass it.",
    };
  }

  if (platform.includes("mac")) {
    if (normalizedArchitecture?.includes("arm")) {
      return { href: directDesktopDownload("macArm64"), label: "Download for macOS (Apple silicon)" };
    }
    if (normalizedArchitecture === "x86" || normalizedArchitecture === "x86_64" || normalizedArchitecture === "amd64") {
      return { href: directDesktopDownload("macX64"), label: "Download for macOS (Intel)" };
    }
    return { href: DESKTOP_APP_DOWNLOAD_URL, label: "Choose macOS download" };
  }

  if (platform.includes("linux") && !isArm && !platform.includes("arm") && !platform.includes("aarch")) {
    return { href: directDesktopDownload("linuxX64"), label: "Download for Linux" };
  }

  return fallback;
}

/** Each row's icon, chosen in JSX so the React Compiler sees a fixed component. */
function RowIconGlyph({ row, colors }: { row: GettingStartedRow; colors: GettingStartedColors }) {
  const props = { className: "size-4 shrink-0", "aria-hidden": true, style: { color: colors.subtleText } } as const;
  if (row.kind === "tool") return <Plug {...props} />;
  if (row.kind === "bot") return <Bot {...props} />;
  switch (row.id) {
    case "github": return <Github {...props} />;
    case "email-calendar": return <MailIcon {...props} />;
    case "agent": return <KeyRound {...props} />;
    case "first-work": return <Folder {...props} />;
    case "billing": return <CreditCard {...props} />;
  }
}

/** Where a Getting started row leads besides Settings: Chat (a bot's own chat, or a ready prompt) or App Gallery. */
export type GettingStartedDestination = { kind: "chat"; chatId?: string; prompt?: string } | { kind: "app-gallery" };

/** Bot status reads and opening a bot's chat, on the owner's gateway. */
const webGettingStartedRequest: GettingStartedRequest = async (path, method, body) => {
  const response = await fetch(`${getGatewayUrl()}${path}`, {
    method,
    cache: "no-store",
    credentials: "include",
    headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error("getting_started_request_failed");
  return response.json();
};

export type GettingStartedSettingsSection = "integrations" | "agents-providers" | "billing";

interface GettingStartedPopoverProps {
  onOpenSettings: (section: GettingStartedSettingsSection) => void;
  /** Opens Chat (a bot's own chat when given) or App Gallery. */
  onOpenFirstWork: (destination?: GettingStartedDestination) => void;
}

type GettingStartedFetcher = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export function webGettingStartedAutoOpenKey(scope: string): string {
  return `matrix:getting-started:auto-opened:web:${encodeURIComponent(scope)}`;
}

function currentComputerScope(): string {
  const runtimeSlot = new URLSearchParams(window.location.search).get("runtime");
  return runtimeSlot ? `${window.location.pathname}?runtime=${runtimeSlot}` : window.location.pathname;
}

function currentRuntimeSlot(): string {
  const runtimeSlot = new URLSearchParams(window.location.search).get("runtime");
  return runtimeSlot && /^[A-Za-z0-9_-]{1,32}$/.test(runtimeSlot) ? runtimeSlot : "primary";
}

function hasAutoOpened(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch (error: unknown) {
    console.warn("[getting-started] unable to read auto-open state:", error instanceof Error ? error.name : typeof error);
    return true;
  }
}

function rememberAutoOpened(key: string): void {
  try {
    localStorage.setItem(key, "1");
  } catch (error: unknown) {
    console.warn("[getting-started] unable to save auto-open state:", error instanceof Error ? error.name : typeof error);
  }
}

async function readJson(
  fetcher: GettingStartedFetcher,
  input: RequestInfo | URL,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await fetcher(input, {
    cache: "no-store",
    credentials: "include",
    headers: { accept: "application/json" },
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error("getting_started_status_unavailable");
  return response.json();
}

export async function loadWebGettingStartedSnapshot(
  fetcher: GettingStartedFetcher = fetch,
  signal?: AbortSignal,
): Promise<GettingStartedSnapshot> {
  const gatewayUrl = getGatewayUrl();
  const billingUrl = `/billing/status?runtimeSlot=${encodeURIComponent(currentRuntimeSlot())}`;
  const [github, integrations, agents, projects, chats, billing] = await Promise.allSettled([
    readJson(fetcher, `${gatewayUrl}/api/github/status`, signal),
    readJson(fetcher, `${gatewayUrl}/api/integrations`, signal),
    readJson(fetcher, `${gatewayUrl}/api/agents/credentials/status`, signal),
    readJson(fetcher, `${gatewayUrl}/api/workspace/projects`, signal),
    readJson(fetcher, `${gatewayUrl}/api/chats?limit=1`, signal),
    readJson(fetcher, billingUrl, signal),
  ]);
  return deriveGettingStartedSnapshot({ github, integrations, agents, projects, chats, billing });
}

/** One checklist row: label (or its try action), optional help line, and its icon or "Try". */
function ChecklistRow({ row, view, colors, onActivate }: { row: GettingStartedRow; view: GettingStartedRowView; colors: GettingStartedColors; onActivate(): void }) {
  return (
    <button
      type="button"
      onClick={onActivate}
      aria-busy={view.trailing === "waiting"}
      className="flex w-full items-center gap-3 px-3 py-2 text-left outline-none transition-colors hover:bg-muted/70 focus-visible:bg-muted/70"
      title={row.status === "unavailable" ? "Status is temporarily unavailable" : undefined}
    >
      <StepIndicator step={row} colors={colors} />
      <span className="min-w-0 flex-1">
        <span
          className="block truncate"
          style={{
            color: view.struck ? colors.subtleText : colors.text,
            fontSize: 11,
            fontWeight: 400,
            lineHeight: "normal",
            textDecoration: view.struck ? "line-through" : "none",
          }}
        >
          {view.label}
        </span>
        {view.detail ? (
          <span className="mt-0.5 block truncate" style={{ color: colors.subtleText, fontSize: 10 }}>{view.detail}</span>
        ) : null}
      </span>
      {view.trailing === "icon" ? (
        <RowIconGlyph row={row} colors={colors} />
      ) : view.trailing === "try" ? (
        <span className="shrink-0 rounded-full border px-2 py-0.5" style={{ borderColor: colors.border, color: colors.text, fontSize: 10 }}>Try</span>
      ) : null}
    </button>
  );
}

function StepIndicator({ step, colors }: { step: { status: GettingStartedStepStatus }; colors: GettingStartedColors }) {
  const complete = step.status === "complete";
  return (
    <span
      aria-hidden="true"
      className="flex size-4 shrink-0 items-center justify-center rounded-full"
      style={{
        background: complete ? colors.completed : colors.surface,
        border: complete ? "none" : `1px solid ${colors.border}`,
        opacity: step.status === "unavailable" ? 0.55 : 1,
      }}
    >
      {complete ? <CheckIcon className="size-3" style={{ color: colors.border }} /> : null}
    </span>
  );
}

/**
 * A bot row opens that bot's own chat. A bot that failed to create (`create`) is created again
 * from the saved choices instead, and the rows reload with the result.
 */
function activateBotRow(
  action: Extract<GettingStartedRowAction, { type: "bot" | "create-bots" }>,
  agentIds: Partial<Record<GetStartedRecipeBotId, string>>,
  onOpenFirstWork: GettingStartedPopoverProps["onOpenFirstWork"],
  reload: () => void,
): void {
  if (action.type === "create-bots") {
    retryGettingStartedBots(webGettingStartedRequest, reload);
    return;
  }
  const agentId = agentIds[action.recipeId];
  if (!agentId) {
    onOpenFirstWork({ kind: "chat" });
    return;
  }
  void openGettingStartedBotChat(webGettingStartedRequest, agentId).then(
    (chatId) => onOpenFirstWork({ kind: "chat", ...(chatId ? { chatId } : {}) }),
    (error: unknown) => {
      console.warn("[getting-started] unable to open bot chat:", error instanceof Error ? error.name : typeof error);
      onOpenFirstWork({ kind: "chat" });
    },
  );
}

export function GettingStartedPopover(props: GettingStartedPopoverProps) {
  const { scope } = useGettingStartedVisibility();
  return <GettingStartedPopoverContent key={scope} {...props} />;
}

function GettingStartedPopoverContent({
  onOpenSettings,
  onOpenFirstWork,
}: GettingStartedPopoverProps) {
  const {
    visible: open, requestedOpen, blocked, isBlocked, autoOpenSuppressed, isAutoOpenSuppressed, setRequestedOpen: setOpen,
  } = useGettingStartedVisibility();
  const { markManualOpen, onOpenAutoFocus, onCloseAutoFocus } = useGettingStartedPopoverFocus();
  const [refreshRequest, setRefreshRequest] = useState(0);
  const requestRefresh = useCallback(() => setRefreshRequest((request) => (request + 1) % 1_000_000), []);
  // Rows start an app's own sign-in, like the onboarding widget, and reload when any connection changes.
  const { connectApp, connectingService, failedServices, appsUnavailable, gmailChoice } = useGettingStartedConnections(requestRefresh);
  const [snapshot, setSnapshot] = useState(emptyGettingStartedSnapshot);
  // Spec 635: lead with the steps that fit the owner's Get started answers.
  const getStartedAnswers = useGetStartedAnswers();
  const bots = useGettingStartedBots(webGettingStartedRequest, getStartedAnswers?.bots, refreshRequest);
  const guided = useMemo(
    () => gettingStartedRows(snapshot, getStartedAnswers, bots.statuses),
    [getStartedAnswers, snapshot, bots.statuses],
  );
  const studioEnabled = useWebStudioShell((s) => s.available);
  const colors = gettingStartedColors(studioEnabled);
  const facts = useWebFirstRun((s) => s.facts);
  const { rows, completedCount, total, next, subscription } = useMemo(
    () => gettingStartedSummary(guided, studioEnabled ? facts : null),
    [guided, studioEnabled, facts],
  );
  const loaded = studioEnabled || snapshot.loaded;
  // After Get started, the checklist reopens on every load until done, but only once per load.
  const getStartedEnded = useGetStartedEnded();
  const autoOpenedThisLoad = useRef(false);
  const [downloadSuggestion, setDownloadSuggestion] = useState<DesktopDownloadSuggestion>({
    href: DESKTOP_APP_DOWNLOAD_URL,
    label: "Choose desktop download",
  });
  const [autoOpenKey] = useState(() => webGettingStartedAutoOpenKey(currentComputerScope()));

  useEffect(() => {
    setDownloadSuggestion(resolveDesktopDownloadSuggestion(navigator));

    const userAgentData = (navigator as Navigator & {
      userAgentData?: {
        getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string }>;
      };
    }).userAgentData;
    if (!userAgentData?.getHighEntropyValues) return;

    let cancelled = false;
    void userAgentData.getHighEntropyValues(["architecture"]).then(({ architecture }) => {
      if (!cancelled) {
        setDownloadSuggestion(resolveDesktopDownloadSuggestion(navigator, architecture));
      }
    }).catch((error: unknown) => {
      console.warn(
        "[getting-started] unable to detect device architecture:",
        error instanceof Error ? error.name : typeof error,
      );
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- checklist state is sourced from independent authenticated APIs and refreshed when the popover opens.
  useEffect(() => {
    const controller = new AbortController();
    let superseded = false;
    // A timed-out request still applies: its steps show as unavailable, so the
    // Setup pill stays reachable instead of waiting on a load that never lands.
    const timeoutId = window.setTimeout(() => controller.abort(), STATUS_TIMEOUT_MS);
    void loadWebGettingStartedSnapshot(fetch, controller.signal).then((next) => {
      if (!superseded) setSnapshot(next);
    });
    return () => {
      superseded = true;
      window.clearTimeout(timeoutId);
      controller.abort();
    };
  }, [refreshRequest]);

  useEffect(() => {
    if (
      !loaded
      || blocked
      || isBlocked()
      || autoOpenSuppressed
      || isAutoOpenSuppressed()
      || completedCount === total
      || autoOpenedThisLoad.current
      || (!getStartedEnded && hasAutoOpened(autoOpenKey))
    ) return;
    autoOpenedThisLoad.current = true;
    setOpen(true);
  }, [autoOpenKey, getStartedEnded, completedCount, total, loaded, blocked, isBlocked, autoOpenSuppressed, isAutoOpenSuppressed, setOpen]);

  useEffect(() => {
    if (!open) return;
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") requestRefresh();
    };
    const intervalId = window.setInterval(requestRefresh, GETTING_STARTED_REFRESH_MS);
    window.addEventListener("focus", requestRefresh);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", requestRefresh);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [open, requestRefresh]);

  const handleRadixOpenChange = (nextOpen: boolean) => {
    if (!nextOpen || blocked) return;
    markManualOpen();
    setOpen(true);
    requestRefresh();
  };

  const activateStep = (id: GettingStartedStepId) => {
    switch (id) {
      case "github":
        onOpenSettings("integrations");
        break;
      case "email-calendar":
        onOpenSettings("integrations");
        break;
      case "agent":
        onOpenSettings("agents-providers");
        break;
      case "first-work":
        onOpenFirstWork();
        break;
      case "billing":
        onOpenSettings("billing");
        break;
    }
  };

  const activateRow = (row: GettingStartedRow) => {
    const action = gettingStartedRowAction(row, { canConnect: !appsUnavailable });
    switch (action.type) {
      case "try":
        onOpenFirstWork({ kind: "chat", prompt: action.prompt });
        return;
      case "connect":
        connectApp(action.service);
        return;
      case "step":
        activateStep(action.id);
        return;
      case "settings":
        onOpenSettings("integrations");
        return;
      case "create-bots":
      case "bot":
        activateBotRow(action, bots.agentIds, onOpenFirstWork, () => setRefreshRequest((request) => (request + 1) % 1_000_000));
    }
  };

  useEffect(() => {
    // A manual opening counts too, even while status is loading: a later
    // response must not undo the user's explicit dismissal.
    if (open && !isBlocked() && autoOpenKey) {
      rememberAutoOpened(autoOpenKey);
    }
  }, [open, isBlocked, autoOpenKey]);

  const progress = `${(completedCount / total) * 100}%`;
  // The account menu's Getting started row opens this checklist as an explicit, focus-moving open.
  const openFromMenu = useCallback(() => {
    if (isBlocked()) return;
    markManualOpen();
    setOpen(true);
    requestRefresh();
  }, [isBlocked, markManualOpen, requestRefresh, setOpen]);
  usePublishGettingStartedProgress(useMemo(() => (
    loaded ? { completed: completedCount, total, next, open: openFromMenu } : null
  ), [completedCount, next, openFromMenu, loaded, total]));
  const showPill = shouldShowGettingStartedPill({ loaded, completed: completedCount, total, open: requestedOpen });

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={handleRadixOpenChange}>
      {showPill ? <PopoverPrimitive.Trigger asChild>
        <GettingStartedPill studio={studioEnabled} completed={completedCount} total={total} disabled={blocked}
          onClick={() => { if (requestedOpen) setOpen(false); }} />
      </PopoverPrimitive.Trigger> : null}
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          role="dialog"
          aria-label="Getting started"
          align="end"
          side="bottom"
          sideOffset={7}
          collisionPadding={12}
          onOpenAutoFocus={onOpenAutoFocus}
          onCloseAutoFocus={onCloseAutoFocus}
          onEscapeKeyDown={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
          className="w-[252px] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto rounded-[12px] border outline-none"
          style={{
            zIndex: SHELL_Z_INDEX.popover,
            background: colors.surface,
            borderColor: colors.border,
            boxShadow: onboardingChecklist.shadow,
            fontFamily: studioEnabled ? "var(--studio-font-sans)" : onboardingChecklist.fontFamily,
          }}
        >
          {studioEnabled && completedCount < total ? (
            <SetupChecklist facts={facts} shortcuts={{ "terminal-opened": "Alt+Shift+T" }}
              actions={subscription ? { "agent-started": {
                label: subscription.status === "complete" ? "Manage" : "Connect",
                onClick: () => activateRow(subscription),
              } } : undefined} />
          ) : <>
            <div className="flex items-center justify-between whitespace-nowrap px-3 pb-3 pt-4">
              <h2 style={{ color: colors.text, fontSize: 16, fontWeight: 400, lineHeight: "normal" }}>
                Getting started
              </h2>
              <span
                data-testid="getting-started-counter"
                style={{ color: colors.subtleText, fontSize: 11, fontWeight: 500, lineHeight: "normal" }}
              >
                {completedCount} of {total}
              </span>
            </div>
            <div className="px-3 pb-4">
              <div className="h-1 w-full overflow-hidden rounded-[2px]" style={{ background: colors.progressTrack }}>
                <div
                  className="h-full transition-[width] duration-200"
                  style={{ width: progress, background: colors.progressFill }}
                />
              </div>
            </div>
          </>}
          {studioEnabled && <h3 className="px-3 pt-2 text-xs font-medium" style={{ color: colors.subtleText }}>More setup options</h3>}
          <div className="pb-1">
            <a
              href={downloadSuggestion.href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={downloadSuggestion.label}
              className="flex w-full items-center gap-3 px-3 py-2 text-left outline-none transition-colors hover:bg-muted/70 focus-visible:bg-muted/70"
              style={{ color: colors.text, fontSize: 11 }}
            >
              <DownloadIcon className="size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block">{downloadSuggestion.label}</span>
                {downloadSuggestion.guidance ? (
                  <span
                    className="mt-1 block leading-snug"
                    style={{ color: colors.subtleText, fontSize: 10 }}
                  >
                    {downloadSuggestion.guidance}
                  </span>
                ) : null}
              </span>
            </a>
            {/* A link, not a step: building an app has no completion check. */}
            <button
              type="button"
              data-testid="getting-started-app-gallery"
              onClick={() => onOpenFirstWork({ kind: "app-gallery" })}
              className="flex w-full items-center gap-3 px-3 py-2 text-left outline-none transition-colors hover:bg-muted/70 focus-visible:bg-muted/70"
              style={{ color: colors.text, fontSize: 11 }}
            >
              <Sparkles className="size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{getStartedAppGalleryLabel(getStartedAnswers)} in App Gallery</span>
            </button>
            {rows.map((row) => (
              <ChecklistRow key={row.id} row={row} colors={colors} view={gettingStartedRowView(row, connectingService, failedServices)} onActivate={() => activateRow(row)} />
            ))}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
      <GmailConnectionChoice choice={gmailChoice} />
    </PopoverPrimitive.Root>
  );
}
