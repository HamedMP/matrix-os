import { useState, type CSSProperties } from "react";
import { ACCESS_REQUEST_MESSAGE_MAX, type AppViewer } from "@matrix-os/contracts";
import { Button } from "../Button.js";

/**
 * Frames L9.2 Shared app · viewer's first open (3186:135519) and L9.4 Access removed
 * (3186:136510), spec 2789 R-22, R-25. A non-member sees one generic card that names
 * neither the org nor whether the app exists.
 */

const card: CSSProperties = {
  width: "min(420px, calc(100vw - 32px))", padding: 24, border: "1px solid var(--matrix-border)",
  borderRadius: "var(--matrix-radius-lg, 12px)", background: "var(--matrix-card, var(--matrix-bg))", color: "var(--matrix-fg)", fontFamily: "var(--matrix-font-sans)",
};
const muted: CSSProperties = { color: "var(--matrix-muted-fg)", fontSize: 13, margin: 0 };

function Frame({ children }: { children: React.ReactNode }) {
  return <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "var(--matrix-bg)" }}><div style={card}>{children}</div></div>;
}

function formatWhen(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "recently" : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

function RequestForm({ onRequest }: { onRequest(message: string): Promise<boolean> }) {
  const [message, setMessage] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  if (state === "sent") return <p role="status" style={{ ...muted, marginTop: 14 }}>Request sent. The owner will see it in their inbox.</p>;
  return (
    <form style={{ marginTop: 14, display: "grid", gap: 8 }} onSubmit={(event) => {
      event.preventDefault();
      setState("sending");
      onRequest(message.trim())
        .then((ok) => setState(ok ? "sent" : "failed"))
        .catch((error: unknown) => {
          console.warn("[team] access request failed", error instanceof Error ? error.name : "UnknownError");
          setState("failed");
        });
    }}>
      <textarea value={message} maxLength={ACCESS_REQUEST_MESSAGE_MAX} onChange={(event) => setMessage(event.target.value)} rows={3}
        placeholder="Add a note (optional)" aria-label="Note to the owner"
        style={{ resize: "vertical", padding: 8, border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-md)", background: "transparent", color: "inherit", fontSize: 13 }} />
      {state === "failed" ? <p role="alert" style={muted}>Couldn't send the request. Try again.</p> : null}
      <Button type="submit" disabled={state === "sending"}>Request access</Button>
    </form>
  );
}

export function ViewerCard({ viewer, onOpen, onRequest }: {
  viewer: AppViewer | "loading" | "failed";
  onOpen(path: string): void;
  onRequest(message: string): Promise<boolean>;
}) {
  if (viewer === "loading") return <Frame><p role="status" style={muted}>Loading…</p></Frame>;
  if (viewer === "failed") return <Frame><h1 style={{ fontSize: 18, margin: "0 0 6px" }}>Couldn't load this app</h1><p style={muted}>Try again in a moment.</p></Frame>;
  if (viewer.state === "no_access") {
    return <Frame><h1 style={{ fontSize: 18, margin: "0 0 6px" }}>You don't have access to this app</h1><p style={muted}>Ask the person who sent you the link to share it with you.</p></Frame>;
  }
  if (viewer.state === "owner") {
    return <Frame><h1 style={{ fontSize: 18, margin: "0 0 6px" }}>{viewer.appName}</h1><p style={muted}>This is your app. It isn't shared with {viewer.organizationName} right now; open it from your Desktop and use Share to turn sharing back on.</p></Frame>;
  }
  if (viewer.state === "open") {
    return (
      <Frame>
        <h1 style={{ fontSize: 18, margin: "0 0 6px" }}>{viewer.appName}</h1>
        <p style={muted}>{viewer.level === "Owner" ? `Your app, shared with ${viewer.organizationName}.` : `${viewer.sharedBy} shared this with ${viewer.organizationName}.`}</p>
        {/* No level until the owner's computer has published it; never promise "Can use". */}
        {viewer.level ? <p style={{ ...muted, marginTop: 8 }}>Your access: {viewer.level}</p> : null}
        <div style={{ marginTop: 16 }}><Button onClick={() => onOpen(viewer.openPath)}>Open</Button></div>
      </Frame>
    );
  }
  return (
    <Frame>
      <h1 style={{ fontSize: 18, margin: "0 0 6px" }}>{viewer.removed ? "Access removed" : viewer.appName}</h1>
      {viewer.removed ? (
        <>
          <p style={muted}>{viewer.removed.by} stopped sharing {viewer.appName} with {viewer.organizationName} · {formatWhen(viewer.removed.at)}</p>
          <p style={{ ...muted, marginTop: 8 }}>Anything you exported stays yours.</p>
        </>
      ) : <p style={muted}>{viewer.sharedBy} hasn't shared this with {viewer.organizationName} right now.</p>}
      {viewer.pendingRequest
        ? <p role="status" style={{ ...muted, marginTop: 14 }}>{viewer.pendingRequest.state === "approving"
          // Approved, but access exists only once the owner's share with the organization is on.
          ? `${viewer.sharedBy} allowed your request. You can open it as soon as sharing with ${viewer.organizationName} is back on.`
          : `You asked for access ${formatWhen(viewer.pendingRequest.createdAt)}. The owner hasn't answered yet.`}</p>
        : <RequestForm onRequest={onRequest} />}
    </Frame>
  );
}
