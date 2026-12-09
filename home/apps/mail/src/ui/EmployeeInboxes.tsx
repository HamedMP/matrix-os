import { useEffect, useState, type ReactNode } from "react";
import type { MatrixOSBridge } from "../../../_shared/matrix-os";
import { AppFrame, EmptyState, Spinner } from "../../../_shared/office-ui";
import { Mail } from "lucide-react";

type Box = Awaited<ReturnType<NonNullable<MatrixOSBridge["employeeMailboxes"]>>>[number];
type Messages = Awaited<ReturnType<NonNullable<MatrixOSBridge["employeeInbox"]>>>;

function transientFailure(error: unknown) {
  const status = error instanceof Error && "status" in error ? error.status : undefined;
  return status === undefined || status === 429 || (typeof status === "number" && status >= 500);
}

export function EmployeeInboxes({ bridge, children }: { bridge?: Pick<MatrixOSBridge, "employeeMailboxes" | "employeeInbox">; children: ReactNode }) {
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [selected, select] = useState("");
  const [attempt, retry] = useState(0);
  const [messages, setMessages] = useState<{ key: string; data: Messages | null; stale?: boolean }>();
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState(false);
  useEffect(() => {
    let live = true;
    if (!bridge?.employeeMailboxes) return;
    void bridge.employeeMailboxes().then(rows => {
      if (live) { setBoxes(rows); setListError(false); }
    }, (error: unknown) => {
      if (!live) return;
      setListError(true);
      if (!transientFailure(error)) { setBoxes([]); setMessages(undefined); }
    });
    const refresh = () => retry(n => n + 1);
    window.addEventListener("focus", refresh);
    return () => { live = false; window.removeEventListener("focus", refresh); };
  }, [bridge, attempt]);
  const box = boxes.find(row => row.rabbitId === selected);
  const key = box ? [box.rabbitId, box.revision].join("/") : "";
  useEffect(() => {
    let live = true;
    if (!box || !bridge?.employeeInbox) return;
    setLoading(true);
    void bridge.employeeInbox(box.rabbitId, box.revision).then(data => {
      if (live) setMessages({ key, data });
    }, (error: unknown) => {
      if (!live) return;
      setMessages(previous => transientFailure(error) && previous?.key === key && previous.data
        ? { ...previous, stale: true } : { key, data: null });
    }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [box?.rabbitId, box?.revision, bridge, key, attempt]);
  if (!boxes.length && !listError) return <>{children}</>;
  return <div className="mail-employee-inboxes ph-no-capture">
    <nav aria-label="Mailboxes">
      <button type="button" className="oui-button" aria-pressed={!box} onClick={() => select("")}>My mail</button>
      {boxes.map(b => <button key={b.rabbitId} type="button" className="oui-button" aria-pressed={b.rabbitId === selected}
        title={b.address} onClick={() => select(b.rabbitId)}>{b.name}</button>)}
      {listError ? <button className="oui-button" onClick={() => retry(n => n + 1)}>Retry employee mailboxes</button> : null}
    </nav>
    <div>{box ? <AppFrame title={box.address} titleIcon={<Mail size={18} />} titleActions={<button type="button" className="oui-button" disabled={loading} onClick={() => retry(n => n + 1)}>Refresh</button>}>
      {messages?.key === key && messages.stale && <p role="status">Refresh failed. Showing previously loaded mail.</p>}
      {messages?.key !== key ? <Spinner label="Loading employee mail" /> : messages.data === null
        ? <p role="alert">Couldn’t load this mailbox. Check its connection and refresh.</p>
        : messages.data.length === 0 ? <EmptyState headline="No recent mail for this address" /> :
        <ul className="mail-employee-messages">{messages.data.map(m => <li key={m.id}><details><summary>{m.sent && "Sent · "}<strong>{m.subject || "(No subject)"}</strong> · {m.from}</summary><p>{m.text}</p></details></li>)}</ul>}
    </AppFrame> : children}</div>
  </div>;
}
