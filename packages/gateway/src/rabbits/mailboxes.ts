import { sql, type Kysely } from "kysely";
import { MailboxSelection, type EmployeeMailboxState } from "@matrix-os/contracts/rabbits";
import { BotBrokerActionError } from "../bots/broker-actions.js";
import { employeeMessage } from "../integrations/employee-mail.js";
import { RabbitError } from "./errors.js";
import { mailAccounts, mailIdentities, readEmployeeInbox, type MailClient } from "./mailbox-provider.js";

type StateRow = { mailbox_revision: number; mailbox: unknown };
function state(row: StateRow): EmployeeMailboxState {
  return { revision: row.mailbox_revision, binding: MailboxSelection.nullable().parse(row.mailbox) };
}
const employee = sql`archived_at IS NULL AND NOT is_matrix_rabbit AND role IS NOT NULL AND
  (NULLIF(work_identity->>'email','') IS NOT NULL OR NULLIF(work_identity->>'slack','') IS NOT NULL)`;

export class EmployeeMailboxes {
  constructor(private readonly db: Kysely<unknown>, private readonly client: MailClient,
    private readonly enabled: () => Promise<boolean>) {}

  async current(owner: string, id: string) {
    if (!await this.enabled()) return null;
    const r = await sql<StateRow>`SELECT mailbox_revision, mailbox FROM rabbit_profiles
      WHERE owner_id = ${owner} AND rabbit_id = ${id} AND ${employee}`.execute(this.db);
    return r.rows[0] ? state(r.rows[0]) : null;
  }

  async list(owner: string) {
    if (!await this.enabled()) return [];
    const r = await sql<StateRow & { rabbit_id: string; handle: string }>`SELECT mailbox_revision, mailbox, rabbit_id, handle FROM rabbit_profiles
      WHERE owner_id = ${owner} AND ${employee} AND mailbox IS NOT NULL ORDER BY rabbit_id LIMIT 100`.execute(this.db);
    return r.rows.map(row => ({ id: row.rabbit_id, name: row.handle, ...state(row) }));
  }

  async accounts(owner: string, signal?: AbortSignal) {
    return (await mailAccounts(this.client, owner, signal)).map(({ key, service, label }) => ({ key, service, label }));
  }

  private async account(owner: string, key: string, signal?: AbortSignal) {
    const a = (await mailAccounts(this.client, owner, signal)).find(row => row.key === key);
    if (!a) throw new RabbitError("forbidden");
    return a;
  }

  async identities(owner: string, key: string, signal?: AbortSignal) {
    return mailIdentities(this.client, owner, await this.account(owner, key, signal), signal);
  }

  async update(owner: string, id: string, base: number, selection: MailboxSelection | null, signal?: AbortSignal) {
    if (selection) {
      const account = await this.account(owner, selection.key, signal);
      if (account.service !== selection.service || !(await mailIdentities(this.client, owner, account, signal)).includes(selection.address)) {
        throw new RabbitError("forbidden");
      }
    }
    const r = await sql<StateRow>`UPDATE rabbit_profiles SET mailbox = ${selection ? JSON.stringify(selection) : null}::jsonb,
      mailbox_revision = mailbox_revision + 1 WHERE owner_id = ${owner} AND rabbit_id = ${id} AND ${employee}
      AND mailbox_revision = ${base} RETURNING mailbox_revision, mailbox`.execute(this.db);
    if (!r.rows[0]) throw new RabbitError("conflict");
    return state(r.rows[0]);
  }

  async execute(owner: string, id: string, revision: number, send: unknown | null, signal?: AbortSignal, guard?: (s: AbortSignal) => Promise<void>) {
    const check = async () => {
      const s = await this.current(owner, id);
      if (!s?.binding || s.revision !== revision || (send !== null && !s.binding.send)) throw new BotBrokerActionError("not_granted");
      return s.binding;
    };
    const binding = await check();
    const a = await this.account(owner, binding.key, signal);
    if (!(await mailIdentities(this.client, owner, a, signal)).includes(binding.address)) throw new BotBrokerActionError("not_granted");
    if (send === null) {
      const messages = await readEmployeeInbox(this.client, owner, a, binding.address, signal);
      await check();
      if (guard) await guard(signal ?? AbortSignal.timeout(10_000));
      return { messages };
    }
    const params = { ...employeeMessage.parse(send), from: binding.address };
    await this.client.call(owner, { ...a, action: "send_employee_mail", read: false, params,
      beforeSend: async s => { await check(); await guard?.(s); } }, signal);
    return { accepted: true };
  }
}
