import { ArrowUpDown, FolderOpen, GitBranch, GitFork, MessageSquare, Plus, SquareTerminal, Terminal } from "lucide-react";
import { useState } from "react";
import { folderDisplayPath } from "../../folder-browser/folder-browser-directory.js";
import { Choice, Cut, Icon } from "../ui/index.js";
import { checkoutRows } from "./CheckoutViews.js";
import { computerLabel, recentFirst, sessionFacts, sessionsFor, working, workingFolderFor } from "./pageData.js";
import { PageButton, PagePlaceMark, PageSearch } from "./PageControls.js";
import type { LibraryPagesProps, PageDialog, PlaceRow } from "./pageTypes.js";
import type { PagePreferences } from "./pagePreferences.js";
import "./project.css";

const sortOptions = ["Recent", "Name", "Sessions"].map((text) => ({ id: text, text }));

export function ProjectList({ host, projects, preferences, show, computerId }: {
  host: LibraryPagesProps; projects: readonly PlaceRow[]; preferences: PagePreferences; computerId?: string;
  show(dialog: PageDialog): void;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("Recent");
  const needle = query.trim().toLowerCase();
  const openNew = () => host.onRoute({ kind: "new-project" });
  const rows = projects.flatMap((row) => {
    const sessions = sessionsFor(host.model, row.scope).sort(recentFirst);
    const entries = checkoutRows(undefined, row, sessions);
    const root = entries.find(({ kind }) => kind === "root");
    const location = workingFolderFor(row, host);
    const computer = host.places.Computers.find((entry) => entry.scope.id === location?.computerId);
    const trees = entries.filter(({ kind }) => kind === "worktree");
    const title = [row.label, root?.path, root?.branch, ...trees.map(({ branch }) => branch)].join(" ");
    return title.toLowerCase().includes(needle) ? [{
      row, computer, location, root, trees, count: sessions.length, running: sessions.filter(working).length,
      updated: sessions[0] ? sessionFacts(sessions[0]).updated : 0,
    }] : [];
  }).sort((a, b) => sort === "Name" ? a.row.label.localeCompare(b.row.label) : sort === "Sessions" ? b.count - a.count : b.updated - a.updated);

  return <div className="st-lib-project-table">
    <div className="st-lib-project-tools">
      <PageSearch label="Find projects" placeholder="Find a project, folder or branch…" query={query} onChange={setQuery} />
      <span className="st-lib-page-spacer" />
      <Choice label="Sort projects" compact icon={ArrowUpDown} options={sortOptions} value={sort} onChange={setSort} />
      {host.folder && <PageButton variant="primary" onClick={openNew}><Plus aria-hidden />New project</PageButton>}
    </div>
    <div className="st-lib-project-grid st-lib-project-headings" aria-hidden>
      <span>Project · {rows.length}</span><span>Branch</span><span>Worktrees</span><span>Sessions</span><span />
    </div>
    {rows.map(({ row, root, trees, count, running, computer, location }) => {
      const ready = !!location && computer?.computer?.connection === "connected" && !computer.unavailable;
      const path = root?.path ?? row.path;
      const base = { row, ...location };
      return <div className="st-lib-project-grid st-lib-project-line" key={row.key}>
        <PageButton className="st-lib-project-name" onClick={() => host.onRoute({ kind: "overview", row })}
          onContextMenu={(event) => {
            if (!host.spaces) return;
            event.preventDefault();
            show({ kind: "membership", resource: "project", place: row, anchor: event.currentTarget });
          }}>
          <PagePlaceMark row={row} appearance={preferences.appearance(row)} />
          <Cut>{row.label}<Cut className="st-lib-page-details" title={path}>
            {[path ? folderDisplayPath(path) : "Folder unavailable", !computerId && computer ? computerLabel(computer) : ""].filter(Boolean).join(" · ")}
          </Cut></Cut>
        </PageButton>
        <span className="st-lib-project-branch" title={root?.branch ?? undefined}><GitBranch aria-hidden /><Cut>{root?.branch ?? "—"}</Cut></span>
        <PageButton className="st-lib-project-worktrees" onClick={() => host.onRoute({ kind: "overview", row, section: "Checkouts" })}>
          <GitFork aria-hidden />{trees.length || "—"}
        </PageButton>
        <PageButton className="st-lib-project-activity" onClick={() => host.onRoute({ kind: "overview", row, section: "Work" })}>
          {count}{running > 0 && <small><span className="st-lib-page-live-dot" />{running} running</small>}
        </PageButton>
        <div className="st-lib-project-quick">
          <Icon label={`Chat in ${row.label}`} icon={MessageSquare} disabled={!ready || !host.onLaunch} action={() => host.onLaunch?.("chat", base)} />
          <Icon label={`Agent in ${row.label}`} icon={Terminal} disabled={!ready || !host.onLaunch} action={() => host.onLaunch?.("agent", base)} />
          <Icon label={`Terminal in ${row.label}`} icon={SquareTerminal} disabled={!ready || !host.onLaunch} action={() => host.onLaunch?.("terminal", base)} />
        </div>
      </div>;
    })}
    {!rows.length && <div className="st-lib-project-empty"><FolderOpen aria-hidden />
      <strong>{needle ? "No matching projects" : "No projects here yet"}</strong>
      <p>{needle ? "Try a different name or branch." : "Start with a new folder or open an existing one."}</p>
      {(needle || host.folder) && <PageButton variant="outline" onClick={needle ? () => setQuery("") : openNew}>
        {needle ? "Clear search" : "New project"}</PageButton>}
    </div>}
    <p className="st-lib-project-tip"><SquareTerminal aria-hidden />From a Matrix terminal, run <code>matrix open .</code> in a project folder.</p>
  </div>;
}
