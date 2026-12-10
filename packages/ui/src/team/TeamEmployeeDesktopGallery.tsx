import type { ReactNode } from "react";
import { Bookmark, File, Folder, FolderKanban, Globe, House, LayoutPanelLeft, MessageSquare, Monitor, MoreHorizontal, Notebook, Send, Settings, Terminal } from "lucide-react";
import { osViewBundledIconUrlForPath } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import "./team-employee-desktop-gallery.css";

const apps = [
  { path: "__chat__", name: "Chat", Icon: MessageSquare },
  { path: "__terminal__", name: "Terminal", Icon: Terminal },
  { path: "__file-browser__", name: "Files", Icon: Folder },
  { path: "__browser__", name: "Browser", Icon: Globe },
  { path: "__project-board__", name: "Projects", Icon: FolderKanban },
  { path: "apps/notes/index.html", name: "Notes", Icon: Notebook },
] as const;
const dock = [
  { path: "__create-app__", name: "Apps", Icon: LayoutPanelLeft },
  ...apps.slice(0, 5),
  { path: "__settings__", name: "Settings", Icon: Settings },
] as const;
type DockApp = (typeof dock)[number] | (typeof apps)[number];

function DesktopAppMark({ entry, bundledIconForPath }: {
  entry: DockApp;
  bundledIconForPath: (path: string) => string | undefined;
}) {
  if (entry.path === "__project-board__") return <span className="team-teleport-projects-mark" aria-hidden />;
  const image = bundledIconForPath(entry.path);
  return image ? <img src={image} alt="" draggable={false} /> : <entry.Icon aria-hidden />;
}

function DesktopWindow({ kind, title, label = title, detail, Icon, children }: {
  kind: "terminal" | "files" | "chat";
  title: string;
  label?: string;
  detail: string;
  Icon: typeof Terminal;
  children: ReactNode;
}) {
  return <section className="team-teleport-window" data-window={kind} aria-label={label}>
    <header className="team-teleport-window-header">
      <span className="team-teleport-lights" aria-hidden><i /><i /><i /></span>
      <Icon size={14} aria-hidden /><h2>{title}</h2><span className="team-teleport-muted">{detail}</span>
      <span className="team-teleport-window-controls" aria-hidden><LayoutPanelLeft size={14} /><MoreHorizontal size={14} /></span>
    </header>
    {children}
  </section>;
}

/** Local Figma 15.3 comparison of the view-only desktop and sample windows. */
export function TeamEmployeeDesktopGallery({ onLeave, bundledIconForPath = osViewBundledIconUrlForPath }: {
  onLeave: () => void;
  bundledIconForPath?: (path: string) => string | undefined;
}) {
  return <section id="team-roster" className="team-gallery-frame team-teleport-preview" aria-label="Nova’s computer">
    <header className="team-teleport-banner">
      <span aria-hidden>N</span><strong>You are in Nova’s computer</strong><span>View only · Nova keeps working</span>
      <Button tone="studio" size="sm" disabled>Take control</Button>
      <Button tone="studio" size="sm" variant="ghost" onClick={onLeave}>Leave</Button>
    </header>
    <div className="team-teleport-scene">
      <ul className="team-teleport-apps" aria-label="Desktop apps">
        {apps.map(entry => <li key={entry.path}><DesktopAppMark entry={entry} bundledIconForPath={bundledIconForPath} />{entry.name}</li>)}
      </ul>
      <DesktopWindow kind="terminal" title="fix-ci · claude" label="Terminal" detail="~/matrix-os · fix-ci" Icon={Terminal}>
        <div className="team-teleport-terminal-body">
          <p>● Ran <code>bun run test terminal/reconnect</code><br />　 212 passed · 2 failed</p>
          <p>● The test races the socket close against the 2s timer.<br />● Edit <code>reconnect.ts</code> +2 −1</p>
          <p className="team-teleport-running">◌ Running tests again…</p>
          <p>&gt; _</p>
        </div>
      </DesktopWindow>
      <DesktopWindow kind="files" title="Files" detail="Main computer" Icon={Folder}>
        <div className="team-teleport-file-browser">
          <section aria-label="Places">
            <p className="team-teleport-muted">Places</p>
            <ul><li><House size={14} aria-hidden />Home</li><li><FolderKanban size={14} aria-hidden />Projects</li><li><Bookmark size={14} aria-hidden />Downloads</li><li><Monitor size={14} aria-hidden />Main computer</li></ul>
          </section>
          <section aria-label="Home projects">
            <p>Home <span className="team-teleport-muted">/ projects</span></p>
            <ul>{["matrix-os", "kiki", "matrix-os-site", "notes.md"].map(name => <li key={name}>{name.endsWith(".md") ? <File size={14} aria-hidden /> : <Folder size={14} aria-hidden />}{name}</li>)}</ul>
          </section>
        </div>
      </DesktopWindow>
      <DesktopWindow kind="chat" title="Flaky reconnect test" detail="matrix-os · Main computer" Icon={MessageSquare}>
        <div className="team-teleport-chat-body">
          <p className="team-teleport-chat-question">The reconnect test fails about 1 in 5 runs on CI. Can you find why?</p>
          <p className="team-teleport-muted">Worked for 1m 12s · 6 steps</p>
          <p>Found it. The test races the socket close against a fixed 2s timer. I made the timer injectable and the reconnect now waits for the close event.</p>
          <p className="team-teleport-muted">Opus 5 · 14s</p>
          <div className="team-teleport-chat-composer">
            <span className="team-teleport-muted">Ask anything, @ files, / commands</span>
            <span><AgentMark agent="claude" /> Opus 5 · High <Send size={14} aria-hidden /></span>
          </div>
        </div>
      </DesktopWindow>
      <ul className="team-teleport-dock" aria-label="Desktop dock">
        {dock.map(entry => <li key={entry.path} title={entry.name}><DesktopAppMark entry={entry} bundledIconForPath={bundledIconForPath} /></li>)}
      </ul>
    </div>
  </section>;
}
