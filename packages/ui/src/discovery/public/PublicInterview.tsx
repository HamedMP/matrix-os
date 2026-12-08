import { useEffect, useMemo, useState } from "react";
import { Mail } from "lucide-react";
import { RespondentFlow } from "../respond/RespondentFlow.js";
import { publicLinkTransport } from "../respond/transport.js";

type LinkState = { state: "active" | "paused" | "expired"; verified: boolean };

/** 78.4 Join on `/talk/<slug>`: email code, then the consent card and the interview (spec 2790 R6, R7, R10). */
export function PublicInterview({ slug, baseUrl = "", now = Date.now }: { slug: string; baseUrl?: string; now?: () => number }) {
  const [link, setLink] = useState<LinkState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const transport = useMemo(() => publicLinkTransport({ baseUrl, slug }), [baseUrl, slug]);
  const root = `${baseUrl.replace(/\/$/, "")}/api/discovery/public/${encodeURIComponent(slug)}`;

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- one bounded probe of the link state when the page opens; this public page has no data-fetching layer
  useEffect(() => {
    const controller = new AbortController();
    fetch(root, { credentials: "include", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) })
      .then(async (response): Promise<LinkState> => {
        if (response.status === 404) return { state: "expired", verified: false };
        if (!response.ok) throw new Error(`link status ${response.status}`);
        const body = (await response.json()) as Partial<LinkState>;
        return body.state ? { state: body.state, verified: Boolean(body.verified) } : { state: "expired", verified: false };
      })
      .then((next) => {
        if (!controller.signal.aborted) setLink(next);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          console.warn("[discover] link status failed", cause instanceof Error ? cause.name : "UnknownError");
          setError("This interview is not reachable right now. Try again in a minute.");
        }
      });
    return () => controller.abort();
  }, [root]);

  if (error) return <PublicShell><p className="mdisc-error" role="alert">{error}</p></PublicShell>;
  if (!link) return <PublicShell />;
  if (link.state === "expired") return <PublicShell><Notice title="This link has expired" body="Ask the person who sent it for a new one." /></PublicShell>;
  if (link.state === "paused") return <PublicShell><Notice title="This interview is paused" body="The organiser paused it for now. Try again later." /></PublicShell>;
  if (!link.verified) return <PublicShell><EmailCodeGate root={root} onVerified={() => setLink({ ...link, verified: true })} /></PublicShell>;
  return <PublicShell><RespondentFlow transport={transport} voiceAvailable={false} now={now} /></PublicShell>;
}

function PublicShell({ children }: { children?: React.ReactNode }) {
  // The frame is the width container for Discover's narrow layout (here, the page width).
  return <div className="mdisc-frame"><div className="mdisc-root mdisc-public"><main className="mdisc-main"><div className="mdisc-scroll">{children}</div></main></div></div>;
}

function Notice({ title, body }: { title: string; body: string }) {
  return <section className="mdisc-card mdisc-consent"><h2>{title}</h2><p className="mdisc-muted">{body}</p></section>;
}

/** 6-digit email code (10 min, 5 attempts). The answer never says whether an address was invited. */
function EmailCodeGate({ root, onVerified }: { root: string; onVerified: () => void }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const post = async (path: string, body: unknown) => fetch(`${root}${path}`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await post("/verify", { email });
      if (response.status === 429) setError("Too many tries. Wait a minute and try again.");
      else if (!response.ok) setError("That did not work. Check the address and try again.");
      else setSent(true);
    } catch (cause: unknown) {
      console.warn("[discover] code request failed", cause instanceof Error ? cause.name : "UnknownError");
      setError("This interview is not reachable right now. Try again in a minute.");
    } finally {
      setBusy(false);
    }
  };
  const verify = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await post("/code", { email, code });
      if (response.ok) onVerified();
      else setError("That code did not work. Check it, or ask for a new one.");
    } catch (cause: unknown) {
      console.warn("[discover] code check failed", cause instanceof Error ? cause.name : "UnknownError");
      setError("This interview is not reachable right now. Try again in a minute.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="mdisc-card mdisc-consent" aria-labelledby="mdisc-join-title">
      <Mail size={22} aria-hidden="true" />
      <h2 id="mdisc-join-title">Join the interview</h2>
      <p className="mdisc-muted">We send a 6-digit code to your email so only you can answer. Nothing is recorded yet.</p>
      {!sent ? (
        <form className="mdisc-inline-add" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <input type="email" aria-label="Your email" autoComplete="email" value={email} maxLength={254} placeholder="you@company.com" onChange={(e) => setEmail(e.target.value)} />
          <button type="submit" className="mdisc-button mdisc-button-dark" disabled={busy || !email.includes("@")}>Send code</button>
        </form>
      ) : (
        <form className="mdisc-inline-add" onSubmit={(e) => { e.preventDefault(); void verify(); }}>
          <input inputMode="numeric" aria-label="6-digit code" autoComplete="one-time-code" value={code} maxLength={6} placeholder="123456" onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
          <button type="submit" className="mdisc-button mdisc-button-dark" disabled={busy || code.length !== 6}>Continue</button>
          <button type="button" className="mdisc-link" onClick={() => { setSent(false); setCode(""); }}>Use another email</button>
        </form>
      )}
      {sent && !error ? <p className="mdisc-muted" role="status">If this link is meant for {email}, a code is on its way. It works for 10 minutes.</p> : null}
      {error ? <p className="mdisc-error" role="alert">{error}</p> : null}
    </section>
  );
}
