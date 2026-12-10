import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import type { AccountSwitchEvent, ExhaustedPrompt, NoAccountsChoiceId } from "@matrix-os/contracts/ai-accounts";
import type { AccountEventsClient } from "./account-events-client.js";
import { NoAccountsDialog, type NoAccountsChoice, type NoAccountsOption } from "./NoAccountsDialog.js";
import { SwitchToast } from "./SwitchToast.js";

/** How often the host asks for new switch events and 5.6b prompts. */
export const ACCOUNT_EVENTS_POLL_MS = 30_000;
/** A switch older than this is history, not news: no toast. */
const TOAST_WINDOW_MS = 2 * 60_000;
const SEEN_CAP = 64;
const currentTime = () => new Date();
export interface AccountNotificationProps { eventId: string; children: ReactNode; onDismiss(): void }
const InlineNotification = ({ children }: AccountNotificationProps) => <>{children}</>;

function untilLabel(resetsAt: string, now: Date): string | undefined {
  const minutes = Math.round((Date.parse(resetsAt) - now.getTime()) / 60_000);
  if (!Number.isFinite(minutes) || minutes <= 0) return undefined;
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
}

/** The 5.6b options the server offered, in its order (keep paused is the dialog's own action). */
export function exhaustedDialogOptions(prompt: ExhaustedPrompt, now: Date): NoAccountsOption[] {
  return prompt.options.flatMap((id): NoAccountsOption[] => {
    if (id === "wait") {
      const hint = prompt.resetsAt ? untilLabel(prompt.resetsAt, now) : undefined;
      return [{ id: "wait", title: "Wait for the reset", detail: "Continues on its own when the limit resets.", ...(hint ? { hint } : {}) }];
    }
    if (id === "handoff") return [{ id: "handoff", title: "Hand off to another agent", detail: "Another harness picks up with the same context." }];
    if (id === "credit") return [{ id: "matrix_credit", title: "Use Matrix AI credit", detail: "Continue now; usage comes from your credit." }];
    return [];
  });
}

const TO_CHOICE: Readonly<Record<NoAccountsChoice, NoAccountsChoiceId>> = { wait: "wait", handoff: "handoff", matrix_credit: "credit" };

/**
 * Shows the 5.6 switch toast and the 5.6b dialog for this computer (spec 2792
 * LC-19) until WS-5's toast host takes them. Polls every 30 s; each switch
 * toasts once (bounded seen set); a prompt stays until its answer is saved.
 */
export function AccountEventsHost({ client, now = currentTime, harnessLabel = (harness) => harness, onAddAccount, notificationHost: Notification = InlineNotification }: {
  client: AccountEventsClient;
  now?: () => Date;
  harnessLabel?: (harness: string) => string;
  onAddAccount?: () => void;
  notificationHost?: ComponentType<AccountNotificationProps>;
}) {
  const [toast, setToast] = useState<AccountSwitchEvent | null>(null);
  const [prompt, setPrompt] = useState<ExhaustedPrompt | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seen] = useState(() => new Set<string>());
  const [resumeState, setResumeState] = useState<"idle" | "busy" | "failed">("idle");

  useEffect(() => {
    const controller = new AbortController();
    const poll = () => {
      void client.switches(controller.signal).then((events) => {
        const fresh = events.find((event) => event.outcome === "asked" && event.window && !event.resumedAt && !seen.has(event.id)
          && now().getTime() - Date.parse(event.decidedAt) <= TOAST_WINDOW_MS);
        for (const event of events) {
          seen.add(event.id);
          if (seen.size > SEEN_CAP) seen.delete(seen.values().next().value!);
        }
        if (fresh && !controller.signal.aborted) { setToast(fresh); setResumeState("idle"); }
      }, (failure: unknown) => console.warn("[ai-accounts] switch events unavailable", failure instanceof Error ? failure.name : typeof failure));
      void client.exhausted(controller.signal).then((prompts) => {
        if (!controller.signal.aborted) setPrompt((current) =>
          current && prompts.some((next) => next.eventId === current.eventId) ? current : prompts[0] ?? null);
      }, (failure: unknown) => console.warn("[ai-accounts] exhausted prompts unavailable", failure instanceof Error ? failure.name : typeof failure));
    };
    poll();
    const timer = setInterval(poll, ACCOUNT_EVENTS_POLL_MS);
    return () => { controller.abort(); clearInterval(timer); };
  }, [client, now, seen]);

  const answer = (choice: NoAccountsChoiceId) => {
    if (!prompt || busy) return;
    setBusy(true);
    setError(null);
    void client.choose(prompt.eventId, choice).then(
      () => { setPrompt(null); setBusy(false); },
      (failure: unknown) => {
        console.warn("[ai-accounts] exhausted answer failed", failure instanceof Error ? failure.name : typeof failure);
        setError("Could not save your choice. Try again.");
        setBusy(false);
      },
    );
  };

  return (
    <>
      {toast ? (
        <Notification key={toast.id} eventId={toast.id} onDismiss={() => setToast(null)}>
        <SwitchToast
          event={toast}
          waitLabel={toast.resetsAt ? untilLabel(toast.resetsAt, now()) : undefined}
          error={resumeState === "failed"}
          busy={resumeState === "busy"}
          onResume={() => {
            if (resumeState === "busy") return;
            setResumeState("busy");
            const id = toast.id;
            void client.resume(id).then(
              () => setToast((current) => (current?.id === id ? null : current)),
              (failure: unknown) => {
                console.warn("[ai-accounts] resume failed", failure instanceof Error ? failure.name : typeof failure);
                setResumeState("failed");
              },
            );
          }}
          onDismiss={() => setToast(null)}
        />
        </Notification>
      ) : null}
      {prompt ? (
        <NoAccountsDialog
          harnessLabel={harnessLabel(prompt.harness)}
          sessionLabel="This session"
          options={exhaustedDialogOptions(prompt, now())}
          onContinue={(choice) => answer(TO_CHOICE[choice])}
          onKeepPaused={() => answer("keep_paused")}
          busy={busy}
          error={error}
          {...(onAddAccount ? { onAddAccount } : {})}
        />
      ) : null}
    </>
  );
}
