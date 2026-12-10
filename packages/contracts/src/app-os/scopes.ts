import { z } from "zod/v4";
import { DOMAIN_SCOPES } from "#public-api/domains/index";

/**
 * Powers an app can list in `permissions` in its matrix.json. A scope is risky
 * when it can run code, reveal secrets, approve on the owner's behalf or
 * destroy data. A risky scope also needs one owner approval per app.
 */
const CORE_APP_OS_SCOPE_NAMES = [
  "terminal.list", "terminal.observe", "terminal.control",
  "agents.run", "apps.write",
  "chats.read", "chats.organize", "chats.send", "chats.approve", "chats.delete",
  "desktop.windows", "desktop.replace",
  "settings.write",
  "system.read",
  "computers.read", "computers.manage",
  "views.state", "views.state.write", "views.install", "themes.write",
  "agents.read", "apps.read", "usage.read", "tokens.manage",
] as const;
type DomainScope = keyof typeof DOMAIN_SCOPES;
/** Core scopes, then the scopes domains add in `public-api/domains` (spec 2773 S7). */
export const APP_OS_SCOPE_NAMES = [...CORE_APP_OS_SCOPE_NAMES, ...Object.keys(DOMAIN_SCOPES) as DomainScope[]] as
  readonly [(typeof CORE_APP_OS_SCOPE_NAMES)[number], ...((typeof CORE_APP_OS_SCOPE_NAMES)[number] | DomainScope)[]];
export const AppOsScopeSchema = z.enum(APP_OS_SCOPE_NAMES);
export type AppOsScope = (typeof CORE_APP_OS_SCOPE_NAMES)[number] | DomainScope;

export interface AppOsScopeDefinition {
  tier: "ordinary" | "risky";
  title: string;
  /** Shown in the approval prompt. Empty for an ordinary scope, which has no prompt. */
  warning: string;
  includes?: AppOsScope[];
  /** Never grantable to apps, views or tokens: only a person in Matrix can use it (spec 2773 A5). */
  humanOnly?: boolean;
}

const CORE_APP_OS_SCOPES: Record<(typeof CORE_APP_OS_SCOPE_NAMES)[number], AppOsScopeDefinition> = {
  "terminal.list": { tier: "ordinary", title: "See terminal names and status", warning: "" },
  "terminal.observe": {
    tier: "risky",
    title: "Read terminal output",
    warning: "This app will be able to read everything shown in your terminals, which can include passwords and keys.",
  },
  "terminal.control": {
    tier: "risky",
    title: "Control your terminals",
    warning: "This app will be able to run any command on your Matrix computer, with your full access.",
    includes: ["terminal.observe"],
  },
  "agents.run": {
    tier: "risky",
    title: "Start agent tasks",
    warning: "This app will be able to start agent tasks that can act on your Matrix computer and use your AI credit.",
  },
  "apps.write": {
    tier: "risky",
    title: "Change your apps",
    warning: "This app will be able to change the code of any app on your Matrix computer, including apps you gave other permissions.",
  },
  "chats.read": { tier: "ordinary", title: "Read your Chats", warning: "" },
  "chats.organize": { tier: "ordinary", title: "Pin, rename and move Chats", warning: "" },
  "chats.send": {
    tier: "risky",
    title: "Send Chat messages",
    warning: "This app will be able to send messages as you. In a Chat with full access, a message can run commands on your Matrix computer.",
  },
  "chats.approve": {
    tier: "risky",
    title: "Answer agent approval requests",
    warning: "This app will be able to approve what agents ask to do, without asking you.",
  },
  "chats.delete": {
    tier: "risky",
    title: "Delete Chats",
    warning: "This app will be able to delete your Chats.",
  },
  "desktop.windows": { tier: "ordinary", title: "Open and arrange windows", warning: "" },
  "desktop.replace": {
    tier: "risky",
    title: "Replace your desktop",
    warning: "This app will be able to fill the whole screen in place of your Matrix desktop.",
  },
  "settings.write": {
    tier: "risky",
    title: "Change your settings",
    warning: "This app will be able to change your Matrix settings.",
  },
  "system.read": { tier: "ordinary", title: "See the Matrix version and enabled features", warning: "" },
  "computers.read": { tier: "ordinary", title: "See your computers and their status", warning: "" },
  "computers.manage": { tier: "risky", humanOnly: true, title: "Manage your connected computers",
    warning: "Removing a computer revokes its connection to Matrix." },
  "views.state": { tier: "ordinary", title: "See your views and their settings", warning: "" },
  /** Codex P0: writing view settings is its own scope, so Read-only tokens can't change them. */
  "views.state.write": { tier: "ordinary", title: "Change view settings", warning: "" },
  "themes.write": { tier: "ordinary", title: "Change your theme, mode and accent", warning: "" },
  "agents.read": { tier: "ordinary", title: "See agents on all computers", warning: "" },
  "apps.read": { tier: "ordinary", title: "See your installed apps", warning: "" },
  "usage.read": { tier: "ordinary", title: "See your AI usage", warning: "" },
  "tokens.manage": {
    tier: "risky", humanOnly: true,
    title: "List and revoke access tokens",
    warning: "This will be able to see your access tokens and revoke them. It can never create one.",
  },
  "views.install": {
    tier: "risky", humanOnly: true,
    title: "Install, enable and remove views",
    warning: "This will be able to change which views can run on your Matrix computer.",
  },
};

export const APP_OS_SCOPES: Record<AppOsScope, AppOsScopeDefinition> = { ...CORE_APP_OS_SCOPES, ...DOMAIN_SCOPES };

type DomainRiskyScope = { [K in DomainScope]: (typeof DOMAIN_SCOPES)[K] extends { tier: "risky" } ? K : never }[DomainScope];
const domainRiskyScopes = (Object.keys(DOMAIN_SCOPES) as DomainScope[])
  .filter((scope) => (DOMAIN_SCOPES as Record<string, AppOsScopeDefinition>)[scope]!.tier === "risky") as DomainRiskyScope[];

/** The scopes an owner is asked about, named so types can tell them apart. A test keeps the list equal to the tiers. */
const CORE_APP_OS_RISKY_SCOPE_NAMES = [
  "terminal.observe", "terminal.control", "agents.run", "apps.write", "computers.manage",
  "chats.send", "chats.approve", "chats.delete", "desktop.replace", "settings.write", "views.install", "tokens.manage",
] as const satisfies readonly AppOsScope[];
export type AppOsRiskyScope = (typeof CORE_APP_OS_RISKY_SCOPE_NAMES)[number] | DomainRiskyScope;
export const APP_OS_RISKY_SCOPE_NAMES = [...CORE_APP_OS_RISKY_SCOPE_NAMES, ...domainRiskyScopes] as
  readonly [(typeof CORE_APP_OS_RISKY_SCOPE_NAMES)[number], ...AppOsRiskyScope[]];
export function isAppOsRiskyScope(scope: AppOsScope): scope is AppOsRiskyScope {
  return (APP_OS_RISKY_SCOPE_NAMES as readonly AppOsScope[]).includes(scope);
}

/** True when one of the held scopes is `required` or includes it. */
export function appOsScopeSatisfied(held: readonly AppOsScope[], required: AppOsScope): boolean {
  // A scope this build does not know (a newer platform's) grants nothing here, never a crash.
  return held.some((scope) => scope === required || (APP_OS_SCOPES[scope]?.includes?.includes(required) ?? false));
}
