import { useRef, useState } from "react";
import type { TerminalDirectoryStatus, TerminalSearchHit } from "@matrix-os/contracts/terminal-search";
import { Button } from "../../Button.js";
import { AddressHoverCard, QuickTerminalSearch, type QuickTerminalSearchOpen, type SearchComputer } from "../../terminal-search/index.js";

const observedAt = "2026-12-08T02:00:00.000Z";
const now = Date.parse(observedAt);

function fixture(slug: string, label: string, space: string, number: number, name: string, agent: string, status: TerminalDirectoryStatus, line: string) {
  const localAddress = `${space}/${number}`;
  const hit: TerminalSearchHit = {
    entry: { name, agent, space, number, localAddress, ref: { workspaceId: space, tabId: name },
      cwd: `~/${space}`, status, statusAt: observedAt, updatedAt: observedAt },
    lineNumber: 1, line, before: [], after: [],
  };
  const address = `${slug}:${localAddress}`;
  const computer: SearchComputer = { slug, label, async search(query) {
    const matches = [name, address, space, line].some(value => value.toLowerCase().includes(query.toLowerCase()));
    return { hits: matches ? [hit] : [], nextCursor: null, partial: false, searchedTerminals: 1, observedAt };
  } };
  return { address, hit, computer };
}

const deploy = fixture("main", "Main computer", "matrix-os-site", 3, "deploy-check", "claude", "blocked", "run `bun run deploy:preview`? [y/N]");
const terminals = [
  deploy,
  fixture("build", "Build-server", "site", 1, "preview", "shell", "running", "$ bun run deploy:preview  ✓ 214 files"),
  fixture("mac", "This computer", "kiki", 2, "kiki", "zsh", "idle", "fastlane deploy --lane beta"),
  fixture("nas", "Home-NAS", "main", 1, "backups", "shell", "idle", "deploy-keys rotation"),
];
const release = fixture("main", "Main computer", "matrix-os", 5, "release", "shell", "idle", "./scripts/publish-release.sh 0.1.33 --channel canary");
const computers = terminals.map(terminal => terminal.computer);

export function TerminalJumpGallery() {
  const [panes, setPanes] = useState([release]);
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState(false);
  const addressLink = useRef<HTMLButtonElement>(null);
  function attach(target: QuickTerminalSearchOpen) {
    const terminal = terminals.find(item => item.address === target.address && item.computer.slug === target.computer);
    if (!terminal) return;
    setPanes(previous => target.split ? [...previous.filter(pane => pane.address !== terminal.address), terminal] : [terminal]);
    setHover(false);
    setOpen(false);
  }
  function attachDeploy() {
    attach({ address: deploy.address, computer: deploy.computer.slug, hit: deploy.hit, split: false });
  }
  return <section aria-label="Find and jump to a terminal" className="matrix-terminal-jump">
    <div className="matrix-terminal-jump__toolbar">
      <Button tone="studio" variant="outline" onClick={() => setOpen(true)}>Find terminal</Button>
    </div>
    <div className="matrix-terminal-jump__panes">{panes.map(({ address, hit }) =>
      <section key={address} aria-label={hit.entry.name} className="matrix-terminal-jump__pane">
        <header>{hit.entry.name} · <code>{address}</code></header>
        <pre>{hit.line}</pre>
        {address === release.address && <>
          <pre>✓ uploaded system-bundles/0.1.33/matrix-host-bundle.tar.gz{"\n"}✓ registered release 0.1.33 (canary)</pre>
          <div className="matrix-terminal-jump__output">→ preview deploy is waiting on{" "}
            <div className="matrix-terminal-jump__address"
              onPointerEnter={() => setHover(true)}
              onPointerLeave={event => {
                if (!event.currentTarget.matches(":focus-within")) setHover(false);
              }}
              onFocus={() => setHover(true)}
              onBlur={event => {
                if (!event.currentTarget.contains(event.relatedTarget)) setHover(false);
              }}
              onKeyDown={event => {
                if (event.key === "Escape" && hover) {
                  event.stopPropagation();
                  addressLink.current?.focus();
                  setHover(false);
                }
              }}>
              <button ref={addressLink} type="button" className="matrix-terminal-jump__link" onClick={attachDeploy}>
                {deploy.address}
              </button>
              {hover && <AddressHoverCard now={now} onAttach={attachDeploy} target={{ address: deploy.address, name: "deploy-check · claude",
                status: deploy.hit.entry.status, statusAt: observedAt, cwd: deploy.hit.entry.cwd, machine: deploy.computer.label }} />}
            </div>
          </div>
        </>}
      </section>
    )}</div>
    {open && <QuickTerminalSearch computers={computers} initialQuery="deploy" now={now} onOpen={attach} onClose={() => setOpen(false)} />}
  </section>;
}
