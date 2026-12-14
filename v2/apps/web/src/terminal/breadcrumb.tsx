import type { WorldSnapshot } from "@mos/client";
import type { Computer } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { useRouter } from "@tanstack/react-router";

import { computerIcon } from "../labels";
import { libraryIcon } from "../library/icons";
import { useWorld } from "../world";
import { factsFor, home, paneCwd, useTerminalFacts } from "./facts";
import type { Pane } from "./store";

export const projectAt = (world: WorldSnapshot, computer: Computer, cwd: string | undefined) => {
  if (!cwd) return undefined;
  let best: { project: WorldSnapshot["projects"][number]; length: number } | undefined;
  for (const project of world.projects) {
    for (const location of project.locations) {
      if (location.computerId !== computer.id) continue;
      const root = home(location.path).replace(/\/+$/, "");
      const inside = cwd === root || cwd.startsWith(`${root}/`);
      if (inside && root.length > (best?.length ?? -1)) best = { project, length: root.length };
    }
  }
  return best?.project;
};

export const TerminalBreadcrumb = ({ computer, pane }: { computer: Computer; pane: Pane | undefined }) => {
  const world = useWorld();
  const router = useRouter();
  const facts = useTerminalFacts();
  const project = projectAt(world, computer, paneCwd(pane, pane ? factsFor(facts, pane.sessionId) : undefined));
  return (
    <nav
      aria-label="Where this terminal runs"
      className="flex min-h-9 shrink-0 items-center gap-2 overflow-x-auto px-3"
    >
      <span className="flex h-5.5 shrink-0 items-center gap-1 rounded-sm border border-border bg-background px-1.5 text-caption text-muted-foreground [&_svg]:size-3.25">
        {computerIcon(computer)}
        {computer.name}
      </span>
      {project ? (
        <>
          <span aria-hidden="true" className="text-small text-faint-foreground">
            /
          </span>
          <Button
            variant="ghost"
            onClick={() => void router.navigate({ to: "/projects/$projectId", params: { projectId: project.id } })}
          >
            {libraryIcon(project)}
            {project.name}
          </Button>
        </>
      ) : null}
    </nav>
  );
};
