import { MatrixClientError } from "@matrix-os/client";
import { useEffect, useState } from "react";
import type { EmployeeMailboxState, MailboxChoice, MailboxMessage, MailboxSelection } from "@matrix-os/contracts/rabbits";
import { Button } from "../Button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { studioHost } from "../studio/registry/studio-host.js";
import type { RabbitsClient } from "./rabbits-client.js";

type MailClient = NonNullable<RabbitsClient["mailbox"]>;
const limits = { timeoutMs: 30_000 };

function AddressPicker({ api, rabbitId, organizationId, account, onSave }: {
  api: MailClient; rabbitId: string; organizationId?: string; account: MailboxChoice; onSave: (selection: MailboxSelection) => Promise<void>;
}) {
  const [addresses, setAddresses] = useState<string[]>([]);
  const [address, setAddress] = useState("");
  const [send, setSend] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void api.identities({ rabbitId, organizationId, key: account.key }, { ...limits, signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) { setAddresses(result.addresses); setAddress(result.addresses[0] ?? ""); }
    }, () => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [api, rabbitId, organizationId, account.key]);
  return <>
    <Select value={address} onValueChange={setAddress} disabled={!addresses.length}>
      <SelectTrigger tone="studio" aria-label="Sending address"><SelectValue placeholder="Choose an address" /></SelectTrigger>
      <SelectContent>{addresses.map(a => <SelectItem key={a} value={a}>{a}</SelectItem>)}</SelectContent>
    </Select>
    {error ? <p role="alert">Couldn’t verify this account’s addresses. Check its connection in Settings.</p> : null}
    <label><input type="checkbox" checked={send} onChange={e => setSend(e.target.checked)} /> Allow sending with my approval</label>
    {send && account.service === "microsoft_outlook" ? <p>For an alias, your Microsoft 365 admin must enable sending from aliases.</p> : null}
    <Button size="sm" tone="studio" disabled={!address} onClick={() => void onSave({ key: account.key, service: account.service, address, send })}>Delegate inbox access</Button>
  </>;
}

export function EmployeeMailbox({ api, rabbitId, organizationId }: { api: MailClient; rabbitId: string; organizationId?: string }) {
  const [state, setState] = useState<EmployeeMailboxState>();
  const [accounts, setAccounts] = useState<MailboxChoice[]>([]);
  const [key, setKey] = useState("");
  const [attempt, retry] = useState(0);
  const [messages, setMessages] = useState<MailboxMessage[]>();
  const [error, setError] = useState("");
  const [privateMailbox, setPrivateMailbox] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const options = { ...limits, signal: controller.signal };
    setError(""); setMessages(undefined); setAccounts([]); setKey(""); setState(undefined);
    void (async () => {
      const current = await api.state({ rabbitId, organizationId }, options);
      if (controller.signal.aborted) return;
      setState(current);
      if (current.binding) {
        const inbox = await api.inbox({ rabbitId, organizationId }, options);
        if (!controller.signal.aborted) setMessages(inbox.messages);
      } else {
        const available = await api.accounts({ rabbitId, organizationId }, options);
        if (!controller.signal.aborted) setAccounts(available.accounts);
      }
    })().catch((cause: unknown) => {
      if (controller.signal.aborted) return;
      if (organizationId && cause instanceof MatrixClientError && ["not_found", "denied"].includes(cause.code)) setPrivateMailbox(true);
      else setError("Couldn’t load the mailbox. Check its connection and try again.");
    });
    return () => controller.abort();
  }, [api, rabbitId, organizationId, attempt]);
  async function save(selection: MailboxSelection | null) {
    if (!state || saving) return;
    setSaving(true); setError("");
    try {
      await api.update({ rabbitId, organizationId, baseRevision: state.revision, selection }, limits);
      retry(n => n + 1);
    } catch (cause: unknown) {
      setError(cause instanceof MatrixClientError && cause.code === "conflict" ? "Mailbox access changed. Refresh to see the current settings." : "Couldn’t save mailbox access. Refresh and try again.");
    }
    finally { setSaving(false); }
  }
  const account = accounts.find(a => a.key === key);
  if (privateMailbox) return null;
  return <section className="matrix-rabbit-section" aria-label="Employee mailbox">
    <h2>Employee mailbox</h2>
    {!state && !error ? <p role="status">Loading mailbox…</p> : null}
    {state?.binding ? <>
      <strong>{state.binding.address}</strong>
      <p>{state.binding.send ? "Can read and request approval to send" : "Read-only access"}</p>
      <Button tone="studio" size="sm" variant="secondary" disabled={saving} onClick={() => void save(null)}>Revoke access</Button>
      {messages?.length ? <ul>{messages.map(m => <li key={m.id}><details><summary>{m.subject || "(No subject)"}</summary><p>{m.from}</p><p>{m.text}</p></details></li>)}</ul> : messages ? <p>No recent mail for this address.</p> : null}
    </> : state ? <fieldset disabled={saving}>
      <Button tone="studio" size="sm" variant="secondary" onClick={() => studioHost.host.openSettings("integrations")}>Connect a mail account</Button>
      {accounts.length ? <Select value={key} onValueChange={setKey}>
        <SelectTrigger tone="studio" aria-label="Connected account"><SelectValue placeholder="Choose a connected account" /></SelectTrigger>
        <SelectContent>{accounts.map(a => <SelectItem key={a.key} value={a.key}>{a.label} · {a.service === "gmail" ? "Google Workspace" : "Microsoft 365"}</SelectItem>)}</SelectContent>
      </Select> : <p>Connect Google Workspace or Microsoft 365 in Settings, then refresh.</p>}
      {account ? <AddressPicker key={key} api={api} rabbitId={rabbitId} organizationId={organizationId} account={account} onSave={save} /> : null}
    </fieldset> : null}
    {error ? <p role="alert">{error}</p> : null}
    <Button size="sm" tone="studio" variant="secondary" disabled={saving} onClick={() => retry(n => n + 1)}>Refresh mailbox</Button>
  </section>;
}
