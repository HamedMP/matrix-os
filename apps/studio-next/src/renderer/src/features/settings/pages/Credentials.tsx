import { Database, History, Lock, Plus, ShieldCheck } from "lucide-react";
import { BrandLogo, Button, EmptyState, Icon, SettingsRow, Switch, type BrandName } from "@matrix-os/studio-ui";
import { fixtureActive } from "@/platform/launch";
import { Card, Section } from "../parts";
import { useSettings } from "../store";
import { ListRow } from "./rest-parts";

/** DESIGN FIXTURE (`?fixture=figma`, Figma 29.1 `3135:77928`): no vault route exists yet. */
const FIGMA_CREDENTIALS = [
  { id: "gh", brand: "github" as BrandName | null, name: "GitHub app · finna.ai", sub: "Repo read/write · PRs", used: "used 2 min ago" },
  { id: "stripe", brand: "stripe" as BrandName | null, name: "Stripe · test mode", sub: "Restricted key · read only", used: "used 1 h ago" },
  { id: "pg", brand: null as BrandName | null, name: "Postgres · analytics (read-only)", sub: "Connection string · read replica", used: "used today" },
  { id: "slack", brand: "slack" as BrandName | null, name: "Slack app · finna.ai", sub: "Bot token · 3 channels", used: "used 5 min ago" },
];

/**
 * 29.1 Settings · Credentials vault (`3135:77928`). The vault (proxy-injected secrets, access log,
 * leak scanning) has no route on the computer or platform yet (studio-next-gaps.md, settings-rest):
 * live, the page says so and points to where logins live today (Accounts); `?fixture=figma` draws
 * the Figma frame.
 */
export function CredentialsPage() {
  const open = useSettings((state) => state.open);
  if (!fixtureActive("figma")) {
    return (
      <EmptyState
        icon={Lock}
        title="No vault on this computer yet"
        description="Agent logins and API keys live in Accounts for now. The vault keeps secrets out of agents' reach once it ships."
        actions={<Button variant="outline" onClick={() => open("accounts")}>Open Accounts</Button>}
        className="mt-16 self-center"
      />
    );
  }
  return (
    <>
      <div className="flex items-start gap-3 rounded-[12px] bg-tint-done px-4 py-3.5 text-tint-text-done">
        <Icon icon={ShieldCheck} size={16} className="mt-0.5" />
        <span className="flex flex-col gap-0.5">
          <span className="type-body-strong">Agents never see raw secrets</span>
          <span className="type-small">Injected by proxy · outputs scanned for leaks.</span>
        </span>
      </div>
      <Section
        title="Credentials"
        className="mt-7"
        action={<span className="flex gap-2"><Button size="sm" variant="outline" icon={History}>Access log</Button><Button size="sm" variant="primary" icon={Plus}>Add credential</Button></span>}
      >
        <Card label="Credentials">
          {FIGMA_CREDENTIALS.map((row) => (
            <ListRow key={row.id} lead={row.brand ? <BrandLogo brand={row.brand} size={20} /> : <Icon icon={Database} size={18} className="text-text-muted" />} title={row.name} sub={row.sub} trail={<><span className="type-small text-text-faint">{row.used}</span><Button size="sm" variant="ghost">Manage</Button></>} />
          ))}
        </Card>
      </Section>
      <Section title="Secret detection" className="mt-7">
        <Card label="Secret detection">
          <SettingsRow title="Scan agent output" description="Redacts secrets before they reach chats or logs." control={<Switch label="Scan agent output" checked onChange={() => undefined} />} />
          <SettingsRow title="Block commits with secrets" description="Stops the push and asks you to rotate." control={<Switch label="Block commits with secrets" checked onChange={() => undefined} />} />
        </Card>
      </Section>
    </>
  );
}
