import { ArrowLeft, BookOpen, Check, ChevronDown, CircleX, Copy, KeyRound, Lock, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { useComputersStore } from "@/platform/use-computers";
import { useRunCommand } from "@/shell/commands";
import { Button, cx, Dialog, Field, Icon, IconButton, Input, Menu, MenuItem, SegmentedControl, Spinner, Step, type StepState } from "@matrix-os/studio-ui";
import { FIXTURE_SSH_HOSTS } from "./fixtures";
import { formatBytes } from "./model";
import { useSshDialog, useSshDialogHost } from "./open";
import { afterProbe, diagnostics, fixtureSshBridge, parseForm, targetLabel, type SshBridge, type SshForm, type SshPhase, type SshTarget } from "./ssh";

/** The desktop SSH bridge when Electron provides one; the FIXTURE bridge in dev builds otherwise. */
function sshBridge(): { bridge: SshBridge | null; fixture: boolean } {
  const host = window.studioHost as (typeof window.studioHost & { ssh?: SshBridge }) | undefined;
  if (host?.ssh) return { bridge: host.ssh, fixture: false };
  return import.meta.env.DEV ? { bridge: fixtureSshBridge, fixture: true } : { bridge: null, fixture: false };
}

const CAPTURE_PHASES = ["ssh-add", "ssh-install", "ssh-auth", "ssh-unreach"] as const;

/** Renders the one SSH dialog when this view is its host (see useSshDialogHost). */
export function SshDialogSlot() {
  const isHost = useSshDialogHost();
  const open = useSshDialog((state) => state.open);
  useEffect(() => {
    if (isHost && CAPTURE_PHASES.some((name) => fixtureActive(name))) useSshDialog.getState().show({ name: "build-server", target: "matrix@build-server.local" });
  }, [isHost]);
  return isHost && open ? <SshDialog /> : null;
}

const SIGN_IN = [{ value: "agent", label: "SSH agent" }, { value: "key", label: "Key file" }, { value: "password", label: "Password" }] as const;
const CAUSES = ["Server off or asleep", "Needs VPN or Tailscale", "Different SSH port (~/.ssh/config)", "Firewall blocks port 22"];

function initialForm(draft: { name?: string; target?: string }): SshForm {
  const [userPart, hostPart] = draft.target?.includes("@") ? draft.target.split("@", 2) : [undefined, draft.target];
  return { name: draft.name ?? "", host: hostPart ?? "", user: userPart ?? "", port: "22", signIn: "agent", keyPath: "~/.ssh/id_ed25519", password: "" };
}

/** Figma 3a.2 `3040:6070`, 3a.3 `3040:6171`, 3a.4 `3040:6276`, 3a.5 `3040:6361`. */
function SshDialog() {
  const client = useClient();
  const run = useRunCommand();
  const draft = useSshDialog((state) => state.draft);
  const close = useSshDialog((state) => state.close);
  const { bridge, fixture } = sshBridge();
  const [form, setForm] = useState<SshForm>(() => initialForm(draft));
  const [phase, setPhase] = useState<SshPhase>({ step: "connect" });
  const [target, setTarget] = useState<SshTarget | null>(null);
  const [hosts, setHosts] = useState<Array<{ name: string; address: string }>>([]);
  const [tested, setTested] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ field: keyof SshForm; message: string } | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    if (fixtureActive("ssh-add") || fixtureActive("figma")) { setHosts(FIXTURE_SSH_HOSTS); return; }
    bridge?.configHosts().then(setHosts, (error: unknown) => console.warn("[computers] ssh config hosts", error instanceof Error ? error.name : "unknown"));
    // The bridge is fixed for the window's lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Capture fixtures: open straight on a Figma state.
  useEffect(() => {
    const t: SshTarget = { name: "build-server", host: "build-server.local", user: "matrix", port: 22, signIn: "agent" };
    if (fixtureActive("ssh-auth")) { setTarget(t); setPhase(afterProbe({ reach: { ok: true, ms: 38, hostKey: "k", tofu: true }, auth: { ok: false, tried: "Tried 2 ed25519 keys · accepts publickey." } })); }
    if (fixtureActive("ssh-unreach")) { setTarget(t); setPhase(afterProbe({ reach: { ok: false, address: "10.0.0.12", timeoutS: 10 } })); }
    if (fixtureActive("ssh-install")) {
      setTarget(t);
      setPhase({ step: "install", result: { reach: { ok: true, ms: 42, hostKey: "SHA256:Qm4…f2", tofu: true }, auth: { ok: true, method: "ssh-agent", keyType: "ed25519" }, system: { os: "Linux", arch: "x86_64", distro: "Ubuntu 24.04", freeBytes: 3.1e9, tools: ["zellij"], root: false } },
        progress: { pct: 62, label: "Installing Matrix host agent 0.1.33", log: ["$ curl -fsSL …/host-agent.tar.gz | tar -xz -C ~/.matrix", "↓ 18.4 MB / 29.6 MB", "verifying sha256 …"] }, done: false });
    }
  }, []);

  const set = <K extends keyof SshForm>(key: K, value: SshForm[K]) => { setForm((current) => ({ ...current, [key]: value })); setProblem(null); setTested(null); };

  const check = async (andInstall: boolean, override?: SshTarget) => {
    let next = override;
    if (!next) {
      const parsed = parseForm(form);
      if (!parsed.ok) { setProblem({ field: parsed.field, message: parsed.message }); return; }
      next = parsed.target;
    }
    if (!bridge) { setProblem({ field: "host", message: "SSH checks need the desktop app." }); return; }
    setTarget(next);
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setPhase({ step: "checking" });
    try {
      const result = await bridge.probe(next, controller.signal);
      const routed = afterProbe(result);
      if (routed.step === "install" && !andInstall) {
        setTested(`Reached ${next.host} · ${routed.result.reach.ms} ms · signed in`);
        setPhase({ step: "connect" });
        return;
      }
      setPhase(routed);
      if (routed.step === "install") void install(next, routed, controller.signal);
    } catch (error: unknown) {
      if (controller.signal.aborted) return;
      console.warn("[computers] ssh probe failed", error instanceof Error ? error.name : "unknown");
      setPhase({ step: "connect", error: "Couldn't run the check. Try again." });
    }
  };

  const install = async (next: SshTarget, start: Extract<SshPhase, { step: "install" }>, signal: AbortSignal) => {
    try {
      await bridge!.install(next, (progress) => setPhase((current) => (current.step === "install" ? { ...current, progress } : current)), signal);
      setPhase((current) => (current.step === "install" ? { ...current, done: true } : current));
      notify({ tone: "success", title: `${next.name} added`, body: fixture ? "Preview only: the desktop SSH bridge isn't wired yet." : "Its terminals show in the sidebar." });
      void useComputersStore.getState().refresh(client);
    } catch (error: unknown) {
      if (signal.aborted) return;
      console.warn("[computers] ssh install failed", error instanceof Error ? error.name : "unknown");
      setPhase({ ...start, failed: "Install stopped. Show log for details." });
    }
  };

  const cancel = () => { abort.current?.abort(); close(); };
  const edit = () => { abort.current?.abort(); setPhase({ step: "connect" }); };
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify({ tone: "success", title: `${what} copied` });
    } catch (error: unknown) {
      console.warn("[computers] clipboard failed", error instanceof Error ? error.name : "unknown");
      notify({ tone: "warning", title: "Couldn't copy" });
    }
  };

  const steps: [StepState, StepState, StepState] = phase.step === "connect" ? ["current", "upcoming", "upcoming"]
    : phase.step === "install" ? ["done", "done", phase.done ? "done" : "current"] : ["done", "current", "upcoming"];
  const lead = (
    <div className="flex items-center gap-2">
      <IconButton icon={ArrowLeft} label="Back" onClick={phase.step === "connect" ? cancel : edit} />
      <Step index={1} label="Connect" state={steps[0]} variant="flow" />
      <span aria-hidden className="h-px w-7 bg-border-default" />
      <Step index={2} label="Check" state={steps[1]} variant="flow" />
      <span aria-hidden className="h-px w-7 bg-border-default" />
      <Step index={3} label="Install" state={steps[2]} variant="flow" />
    </div>
  );
  const host = target?.host ?? (form.host || "server");
  const name = target?.name ?? (form.name || host);

  if (phase.step === "unreachable") {
    return (
      <Dialog open onClose={cancel} width={558} titleSize="title" lead={lead} title={`Can’t reach ${host}`} description={`Port ${target?.port ?? 22} timed out (${phase.reach.timeoutS}s).`}
        footer={<FooterRow left={<Button variant="ghost" onClick={() => { notify({ tone: "info", title: `${name} saved offline`, body: fixture ? "Preview only: nothing is stored yet." : "Matrix retries when it's back." }); close(); }}>Save offline</Button>}>
          <Button variant="outline" onClick={edit}>Edit details</Button>
          <Button variant="primary" icon={RefreshCw} onClick={() => void check(true, target ?? undefined)}>Retry</Button>
        </FooterRow>}>
        <CheckRow state="failed" title={`No response from ${host}:${target?.port ?? 22}`} detail={`${phase.reach.address ? `Resolved ${phase.reach.address}` : "Didn't resolve"} · no answer.`} />
        <h3 className="type-small-medium m-0 mt-5 text-text-primary">Common causes</h3>
        <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0">
          {CAUSES.map((cause) => <li key={cause} className="type-small flex items-center gap-2 text-text-muted"><span aria-hidden className="size-1 rounded-full bg-text-faint" />{cause}</li>)}
        </ul>
      </Dialog>
    );
  }

  if (phase.step === "auth-failed") {
    const pub = `ssh-copy-id -i ~/.ssh/id_ed25519.pub ${target ? targetLabel(target) : host}`;
    return (
      <Dialog open onClose={cancel} width={558} titleSize="title" lead={lead} title={`Auth failed: ${name}`} description="Server rejected your SSH keys."
        footer={<FooterRow left={<Button variant="ghost" onClick={() => target && void copy(diagnostics(target, phase), "Diagnostics")}>Copy diagnostics</Button>}>
          <Button variant="outline" onClick={edit}>Edit details</Button>
          <Button variant="primary" icon={RefreshCw} onClick={() => void check(true, target ?? undefined)}>Retry</Button>
        </FooterRow>}>
        <CheckRow state="ok" title={`Reached ${host}`} detail={`${phase.reach.ms} ms`} />
        <CheckRow state="failed" title="Authentication failed" detail={phase.auth.tried} />
        <h3 className="type-small-medium m-0 mt-5 text-text-primary">Try one of these</h3>
        <div className="mt-2 flex gap-2">
          <Button size="sm" variant="outline" icon={KeyRound} onClick={() => { set("signIn", "key"); edit(); }}>Choose key</Button>
          <Button size="sm" variant="outline" icon={Lock} onClick={() => { set("signIn", "password"); edit(); }}>Use password</Button>
          <Button size="sm" variant="outline" icon={Copy} onClick={() => void copy(pub, "Key command")}>Copy key</Button>
        </div>
        <p className="type-caption m-0 mt-2 text-text-faint">Add key to ~/.ssh/authorized_keys, then retry.</p>
      </Dialog>
    );
  }

  if (phase.step === "install" || phase.step === "checking") {
    return <InstallStep phase={phase} lead={lead} name={name} host={host} user={target?.user ?? form.user} onCancel={cancel} onOpenTerminal={() => { close(); run("terminal.new"); }} />;
  }

  // 3a.2 Connect.
  return (
    <Dialog open onClose={cancel} width={558} titleSize="title" lead={lead} title="Add an SSH server" description="Uses ~/.ssh/config and ssh-agent."
      footer={<FooterRow left={<Button variant="ghost" onClick={cancel}>Cancel</Button>}>
        <Button variant="outline" onClick={() => void check(false)}>Test connection</Button>
        <Button variant="primary" onClick={() => void check(true)}>Continue</Button>
      </FooterRow>}>
      <form className="flex flex-col gap-4" onSubmit={(event) => { event.preventDefault(); void check(true); }}>
        <Field label="Name" {...(problem?.field === "name" ? { error: problem.message } : {})}>{(id) => <Input id={id} value={form.name} placeholder="build-server" onChange={(event) => set("name", event.target.value)} invalid={problem?.field === "name"} />}</Field>
        <div className="flex gap-2.5">
          <Field label="Host" className="flex-1" {...(problem?.field === "host" ? { error: problem.message } : {})}>{(id) => <Input id={id} data-autofocus value={form.host} placeholder="build-server.local" onChange={(event) => set("host", event.target.value)} invalid={problem?.field === "host"} autoComplete="off" spellCheck={false} />}</Field>
          <Field label="User" className="w-[110px]" {...(problem?.field === "user" ? { error: problem.message } : {})}>{(id) => <Input id={id} value={form.user} placeholder="matrix" onChange={(event) => set("user", event.target.value)} invalid={problem?.field === "user"} autoComplete="off" spellCheck={false} />}</Field>
          <Field label="Port" className="w-16" {...(problem?.field === "port" ? { error: problem.message } : {})}>{(id) => <Input id={id} value={form.port} inputMode="numeric" onChange={(event) => set("port", event.target.value.replace(/[^0-9]/g, "").slice(0, 5))} invalid={problem?.field === "port"} />}</Field>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="type-small-medium text-text-primary">Sign in with</span>
          <SegmentedControl label="Sign in with" size="lg" fill value={form.signIn} options={SIGN_IN} onChange={(value) => set("signIn", value)} />
          {form.signIn === "agent" ? <span className="type-caption text-text-faint">Uses the keys in your ssh-agent.</span> : null}
          {form.signIn === "key" ? <Input aria-label="Key file" value={form.keyPath} onChange={(event) => set("keyPath", event.target.value)} invalid={problem?.field === "keyPath"} inputClassName="font-mono" spellCheck={false} /> : null}
          {form.signIn === "password" ? <Input aria-label="Password" type="password" value={form.password} onChange={(event) => set("password", event.target.value)} invalid={problem?.field === "password"} autoComplete="off" /> : null}
          {problem && (problem.field === "keyPath" || problem.field === "password") ? <span className="type-small text-tint-text-failed">{problem.message}</span> : null}
        </div>
        {hosts.length > 0 ? <ConfigHosts hosts={hosts} onPick={(picked) => setForm((current) => ({ ...initialForm({ name: picked.name, target: picked.address.split(" ")[0] ?? picked.name }), signIn: current.signIn, keyPath: current.keyPath }))} /> : null}
        {tested ? <span className="type-small inline-flex items-center gap-1.5 text-tint-text-done"><Icon icon={Check} size={12} />{tested}</span> : null}
        {phase.error ? <span className="type-small text-tint-text-failed">{phase.error}</span> : null}
        <span className="type-caption inline-flex items-center gap-1.5 text-text-faint"><Icon icon={Lock} size={12} />Private keys never leave this Mac.</span>
        {fixture && !CAPTURE_PHASES.some((n) => fixtureActive(n)) ? <span className="type-caption text-text-faint">FIXTURE: checks are simulated until the desktop SSH bridge lands.</span> : null}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

function FooterRow({ left, children }: { left: ReactNode; children: ReactNode }) {
  return <div className="flex w-full items-center gap-2"><div className="mr-auto">{left}</div>{children}</div>;
}

function ConfigHosts({ hosts, onPick }: { hosts: Array<{ name: string; address: string }>; onPick(host: { name: string; address: string }): void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <div className="flex h-10 items-center gap-2 rounded-lg bg-tint-info px-2.5">
      <Icon icon={BookOpen} size={14} className="text-tint-text-info" />
      <span className="type-small flex-1 text-tint-text-info">{hosts.length} {hosts.length === 1 ? "host" : "hosts"} in ~/.ssh/config:</span>
      <Button ref={anchor} size="sm" variant="ghost" trail={<Icon icon={ChevronDown} size={12} />} onClick={() => setOpen((value) => !value)}>Choose</Button>
      <Menu label="Hosts in ~/.ssh/config" anchor={anchor} open={open} onClose={() => setOpen(false)} align="end" width={300}>
        {hosts.map((host) => (
          <MenuItem key={host.name} onSelect={() => { setOpen(false); onPick(host); }}>
            <span className="flex min-w-0 flex-col"><span className="type-small-medium">{host.name}</span><span className="type-caption truncate font-mono text-text-muted">{host.address}</span></span>
          </MenuItem>
        ))}
      </Menu>
    </div>
  );
}

function CheckRow({ state, title, detail }: { state: "ok" | "failed" | "running" | "pending"; title: string; detail?: string }) {
  return (
    <div className="flex items-start gap-3 border-b border-border-default py-3">
      <span className="flex size-4 shrink-0 items-center justify-center pt-0.5">
        {state === "ok" ? <Icon icon={Check} size={14} className="text-status-done" /> : state === "failed" ? <Icon icon={CircleX} size={14} className="text-status-failed" />
          : state === "running" ? <Spinner size={13} /> : <span aria-hidden className="size-2 rounded-full border-[1.5px] border-text-faint" />}
      </span>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className={cx("type-body-medium", state === "pending" ? "text-text-muted" : "text-text-primary")}>{title}</span>
        {detail ? <span className={cx("type-small", state === "failed" ? "text-tint-text-failed" : "text-text-muted")}>{detail}</span> : null}
      </div>
    </div>
  );
}

function InstallStep({ phase, lead, name, host, user, onCancel, onOpenTerminal }: { phase: Extract<SshPhase, { step: "install" | "checking" }>; lead: ReactNode; name: string; host: string; user: string; onCancel(): void; onOpenTerminal(): void }) {
  const [log, setLog] = useState(true);
  const result = phase.step === "install" ? phase.result : null;
  const progress = phase.step === "install" ? phase.progress : null;
  const done = phase.step === "install" && phase.done;
  return (
    <Dialog open onClose={onCancel} width={558} titleSize="title" lead={lead} title={done ? `${name} is ready` : `Setting up ${name}`} description={done ? "Terminals and agents can run there now." : "Takes ~1 min. Safe to close."}
      footer={<FooterRow left={<Button variant="ghost" onClick={onCancel}>{done ? "Close" : "Cancel setup"}</Button>}>
        <Button variant="primary" disabled={!result} onClick={onOpenTerminal}>Open terminal</Button>
      </FooterRow>}>
      {result ? (
        <>
          <CheckRow state="ok" title={`Reached ${host}`} detail={`${result.reach.ms} ms · ${result.reach.hostKey}${result.reach.tofu ? " (TOFU)" : ""}`} />
          {result.auth?.ok ? <CheckRow state="ok" title={`Signed in as ${user}`} detail={`${result.auth.method} · ${result.auth.keyType}`} /> : null}
          {result.system ? <CheckRow state="ok" title={`${result.system.os} ${result.system.arch} · ${result.system.distro}`} detail={[`${formatBytes(result.system.freeBytes)} free`, ...result.system.tools, result.system.root ? "root" : "no root"].join(" · ")} /> : null}
          <CheckRow state={done ? "ok" : phase.step === "install" && phase.failed ? "failed" : "running"} title={phase.step === "install" && phase.failed ? phase.failed : "Installing host agent"} />
          {progress && !done ? (
            <div className="mt-4 flex flex-col gap-1.5">
              <div className="h-1.5 overflow-hidden rounded-full bg-action-secondary" role="progressbar" aria-valuenow={progress.pct} aria-valuemin={0} aria-valuemax={100}>
                <div className="h-full rounded-full bg-action-primary transition-[width] duration-300" style={{ width: `${progress.pct}%` }} />
              </div>
              <div className="type-caption flex justify-between text-text-muted"><span>{progress.label}</span><span className="text-text-faint">{progress.pct}%</span></div>
            </div>
          ) : null}
          <CheckRow state={done ? "ok" : "pending"} title="Start terminal service" />
          <button type="button" aria-expanded={log} onClick={() => setLog((value) => !value)} className="type-small mt-3 inline-flex items-center gap-1 rounded-sm text-text-primary hover:underline">
            <Icon icon={ChevronDown} size={12} className={log ? "" : "-rotate-90"} />Show log
          </button>
          {log && progress?.log.length ? (
            <pre className="m-0 mt-2.5 rounded-lg border border-border-default bg-surface-sunken px-2.5 py-2 font-mono text-[12px] leading-[18px] whitespace-pre-wrap text-text-primary">
              {progress.log.map((line, index) => <span key={index} className={index === 0 ? "" : "block pl-3.5 text-text-muted"}>{line}{index === 0 ? "\n" : ""}</span>)}
            </pre>
          ) : null}
        </>
      ) : (
        <>
          <CheckRow state="running" title={`Reaching ${host}`} />
          <CheckRow state="pending" title="Signing in" />
          <CheckRow state="pending" title="Reading the system" />
        </>
      )}
    </Dialog>
  );
}
