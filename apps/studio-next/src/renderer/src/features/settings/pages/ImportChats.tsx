import { Lock, MessageSquare, SquareTerminal } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Button, ConfirmDialog, GlyphIcon, type Glyph } from "@matrix-os/studio-ui";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { importsApi, runCaption, sessionsCaption, SESSION_SOURCES, type RunView, type ScanView } from "../data/imports";
import { useRemote } from "../data/use-remote";

/** FIXTURE (`?fixture=figma`): 3g.7's counts. */
const FIXTURE: ScanView = {
  computerId: "local", computerName: "this Mac", scannedAt: "2026-12-10T00:00:00Z",
  tools: [
    { source: "codex", label: "Codex", found: true, counts: { sessions: 214 }, paths: ["~/.codex"] },
    { source: "claude-code", label: "Claude Code", found: true, counts: { sessions: 1042 }, paths: ["~/.claude"] },
  ],
};
const EXPORTS = [
  { id: "chatgpt", title: "ChatGPT export", body: "Upload the .zip from Settings → Data controls", accept: ".zip,application/zip" },
  { id: "claude", title: "Claude export", body: "Upload conversations.json", accept: ".json,application/json" },
] as const;
const MAX_EXPORT_BYTES = 2 * 1024 ** 3;
const POLL_MS = 1_500;

/**
 * 3g.7 Settings · Import chats (`3049:11861`). Real data: the Main computer's setup import
 * (`setupImport.targets/scan/runs.*`): a scan counts Codex and Claude Code sessions, Import previews a
 * run, asks, then applies it and follows progress. ChatGPT/Claude export upload has no route yet (gap).
 */
export function ImportChatsPage() {
  const fixture = fixtureActive("figma");
  const load = useCallback(async () => {
    const targets = await importsApi.targets();
    const target = targets.items[0];
    if (!target) throw new Error("no import target");
    return importsApi.scan(target.computerId);
  }, []);
  const scan = useRemote("import-scan", load, !fixture);
  const data = fixture ? FIXTURE : scan.data;
  const computer = data?.computerName ?? "Main computer";

  return (
    <div className="flex flex-col gap-7">
      <section aria-label="Import from" className="flex flex-col gap-2">
        <div className="flex flex-col gap-0.5">
          <h2 className="type-heading m-0 text-text-primary">Import from</h2>
          <p className="type-small m-0 text-text-muted">Searchable and resumable in any harness.</p>
        </div>
        <div className="overflow-hidden rounded-[12px] border border-border-default bg-surface-base [&>*:last-child]:border-b-0">
          {EXPORTS.map((item) => <ExportRow key={item.id} {...item} />)}
          {SESSION_SOURCES.map((item) => (
            <SessionRow
              key={item.source}
              source={item.source}
              title={`${item.title} on ${computer}`}
              caption={scan.status === "loading" && !data ? "Looking…" : sessionsCaption(data?.tools.find((tool) => tool.source === item.source), item.home, Boolean(data))}
              computerId={data?.computerId ?? null}
              available={Boolean(data?.tools.find((tool) => tool.source === item.source)?.found)}
              fixture={fixture}
              unavailable={!fixture && (scan.status === "missing" || scan.status === "error")}
              onRetry={() => void scan.reload()}
            />
          ))}
        </div>
      </section>
      <p className="type-small m-0 flex items-center gap-2 rounded-[10px] bg-surface-sunken px-4 py-2.5 text-text-muted">
        <GlyphIcon glyph={Lock} size={12} />
        {`Stored on ${data?.computerName === "this Mac" ? "Main computer" : computer} only.`}
      </p>
    </div>
  );
}

function Row({ icon, title, caption, action }: { icon: Glyph; title: string; caption: string; action: ReactNode }) {
  return (
    <div className="flex min-h-[57px] items-center gap-3 border-b border-border-default px-4 py-2.5">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-action-secondary text-text-primary"><GlyphIcon glyph={icon} size={14} /></span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="type-body-medium truncate text-text-primary">{title}</span>
        <span className="type-small truncate text-text-muted">{caption}</span>
      </span>
      {action}
    </div>
  );
}

/** Export files: picked and checked here; the upload waits for an export-import route (gap). */
function ExportRow({ title, body, accept }: { title: string; body: string; accept: string }) {
  const input = useRef<HTMLInputElement>(null);
  const picked = (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_EXPORT_BYTES) { notify({ tone: "error", title: "That file is too large", body: "Exports up to 2 GB." }); return; }
    notify({ id: "export-import", tone: "info", title: `${title} isn't importable here yet`, body: "Your computer can't take export files yet. Codex and Claude Code sessions import below." });
  };
  return (
    <Row
      icon={MessageSquare}
      title={title}
      caption={body}
      action={(
        <>
          <input ref={input} type="file" accept={accept} hidden onChange={(event) => { picked(event.target.files?.[0]); event.target.value = ""; }} />
          <Button size="sm" variant="outline" onClick={() => input.current?.click()}>Choose file</Button>
        </>
      )}
    />
  );
}

function SessionRow({ source, title, caption, computerId, available, fixture, unavailable, onRetry }: {
  source: string; title: string; caption: string; computerId: string | null; available: boolean; fixture: boolean; unavailable: boolean; onRetry(): void;
}) {
  const [preview, setPreview] = useState<RunView | null>(null);
  const [run, setRun] = useState<RunView | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!run || run.status !== "running") return;
    const timer = setTimeout(() => {
      importsApi.get(run.id).then(setRun, (error: unknown) => console.warn("[settings] import progress unavailable", error instanceof Error ? error.message : typeof error));
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [run]);

  const start = async () => {
    if (fixture) { notify({ tone: "info", title: "Design fixture", body: "Nothing imported." }); return; }
    if (!computerId) return;
    setBusy(true);
    try { setPreview(await importsApi.create(computerId, source)); }
    catch (error: unknown) {
      console.warn("[settings] import preview failed", error instanceof Error ? error.message : typeof error);
      notify({ id: `import-${source}`, tone: "error", title: "Couldn't prepare the import", body: "Try again in a moment." });
    } finally { setBusy(false); }
  };

  const apply = async () => {
    if (!preview) return;
    const current = preview;
    setPreview(null);
    setBusy(true);
    try { setRun(await importsApi.apply(current)); }
    catch (error: unknown) {
      console.warn("[settings] import apply failed", error instanceof Error ? error.message : typeof error);
      notify({ id: `import-${source}`, tone: "error", title: "Couldn't start the import", body: "Nothing was imported. Try again." });
    } finally { setBusy(false); }
  };

  const total = preview?.items.reduce((sum, item) => sum + (item.rejected ? 0 : item.count), 0) ?? 0;
  const active = run && (run.status === "running" || run.status === "paused");
  return (
    <>
      <Row
        icon={SquareTerminal}
        title={title}
        caption={unavailable ? "This computer can't scan for sessions yet." : run ? runCaption(run) : caption}
        action={unavailable ? <Button size="sm" variant="outline" onClick={onRetry}>Retry</Button>
          : <Button size="sm" variant="outline" loading={busy || Boolean(active)} disabled={!available || run?.status === "completed"} onClick={() => void start()}>{run?.status === "completed" ? "Imported" : "Import"}</Button>}
      />
      <ConfirmDialog
        open={Boolean(preview)}
        title={`Import ${total.toLocaleString("en-US")} item${total === 1 ? "" : "s"}?`}
        description="Originals stay untouched. Name clashes keep both. You can undo each item later."
        confirmLabel="Import"
        destructive={false}
        onConfirm={() => void apply()}
        onCancel={() => setPreview(null)}
      />
    </>
  );
}
