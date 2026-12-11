"use client";

import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from "react";
import {
  WAITLIST_USE_CASES,
  WAITLIST_USE_CASE_LABELS,
  type FreeCapacity,
  type HoldClaimResponse,
  type WaitlistEntry,
  type WaitlistUseCase,
} from "@matrix-os/contracts/growth";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { RecipeRabbit } from "../chat-agents/RecipeRabbit.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { GrowthClientError, type GrowthClient } from "./growth-client.js";
import { deriveWaitlistView, type WaitlistView } from "./waitlist-view.js";
import { ClaimHoldCard } from "./ClaimHoldCard.js";
import { useOnline } from "./use-online.js";

/**
 * 81.1 "Free plan at capacity · join the waitlist" (Figma `3209:183576`, spec
 * 2793 R-WL-1..4). Mounted by WS-15's `FreeOfferSlot` when the Free card's
 * region is full or closed. Join is not optimistic: a position must be true,
 * so the button shows a pending state until the platform answers.
 */
export interface WaitlistCardProps {
  client: GrowthClient;
  region?: string;
  /** "Start now on your own machines · free" (L3.1 / own machine flow). */
  onStartOwnMachines?: () => void;
  /** "Skip the line with Starter" (WS-15 checkout). */
  onUpgradeStarter?: () => void;
  /** Reports joins to the host (e.g. to refresh the journey). */
  onJoined?: (entry: WaitlistEntry) => void;
  /** After an in-app claim (81.2): start the free provisioning (L4.3). */
  onClaimed?: (result: HoldClaimResponse) => void;
}

const SKELETON_DELAY_MS = 150;

const styles = {
  card: {
    width: "100%", maxWidth: 446, boxSizing: "border-box", padding: 28, display: "flex", flexDirection: "column", gap: 16,
    background: "var(--matrix-card)", color: "var(--matrix-card-fg, var(--matrix-fg))",
    border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-lg)",
    fontFamily: "var(--matrix-font-sans)",
  },
  title: { margin: 0, fontSize: "1.125rem", fontWeight: 600, lineHeight: 1.3 },
  lead: { margin: 0, fontSize: "0.875rem", lineHeight: 1.45, color: "var(--matrix-muted-fg, var(--matrix-fg))", opacity: 0.8 },
  position: { display: "flex", alignItems: "center", gap: 16, minHeight: 64 },
  positionTitle: { margin: 0, fontSize: "1rem", fontWeight: 600 },
  positionSub: { margin: "4px 0 0", fontSize: "0.8125rem", opacity: 0.7 },
  label: { display: "block", fontSize: "0.8125rem", fontWeight: 500, marginBottom: 6 },
  /** Read-only look on top of the shared Input. */
  email: { background: "var(--matrix-muted)" },
  divider: { display: "flex", alignItems: "center", gap: 12, fontSize: "0.75rem", opacity: 0.6 },
  rule: { flex: 1, height: 1, background: "var(--matrix-border)" },
  footer: { margin: 0, fontSize: "0.8125rem" },
  link: {
    background: "none", border: "none", padding: 0, font: "inherit", fontWeight: 500, color: "var(--matrix-fg)",
    cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 2,
  },
  skeleton: { display: "inline-block", width: 140, height: 16, borderRadius: 4, background: "var(--matrix-muted)" },
  error: { margin: 0, fontSize: "0.8125rem", color: "var(--matrix-destructive)" },
} satisfies Record<string, CSSProperties>;

function errorCodeOf(error: unknown): string {
  return error instanceof GrowthClientError ? error.code : "unavailable";
}

function useWaitlistState(client: GrowthClient, region: string | undefined, onJoined?: (entry: WaitlistEntry) => void) {
  const [capacity, setCapacity] = useState<FreeCapacity | null>(null);
  const [entry, setEntry] = useState<WaitlistEntry | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // Bumped on every load, so a join answered for an earlier region or client is ignored.
  const generation = useRef(0);

  useEffect(() => {
    let cancelled = false;
    generation.current += 1;
    // A new region or client starts from nothing: never show or join the previous one.
    setCapacity(null);
    setEntry(null);
    setLoadError(null);
    setJoinError(null);
    setPending(false);
    const timer = setTimeout(() => { if (!cancelled) setShowSkeleton(true); }, SKELETON_DELAY_MS);
    Promise.all([client.getFreeCapacity(region ? { region } : {}), client.getMyWaitlist()])
      .then(([nextCapacity, mine]) => {
        if (cancelled) return;
        setCapacity(nextCapacity);
        setEntry(mine.entries.find((item) => item.region.id === nextCapacity.region.id) ?? null);
        setLoadError(null);
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(errorCodeOf(error) === "unavailable" ? "capacity_unavailable" : errorCodeOf(error));
      })
      .finally(() => {
        clearTimeout(timer);
        if (!cancelled) setShowSkeleton(false);
      });
    return () => { cancelled = true; clearTimeout(timer); };
  }, [client, region, reloadKey]);

  const waitingRegion = entry?.status === "waiting" ? entry.region.id : undefined;
  const online = useOnline();
  const wasOnline = useRef(online);
  useEffect(() => {
    const reconnected = online && !wasOnline.current;
    wasOnline.current = online;
    if (!online || !waitingRegion) return;
    let active = true;
    let pending = false;
    let nextAt = 0;
    const refresh = async () => {
      if (pending || document.hidden || Date.now() < nextAt) return;
      pending = true;
      nextAt = Date.now() + 10_000;
      try {
        const mine = await client.getMyWaitlist();
        if (active) setEntry(mine.entries.find(item => item.region.id === waitingRegion) ?? null);
      } catch (error: unknown) {
        // Keep the joined card visible while a background read is unavailable.
        if (active && error instanceof GrowthClientError && error.code === "unauthorized") setLoadError(error.code);
      } finally { pending = false; }
    };
    const timer = setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    if (reconnected) void refresh();
    return () => { active = false; clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [client, online, region, waitingRegion]);

  const join = useCallback(async (useCase: WaitlistUseCase) => {
    if (!capacity || pending) return;
    const startedIn = generation.current;
    setPending(true);
    setJoinError(null);
    try {
      const joined = await client.joinWaitlist({ region: capacity.region.id, useCase });
      if (!mounted.current || startedIn !== generation.current) return;
      setEntry(joined);
      onJoined?.(joined);
    } catch (error: unknown) {
      // A join answered for an earlier region or client never touches the current card.
      if (mounted.current && startedIn === generation.current) setJoinError(errorCodeOf(error));
    } finally {
      // Always settle the flag; a stale join leaves a newer join's flag alone.
      if (mounted.current) setPending((current) => (startedIn === generation.current ? false : current));
    }
  }, [capacity, client, onJoined, pending]);

  return {
    entry,
    view: deriveWaitlistView({ capacity, entry, errorCode: loadError }),
    joinError, pending, showSkeleton, join, reload: () => setReloadKey((key) => key + 1),
  };
}

export function WaitlistCard({ client, region, onStartOwnMachines, onUpgradeStarter, onJoined, onClaimed }: WaitlistCardProps) {
  const state = useWaitlistState(client, region, onJoined);
  const titleId = useId();
  const hold = state.entry?.hold;
  if (hold && state.entry) {
    // An invited owner reaches 81.2 in-app even when no invite email was sent (Q14).
    const { useCase } = state.entry;
    return (
      <ClaimHoldCard
        client={client}
        hold={hold}
        claim={{ region: hold.region.id }}
        onClaimed={(result) => onClaimed?.(result)}
        onJoinAgain={() => { void state.join(useCase); }}
        joiningAgain={state.pending}
        joinAgainError={state.joinError ? joinErrorMessage(state.joinError) : null}
      />
    );
  }
  if (state.view.kind === "open") return null;
  return (
    <section style={styles.card} aria-labelledby={titleId} data-testid="growth-waitlist-card">
      <RecipeRabbit id="matrix-waitlist" name="Matrix" category="productivity" size="small" />
      {state.view.kind === "joined" ? <JoinedBody titleId={titleId} view={state.view} /> : null}
      {state.view.kind === "error" ? <ErrorBody titleId={titleId} message={state.view.message} onRetry={state.reload} /> : null}
      {state.view.kind === "join" || state.view.kind === "loading" ? (
        <JoinForm
          titleId={titleId}
          view={state.view}
          showSkeleton={state.showSkeleton}
          pending={state.pending}
          joinError={state.joinError}
          onJoin={(useCase) => { void state.join(useCase); }}
        />
      ) : null}
      <div style={styles.divider} aria-hidden><span style={styles.rule} />or<span style={styles.rule} /></div>
      {onStartOwnMachines ? (
        <Button variant="secondary" onClick={onStartOwnMachines} style={{ width: "100%" }}>
          Start now on your own machines · free
        </Button>
      ) : null}
      {onUpgradeStarter ? (
        <p style={styles.footer}>
          Can't wait?{" "}
          <button type="button" style={styles.link} onClick={onUpgradeStarter}>
            Skip the line with Starter · $20/month, always on
          </button>
        </p>
      ) : null}
    </section>
  );
}

function JoinedBody({ titleId, view }: { titleId: string; view: Extract<WaitlistView, { kind: "joined" }> }) {
  return (
    <>
      <h2 id={titleId} style={styles.title}>You're on the list</h2>
      <p style={styles.lead}>We'll let you know here in Matrix the moment your free computer in {view.regionLabel} is ready.</p>
      <div style={styles.position}>
        <div>
          {view.position ? <p style={styles.positionTitle}>You're {view.position}</p> : null}
          <p style={styles.positionSub}>{view.eta}</p>
        </div>
      </div>
    </>
  );
}

function ErrorBody({ titleId, message, onRetry }: { titleId: string; message: string; onRetry: () => void }) {
  return (
    <>
      <h2 id={titleId} style={styles.title}>Free cloud computers</h2>
      <p role="alert" style={styles.error}>{message}</p>
      <Button variant="secondary" onClick={onRetry}>Retry</Button>
    </>
  );
}

type FormView = Extract<WaitlistView, { kind: "join" | "loading" }>;

function joinLabel(online: boolean, view: FormView, pending: boolean): string {
  if (!online) return "Reconnect to join";
  if (view.kind === "join" && view.waitlistFull) return "Waitlist full, check back";
  return pending ? "Joining…" : "Join the waitlist";
}

function JoinForm({ titleId, view, showSkeleton, pending, joinError, onJoin }: {
  titleId: string; view: FormView; showSkeleton: boolean; pending: boolean; joinError: string | null;
  onJoin: (useCase: WaitlistUseCase) => void;
}) {
  const [useCase, setUseCase] = useState<WaitlistUseCase | "">("");
  const online = useOnline();
  const emailId = useId();
  const useCaseId = useId();
  const ready = view.kind === "join" && Boolean(view.email) && !view.waitlistFull;
  return (
    <>
      <h2 id={titleId} style={styles.title}>
        {view.kind === "join" ? view.headline : "Free cloud computers are full right now"}
      </h2>
      <p style={styles.lead}>We add capacity every day. Join the waitlist and we'll let you know here the moment yours is ready.</p>
      <div style={styles.position} aria-live="polite">
        {view.kind === "join" ? (
          <div>
            {view.position ? <p style={styles.positionTitle}>{view.position}</p> : null}
            <p style={styles.positionSub}>{view.eta}</p>
          </div>
        ) : showSkeleton ? <span style={styles.skeleton} data-testid="growth-waitlist-skeleton" aria-hidden /> : null}
      </div>
      <Input
        id={emailId}
        label="Email"
        style={styles.email}
        readOnly
        aria-readonly="true"
        value={view.kind === "join" ? view.email ?? "" : ""}
        placeholder={view.kind === "join" && !view.email ? "Verify your email to join" : ""}
      />
      <div>
        <span id={useCaseId} style={styles.label}>What will you use it first for?</span>
        <Select value={useCase} onValueChange={(value) => setUseCase(value as WaitlistUseCase)}>
          <SelectTrigger aria-labelledby={useCaseId} data-testid="growth-waitlist-use-case">
            <SelectValue placeholder="Choose one" />
          </SelectTrigger>
          <SelectContent>
            {WAITLIST_USE_CASES.map((value) => (
              <SelectItem key={value} value={value}>{WAITLIST_USE_CASE_LABELS[value]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {joinError ? <JoinErrorLine code={joinError} /> : null}
      <Button
        onClick={() => { if (useCase) onJoin(useCase); }}
        disabled={!online || pending || !useCase || !ready}
        aria-busy={pending}
        style={{ width: "100%" }}
      >
        {joinLabel(online, view, pending)}
      </Button>
    </>
  );
}

function joinErrorMessage(code: string): string {
  if (code === "email_unverified") return "Verify your email address, then join.";
  return code === "waitlist_full" ? "Waitlist full, check back soon." : "We couldn't add you. Try again.";
}

function JoinErrorLine({ code }: { code: string }) {
  return <p role="alert" style={styles.error}>{joinErrorMessage(code)}</p>;
}
