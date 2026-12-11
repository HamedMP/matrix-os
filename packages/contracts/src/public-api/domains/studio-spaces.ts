import { z } from "zod/v4";
import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";
import {
  MAX_STUDIO_SPACES, StudioSpaceCreateInputSchema, StudioSpaceDeleteInputSchema, StudioSpaceImportLegacyInputSchema,
  StudioSpaceMapHerdrInputSchema, StudioSpaceMembershipSchema, StudioSpaceMembersInputSchema, StudioSpaceSchema,
  StudioSpaceSetMembershipInputSchema, StudioSpaceUpdateInputSchema,
} from "#studio/spaces";

export const SCOPES = {
  "studio.spaces.read": { tier: "ordinary", title: "Read your Studio spaces", warning: "" },
  "studio.spaces.write": { tier: "ordinary", title: "Change your Studio spaces", warning: "" },
} as const satisfies Record<string, AppOsScopeDefinition>;

const operation = { since: 1, kind: "call", target: "platform", surfaces: "all" } as const;
const read = { ...operation, scope: "studio.spaces.read" } as const;
const write = { ...operation, scope: "studio.spaces.write", output: StudioSpaceSchema } as const;
export const OPERATIONS = {
  "studio.spaces.list": { ...read, input: z.strictObject({}), output: z.strictObject({ spaces: z.array(StudioSpaceSchema).max(MAX_STUDIO_SPACES) }) },
  "studio.spaces.members": { ...read, input: StudioSpaceMembersInputSchema, output: z.strictObject({ memberships: z.array(StudioSpaceMembershipSchema).max(30 * MAX_STUDIO_SPACES) }) },
  "studio.spaces.create": { ...write, input: StudioSpaceCreateInputSchema },
  "studio.spaces.update": { ...write, input: StudioSpaceUpdateInputSchema },
  "studio.spaces.delete": { ...write, input: StudioSpaceDeleteInputSchema, output: z.strictObject({ id: z.uuid() }) },
  "studio.spaces.setMembership": { ...write, input: StudioSpaceSetMembershipInputSchema },
  "studio.spaces.mapHerdr": { ...write, input: StudioSpaceMapHerdrInputSchema },
  "studio.spaces.importLegacy": { ...write, input: StudioSpaceImportLegacyInputSchema },
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

const ownerOnly = { stability: "beta", grantableTo: [], http: true } as const;
export const BINDINGS = {
  "studio.spaces.list": { ...ownerOnly, title: "List your Studio spaces" },
  "studio.spaces.members": { ...ownerOnly, title: "Read your Studio item memberships" },
  "studio.spaces.create": { ...ownerOnly, title: "Create a Studio space" },
  "studio.spaces.update": { ...ownerOnly, title: "Change a Studio space" },
  "studio.spaces.delete": { ...ownerOnly, title: "Delete a Studio space" },
  "studio.spaces.setMembership": { ...ownerOnly, title: "Move an item in or out of a Studio space" },
  "studio.spaces.mapHerdr": { ...ownerOnly, title: "Map an adopted Herdr space" },
  "studio.spaces.importLegacy": { ...ownerOnly, title: "Import a previous Studio space" },
} as const satisfies Record<string, PublicApiBinding>;
