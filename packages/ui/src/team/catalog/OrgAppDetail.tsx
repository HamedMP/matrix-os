import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ArrowLeft } from "lucide-react";
import { Button } from "../../Button.js";
import { Input } from "../../Input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../Select.js";
import { Pill } from "../../studio/primitives/Pill.js";
import { OrgAppCover } from "./OrgAppCover.js";
import type { OrgAppPreview } from "./catalog-fixtures.js";

const releases = [["v2.1", "Published Dec 3"], ["v2.0", "Nov 20"], ["v1.4", "Oct 30"]] as const;

export function OrgAppDetail({ app, sent, onSend, onBack }: { app: OrgAppPreview; sent: boolean; onSend: () => void; onBack: () => void }) {
  const [open, setOpen] = useState(!sent);
  const [role, setRole] = useState("Viewer");
  const [message, setMessage] = useState("");
  return <section className="org-app-catalog org-app-detail" aria-label={app.name}>
    <OrgAppCover app={app} />
    <header className="org-app-detail-header"><h1>{app.name}</h1><Pill>{app.release}</Pill>
      {sent ? <span role="status">Request sent</span> : <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild><Button tone="studio" size="sm">Request access</Button></Popover.Trigger>
        <Popover.Portal><Popover.Content align="end" sideOffset={4} collisionPadding={12} className="st-root org-app-request" aria-label={`Request access to ${app.name}`}>
          <form onSubmit={event => { event.preventDefault(); setOpen(false); onSend(); }}>
            <h2>Request access to {app.name}</h2><p>Sent to Rosa Martin (owner).</p>
            <div className="org-app-pair"><label htmlFor="org-app-request-role">Role</label>
              <Select value={role} onValueChange={setRole}>
                <SelectTrigger id="org-app-request-role" tone="studio"><SelectValue /></SelectTrigger>
                <SelectContent>{["Viewer", "Editor"].map(value => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <Input tone="studio" aria-label="Message to owner" placeholder="Need it to plan Q1 ops spend" value={message} maxLength={280} onChange={event => setMessage(event.target.value)} />
            <footer><Button tone="studio" size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
              <Button tone="studio" size="sm" type="submit">Send request</Button></footer>
          </form>
        </Popover.Content></Popover.Portal>
      </Popover.Root>}
    </header>
    <p>Plan and track department budgets with forecasts from the ledger. Owned by the Finance team.</p>
    <dl>{[["Owner", "Finance team · Rosa Martin"], ["Who has access", "Finance group (6) · 2 guests"], ["Your role", "No access"]].map(([label, value]) =>
      <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    <section className="org-app-releases"><h2>Releases</h2><ul>{releases.map(([version, date], index) =>
      <li key={version}><code>{version}</code><span>{date}</span>{index === 0 && <Pill tone="done">Current</Pill>}</li>)}</ul></section>
    <Button tone="studio" variant="ghost" size="sm" onClick={onBack}><ArrowLeft />Back to org apps</Button>
  </section>;
}
