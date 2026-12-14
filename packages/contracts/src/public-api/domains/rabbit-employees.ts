import { WorkComputerAllocationSchema, WorkComputerQuoteSchema } from "@matrix-os/contracts/work-computers";
import { OsViewDesktopIconSchema, OsViewWindowGeometrySchema, OsViewAppStateSchema } from "#os-view";
import { RabbitComputerIdSchema } from "#rabbits/ids";
import { z } from "zod/v4";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import { CollaborationOrganizationIdSchema } from "#collaboration-identity";
import type { PublicApiBinding } from "#public-api/bindings";
import { RabbitIdSchema } from "#rabbits/ids";
import { RabbitProfileResponseSchema } from "#rabbits/patch";
import { RABBIT_LIST_DEFAULT, RABBIT_LIST_MAX, RabbitCursorSchema, RabbitListResponseSchema } from "#rabbits/profile";

/** D62 reads the selected organization through the signed-in Team session. */
export const SCOPES = {
  "rabbits.employees_manage": { tier: "risky", title: "Manage employee computers and assignments", warning: "This can share an employee profile, allocate compute or pause employee work.", humanOnly: true },
  "rabbits.employees_read": { tier: "ordinary", title: "Read employees of your current organization", warning: "", humanOnly: true },
} as const satisfies Record<string, AppOsScopeDefinition>;

const employeeRead = { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "rabbits.employees_read" } as const;
const subject = { organizationId: CollaborationOrganizationIdSchema, rabbitId: RabbitIdSchema };
const destination = { ...subject, computerId: RabbitComputerIdSchema };
const snapshot = z.strictObject({
  computerId: RabbitComputerIdSchema, machineId: z.uuid().optional(), name: z.string().min(1).max(80).optional(), revision: z.number().int().positive(),
  icons: z.array(OsViewDesktopIconSchema).max(512), windows: z.array(OsViewWindowGeometrySchema).max(512),
  apps: z.array(OsViewAppStateSchema).max(512), canControl: z.boolean(),
});
const call = <I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => ({ ...employeeRead, input, output });
const manage = <I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => ({ ...call(input, output), scope: "rabbits.employees_manage" as const });
export const OPERATIONS = {
  "rabbits.employees.assign": manage(z.strictObject({ ...subject, baseRevision: z.number().int().positive(), confirmed: z.literal(true) }), z.strictObject({ assigned: z.literal(true) })),
  "rabbits.employees.computer.resolve": call(z.strictObject(subject), z.strictObject({ computerId: RabbitComputerIdSchema.nullable(),
    size: z.string().max(40).nullable(), region: z.string().max(40).nullable(), ownerId: z.string().min(1).max(256), machineId: z.uuid().nullable(), canTakeControl: z.boolean(), slot: z.string().max(32).nullable(), development: z.boolean(), canFund: z.boolean(), status: z.enum(["running", "provisioning", "unavailable"]).nullable() })),
  "rabbits.employees.desktop.read": call(z.strictObject({ ...destination, ownerId: z.string().min(1).max(256), machineId: z.uuid().optional() }), snapshot),
  "rabbits.employees.computer.quote": manage(z.strictObject({ ...subject, payer: z.enum(["owner", "organization"]) }), WorkComputerQuoteSchema),
  "rabbits.employees.computer.approve": manage(z.strictObject({ ...subject, quoteId: z.uuid(), approved: z.literal(true) }), WorkComputerAllocationSchema),
  "rabbits.employees.desktop.watch": call(z.strictObject(destination), snapshot),
  "rabbits.employees.desktop.takeControl": manage(z.strictObject({ ...destination, machineId: z.uuid().optional() }), z.strictObject({ leaseId: z.uuid(), expiresAt: z.iso.datetime() })),
  "rabbits.employees.desktop.leave": manage(z.strictObject({ ...destination, leaseId: z.uuid() }), z.strictObject({ released: z.literal(true) })),
  "rabbits.employees.desktop.move": manage(z.strictObject({ ...destination, leaseId: z.uuid(), icon: z.string().min(1).max(2048),
    revision: z.number().int().positive(), x: z.number().int().min(0).max(16384), y: z.number().int().min(0).max(16384) }), z.strictObject({ moved: z.literal(true) })),
  "rabbits.employees.list": {
    ...employeeRead,
    input: z.strictObject({
      organizationId: CollaborationOrganizationIdSchema, cursor: RabbitCursorSchema.optional(),
      limit: z.number().int().min(1).max(RABBIT_LIST_MAX).default(RABBIT_LIST_DEFAULT),
    }),
    output: RabbitListResponseSchema,
  },
  "rabbits.employees.profile": {
    ...employeeRead, input: z.strictObject({ organizationId: CollaborationOrganizationIdSchema, rabbitId: RabbitIdSchema }),
    output: RabbitProfileResponseSchema,
  },
} as const;

const human = (title: string) => ({ title, stability: "beta", grantableTo: [], http: true } as const);
export const BINDINGS = {
  "rabbits.employees.assign": human("Assign your employee to the current organization"),
  "rabbits.employees.computer.resolve": human("Resolve an employee's work computer"),
  "rabbits.employees.desktop.read": human("Read this computer's desktop layout"),
  "rabbits.employees.computer.quote": human("Review employee computer costs"),
  "rabbits.employees.computer.approve": human("Approve an employee computer"),
  "rabbits.employees.desktop.watch": human("Watch an assigned employee desktop"),
  "rabbits.employees.desktop.takeControl": human("Take control of an employee desktop"),
  "rabbits.employees.desktop.leave": human("Release an employee desktop"),
  "rabbits.employees.desktop.move": human("Move an icon on a controlled desktop"),
  "rabbits.employees.list": { title: "List your organization's employees", stability: "beta", grantableTo: [], http: true },
  "rabbits.employees.profile": { title: "Read an employee rabbit profile", stability: "beta", grantableTo: [], http: true },
} as const satisfies Record<keyof typeof OPERATIONS, PublicApiBinding>;
