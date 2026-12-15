import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Check } from "lucide-react";
import { Button } from "../../Button.js";
import { Dialog } from "../../Dialog.js";
import { isHomeRelativeFolderPath, type StudioComputerId } from "@matrix-os/contracts/studio";
import { FolderBrowserComputerKind, FolderBrowserComputerMark } from "./FolderBrowserComputer.js";
import { Status } from "../primitives/Status.js";
import { FolderBrowserDirectory } from "./FolderBrowserDirectory.js";
import { folderBrowserError } from "./folder-browser-directory.js";
import type {
  StudioFolderBrowserBinding, StudioFolderBrowserComputer, StudioFolderBrowserController, StudioFolderBrowserHost,
} from "./folder-browser-host.js";
import "./folder-browser.css";

interface FolderSelection {
  computerId: StudioComputerId;
  source: StudioFolderBrowserBinding;
  path: string;
}

interface FolderChoice extends Omit<FolderSelection, "source"> {
  source: Pick<StudioFolderBrowserBinding, "key" | "signal">;
  binding: StudioFolderBrowserBinding;
  retirement: AbortController;
  signal: AbortSignal;
}

function computerStatus(computer: StudioFolderBrowserComputer) {
  switch (computer.availability) {
    case "ready": return "Online";
    case "offline": return "Offline · Reconnect to browse";
    case "ssh_auth_required": return "SSH authentication needed";
    case "unavailable": return "Folder browsing unavailable";
  }
}

function choiceFor(host: StudioFolderBrowserHost, id: StudioComputerId | null, path?: string): FolderSelection | null {
  if (!id || !host.computers.some(({ computerId, availability }) => computerId === id && availability === "ready")) return null;
  const source = host.bindingFor(id);
  if (!source || source.signal.aborted) return null;
  return { computerId: id, source, path: isHomeRelativeFolderPath(path) ? path : "" };
}

function captureChoice(target: FolderSelection, request: AbortSignal): FolderChoice {
  const { source: candidate, ...selection } = target;
  const source = { key: candidate.key, signal: candidate.signal };
  const retirement = new AbortController();
  try {
    const binding = candidate.onChoose?.() ?? candidate;
    const signal = AbortSignal.any([request, source.signal, binding.signal, retirement.signal]);
    return { ...selection, source, binding, retirement, signal };
  } catch (error: unknown) {
    console.warn("[studio] Folder computer choice failed:", error instanceof Error ? error.name : "UnknownError");
    retirement.abort();
    return { ...selection, source, binding: candidate, retirement, signal: retirement.signal };
  }
}

type Request = NonNullable<StudioFolderBrowserController["request"]>;

function BrowserSession({ host, request, close }: {
  host: StudioFolderBrowserHost;
  request: Request;
  close: StudioFolderBrowserController["close"];
}) {
  const { initial } = request;
  const [initialPath, setInitialPath] = useState(initial.path);
  const [manualSelection, setManualSelection] = useState<StudioComputerId | null>(null);
  const [choice, setChoice] = useState<FolderChoice | null>(null);
  const captured = useRef(false);
  const requestedComputer = initial.requiredComputerId ?? initial.computerId;
  const selected = manualSelection ?? initial.requiredComputerId
    ?? choiceFor(host, initial.computerId ?? null)?.computerId
    ?? host.computers.find((computer) => choiceFor(host, computer.computerId))?.computerId ?? null;
  const only = host.computers.length === 1 ? host.computers[0] : undefined;
  const automatic = !choice && !manualSelection && only && (!initial.requiredComputerId || initial.requiredComputerId === only.computerId)
    ? choiceFor(host, only.computerId, requestedComputer === only.computerId ? initialPath : undefined) : null;
  const choose = useCallback((target: FolderSelection) => {
    if (captured.current || request.signal.aborted || target.source.signal.aborted) return;
    captured.current = true;
    setChoice(captureChoice(target, request.signal));
  }, [request.signal]);

  // Capture the sole ready choice after commit so availability checks and render replay never create an intent.
  useLayoutEffect(() => {
    if (automatic) choose(automatic);
  }, [automatic, choose]);

  useLayoutEffect(() => {
    const lostScope = () => close(false);
    if (request.signal.aborted) { lostScope(); return; }
    request.signal.addEventListener("abort", lostScope, { once: true });
    return () => request.signal.removeEventListener("abort", lostScope);
  }, [close, request.signal]);

  const targetSignal = choice?.signal;
  const subscribeToTarget = useCallback((update: () => void) => {
    targetSignal?.addEventListener("abort", update, { once: true });
    return () => targetSignal?.removeEventListener("abort", update);
  }, [targetSignal]);
  const targetRetired = useSyncExternalStore(subscribeToTarget, () => targetSignal?.aborted === true, () => false);
  const selectedComputer = host.computers.find((row) => row.computerId === selected);
  const choiceComputer = host.computers.find((row) => row.computerId === choice?.computerId);
  const latest = choice ? choiceFor(host, choice.computerId)?.source : null;
  const valid = Boolean(!targetRetired && choice && latest?.key === choice.source.key && latest.signal === choice.source.signal);
  useLayoutEffect(() => {
    // A committed mismatch retires the captured choice, even if its old inventory record returns.
    if (!valid) choice?.retirement.abort();
  }, [choice, valid]);

  function chooseAgain() {
    if (choice) {
      choice.retirement.abort();
      setManualSelection(choice.computerId);
    }
    captured.current = false;
    setInitialPath(undefined);
    setChoice(null);
  }
  if (choice && choiceComputer && valid) return <FolderBrowserDirectory
    computer={choiceComputer} initialPath={choice.path} binding={choice.binding} request={choice.signal}
    onChangeComputer={host.computers.length > 1 ? chooseAgain : undefined}
    onCancel={() => close()} onOpened={() => close(false)} />;

  if (choice) return <>
    <div className="st-folder-browser-body">
      <p role="alert">{folderBrowserError("target_changed")}</p>
    </div>
    <div className="st-folder-browser-footer">
      <Button tone="studio" variant="outline" size="sm" onClick={() => close()}>Cancel</Button>
      <Button tone="studio" variant="outline" size="sm" disabled>Open as project</Button>
      <Button tone="studio" variant="primary" size="sm" onClick={chooseAgain}>Choose computer</Button>
    </div>
  </>;

  return <form onSubmit={(event) => {
    event.preventDefault();
    if (request.signal.aborted) return;
    const target = choiceFor(host, selected, selected === requestedComputer ? initialPath : undefined);
    if (target) choose(target);
  }}>
    <div className="st-folder-browser-body">
      <p className="st-dialog-desc">Choose the computer where the folder lives.</p>
      {host.computers.length ? <ul className="st-folder-browser-computers">
        {host.computers.map((computer) => {
          const enabled = choiceFor(host, computer.computerId) !== null;
          const status = !enabled && computer.availability === "ready" ? "Folder browsing unavailable" : computerStatus(computer);
          return <li key={computer.computerId}>
            <button type="button" className="st-folder-browser-computer" aria-pressed={selected === computer.computerId}
              disabled={!enabled} onClick={() => setManualSelection(computer.computerId)}>
              <span className="st-folder-browser-computer-mark"><FolderBrowserComputerMark computer={computer} /></span>
              <span className="st-folder-browser-computer-label">
                <strong>{computer.name}</strong>
                <span><FolderBrowserComputerKind id={computer.computerId} /> · {status}</span>
              </span>
              <Status status={enabled ? "done" : "offline"} label={status} dot />
              {selected === computer.computerId ? <Check className="st-folder-browser-computer-check" size={16} aria-hidden /> : null}
            </button>
          </li>;
        })}
      </ul> : <p role="status">{host.inventoryStatus === "loading" ? "Checking which computers are available…"
        : host.inventoryStatus === "unavailable" ? "Couldn’t load computers." : "No computers are available to browse."}</p>}
    </div>
    <div className="st-folder-browser-footer">
      <Button type="button" tone="studio" variant="outline" size="sm" onClick={() => close()}>Cancel</Button>
      <Button type="submit" tone="studio" variant="primary" size="sm" disabled={!choiceFor(host, selected)}>
        {selectedComputer ? `Browse ${selectedComputer.name}` : "Browse folders"}
      </Button>
    </div>
  </form>;
}

export function StudioFolderBrowserDialog({ controller, host }: {
  controller: StudioFolderBrowserController;
  host: StudioFolderBrowserHost;
}) {
  const { request, close } = controller;
  return <Dialog open={request !== null} onClose={close} tone="studio" aria-label="Open folder" className="st-folder-browser ph-no-capture">
    <h2 className="st-dialog-title st-folder-browser-title">Open folder</h2>
    {request ? <BrowserSession key={request.id} host={host} request={request} close={close} /> : null}
  </Dialog>;
}
