import { cx, Icon, Menu, MenuItem } from "@matrix-os/studio-ui";
import { ChevronDown, Folder } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { useComputers } from "@/platform/use-computers";
import { useRepos } from "./repos";
import { repoKey } from "./store";
import type { RepoRef } from "./types";

/** The branch label doubles as the project switch when there is more than one project. */
export function RepoPicker({ repo, repos, children, className }: { repo: RepoRef; repos: readonly RepoRef[]; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const { computers } = useComputers();
  const label = (slot: string) => computers.find((computer) => computer.slot === slot)?.label ?? slot;
  if (repos.length < 2) return <span className={cx("flex min-w-0 items-center gap-1.5", className)} title={`${repo.name} on ${label(repo.computer)}`}>{children}</span>;
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        title={`${repo.name} on ${label(repo.computer)} · pick a project`}
        onClick={() => setOpen((was) => !was)}
        className={cx("-mx-1 flex min-w-0 items-center gap-1.5 rounded-sm px-1 hover:bg-surface-hover", className)}
      >
        {children}
        <Icon icon={ChevronDown} size={12} className="shrink-0 text-text-faint" />
      </button>
      <Menu label="Projects" title="Project" anchor={anchor} open={open} onClose={() => setOpen(false)} width={260}>
        {repos.slice(0, 60).map((candidate) => (
          <MenuItem
            key={repoKey(candidate)}
            icon={Folder}
            selected={repoKey(candidate) === repoKey(repo)}
            trail={<span className="type-caption text-text-faint">{label(candidate.computer)}</span>}
            onSelect={() => { useRepos.getState().choose(candidate); setOpen(false); }}
          >
            {candidate.name}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
