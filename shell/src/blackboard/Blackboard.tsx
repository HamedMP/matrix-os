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
import { Composer } from "./Composer";
import { BLACKBOARD_CSS, BLACKBOARD_STYLE_ID } from "./styles";

const TIMEOUT_MS = 10_000;
const COMPOSE_TIMEOUT_MS = 180_000;
const SUGGESTIONS = ["show my apps and what I use most", "watch my coding agents", "plan my week"] as const;
/** Widest a view is drawn (design: Home, 1240 on a 1440 board). */
const VIEW_MAX_WIDTH = 1240;
/** Server messages the owner may see verbatim; anything else becomes the generic one. */
const KNOWN_ERRORS = new Set([
  "Matrix could not build that view. Try saying it another way.",
  "Matrix could not reach your AI model. Check AI providers in Settings.",
  "Matrix is already working on this. Try again in a moment.",
  "No AI model is ready. Connect one in Settings → Agents & providers.",
]);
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
const COMPOSE_POLL_MS = 1_500;
const REQUEST_TIMEOUT_MS = 10_000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Starts a compose turn, then polls it: the platform proxy ends requests after
 * 30 s and a model turn can take longer. Gives up after COMPOSE_TIMEOUT_MS.
 */
async function requestCompose(gatewayUrl: string, text: string, viewId: string | undefined, pollMs: number): Promise<ComposeOutcome> {
  try {
    const response = await fetch(`${gatewayUrl}/api/blackboard/compose`, {
      method: "POST",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, ...(viewId ? { viewId } : {}) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const started: unknown = await response.json();
    if (!response.ok) return { ok: false, error: safeError(started) };
    const turnId = (started as { turnId?: unknown }).turnId;
    if (typeof turnId !== "string" || !/^ct_[a-f0-9]{24}$/.test(turnId)) return { ok: false, error: GENERIC_ERROR };
    const deadline = Date.now() + COMPOSE_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await delay(pollMs);
      const polled = await fetch(`${gatewayUrl}/api/blackboard/compose/${turnId}`, { cache: "no-store", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      const state: unknown = await polled.json();
      if (!polled.ok) return { ok: false, error: safeError(state) };
      const status = (state as { status?: unknown }).status;
      if (status === "running") continue;
      if (status === "failed") return { ok: false, error: safeError(state) };
      const summary = (state as { summary?: unknown }).summary;
      return { ok: true, summary: typeof summary === "string" ? summary.slice(0, 120) : null };
    }
    return { ok: false, error: GENERIC_ERROR };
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
/** `pollMs` is for tests; the shell uses the default. */
export function Blackboard({ gatewayUrl, featureFlags, chrome, pollMs = COMPOSE_POLL_MS }: { gatewayUrl: string; featureFlags?: FeatureFlagSource; chrome?: ReactNode; pollMs?: number }) {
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
    // Matches the board's side padding: 16px a side on phones, 24px above 640px.
    const measure = () => setWidth(Math.min(window.innerWidth - (window.innerWidth <= 640 ? 32 : 48), VIEW_MAX_WIDTH));
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  const compose = async (words: string) => {
    if (!words.trim() || busy) return;
    setBusy(true);
    setError(null);
    setNote(null);
    await requestCompose(gatewayUrl, words, loaded?.view?.id, pollMs)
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
      <style href={BLACKBOARD_STYLE_ID} precedence="medium">{BLACKBOARD_CSS}</style>
      <main className="bb-board" data-empty={empty || undefined}>
        {chrome}
        {loaded?.view ? (
          <section aria-label={loaded.view.name} className="bb-view">
            <ViewRenderer view={loaded.view} results={loaded.results} width={width} />
          </section>
        ) : null}
        <div className="bb-scrim" aria-hidden />
        <Composer
          empty={empty}
          suggestions={SUGGESTIONS}
          text={text}
          onText={setText}
          busy={busy}
          note={note}
          error={error}
          onSubmit={submit}
          onSuggestion={(words) => void compose(words)}
        />
      </main>
    </BlockThemeProvider>
  );
}

