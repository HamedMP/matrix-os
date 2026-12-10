import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";
import {
  ComputerIdentityListInputSchema, ComputerIdentityListOutputSchema, ComputerIdentityNamedListOutputSchema, ComputerIdentityNamedSetInputSchema,
  ComputerIdentityNamedSetOutputSchema, ComputerIdentitySetInputSchema, ComputerIdentitySetOutputSchema,
  ComputerNameThemeGetInputSchema, ComputerNameThemeSetInputSchema, ComputerNameThemeStateSchema,
} from "#studio/computer-identity";

/**
 * Computer identity (Figma section 89): the signed-in owner's chosen icon or emoji and color per computer, one
 * platform row per owner and computer. The platform derives the owner from the session; no input names one. Only the
 * owner's own Studio hosts use these, so nothing is grantable to apps, views or tokens. `computers.identity.set`
 * returns the committed state, or the `conflict` error for a stale `baseRevision`. `computers.identity.named.*` read
 * and write the same rows with the owner's name for each computer; the unnamed pair keeps its released shapes.
 */
export const SCOPES = {
  "computers.identity.read": { tier: "ordinary", title: "See the icons and colors you gave your computers", warning: "" },
  "computers.identity.write": { tier: "ordinary", title: "Change your computers' icons and colors", warning: "" },
} as const satisfies Record<string, AppOsScopeDefinition>;

export const OPERATIONS = {
  "computers.identity.list": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "computers.identity.read",
    input: ComputerIdentityListInputSchema,
    output: ComputerIdentityListOutputSchema,
  },
  "computers.identity.set": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "computers.identity.write",
    input: ComputerIdentitySetInputSchema,
    output: ComputerIdentitySetOutputSchema,
  },
  "computers.identity.named.list": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "computers.identity.read",
    input: ComputerIdentityListInputSchema,
    output: ComputerIdentityNamedListOutputSchema,
  },
  "computers.identity.named.set": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "computers.identity.write",
    input: ComputerIdentityNamedSetInputSchema,
    output: ComputerIdentityNamedSetOutputSchema,
  },
  "computers.identity.theme.get": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "computers.identity.read",
    input: ComputerNameThemeGetInputSchema,
    output: ComputerNameThemeStateSchema,
  },
  "computers.identity.theme.set": {
    since: 1, kind: "call", target: "platform", surfaces: "all", scope: "computers.identity.write",
    input: ComputerNameThemeSetInputSchema,
    output: ComputerNameThemeStateSchema,
  },
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

export const BINDINGS = {
  "computers.identity.list": { title: "Read your computers' icons and colors", stability: "beta", grantableTo: [], http: true },
  "computers.identity.set": { title: "Change a computer's icon and color", stability: "beta", grantableTo: [], http: true },
  "computers.identity.named.list": { title: "Read your computers' icons, colors and names", stability: "beta", grantableTo: [], http: true },
  "computers.identity.named.set": { title: "Change a computer's icon, color or name", stability: "beta", grantableTo: [], http: true },
  "computers.identity.theme.get": { title: "Read the theme for your computers' default names", stability: "beta", grantableTo: [], http: true },
  "computers.identity.theme.set": { title: "Change the theme for your computers' default names", stability: "beta", grantableTo: [], http: true },
} as const satisfies Record<string, PublicApiBinding>;
