import { ChevronLeft, Cloud, Copy, ExternalLink } from "lucide-react";
import { Button } from "@matrix-os/ui";
import { EmptyState, Titlebar } from "@matrix-os/ui/studio";
import { useDeviceSignIn } from "./use-device-sign-in";

const FAILURE: Record<string, { title: string; body: string }> = {
  expired: { title: "Code expired", body: "The code is valid for a few minutes. Get a new one and approve it in your browser." },
  "wrong-account": { title: "That's a different account", body: "This build is tied to another account. Sign in with the account it was made for." },
  error: { title: "Couldn't sign in", body: "Your local terminals are untouched. Try again in a moment." },
};

export interface SignInLaterProps {
  intent: "sign-in" | "sign-up";
  onCancel: () => void;
  onSignedIn: () => void;
}

/**
 * Figma 3a.7 Sign in later `3041:6490` and 3a.8 Waiting for browser `3062:17936` (R36). Cancel returns to
 * signed-out Studio with nothing lost; the wait ends at the code's expiry.
 */
export function SignInLater({ intent, onCancel, onSignedIn }: SignInLaterProps) {
  const flow = useDeviceSignIn(onSignedIn);
  const failure = FAILURE[flow.phase];
  const back = () => { flow.cancel(); onCancel(); };
  return (
    <div className="st-root st-welcome">
      <Titlebar signedIn={false} />
      <main className="st-welcome-body">
        {flow.phase === "waiting" && flow.userCode ? (
          <section className="st-offline-card" aria-label="Waiting for your browser">
            <h1 className="st-welcome-title" style={{ fontSize: 22 }}>Approve in your browser</h1>
            <p className="st-empty-desc">Check that your browser shows this code, then approve. Your terminals keep running here.</p>
            <div className="st-signin-code" aria-label="Approval code" data-selectable>{flow.userCode}</div>
            <div className="st-empty-actions">
              <Button tone="studio" variant="primary" size="sm" onClick={flow.reopen}><ExternalLink aria-hidden />Open browser again</Button>
              <Button tone="studio" variant="outline" size="sm" onClick={() => { if (flow.verificationUri) void navigator.clipboard?.writeText(flow.verificationUri).catch((error: unknown) => console.warn("[first-run] copy failed:", error instanceof Error ? error.name : "UnknownError")); }}><Copy aria-hidden />Copy link</Button>
              <Button tone="studio" variant="ghost" size="sm" onClick={back}>Cancel</Button>
            </div>
          </section>
        ) : failure ? (
          <EmptyState
            icon={Cloud}
            title={failure.title}
            description={failure.body}
            actions={<>
              <Button tone="studio" variant="primary" size="sm" onClick={() => void flow.start(intent)}>Try again</Button>
              <Button tone="studio" variant="ghost" size="sm" onClick={back}>Back to Studio</Button>
            </>}
          />
        ) : (
          <EmptyState
            icon={Cloud}
            title={intent === "sign-up" ? "Get a Matrix computer" : "Sign in to Matrix"}
            description="Adds your Matrix computers next to this Mac and your servers. Nothing here changes: your terminals stay attached."
            actions={<>
              <Button tone="studio" variant="primary" size="sm" disabled={flow.phase === "starting"} onClick={() => void flow.start(intent)}>
                {intent === "sign-up" ? "Create an account in the browser" : "Sign in with the browser"}
              </Button>
              <Button tone="studio" variant="ghost" size="sm" onClick={back}><ChevronLeft aria-hidden />Not now</Button>
            </>}
          />
        )}
      </main>
    </div>
  );
}
