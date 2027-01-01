"use client";

import { useAuth, useClerk, useUser } from "@clerk/nextjs";
import { useIsClient } from "@/hooks/useIsClient";
import { OrganizationMenuItems } from "@/components/OrganizationMenuItems";
import { ADD_COMPUTER_ONBOARDING_PATH } from "@/lib/runtime-routes";
import { cn } from "@/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { DiscordIcon, GettingStartedMenuSummary, useGettingStartedProgress } from "@matrix-os/ui";
import { getGatewayUrl } from "@/lib/gateway";
import {
  CircleHelpIcon,
  ClipboardCheck,
  CreditCardIcon,
  ExternalLinkIcon,
  Loader2Icon,
  LogOutIcon,
  PlusCircleIcon,
  ServerIcon,
  SettingsIcon,
  UsersIcon,
  LinkIcon,
  UserIcon,
} from "@/lib/hugeicons";
import Image from "next/image";
import Link from "next/link";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { useRef, useState } from "react";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { isSelfHostedDocument } from "@/lib/self-host-mode";
import { useCollaborationOrganization } from "@/lib/collaboration-organization-state";
import { useMobileViewport } from "@/hooks/useMobileViewport";
import {
  clearMatrixAppSession,
  clerkSignOutWithTimeout,
  getSignInRedirectUrl,
  isTimeoutError,
} from "@/lib/sign-out";

type UserButtonVariant = "dock" | "menubar" | "settings";
type AccountSettingsSection = "appearance" | "billing" | "agents-providers";
const e2eBypass = process.env.NEXT_PUBLIC_E2E_TEST_BYPASS === "1";

function Placeholder({ variant = "dock" }: { variant?: UserButtonVariant }) {
  const isSettings = variant === "settings";
  const placeholder = (
    <div
      className={cn(
        "flex items-center justify-center rounded-xl border border-border/60 bg-card shadow-sm",
        variant === "menubar" ? "size-7 rounded-full border shadow-sm" : "size-10",
        isSettings && "min-h-12 w-full justify-start gap-3 rounded-2xl px-2",
      )}
    >
      <UserIcon className={cn("size-4", variant === "menubar" && "size-[14px]")} />
      {isSettings ? (
        <span className="min-w-0 truncate text-sm font-semibold text-foreground">Account</span>
      ) : null}
    </div>
  );

  if (isSettings) return placeholder;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{placeholder}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        Sign in
      </TooltipContent>
    </Tooltip>
  );
}

export function UserButton({
  variant = "dock",
  onOpenSettings,
}: {
  variant?: UserButtonVariant;
  onOpenSettings?: (section: AccountSettingsSection) => void;
}) {
  // SSR hydration guard: useIsClient is false on the server and during the first client render
  // (so the static Placeholder renders during SSR/first paint), then true on the client, so the
  // Clerk hooks -- which read browser-only auth state -- mount without a hydration
  // mismatch or a setState-in-effect cascade.
  const mounted = useIsClient();
  const isMobile = useMobileViewport();

  if (!mounted || e2eBypass) {
    return <Placeholder variant={variant} />;
  }
  if (isSelfHostedDocument()) {
    return <SelfHostedUserButton variant={variant} onOpenSettings={onOpenSettings} />;
  }

  return <MountedUserButton variant={variant} onOpenSettings={onOpenSettings} showSharedWithMe={!isMobile} />;
}

function SelfHostedUserButton({
  variant,
  onOpenSettings,
}: {
  variant: UserButtonVariant;
  onOpenSettings?: (section: AccountSettingsSection) => void;
}) {
  const isSettings = variant === "settings";
  const isMenubar = variant === "menubar";
  const label = "Self-hosted Matrix OS";
  const button = (
    <button
      type="button"
      aria-label={label}
      onClick={() => onOpenSettings?.("appearance")}
      className={cn(
        "flex items-center justify-center rounded-xl border border-border/60 bg-card text-foreground shadow-sm transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        isMenubar ? "size-7 rounded-full border bg-card shadow-sm" : "size-10",
        isSettings && "min-h-12 w-full justify-start gap-3 rounded-2xl px-2",
      )}
    >
      <span
        className={cn(
          "grid shrink-0 place-items-center rounded-full bg-emerald-600/12 text-emerald-700 dark:text-emerald-300",
          isMenubar ? "size-7" : "size-10",
        )}
      >
        <ServerIcon className={cn("size-5", isMenubar && "size-3")} aria-hidden="true" />
      </span>
      {isSettings ? (
        <span className="min-w-0 truncate text-left text-sm font-semibold">
          Self-hosted
        </span>
      ) : null}
    </button>
  );

  if (isSettings) {
    return button;
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side={isMenubar ? "bottom" : "right"} sideOffset={8}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

function MountedUserButton({
  variant,
  onOpenSettings,
  showSharedWithMe,
}: {
  variant: UserButtonVariant;
  onOpenSettings?: (section: AccountSettingsSection) => void;
  showSharedWithMe: boolean;
}) {
  const { isLoaded, isSignedIn, signOut, getToken } = useAuth();
  const { user } = useUser();
  const clerk = useClerk();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const { status: organizationStatus } = useCollaborationOrganization();
  // Opening the checklist moves focus into it; the closing menu must not pull focus back.
  const keepFocusOnClose = useRef(false);

  if (!isLoaded || !isSignedIn) {
    return <Placeholder variant={variant} />;
  }

  const displayName =
    user?.fullName ??
    user?.username ??
    user?.primaryEmailAddress?.emailAddress ??
    "Account";
  const avatarUrl = user?.imageUrl || null;
  const email = user?.primaryEmailAddress?.emailAddress ?? null;
  const secondary = email && email !== displayName ? email : null;
  const isSettings = variant === "settings";
  const isMenubar = variant === "menubar";
  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutError(null);
    const redirectUrl = getSignInRedirectUrl();
    try {
      await clearMatrixAppSession(getToken);
    } catch (error: unknown) {
      console.warn("[auth] Matrix app session sign-out failed", error instanceof Error ? error.name : typeof error);
      setSigningOut(false);
      setSignOutError("Sign-out is temporarily unavailable. Try again.");
      return;
    }
    try {
      await clerkSignOutWithTimeout(signOut, redirectUrl);
      window.location.replace(redirectUrl);
    } catch (error: unknown) {
      if (isTimeoutError(error)) {
        console.warn("[auth] Clerk sign-out timed out");
      } else {
        console.error("[auth] Clerk sign-out failed", error instanceof Error ? error.name : typeof error);
      }
      window.location.replace(redirectUrl);
    }
  }

  return (
    <DropdownMenuPrimitive.Root>
      <DropdownMenuPrimitive.Trigger asChild>
        <button
          type="button"
          aria-label={`Account menu for ${displayName}`}
          className={cn(
            "flex items-center justify-center rounded-xl border border-border/60 bg-card text-foreground shadow-sm transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            isMenubar ? "size-7 rounded-full border bg-card shadow-sm" : "size-10",
            isSettings && "min-h-12 w-full justify-start gap-3 rounded-2xl px-2",
          )}
        >
          <AccountAvatar
            avatarUrl={avatarUrl}
            displayName={displayName}
            compact={isMenubar}
          />
          {isSettings ? (
            <span className="min-w-0 truncate text-left text-sm font-semibold">
              {displayName}
            </span>
          ) : null}
        </button>
      </DropdownMenuPrimitive.Trigger>
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content
          align={isMenubar ? "end" : "start"}
          side={isMenubar ? "bottom" : "top"}
          sideOffset={10}
          onCloseAutoFocus={(event) => {
            if (!keepFocusOnClose.current) return;
            keepFocusOnClose.current = false;
            event.preventDefault();
          }}
          style={{
            zIndex: SHELL_Z_INDEX.popover,
            ...(isMenubar ? {
              maxHeight: "var(--radix-dropdown-menu-content-available-height)",
              overflowY: "auto" as const,
              overflowX: "hidden" as const,
            } : {}),
          }}
          className={isMenubar ? "w-[224px] rounded-xl border bg-card p-1.5 text-foreground shadow-xl" : "w-[272px] overflow-hidden rounded-[20px] border border-border/60 bg-popover p-2 text-popover-foreground shadow-[0_24px_70px_rgba(50,53,46,0.28)]"}
        >
          {isMenubar ? <TopBarAccountContent
            label={user?.username ? `@${user.username}` : displayName}
            signingOut={signingOut} signOutError={signOutError} onSignOut={handleSignOut} onOpenSettings={onOpenSettings}
            onOpenChecklist={() => { keepFocusOnClose.current = true; }}
          /> : <LegacyAccountContent avatarUrl={avatarUrl} displayName={displayName}
            secondary={secondary} signingOut={signingOut} signOutError={signOutError} onSignOut={handleSignOut}
            onOpenSettings={onOpenSettings} onManageAccount={() => clerk.openUserProfile()}
            showSharedWithMe={showSharedWithMe && organizationStatus !== "none"} />}
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
  );
}

function LegacyAccountContent({ avatarUrl, displayName, secondary, signingOut, signOutError, onSignOut, onOpenSettings, onManageAccount, showSharedWithMe }: {
  avatarUrl: string | null; displayName: string; secondary: string | null; signingOut: boolean; signOutError: string | null;
  onSignOut(): Promise<void>; onManageAccount(): void; onOpenSettings?: (section: AccountSettingsSection) => void;
  showSharedWithMe: boolean;
}) {
  const itemClass =
    "flex cursor-default items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm font-medium text-foreground outline-none transition-colors hover:bg-foreground/[0.06] focus:bg-foreground/[0.06]";
  const dangerItemClass =
    "flex cursor-default items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm font-medium text-foreground outline-none transition-colors hover:bg-destructive/10 hover:text-destructive focus:bg-destructive/10 focus:text-destructive data-[disabled]:opacity-60";

  return <>
          <div className="flex items-center gap-3 rounded-2xl bg-foreground/[0.035] px-3 py-3">
            <span className="shrink-0 rounded-full ring-1 ring-black/[0.06]">
              <AccountAvatar avatarUrl={avatarUrl} displayName={displayName} />
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold leading-tight">{displayName}</p>
              {secondary ? (
                <p className="mt-0.5 truncate text-xs text-muted-foreground">{secondary}</p>
              ) : null}
            </div>
          </div>

          <div className="mt-1.5 flex flex-col gap-0.5">
            {onOpenSettings ? (
              <DropdownMenuPrimitive.Item
                className={itemClass}
                onSelect={() => {
                  onOpenSettings("agents-providers");
                }}
              >
                <SettingsIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                Settings
              </DropdownMenuPrimitive.Item>
            ) : null}
            <DropdownMenuPrimitive.Item
              className={itemClass}
              onSelect={() => {
                onManageAccount();
              }}
            >
              <UserIcon className="size-4 text-muted-foreground" aria-hidden="true" />
              Manage account
            </DropdownMenuPrimitive.Item>
            <DropdownMenuPrimitive.Item asChild>
              <a className={itemClass} href="https://app.matrix-os.com/account/delete" target="_blank" rel="noreferrer">
                <UserIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                Account data and deletion
              </a>
            </DropdownMenuPrimitive.Item>
            <DropdownMenuPrimitive.Item asChild>
              <a className={itemClass} href="https://app.matrix-os.com/auth/device/apps" target="_blank" rel="noreferrer">
                <LinkIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                Connected apps
              </a>
            </DropdownMenuPrimitive.Item>
            {showSharedWithMe ? <DropdownMenuPrimitive.Item asChild>
              <Link className={itemClass} href="/shared">
                <UsersIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                Shared with me
              </Link>
            </DropdownMenuPrimitive.Item> : null}
            <OrganizationMenuItems itemClass={itemClass} />
            <DropdownMenuPrimitive.Item asChild>
              <a
                className={itemClass}
                href="https://matrix-os.com/docs"
                target="_blank"
                rel="noreferrer"
              >
                <CircleHelpIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                Get help
              </a>
            </DropdownMenuPrimitive.Item>
            {onOpenSettings ? (
              <DropdownMenuPrimitive.Item
                className={itemClass}
                onSelect={() => onOpenSettings("billing")}
              >
                <CreditCardIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                View plans
              </DropdownMenuPrimitive.Item>
            ) : null}
            <DropdownMenuPrimitive.Item asChild>
              <Link className={itemClass} href="/runtime">
                <ServerIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                Switch computer
              </Link>
            </DropdownMenuPrimitive.Item>
            <DropdownMenuPrimitive.Item asChild>
              <Link className={itemClass} href={ADD_COMPUTER_ONBOARDING_PATH}>
                <PlusCircleIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                Get another computer
              </Link>
            </DropdownMenuPrimitive.Item>
          </div>

          <div className="mx-1 my-1.5 h-px bg-border/50" />

          <DropdownMenuPrimitive.Item
            className={dangerItemClass}
            aria-busy={signingOut}
            disabled={signingOut}
            onSelect={(event) => {
              event.preventDefault();
              void onSignOut();
            }}
          >
            {signingOut ? (
              <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <LogOutIcon className="size-4" aria-hidden="true" />
            )}
            {signingOut ? "Signing out…" : "Sign out"}
          </DropdownMenuPrimitive.Item>
          {signOutError ? <p role="alert" className="px-2.5 pt-1 text-xs text-destructive">{signOutError}</p> : null}

          <p className="px-2.5 pb-0.5 pt-2 text-center text-[10px] font-medium uppercase tracking-[0.12em] text-muted-foreground/60">
            Secured by Clerk
          </p>
  </>;
}

const DISCORD_INVITE_URL = "https://discord.gg/WHbvTG33w";

function TopBarAccountContent({ label, signingOut, signOutError, onSignOut, onOpenSettings, onOpenChecklist }: {
  label: string; signingOut: boolean; signOutError: string | null; onSignOut(): Promise<void>;
  onOpenSettings?: (section: AccountSettingsSection) => void;
  onOpenChecklist(): void;
}) {
  const row = "flex cursor-default items-center gap-2.5 rounded-md px-2 py-2 text-[13px] outline-none data-[highlighted]:bg-foreground/5";
  const gettingStarted = useGettingStartedProgress();
  const setupIncomplete = gettingStarted !== null && gettingStarted.completed < gettingStarted.total;
  return <>
    <div className="px-2 pb-2 pt-1 text-[11px] text-muted-foreground"><p className="mb-1 tracking-wider">PERSONAL ACCOUNT</p><p className="truncate">{label}</p></div>
    {setupIncomplete ? <>
      <DropdownMenuPrimitive.Item className={`${row} items-start`} onSelect={() => { onOpenChecklist(); gettingStarted.open(); }}>
        <ClipboardCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        <GettingStartedMenuSummary completed={gettingStarted.completed} total={gettingStarted.total} next={gettingStarted.next} />
      </DropdownMenuPrimitive.Item>
      <DropdownMenuPrimitive.Separator className="my-0.5 h-px bg-border" />
    </> : null}
    <OrganizationMenuItems itemClass={row} />
    {onOpenSettings ? <>
      <DropdownMenuPrimitive.Item className={row} onSelect={() => onOpenSettings("agents-providers")}><SettingsIcon className="size-3.5" aria-hidden="true" />Settings</DropdownMenuPrimitive.Item>
      <DropdownMenuPrimitive.Item className={row} onSelect={() => onOpenSettings("billing")}><CreditCardIcon className="size-3.5" aria-hidden="true" />View plans</DropdownMenuPrimitive.Item>
    </> : null}
    <DropdownMenuPrimitive.Item asChild>
      <a className={row} href={DISCORD_INVITE_URL} target="_blank" rel="noopener noreferrer">
        <DiscordIcon size={14} className="shrink-0" />
        <span className="flex-1">Join Discord</span><ExternalLinkIcon className="size-3" aria-hidden="true" />
      </a>
    </DropdownMenuPrimitive.Item>
    <DropdownMenuPrimitive.Separator className="my-0.5 h-px bg-border" />
    <DropdownMenuPrimitive.Item className={`${row} data-[disabled]:opacity-60`} disabled={signingOut} aria-busy={signingOut} onSelect={event => { event.preventDefault(); void onSignOut(); }}>
      {signingOut ? <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" /> : <LogOutIcon className="size-3.5" aria-hidden="true" />}{signingOut ? "Signing out…" : "Log out"}
    </DropdownMenuPrimitive.Item>
    {signOutError ? <p role="alert" className="px-2 py-1 text-xs text-destructive">{signOutError}</p> : null}
  </>;
}

function AccountAvatar({
  avatarUrl,
  displayName,
  compact = false,
}: {
  avatarUrl: string | null;
  displayName: string;
  compact?: boolean;
}) {
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#4b3b86] text-white",
        compact ? "size-7" : "size-10",
      )}
    >
      {avatarUrl ? (
        <Image
          src={avatarUrl}
          alt=""
          width={compact ? 28 : 40}
          height={compact ? 28 : 40}
          className="size-full object-cover"
          referrerPolicy="no-referrer"
          unoptimized
        />
      ) : (
        <UserIcon className={cn("size-5", compact && "size-4")} aria-hidden="true" />
      )}
      <span className="sr-only">{displayName}</span>
    </span>
  );
}
