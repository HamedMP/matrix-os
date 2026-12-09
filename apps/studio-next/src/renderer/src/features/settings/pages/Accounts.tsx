import { EllipsisVertical, Plus, RotateCw } from "lucide-react";
import { useRef, useState } from "react";
import { AgentMark, Button, IconButton, Menu, MenuItem, MenuSeparator, Pill, QuotaBar, Tooltip } from "@matrix-os/studio-ui";
import { notify } from "@/platform/notifications";
import { useComputers } from "@/platform/use-computers";
import { AddAccountDialog } from "../AddAccount";
import type { AccountRowView } from "../data/model";
import { useProviderMutation } from "../data/mutate";
import { useProviderView, type ProviderView } from "../data/use-providers";
import { Card, SkeletonRows } from "../parts";
import { useSettings } from "../store";
import { ReadOnlyNote } from "./AgentsProviders";

/**
 * Accounts (5.5 `3063:19360`, in the 720 column): every account on this computer across harnesses,
 * with each usage window (5h, weekly, per model), reset times near the limit and sign-in state.
 * The order and auto-switch live per harness (34.11), one click from each row.
 */
export function AccountsPage() {
  const view = useProviderView();
  const [adding, setAdding] = useState(false);
  const { computers } = useComputers();
  const here = computers.find((computer) => computer.slot === "primary")?.label ?? "this computer";
  return (
    <>
      <header className="flex flex-col gap-1">
        <h1 className="type-title m-0 text-text-primary">Agents & accounts</h1>
        <p className="type-body m-0 text-text-muted">Bring your subscriptions. Auto-switch is opt-in, per harness.</p>
      </header>
      <Card className="mt-5" label="Accounts">
        <div className="flex h-11 items-center gap-2 border-b border-border-default pr-3.5 pl-3.5">
          <span className="type-body-strong text-text-primary">Accounts</span>
          <span className="type-small text-text-faint">{view.status === "ready" ? view.accounts.length : ""}</span>
          <span className="min-w-0 flex-1" />
          {view.readOnly ? <ReadOnlyNote /> : null}
          {view.refreshing && view.status === "ready" ? <span className="type-caption text-text-faint">Updating…</span> : null}
          <IconButton icon={RotateCw} label="Refresh usage" onClick={() => void useSettings.getState().loadProviders({ refresh: true })} />
          <Button size="sm" variant="outline" icon={Plus} onClick={() => setAdding(true)}>Add account</Button>
        </div>
        {view.status === "loading" || view.status === "idle" ? <SkeletonRows count={3} height={60} /> : null}
        {view.status === "error" ? <p className="type-small m-0 px-3.5 py-4 text-text-muted">Couldn't read accounts from {here}. Refresh to try again.</p> : null}
        {view.status === "ready" && view.accounts.length === 0 ? (
          <p className="type-small m-0 px-3.5 py-4 text-text-muted">No accounts on {here} yet. Add a subscription or an API key.</p>
        ) : null}
        {view.accounts.map((account) => <AccountRow key={account.id} account={account} view={view} computer={here} />)}
      </Card>
      <AddAccountDialog open={adding} onClose={() => setAdding(false)} view={view} />
    </>
  );
}

function AccountRow({ account, view, computer }: { account: AccountRowView; view: ProviderView; computer: string }) {
  const open = useSettings((state) => state.open);
  const mutate = useProviderMutation();
  const anchor = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const harness = account.harnesses[0] ?? null;
  const signIn = account.signedIn ? `Signed in on ${computer}` : `Not signed in on ${computer}`;
  const instance = view.snapshot?.harnesses.find((candidate) => candidate.accountIds.includes(account.id));
  const run = async (action: "use" | "signin" | "signout") => {
    setMenu(false);
    if (view.fixture) { notify({ tone: "info", title: "Design fixture", body: "Nothing changed." }); return; }
    if (action === "use" && instance) await mutate({ type: "select_account", harnessInstanceId: instance.id, accountId: account.id }, `${account.name} is now in use for ${instance.displayName}`);
    if (action === "signin" && instance) await mutate({ type: "start_login", harnessInstanceId: instance.id, accountId: account.id, method: instance.recommendedLoginMethod ?? "terminal" });
    if (action === "signout") await mutate({ type: "logout_account", accountId: account.id }, `Signed out of ${account.name}`);
  };
  return (
    <div role="group" aria-label={account.name} className="flex h-[60px] items-center gap-3 border-b border-border-default pr-1.5 pl-3.5">
      <AgentMark agent={account.mark} />
      <span className="flex w-[170px] min-w-0 shrink-0 flex-col">
        <Tooltip label={signIn}>
          <span className="type-body-medium truncate text-text-primary">{account.name}</span>
        </Tooltip>
        <span className="type-small truncate text-text-muted">{account.source}</span>
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-3">
        {account.windows.slice(0, 2).map((window) => (
          <QuotaBar key={window.id} width={164} label={`${account.name} ${window.label}`} percent={window.percent} tone={window.tone} caption={window.caption} />
        ))}
        {account.windows.length > 2 ? (
          <Tooltip label={account.windows.slice(2).map((window) => window.caption).join(" · ")}>
            <span className="type-caption text-text-faint">+{account.windows.length - 2}</span>
          </Tooltip>
        ) : null}
        {!account.signedIn ? <span className="type-small text-text-faint">{signIn}</span> : null}
      </span>
      <Pill tone={account.status.tone}>{account.status.label}</Pill>
      <IconButton ref={anchor} icon={EllipsisVertical} label={`${account.name} actions`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((value) => !value)} />
      <Menu anchor={anchor} open={menu} onClose={() => setMenu(false)} label={`${account.name} actions`} align="end">
        {harness ? <MenuItem onSelect={() => { setMenu(false); open("agents-providers", harness); }}>Order and auto-switch…</MenuItem> : null}
        {!account.managed && account.signedIn && instance ? <MenuItem onSelect={() => void run("use")}>Use for {instance.displayName}</MenuItem> : null}
        {!account.managed && !account.signedIn && instance ? <MenuItem onSelect={() => void run("signin")}>Sign in on {computer}</MenuItem> : null}
        {account.managed ? <MenuItem onSelect={() => { setMenu(false); open("billing"); }}>Add credit…</MenuItem> : null}
        {!account.managed && account.signedIn ? (
          <>
            <MenuSeparator />
            <MenuItem destructive onSelect={() => void run("signout")}>Sign out on {computer}</MenuItem>
          </>
        ) : null}
      </Menu>
    </div>
  );
}
