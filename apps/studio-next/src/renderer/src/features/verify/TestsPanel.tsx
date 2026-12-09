import { ArrowRight, Github, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import { fixtureActive } from "@/platform/launch";
import { useComputersStore } from "@/platform/use-computers";
import { useWorkspace } from "@/platform/workspace";
import { Button, Dot, EmptyState, Pill, Spinner } from "@matrix-os/studio-ui";
import { verifyApi, type GithubStatus } from "./api";
import { FIGMA_CHECKS, FIGMA_FAILURE } from "./fixtures";
import { checksSummary } from "./model";

/**
 * Right panel · Tests & CI (3h.3 `3095:49976`): the branch's PR checks with the first failure and
 * "Send failure to the agent". Live data needs a checks route (gap logged); until then the panel
 * says what is missing on this computer. `?fixture=figma` draws the Figma state (FIXTURE).
 */
export function TestsPanel() {
  const [github, setGithub] = useState<GithubStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const computer = useComputersStore((state) => state.computers[0]?.slot ?? "primary");
  const figma = fixtureActive("figma");

  useEffect(() => {
    if (figma) return;
    verifyApi.github().then(setGithub, (error: unknown) => {
      console.warn("[verify] github status failed", error instanceof Error ? error.message : "unknown");
      setFailed(true);
    });
  }, [figma]);

  const openTerminal = () => useWorkspace.getState().openTab({ kind: "terminal", title: "Terminal", computer, params: { cwd: "" } });

  if (figma) {
    const summary = checksSummary(FIGMA_CHECKS);
    return (
      <div className="flex flex-col gap-1 p-3">
        <div className="flex items-center gap-2 pb-2">
          <span className="type-body-strong min-w-0 flex-1 text-text-primary">Checks · PR #3772</span>
          <Pill tone={summary.tone}>{summary.label}</Pill>
        </div>
        {FIGMA_CHECKS.map((check) => (
          <div key={check.name} className="flex h-[30px] items-center gap-2.5">
            {check.state === "running" ? <Spinner size={12} /> : <Dot tone={check.state === "failed" ? "failed" : "done"} size={8} />}
            <span className="type-body min-w-0 flex-1 truncate text-text-primary">{check.name}</span>
            <span className={`type-caption ${check.state === "failed" ? "text-tint-text-failed" : "text-text-faint"}`}>{check.meta}</span>
          </div>
        ))}
        <pre className="type-mono-13 mt-2 overflow-x-auto rounded-lg border border-border-default p-3 whitespace-pre-wrap text-text-muted">
          <span className="text-tint-text-failed">FAIL</span> <span className="text-text-primary">{FIGMA_FAILURE.file}</span>{"\n"}{FIGMA_FAILURE.body}
        </pre>
        <div className="flex gap-2 pt-1.5">
          <Button size="md" variant="primary" icon={ArrowRight}>Send failure to fix-ci · claude</Button>
          <Button size="md" variant="outline" icon={RotateCw}>Rerun failed</Button>
        </div>
        <span className="type-caption pt-2 text-text-faint">FIXTURE · Figma 3h.3</span>
      </div>
    );
  }

  if (failed) return <div className="p-3"><span className="type-small text-text-muted">This computer didn’t answer.</span></div>;
  if (!github) return <div className="p-3" aria-busy />;
  if (!github.authenticated) {
    return (
      <EmptyState
        icon={Github}
        title="Sign in to GitHub here"
        description="Checks come from GitHub. Run gh auth login in a terminal on this computer."
        actions={<Button size="sm" variant="primary" onClick={openTerminal}>Open a terminal</Button>}
        className="w-full"
      />
    );
  }
  return (
    <EmptyState
      icon={Github}
      title={`Signed in${github.user ? ` as ${github.user}` : ""}`}
      description="PR checks show here once this computer reports them. Run tests in a terminal meanwhile."
      actions={<Button size="sm" variant="outline" onClick={openTerminal}>Open a terminal</Button>}
      className="w-full"
    />
  );
}
