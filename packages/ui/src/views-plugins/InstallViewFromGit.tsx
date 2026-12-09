"use client";

import { useMemo, useRef, useState } from "react";
import type { ViewInstallPreview, ViewInstallResult } from "@matrix-os/contracts/view-registry";
import { initialScopes } from "./model.js";

/** Frame 21.4: Install from Git URL, then the permissions step. The host owns the calls; failures reject with a fixed message. */
export interface InstallViewFromGitProps {
  onPreview(git: string): Promise<ViewInstallPreview>;
  onInstall(previewId: string, scopes: string[]): Promise<ViewInstallResult>;
  onInstalled?(result: ViewInstallResult): void;
}

const PRIMARY = "var(--text-primary, var(--foreground, #171717))";
const SECONDARY = "var(--text-secondary, var(--muted-foreground, #737373))";
const LINE = "var(--border-default, #e5e5e5)";
const DANGER = "var(--status-danger, #b42318)";
const GIT_HINT = /^https:\/\/(github\.com|gitlab\.com|codeberg\.org|bitbucket\.org)\//;

const message = (error: unknown) => error instanceof Error && error.message ? error.message : "Something went wrong";

export function InstallViewFromGit({ onPreview, onInstall, onInstalled }: InstallViewFromGitProps) {
  const [git, setGit] = useState("");
  const [preview, setPreview] = useState<ViewInstallPreview | null>(null);
  const [scopes, setScopes] = useState<string[]>([]);
  const [pending, setPending] = useState<"preview" | "install" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const running = useRef(false);
  const ticked = useMemo(() => new Set(scopes), [scopes]);

  async function run<T>(kind: "preview" | "install", action: () => Promise<T>): Promise<T | null> {
    if (running.current) return null;
    running.current = true;
    setPending(kind);
    setError(null);
    try {
      return await action();
    } catch (failure: unknown) {
      console.warn("[views-plugins] install step failed", failure instanceof Error ? failure.name : "UnknownError");
      setError(message(failure));
      return null;
    } finally {
      running.current = false;
      setPending(null);
    }
  }

  async function check() {
    setDone(null);
    const result = await run("preview", () => onPreview(git.trim()));
    if (result) { setPreview(result); setScopes(initialScopes(result)); }
  }

  async function install() {
    if (!preview) return;
    const result = await run("install", () => onInstall(preview.previewId, scopes));
    if (result) {
      setDone(`${preview.update ? "Updated" : "Installed"} ${preview.title}.`);
      setPreview(null);
      setGit("");
      onInstalled?.(result);
    }
  }

  return (
    <section aria-label="Install from Git URL" className="flex flex-col gap-3 rounded-lg border p-4" style={{ borderColor: LINE }}>
      <div className="flex gap-2">
        <input
          aria-label="Git URL"
          value={git}
          onChange={(event) => setGit(event.target.value)}
          placeholder="https://github.com/owner/view"
          disabled={pending !== null || preview !== null}
          className="min-w-0 flex-1 rounded-md border bg-transparent px-2 py-1 text-[13px]"
          style={{ borderColor: LINE, color: PRIMARY }}
        />
        {preview ? null : (
          <button type="button" onClick={() => { void check(); }} disabled={pending !== null || !GIT_HINT.test(git.trim())}
            className="rounded-md border px-3 py-1 text-[13px] disabled:opacity-50" style={{ borderColor: LINE, color: PRIMARY }}>
            {pending === "preview" ? "Checking…" : "Check"}
          </button>
        )}
      </div>
      <p className="text-[12px]" style={{ color: SECONDARY }}>
        From github.com, gitlab.com, codeberg.org or bitbucket.org. The repository must include its built files.
      </p>
      {error ? <p role="alert" className="text-[13px]" style={{ color: DANGER }}>{error}</p> : null}
      {done ? <p role="status" className="text-[13px]" style={{ color: PRIMARY }}>{done}</p> : null}
      {preview ? (
        <PreviewPanel preview={preview} ticked={ticked} pending={pending}
          onTick={(scope, on) => setScopes((current) => on ? [...current, scope] : current.filter((value) => value !== scope))}
          onInstall={() => { void install(); }} onCancel={() => { setPreview(null); setError(null); }} />
      ) : null}
    </section>
  );
}

function PreviewPanel({ preview, ticked, pending, onTick, onInstall, onCancel }: {
  preview: ViewInstallPreview; ticked: ReadonlySet<string>; pending: "preview" | "install" | null;
  onTick(scope: string, on: boolean): void; onInstall(): void; onCancel(): void;
}) {
  return (
    <div className="flex flex-col gap-2" aria-label={`Install ${preview.title}`}>
      <div className="text-[14px] font-semibold" style={{ color: PRIMARY }}>{preview.title}</div>
      <div className="text-[12px]" style={{ color: SECONDARY }}>
        {preview.update ? `Update from v${preview.update.fromVersion} · ` : ""}{preview.publisher} · v{preview.version} · commit {preview.sha.slice(0, 12)} · {preview.views.length} {preview.views.length === 1 ? "view" : "views"}
      </div>
      {preview.permissions.length === 0 ? (
        <p className="text-[13px]" style={{ color: SECONDARY }}>It asks for no permissions.</p>
      ) : (
        <ul className="flex flex-col gap-1" aria-label="Permissions">
          {preview.permissions.map((permission) => (
            <li key={permission.scope}>
              <label className="flex items-center gap-2 text-[13px]" style={{ color: PRIMARY }}>
                <input type="checkbox" checked={ticked.has(permission.scope)} onChange={(event) => onTick(permission.scope, event.target.checked)} />
                {permission.title}
                {preview.update && permission.granted !== true ? <span className="text-[12px]" style={{ color: DANGER }}>· new</span> : null}
                {permission.risky ? <span className="text-[12px]" style={{ color: SECONDARY }}>· asks you again at first use</span> : null}
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <button type="button" onClick={onInstall} disabled={pending !== null}
          className="rounded-md px-3 py-1 text-[13px] disabled:opacity-50" style={{ background: PRIMARY, color: "var(--background, #ffffff)" }}>
          {pending === "install" ? "Installing…" : preview.update ? "Update" : "Install"}
        </button>
        <button type="button" onClick={onCancel} disabled={pending !== null}
          className="rounded-md border px-3 py-1 text-[13px]" style={{ borderColor: LINE, color: PRIMARY }}>
          Cancel
        </button>
      </div>
    </div>
  );
}
