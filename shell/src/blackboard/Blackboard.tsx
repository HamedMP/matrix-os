"use client";

/**
 * The blackboard screen (slice of spec 2797 stage 5): an empty board with the
 * composer and three quiet suggestions; once a view exists, the view with the
 * composer resting at the bottom, where talking changes that view. Behind the
 * `blackboard-shell` flag. Selection, versions, voice and safe mode come later.
 */
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { BlackboardView, Space } from "@matrix-os/contracts/blackboard";
import { useFeatureFlag, type FeatureFlagSource } from "@matrix-os/ui/feature-flags";
import { BlockThemeProvider } from "@matrix-os/blocks";
import { BLACKBOARD_FLAG } from "./flag";
import { ViewRenderer, type SourceResults } from "./ViewRenderer";

const TIMEOUT_MS = 10_000;
const COMPOSE_TIMEOUT_MS = 95_000;
const SUGGESTIONS = ["Show my apps and what I use most", "Watch my coding agents", "Plan my week"];
/** Server messages the owner may see verbatim; anything else becomes the generic one. */
const KNOWN_ERRORS = new Set([
  "Matrix could not build that view. Try saying it another way.",
  "Matrix could not reach your AI model. Check AI providers in Settings.",
  "Matrix is already working on this. Try again in a moment.",
  "No AI model is ready. Connect one in Settings → Agents & providers.",
]);
const WORKING_NOTE = "Matrix is building your view…";
// A pulse for the working state; reduced motion keeps it still.
const PULSE_CSS = "@keyframes bb-pulse{0%,100%{opacity:.35;transform:scale(.85)}50%{opacity:1;transform:scale(1)}}@media (prefers-reduced-motion:reduce){[data-bb-pulse]{animation:none!important}}";
const GENERIC_ERROR = "Something went wrong. Try again.";

interface Loaded {
  space: Space;
  view: BlackboardView | null;
  results: SourceResults | null;
}

async function getJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init, signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "content-type": "application/json", ...init.headers } });
  if (!response.ok) throw new Error(`Blackboard request failed (${response.status})`);
  return (await response.json()) as T;
}

/** Loads the space, its home view and that view's data. Throws on any failed request. */
async function loadBoard(gatewayUrl: string, onView: (loaded: Loaded) => void): Promise<void> {
  const { space } = await getJson<{ space: Space }>(`${gatewayUrl}/api/blackboard/space`);
  if (!space.home) {
    onView({ space, view: null, results: null });
    return;
  }
  const { view } = await getJson<{ view: BlackboardView }>(`${gatewayUrl}/api/blackboard/views/${space.home}`);
  onView({ space, view, results: null });
  const { results } = await getJson<{ results: SourceResults }>(`${gatewayUrl}/api/blackboard/views/${space.home}/data`, { method: "POST", body: "{}" });
  onView({ space, view, results });
}

type ComposeOutcome = { ok: true; summary: string | null } | { ok: false; error: string };

/** One compose turn. Never throws: every failure becomes a message the owner may see. */
async function requestCompose(gatewayUrl: string, text: string, viewId: string | undefined): Promise<ComposeOutcome> {
  try {
    const response = await fetch(`${gatewayUrl}/api/blackboard/compose`, {
      method: "POST",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, ...(viewId ? { viewId } : {}) }),
      signal: AbortSignal.timeout(COMPOSE_TIMEOUT_MS),
    });
    const body: unknown = await response.json();
    if (!response.ok) return { ok: false, error: safeError(body) };
    const summary = (body as { summary?: unknown }).summary;
    return { ok: true, summary: typeof summary === "string" ? summary.slice(0, 120) : null };
  } catch (error) {
    console.warn("[blackboard] compose failed:", error instanceof Error ? error.name : "unknown");
    return { ok: false, error: GENERIC_ERROR };
  }
}

function safeError(body: unknown): string {
  const message = typeof body === "object" && body !== null ? (body as { error?: unknown }).error : undefined;
  return typeof message === "string" && KNOWN_ERRORS.has(message) ? message : GENERIC_ERROR;
}

/** `chrome` renders inside the themed board, so host controls read the owner's theme tokens. */
export function Blackboard({ gatewayUrl, featureFlags, chrome }: { gatewayUrl: string; featureFlags?: FeatureFlagSource; chrome?: ReactNode }) {
  const enabled = useFeatureFlag(featureFlags, BLACKBOARD_FLAG);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [width, setWidth] = useState(1024);

  const load = useCallback(() => loadBoard(gatewayUrl, setLoaded).then(
    () => undefined,
    (loadError: unknown) => {
      console.warn("[blackboard] load failed:", loadError instanceof Error ? loadError.name : "unknown");
      setError(GENERIC_ERROR);
    },
  ), [gatewayUrl]);

  useEffect(() => {
    if (enabled === true) void load();
  }, [enabled, load]);

  useEffect(() => {
    const measure = () => setWidth(Math.min(window.innerWidth - 48, 1120));
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  const compose = async (words: string) => {
    if (!words.trim() || busy) return;
    setBusy(true);
    setError(null);
    setNote(null);
    await requestCompose(gatewayUrl, words, loaded?.view?.id)
      .then(async (outcome) => {
        if (!outcome.ok) {
          setError(outcome.error);
          return;
        }
        setText("");
        setNote(outcome.summary);
        await load();
      })
      .finally(() => setBusy(false));
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void compose(text);
  };

  if (enabled === null) return null;
  if (!enabled) return <p style={{ padding: 32 }}>The blackboard is not available.</p>;

  const empty = loaded !== null && loaded.view === null;
  return (
    <BlockThemeProvider theme={loaded?.space.theme ?? { preset: "night" }}>
      <main style={{ minHeight: "100vh", display: "grid", gridTemplateRows: empty ? "1fr" : "1fr auto", padding: 24, paddingTop: chrome ? 64 : 24, boxSizing: "border-box" }}>
        {chrome}
        {loaded?.view ? (
          <section aria-label={loaded.view.name} style={{ width: "100%", maxWidth: 1120, margin: "0 auto", paddingBottom: 120 }}>
            <ViewRenderer view={loaded.view} results={loaded.results} width={width} />
          </section>
        ) : null}
        <Composer empty={empty} text={text} onText={setText} busy={busy} note={note} error={error} onSubmit={submit} onSuggestion={(words) => void compose(words)} />
      </main>
    </BlockThemeProvider>
  );
}

interface ComposerProps {
  empty: boolean;
  text: string;
  onText(text: string): void;
  busy: boolean;
  note: string | null;
  error: string | null;
  onSubmit(event: FormEvent<HTMLFormElement>): void;
  onSuggestion(words: string): void;
}

/** The composer: protected core (spec 2797), always on screen, never themed away. */
function Composer({ empty, text, onText, busy, note, error, onSubmit, onSuggestion }: ComposerProps) {
  return (
    <form
      onSubmit={onSubmit}
      style={{
        position: empty ? "static" : "fixed",
        alignSelf: "center",
        justifySelf: "center",
        bottom: 24,
        left: "50%",
        transform: empty ? undefined : "translateX(-50%)",
        width: "min(640px, calc(100vw - 48px))",
        display: "grid",
        gap: 12,
      }}
    >
      <style>{PULSE_CSS}</style>
      {busy ? (
        <p role="status" style={{ margin: "0 auto", display: "flex", alignItems: "center", gap: 8, padding: "6px 14px", borderRadius: 16, background: "var(--s2)", border: "1px solid var(--ln)", fontSize: 14, color: "var(--mu)" }}>
          <span data-bb-pulse aria-hidden style={{ width: 8, height: 8, borderRadius: 4, background: "var(--ac)", animation: "bb-pulse 1.2s ease-in-out infinite" }} />
          {WORKING_NOTE}
        </p>
      ) : null}
      {note && !busy ? <p role="status" style={{ margin: "0 auto", padding: "6px 14px", borderRadius: 16, background: "var(--s2)", border: "1px solid var(--ln)", fontSize: 14, textAlign: "center", color: "var(--mu)" }}>{note}</p> : null}
      {error ? <p role="alert" style={{ margin: "0 auto", padding: "6px 14px", borderRadius: 16, background: "var(--s2)", border: "1px solid var(--ln)", fontSize: 14, textAlign: "center", color: "var(--er)" }}>{error}</p> : null}
      <div style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 56, padding: "0 8px 0 20px", borderRadius: 32, background: "var(--glass)", border: "1px solid var(--ln2)", boxShadow: "var(--float)" }}>
        <input
          aria-label="Tell Matrix what you want"
          value={text}
          onChange={(event) => onText(event.target.value)}
          placeholder="Tell Matrix what you want"
          readOnly={busy}
          maxLength={8000}
          style={{ flex: 1, minHeight: 44, background: "transparent", border: 0, outline: "none", color: "var(--tx)", font: "inherit", fontSize: 17 }}
        />
        <button
          type="submit"
          aria-label={busy ? "Matrix is working" : "Send"}
          disabled={busy || !text.trim()}
          style={{ width: 44, height: 44, display: "grid", placeItems: "center", border: 0, borderRadius: 22, background: "transparent", cursor: busy || !text.trim() ? "default" : "pointer", padding: 0 }}
        >
          <span
            aria-hidden
            data-bb-pulse
            style={{ width: 28, height: 28, borderRadius: 14, background: "var(--ac)", opacity: busy || text.trim() ? 1 : 0.45, animation: busy ? "bb-pulse 1.2s ease-in-out infinite" : undefined }}
          />
        </button>
      </div>
      {empty ? (
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 8 }}>
          {SUGGESTIONS.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              disabled={busy}
              onClick={() => onSuggestion(suggestion)}
              style={{ minHeight: 44, padding: "0 16px", borderRadius: 22, border: "1px solid var(--ln)", background: "transparent", color: "var(--mu)", font: "inherit", fontSize: 14, cursor: "pointer" }}
            >
              {suggestion}
            </button>
          ))}
        </div>
      ) : null}
    </form>
  );
}
