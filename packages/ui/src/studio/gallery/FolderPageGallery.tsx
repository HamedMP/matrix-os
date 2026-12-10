import { useState } from "react";
import { FolderPage, type FolderLiveItem } from "../folder-page/FolderPage.js";

/** Fixture only: the file table stands in for WS-9's FolderFilesTab; actions do nothing. */
const FILES = ["data", "scripts", "clean.py", "export.csv", "README.md", "notes.md", "requirements.txt"];
const LIVE: FolderLiveItem[] = [
  { id: "a1", kind: "agent", agent: "claude", title: "tidy-csv", detail: "agent · editing clean.py", status: "working" },
  { id: "t1", kind: "terminal", title: "kiki-tools", detail: "terminal · zsh", status: "idle" },
  { id: "c1", kind: "chat", title: "CSV cleanup ideas", detail: "chat · yesterday", status: "done" },
];

function FixtureFiles() {
  return <ul className="st-gallery-row" style={{ flexDirection: "column", alignItems: "flex-start" }}>{FILES.map((name) => <li key={name}>{name}</li>)}</ul>;
}

/** Figma 99.1 `3613:6` folder page and 99.3 `3614:682` empty folder. */
export function FolderPageGallery() {
  const [tab, setTab] = useState("files");
  const [emptyTab, setEmptyTab] = useState("files");
  const noop = () => undefined;
  return (
    <section aria-label="99 Folder page" className="st-gallery-board">
      <h3>99.1 Folder page</h3>
      <div style={{ height: 520, border: "1px solid var(--studio-border-default)", borderRadius: 12, overflow: "hidden" }}>
        <FolderPage computerName="Main computer" path="code/kiki-tools" itemCount={7} git={null} hasMetadata={false}
          tabs={[{ id: "files", label: "Files", count: 7, content: <FixtureFiles /> }, { id: "work", label: "Work", count: 3, content: <p>Work</p> }]}
          activeTab={tab} onTabChange={setTab} live={LIVE} onOpenLive={noop} onOpenWork={() => setTab("work")}
          onNew={noop} onOpenTerminal={noop} onShowInFiles={noop} onStartAgent={noop} onNewChat={noop} />
      </div>
      <h3>99.3 Folder created (empty)</h3>
      <div style={{ height: 420, border: "1px solid var(--studio-border-default)", borderRadius: 12, overflow: "hidden" }}>
        <FolderPage computerName="Main computer" path="code/pantry-ai" itemCount={0} git={null} hasMetadata={false}
          tabs={[{ id: "files", label: "Files", count: 0, content: null }, { id: "work", label: "Work", count: 0, content: <p>Work</p> }]}
          activeTab={emptyTab} onTabChange={setEmptyTab} live={[]}
          onNew={noop} onOpenTerminal={noop} onStartAgent={noop} onNewChat={noop} />
      </div>
    </section>
  );
}
