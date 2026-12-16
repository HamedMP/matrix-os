/**
 * app.window and app.live. Apps run only in the host's sandboxed frame (AGENTS.md
 * → Shell App Data Contract: srcdoc iframe, null origin, `window.MatrixOS`
 * bridge), which this package cannot import. The host passes its app renderer
 * through `AppFrameProvider`; the shell's is `AppViewer` with the app's path.
 * Without a renderer, or for a slug the gateway would refuse, the blocks draw a
 * placeholder and never ask anyone to load the app.
 */
import type { CSSProperties } from "react";
import { appLiveManifest, appWindowManifest } from "../manifests/frames.js";
import { defineBlock } from "../manifest.js";
import { label, quiet, surface } from "../styles.js";
import { AppIcon } from "./AppIcon.js";
import { useHostedApp } from "./frame-context.js";

const iconButton: CSSProperties = { minWidth: 44, minHeight: 44, display: "grid", placeItems: "center", padding: 0, border: 0, background: "transparent", color: "var(--mu)", font: "inherit", fontSize: 16, cursor: "pointer" };

function Placeholder({ slug, name }: { slug: string; name: string }) {
  return (
    <div data-app-frame="placeholder" style={{ display: "grid", placeItems: "center", alignContent: "center", gap: "var(--space)", height: "100%", minHeight: 120, textAlign: "center" }}>
      <AppIcon slug={slug} name={name} size={40} />
      <p style={quiet}>Opens in Matrix</p>
    </div>
  );
}

export const appWindow = defineBlock({
  manifest: appWindowManifest,
  Component: ({ node, data, emit }) => {
    const { app, hosted } = useHostedApp(data.app, "window");
    const payload = { slug: app.slug };
    return (
      <section aria-label={app.name} style={{ ...surface, padding: 0, display: "flex", flexDirection: "column", height: "100%", minHeight: 240, overflow: "hidden" }}>
        <header style={{ display: "flex", alignItems: "center", gap: "var(--space)", minHeight: 44, padding: "0 4px 0 calc(var(--space) * 1.5)", borderBottom: "1px solid var(--ln)" }}>
          <AppIcon slug={app.slug} name={app.name} size={16} />
          <span style={{ flex: 1, minWidth: 0, fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{app.name}</span>
          {node.actions?.open && app.safe ? (
            <button type="button" aria-label={`Open ${app.name}`} onClick={() => emit("open", payload)} style={iconButton}>⊞</button>
          ) : null}
          {node.actions?.close ? (
            <button type="button" aria-label={`Close ${app.name}`} onClick={() => emit("close", payload)} style={iconButton}>×</button>
          ) : null}
        </header>
        <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
          {hosted ? <div data-app-frame="host" style={{ position: "absolute", inset: 0 }}>{hosted}</div> : <Placeholder slug={app.slug} name={app.name} />}
        </div>
      </section>
    );
  },
});

export const appLive = defineBlock({
  manifest: appLiveManifest,
  Component: ({ node, data, emit }) => {
    const { app, hosted } = useHostedApp(data.app, "live");
    const heading = (
      <>
        <AppIcon slug={app.slug} name={app.name} size={24} />
        <span style={{ flex: 1, minWidth: 0, textAlign: "start" }}>{app.name}</span>
        {hosted ? <span style={{ ...label, fontSize: 12, fontFamily: "ui-monospace, monospace" }}>live</span> : null}
      </>
    );
    const row: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space)", minHeight: 44, width: "100%", padding: 0, border: 0, background: "transparent", color: "var(--tx)", font: "inherit", fontSize: 15 };
    return (
      <article aria-label={app.name} style={{ ...surface, display: "grid", gap: "var(--space)" }}>
        {node.actions?.open && app.safe ? (
          <button type="button" aria-label={`Open ${app.name}`} onClick={() => emit("open", { slug: app.slug })} style={{ ...row, cursor: "pointer" }}>{heading}</button>
        ) : (
          <div style={row}>{heading}</div>
        )}
        {hosted ? <div data-app-frame="host" style={{ minHeight: 96, position: "relative" }}>{hosted}</div> : <div data-app-frame="placeholder" />}
      </article>
    );
  },
});
