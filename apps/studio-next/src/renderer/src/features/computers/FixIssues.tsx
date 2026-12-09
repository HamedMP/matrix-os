import { ChevronRight, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import mascot from "@/assets/mascot-rabbit-flat.svg";
import { Button, EmptyState, Icon, Pill, type PillTone } from "@matrix-os/studio-ui";
import type { ComputeIssue } from "./api";
import { FIXTURE_ISSUES } from "./fixtures";
import { PageHeader } from "./parts";
import { useComputeNodes } from "./store";

interface IssueCard { key: string; tag: string; tagTone: PillTone; title: string; issue: ComputeIssue; actions: [string, string] }

const TAG: Record<string, { tag: string; tone: PillTone }> = {
  nat_unreachable: { tag: "Behind NAT", tone: "failed" }, path_not_set: { tag: "PATH not set", tone: "needs-you" }, low_ram: { tag: "Low RAM", tone: "info" },
  asleep: { tag: "Asleep", tone: "needs-you" }, host_key_changed: { tag: "Host key changed", tone: "failed" }, unsupported_arch: { tag: "Unsupported", tone: "failed" },
  missing_tools: { tag: "Missing tools", tone: "needs-you" }, code_expired: { tag: "Code expired", tone: "neutral" }, code_denied: { tag: "Denied", tone: "neutral" },
  device_policy: { tag: "Org policy", tone: "needs-you" }, wsl_idle: { tag: "WSL paused", tone: "needs-you" },
};

/** Figma 87.4 `3381:232599`: each problem the nodes report, in plain words, with one fix. */
export function FixIssues() {
  const { nodes, refresh } = useComputeNodes();
  const [details, setDetails] = useState(false);
  const cards: IssueCard[] = fixtureActive("figma") || fixtureActive("figma-nodes")
    ? FIXTURE_ISSUES.map((item, index) => ({ key: `fx${index}`, tag: item.tag, tagTone: item.tagTone, title: item.title, issue: item.issue, actions: item.actions }))
    : nodes.flatMap((node) => node.issues.map((issue, index) => ({
      key: `${node.id}:${index}`, tag: TAG[issue.kind]?.tag ?? "Issue", tagTone: TAG[issue.kind]?.tone ?? "neutral",
      title: node.displayName, issue, actions: [issue.fixCommand ? "Copy fix" : "Check again", "Check again"] as [string, string],
    })));

  const act = async (label: string, issue: ComputeIssue) => {
    if (label === "Copy fix" && issue.fixCommand) {
      try {
        await navigator.clipboard.writeText(issue.fixCommand);
        notify({ tone: "success", title: "Fix copied", body: "Run it on that computer." });
      } catch (error: unknown) {
        console.warn("[computers] clipboard failed", error instanceof Error ? error.name : "unknown");
        notify({ tone: "warning", title: "Couldn't copy", body: "Select the command and copy it." });
      }
      return;
    }
    await refresh();
    notify({ tone: "info", title: label === "Check again" || label === "Verify" || label === "Retry LAN" ? "Checked again" : label, body: "The list updates on the next heartbeat." });
  };

  return (
    <div className="flex flex-col">
      <PageHeader crumbs={["Settings", "Computers", "Diagnostics"]} title="Fix connection issues" subtitle="Plain diagnosis and one fix." aside={<img src={mascot} alt="" width={48} height={62} className="mr-2" />} />
      {cards.length === 0 ? (
        <EmptyState className="mt-16" icon={ShieldCheck} title="No connection issues" description="Every computer reports healthy." actions={<Button variant="outline" onClick={() => void refresh()}>Check again</Button>} />
      ) : (
        <>
          <div className="mt-5 grid grid-cols-2 gap-[18px]">
            {cards.map((card) => (
              <article key={card.key} className="flex h-[208px] flex-col rounded-lg border border-border-default bg-surface-base px-[18px] pt-5 pb-5">
                <Pill tone={card.tagTone} className="self-start">{card.tag}</Pill>
                <h2 className="m-0 mt-2.5 text-[15px] leading-5 font-semibold text-text-primary">{card.title}</h2>
                <p className="type-small m-0 mt-2.5 text-text-muted">{card.issue.message}</p>
                {card.issue.fixCommand ? <code className="mt-4 truncate px-3 font-mono text-[11px] leading-4 text-tint-text-done" title={card.issue.fixCommand}>$ {card.issue.fixCommand}</code> : <span className="mt-4 h-4" />}
                <div className="mt-auto flex gap-2">
                  <Button variant="primary" onClick={() => void act(card.actions[0], card.issue)}>{card.actions[0]}</Button>
                  <Button variant="outline" onClick={() => void act(card.actions[1], card.issue)}>{card.actions[1]}</Button>
                </div>
              </article>
            ))}
          </div>
          <div className="mt-[18px] flex h-[46px] items-center rounded-lg border border-border-default bg-surface-sunken px-3">
            <span className="type-caption min-w-0 flex-1 text-text-muted">{details ? "Also checked: WSL pause, host-key changes, org policy, unsupported arch." : "Also caught: WSL pause, host-key, org policy."}</span>
            <button type="button" aria-expanded={details} onClick={() => setDetails((open) => !open)} className="type-caption inline-flex items-center gap-0.5 rounded-sm text-text-primary hover:underline">
              Details <Icon icon={ChevronRight} size={10} className={details ? "rotate-90" : ""} />
            </button>
          </div>
        </>
      )}
    </div>
  );
}
