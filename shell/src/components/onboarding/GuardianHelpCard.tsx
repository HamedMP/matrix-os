"use client";

import { useId, useState, type KeyboardEvent } from "react";
import { useAuth } from "@clerk/nextjs";
import { palette as c, lightFg } from "@matrix-os/brand";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { JourneyState } from "@/hooks/useJourney";

type GuardianMessage = NonNullable<JourneyState["guardianMessage"]>;
type PendingAction = "dismiss" | "mute";

const GUARDIAN_REQUEST_TIMEOUT_MS = 10_000;
const GUARDIAN_ERROR_COPY = "We couldn't update this tip. Try again.";

// Onboarding screens bind window-level shortcuts (Enter builds the computer,
// digits toggle tools). Keys pressed on a tip button belong to the tip; Escape
// still reaches the page so an open panel can close.
function keepKeysInCard(event: KeyboardEvent<HTMLButtonElement>): void {
  if (event.key !== "Escape") event.stopPropagation();
}

async function postGuardian(
  url: string,
  getToken: () => Promise<string | null>,
  body?: unknown,
): Promise<boolean> {
  const token = await getToken();
  const res = await fetch(url, {
    method: "POST",
    credentials: "include",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(GUARDIAN_REQUEST_TIMEOUT_MS),
  });
  return res.status === 204;
}

/**
 * The Onboarding Guardian's pre-VPS tip. The text is shown as plain text only.
 * The card hides only after the platform confirms the dismiss. Every outcome
 * calls `onResolved`, which refreshes the journey: on failure the card stays
 * with an error, and a message the server no longer has (a 404) drops out of
 * the refreshed journey instead of sticking until reload.
 */
export function GuardianHelpCard({
  message,
  onResolved,
}: {
  message: Pick<GuardianMessage, "id" | "text">;
  onResolved: () => void;
}) {
  const { getToken } = useAuth();
  const titleId = useId();
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [failed, setFailed] = useState(false);
  const [resolved, setResolved] = useState(false);

  async function respond(action: PendingAction): Promise<void> {
    setPending(action);
    setFailed(false);
    const dismissUrl = `/api/journey/guardian-message/${encodeURIComponent(message.id)}/dismiss`;
    let confirmed = false;
    try {
      const muted = action === "mute"
        ? await postGuardian("/api/journey/guardian-mute", getToken, { muted: true })
        : true;
      confirmed = muted && await postGuardian(dismissUrl, getToken);
    } catch (err: unknown) {
      console.warn("[guardian] help card request failed", err instanceof Error ? err.name : typeof err);
    }
    setPending(null);
    if (confirmed) setResolved(true);
    else setFailed(true);
    onResolved();
  }

  if (resolved) return null;

  const busy = pending !== null;
  return (
    <Card
      role="region"
      aria-labelledby={titleId}
      aria-busy={busy}
      className="pointer-events-auto w-full max-w-sm gap-3 border-forest/15 bg-page-bg/95 px-4 py-4 text-left text-forest shadow-[0_24px_80px_rgba(50,53,46,0.16)]"
    >
      <h2 id={titleId} className="text-sm font-semibold text-deep">
        Setup tip from Matrix
      </h2>
      <p className="whitespace-pre-line break-words text-sm leading-6 text-forest/85">{message.text}</p>
      {failed ? (
        <p role="alert" className="text-xs text-ember">
          {GUARDIAN_ERROR_COPY}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => void respond("mute")}
          onKeyDown={keepKeysInCard}
          className="text-forest/75"
        >
          Stop these tips
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={() => void respond("dismiss")}
          onKeyDown={keepKeysInCard}
          style={{ backgroundColor: c.deep, color: lightFg }}
        >
          Got it
        </Button>
      </div>
    </Card>
  );
}
