import type { GithubDeveloperSetupOperation, GithubDeveloperStatus } from "@matrix-os/contracts";
import { Copy, ExternalLink, Github } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, Dialog, GlyphIcon, InfoTip, Pill, Select, SettingsRow, Spinner, Switch, type SelectOption } from "@matrix-os/studio-ui";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { useComputers } from "@/platform/use-computers";
import { useLocalP1 } from "../data/local-p1";
import { cancelGithubSetup, fetchGithubSetup, fetchGithubStatus, startGithubSetup } from "../data/prefs-api";
import { useRemote } from "../data/use-remote";
import { Card, Section, SkeletonRows } from "../parts";

/** FIXTURE (`?fixture=figma`): a computer that is fully set up. */
const FIXTURE: GithubDeveloperStatus = {
  installed: true, authenticated: true, user: "hamedmp", gitProtocol: "ssh", sshStatus: "verified",
  commitIdentity: { status: "ready", label: "Hamed <hamed@example.com>" }, ready: true, errorCode: null,
};

const BRANCHES: SelectOption<string>[] = [{ value: "main", label: "main" }, { value: "master", label: "master" }, { value: "trunk", label: "trunk" }, { value: "develop", label: "develop" }];
const DEVICE_URL = "https://github.com/login/device";
const POLL_MS = 2_000;

/**
 * Settings › Git & source control (no Figma frame yet; built from the 3g settings parts). Real data:
 * each computer's GitHub developer access (`/api/github/status`) and the device sign-in that sets up
 * gh, SSH and the commit identity (`/api/github/setup`). Signing and the default branch have no
 * route on the computer yet and stay on this device.
 */
export function GitPage() {
  const fixture = fixtureActive("figma");
  const { computers } = useComputers();
  const [slot, setSlot] = useState("primary");
  const remote = useRemote(`git:${slot}`, () => fetchGithubStatus(slot), !fixture);
  const status = fixture ? FIXTURE : remote.data;
  const local = useLocalP1();
  const [setup, setSetup] = useState<GithubDeveloperSetupOperation | null>(null);

  const computerOptions: SelectOption<string>[] = computers.map((computer) => ({ value: computer.slot, label: computer.label }));
  const start = async () => {
    if (fixture) { notify({ tone: "info", title: "Design fixture", body: "Nothing changed." }); return; }
    try { setSetup(await startGithubSetup(slot)); } catch (error: unknown) {
      console.warn("[settings] github setup failed to start", error instanceof Error ? error.message : typeof error);
      notify({ id: "github-setup", tone: "error", title: "Couldn't start GitHub sign-in", body: "This computer may be missing the GitHub tools. Try again in a moment." });
    }
  };

  return (
    <div className="flex flex-col gap-7">
      <Section
        title="GitHub"
        description="Agents push, open PRs and read issues as you."
        action={computerOptions.length > 1 ? <Select label="Computer" value={slot} options={computerOptions} onChange={setSlot} /> : undefined}
      >
        <Card label="GitHub">
          {!status ? (remote.status === "loading" ? <SkeletonRows count={3} height={56} /> : (
            <p className="type-small m-0 px-4 py-3.5 text-text-muted">{remote.status === "missing" ? "This computer doesn't report GitHub access yet. Update it to set up Git here." : "Couldn't read this computer's GitHub access. Try again in a moment."}</p>
          )) : (
            <>
              <SettingsRow
                title="Account"
                description={status.authenticated && status.user ? `Signed in as @${status.user}` : status.installed ? "Not signed in" : "GitHub CLI isn't installed on this computer"}
                control={status.authenticated ? <Pill tone="done">Ready</Pill> : <Button size="sm" variant="outline" icon={Github} disabled={!status.installed} onClick={() => void start()}>Sign in</Button>}
              />
              <SettingsRow title="Protocol" description="How agents clone and push." control={<span className="type-body text-text-muted">{status.gitProtocol === "ssh" ? "SSH" : status.gitProtocol === "https" ? "HTTPS" : "Not set"}</span>} />
              <SettingsRow
                title="SSH key"
                description="A key made on this computer. Your own keys never leave your devices."
                control={status.sshStatus === "verified" ? <Pill tone="done">Verified</Pill> : status.sshStatus === "unavailable" ? <Pill tone="neutral">Unavailable</Pill> : <Button size="sm" variant="outline" disabled={!status.installed} onClick={() => void start()}>Set up</Button>}
              />
            </>
          )}
        </Card>
      </Section>

      <Section title="Commits">
        <Card label="Commits">
          <SettingsRow
            title="Identity"
            description={status?.commitIdentity.label ?? (status?.commitIdentity.status === "unavailable" ? "Couldn't read git config" : "Not set · set when you sign in to GitHub")}
            control={(
              <span className="flex items-center gap-1.5">
                {status?.commitIdentity.status === "ready" ? <Pill tone="done">Set</Pill> : <Pill tone="needs-you">Missing</Pill>}
                <InfoTip label="About the commit identity">Name and email from this computer's global git config. Sign in to GitHub to fill it from your account.</InfoTip>
              </span>
            )}
          />
          <SettingsRow title="Sign commits" description="SSH-sign commits agents make here." control={<Switch label="Sign commits" checked={local.gitSignCommits} onChange={(on) => local.set("gitSignCommits", on)} />} />
          <SettingsRow title="Default branch" description="For new repositories and worktrees." control={<Select label="Default branch" value={local.gitDefaultBranch} options={BRANCHES} onChange={(value) => local.set("gitDefaultBranch", value)} />} />
        </Card>
      </Section>

      <DeviceSignIn operation={setup} runtime={slot} onClose={() => setSetup(null)} onDone={() => { setSetup(null); void remote.reload(); }} />
    </div>
  );
}

/** The GitHub device sign-in: show the code, open github.com, poll until the computer reports a result. */
function DeviceSignIn({ operation, runtime, onClose, onDone }: { operation: GithubDeveloperSetupOperation | null; runtime: string; onClose(): void; onDone(): void }) {
  const [view, setView] = useState(operation);
  useEffect(() => setView(operation), [operation]);
  const id = operation?.id;

  useEffect(() => {
    if (!id) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const next = await fetchGithubSetup(id, runtime);
        if (stopped) return;
        setView(next);
        if (next.state === "succeeded") { notify({ tone: "success", title: "GitHub is set up" }); onDone(); return; }
        if (next.state === "failed" || next.state === "expired" || next.state === "cancelled") return;
      } catch (error: unknown) {
        console.warn("[settings] github setup poll failed", error instanceof Error ? error.message : typeof error);
      }
      if (!stopped) timer = setTimeout(() => void poll(), POLL_MS);
    };
    timer = setTimeout(() => void poll(), POLL_MS);
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [id, runtime, onDone]);

  const close = () => {
    if (id && view && (view.state === "starting" || view.state === "awaiting_authorization")) {
      void cancelGithubSetup(id, runtime).catch((error: unknown) => console.warn("[settings] github setup cancel failed", error instanceof Error ? error.message : typeof error));
    }
    onClose();
  };
  const copy = async (code: string) => {
    try { await navigator.clipboard.writeText(code); notify({ tone: "success", title: "Code copied" }); }
    catch (error: unknown) { console.warn("[settings] copy failed", error instanceof Error ? error.name : typeof error); }
  };

  const code = view?.state === "awaiting_authorization" ? view.deviceCode : null;
  const ended = view && (view.state === "failed" || view.state === "expired" || view.state === "cancelled");
  return (
    <Dialog
      open={Boolean(operation)}
      onClose={close}
      title="Sign in to GitHub"
      description={ended ? (view.state === "expired" ? "The code expired. Start again." : "Sign-in didn't finish. Start again.") : "Enter this code on github.com. Matrix sets up gh, an SSH key and your commit identity."}
      footer={<Button variant="secondary" onClick={close}>{ended ? "Close" : "Cancel"}</Button>}
    >
      {code ? (
        <div className="flex items-center gap-2">
          <code className="type-metric rounded-md border border-border-default bg-surface-sunken px-3 py-1.5 tracking-widest text-text-primary select-all">{code}</code>
          <Button size="sm" variant="ghost" icon={Copy} onClick={() => void copy(code)}>Copy</Button>
          <Button size="sm" variant="primary" icon={ExternalLink} onClick={() => window.open(DEVICE_URL, "_blank", "noopener,noreferrer")}>Open GitHub</Button>
        </div>
      ) : ended ? null : (
        <span className="type-small flex items-center gap-2 text-text-muted"><Spinner size={12} />Getting a code…</span>
      )}
      {code ? <p className="type-small m-0 mt-3 flex items-center gap-1.5 text-text-muted"><GlyphIcon glyph={Github} size={12} />Waiting for GitHub…</p> : null}
    </Dialog>
  );
}
