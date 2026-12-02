/** AI Employees and their role pins (spec 2730 "Employees"). */
import type { Selectable } from "kysely";
import type { AccessSource, EmployeeStatus } from "@matrix-os/contracts/factory";
import { isUniqueViolation, storeError } from "./base.js";
import { FactoryFilesStore } from "./files-store.js";
import type { FactoryDatabase } from "./schema.js";

export type EmployeeRow = Selectable<FactoryDatabase["factory_employees"]>;
export type EmployeeRoleRow = Selectable<FactoryDatabase["factory_employee_roles"]>;

export interface CreateEmployeeInput {
  id: string;
  name: string;
  runtimeSlot: string;
  local: boolean;
  accessSource: AccessSource;
  status: EmployeeStatus;
  roles: ReadonlyArray<{ roleId: string; roleVersion: number }>;
}

export interface EmployeeStatusPatch {
  status?: EmployeeStatus;
  statusDetail?: string | null;
  lastSeenAt?: Date;
}

export class FactoryEmployeesStore extends FactoryFilesStore {
  /** Create an employee and its pins together; a second employee on a live slot fails `employee_busy`. */
  async createEmployee(input: CreateEmployeeInput): Promise<EmployeeRow> {
    return this.tx(async (trx) => {
      let row: EmployeeRow;
      try {
        row = await trx.insertInto("factory_employees").values({
          id: input.id, name: input.name, runtime_slot: input.runtimeSlot, local: input.local, access_source: input.accessSource,
          status: input.status, status_detail: null, last_seen_at: null, created_at: this.now(), retired_at: null,
        }).returningAll().executeTakeFirstOrThrow();
      } catch (error) {
        if (isUniqueViolation(error)) throw storeError("employee_busy");
        throw error;
      }
      if (input.roles.length > 0) {
        await trx.insertInto("factory_employee_roles")
          .values(input.roles.map((role) => ({ employee_id: input.id, role_id: role.roleId, role_version: role.roleVersion }))).execute();
      }
      return row;
    });
  }

  async getEmployee(id: string): Promise<EmployeeRow | undefined> {
    return this.db.selectFrom("factory_employees").selectAll().where("id", "=", id).executeTakeFirst();
  }

  async findEmployeeBySlot(runtimeSlot: string): Promise<EmployeeRow | undefined> {
    return this.db.selectFrom("factory_employees").selectAll()
      .where("runtime_slot", "=", runtimeSlot).where("retired_at", "is", null).executeTakeFirst();
  }

  async listEmployees(options: { includeRetired?: boolean } = {}): Promise<EmployeeRow[]> {
    let query = this.db.selectFrom("factory_employees").selectAll().orderBy("created_at").orderBy("id").limit(200);
    if (!options.includeRetired) query = query.where("retired_at", "is", null);
    return query.execute();
  }

  /** One keyset page (by id) of remote employees still provisioning; the status filter runs before the limit. */
  async listProvisioningEmployees(afterId = "", limit = 200): Promise<EmployeeRow[]> {
    return this.db.selectFrom("factory_employees").selectAll().where("status", "=", "provisioning").where("local", "=", false)
      .where("retired_at", "is", null).where("id", ">", afterId).orderBy("id").limit(limit).execute();
  }

  async listEmployeeRoles(employeeIds: readonly string[]): Promise<EmployeeRoleRow[]> {
    if (employeeIds.length === 0) return [];
    return this.db.selectFrom("factory_employee_roles").selectAll()
      .where("employee_id", "in", employeeIds).orderBy("employee_id").orderBy("role_id").execute();
  }

  /** Non-retired employees holding a role, least recently busy first (by last finished stage). */
  async employeesWithRole(roleId: string): Promise<Array<EmployeeRow & { role_version: number }>> {
    return this.db.selectFrom("factory_employees as e")
      .innerJoin("factory_employee_roles as r", "r.employee_id", "e.id")
      .selectAll("e").select("r.role_version")
      .select((eb) => eb.selectFrom("factory_stage_runs as s").whereRef("s.employee_id", "=", "e.id")
        .select((inner) => inner.fn.max("s.finished_at").as("last")).as("last_busy_at"))
      .where("r.role_id", "=", roleId).where("e.retired_at", "is", null)
      .orderBy("last_busy_at", (ob) => ob.asc().nullsFirst()).orderBy("e.created_at").limit(200)
      .execute() as Promise<Array<EmployeeRow & { role_version: number }>>;
  }

  /** Heartbeat and status changes from runners: no base revision, still bumps it for clients. */
  async setEmployeeStatus(id: string, patch: EmployeeStatusPatch): Promise<EmployeeRow | undefined> {
    return this.db.updateTable("factory_employees")
      .set((eb) => ({
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.statusDetail !== undefined ? { status_detail: patch.statusDetail?.slice(0, 300) ?? null } : {}),
        ...(patch.lastSeenAt ? { last_seen_at: patch.lastSeenAt } : {}),
        revision: eb("revision", "+", 1),
      }))
      .where("id", "=", id).where("retired_at", "is", null)
      .returningAll().executeTakeFirst();
  }

  /** Move a pin (owner action), guarded by the employee's revision. */
  async pinEmployeeRole(id: string, baseRevision: number, roleId: string, roleVersion: number): Promise<EmployeeRow> {
    return this.tx(async (trx) => {
      const row = await trx.updateTable("factory_employees").set((eb) => ({ revision: eb("revision", "+", 1) }))
        .where("id", "=", id).where("revision", "=", baseRevision).where("retired_at", "is", null)
        .returningAll().executeTakeFirst();
      if (!row) {
        const exists = await trx.selectFrom("factory_employees").select("id").where("id", "=", id).where("retired_at", "is", null).executeTakeFirst();
        throw storeError(exists ? "revision_conflict" : "not_found", exists ? 409 : 404);
      }
      await trx.insertInto("factory_employee_roles").values({ employee_id: id, role_id: roleId, role_version: roleVersion })
        .onConflict((conflict) => conflict.columns(["employee_id", "role_id"]).doUpdateSet({ role_version: roleVersion })).execute();
      return row;
    });
  }

  /** Retire (owner action); refused while the employee holds an active stage. */
  async retireEmployee(id: string, baseRevision: number): Promise<EmployeeRow> {
    return this.tx(async (trx) => {
      // Same row lock stage assignment takes, so no stage is given to an employee mid-retirement.
      await trx.selectFrom("factory_employees").select("id").where("id", "=", id).forUpdate().executeTakeFirst();
      const active = await trx.selectFrom("factory_stage_runs").select("id").where("employee_id", "=", id)
        .where("status", "in", ["dispatched", "accepted", "running", "waiting_human"]).executeTakeFirst();
      if (active) throw storeError("employee_busy");
      const at = this.now();
      const row = await trx.updateTable("factory_employees")
        .set((eb) => ({ status: "retired", retired_at: at, revision: eb("revision", "+", 1) }))
        .where("id", "=", id).where("revision", "=", baseRevision).where("retired_at", "is", null)
        .returningAll().executeTakeFirst();
      if (!row) {
        const exists = await trx.selectFrom("factory_employees").select("id").where("id", "=", id).executeTakeFirst();
        throw storeError(exists ? "revision_conflict" : "not_found", exists ? 409 : 404);
      }
      return row;
    });
  }
}
