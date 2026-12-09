import type { ReactNode } from "react";
import { Cloud, Copy, ExternalLink, Loader2, Lock, Monitor, Sparkles } from "lucide-react";
import { Button, Dialog } from "@matrix-os/ui";
import { MatrixMark } from "@matrix-os/ui/studio";
import { useDeviceSignIn } from "./use-device-sign-in";

const FAILURE: Record<string, { title: string; body: string }> = {
  expired: { title: "Code expired", body: "The code is valid for a few minutes. Get a new one and approve it in your browser." },
  "wrong-account": { title: "That's a different account", body: "This build is tied to another account. Sign in with the account it was made for." },
  error: { title: "Couldn't sign in", body: "Your local terminals are untouched. Try again in a moment." },
};

const BENEFITS = [
  { icon: Cloud, title: "A Matrix computer", body: "Free cloud · always on from $20/mo." },
  { icon: Sparkles, title: "Matrix AI", body: "Starter AI credit · no keys needed." },
  { icon: Monitor, title: "Your terminals everywhere", body: "Synced tabs across web and mobile." },
] as const;

function approvalHost(uri: string | null): string {
  if (!uri) return "your browser";
  try { return new URL(uri).host; } catch (error: unknown) {
    console.warn("[first-run] unreadable verification link:", error instanceof Error ? error.name : "UnknownError");
    return "your browser";
  }
}

export interface SignInLaterProps {
  intent: "sign-in" | "sign-up";
  onCancel: () => void;
  onSignedIn: () => void;
}

function SignInDialog({ label, onClose, children, footer }: { label: string; onClose: () => void; children: ReactNode; footer: ReactNode }) {
  return (
    <Dialog open tone="studio" aria-label={label} className="st-signin-dialog" onClose={onClose}>
      <div className="st-signin-dialog-body">{children}</div>
      <footer className="st-signin-dialog-footer">{footer}</footer>
    </Dialog>
  );
}

/**
 * Figma 3a.7 Sign in later `3041:6490` and 3a.8 Waiting for browser `3062:17936` (R36): a Studio dialog
 * over signed-out Studio, so open terminals stay attached. Cancel, Not now and Escape return with nothing
 * lost; the wait ends at the code's expiry.
 */
export function SignInLater({ intent, onCancel, onSignedIn }: SignInLaterProps) {
  const flow = useDeviceSignIn(onSignedIn);
  const failure = FAILURE[flow.phase];
  const back = () => { flow.cancel(); onCancel(); };
  const copyLink = () => {
    if (!flow.verificationUri) return;
    void navigator.clipboard?.writeText(flow.verificationUri).catch((error: unknown) => console.warn("[first-run] copy failed:", error instanceof Error ? error.name : "UnknownError"));
  };

  if (flow.phase === "waiting" && flow.userCode) {
    return (
      <SignInDialog
        label="Waiting for your browser"
        onClose={back}
        footer={<>
          <Button tone="studio" variant="ghost" size="sm" onClick={back}>Cancel</Button>
          <span className="st-signin-dialog-spacer" />
          <Button tone="studio" variant="outline" size="sm" onClick={copyLink}><Copy aria-hidden />Copy link</Button>
          <Button tone="studio" variant="primary" size="sm" onClick={flow.reopen}><ExternalLink aria-hidden />Open browser</Button>
        </>}
      >
        <div className="st-signin-dialog-waiting">
          <span className="st-signin-dialog-mark"><MatrixMark /></span>
          <h2 className="st-dialog-title st-signin-dialog-waiting-title"><Loader2 className="st-spin" aria-hidden />Waiting for your browser…</h2>
          <p className="st-dialog-desc">Approve in {approvalHost(flow.verificationUri)}.</p>
          <div className="st-signin-code" aria-label="Approval code" data-selectable>
            <span className="st-signin-code-label">Match code in browser</span>
            {flow.userCode}
          </div>
          <p className="st-signin-dialog-hint"><Lock aria-hidden />Terminals stay running.</p>
        </div>
      </SignInDialog>
    );
  }

  if (failure) {
    return (
      <SignInDialog
        label={failure.title}
        onClose={back}
        footer={<>
          <Button tone="studio" variant="ghost" size="sm" onClick={back}>Back to Studio</Button>
          <Button tone="studio" variant="primary" size="sm" onClick={() => void flow.start(intent)}>Try again</Button>
        </>}
      >
        <span className="st-signin-dialog-mark"><MatrixMark /></span>
        <h2 className="st-dialog-title">{failure.title}</h2>
        <p className="st-dialog-desc">{failure.body}</p>
      </SignInDialog>
    );
  }

  const title = intent === "sign-up" ? "Get a Matrix computer" : "Sign in to Matrix";
  return (
    <SignInDialog
      label={title}
      onClose={back}
      footer={<>
        <Button tone="studio" variant="ghost" size="sm" onClick={back}>Not now</Button>
        <Button tone="studio" variant="primary" size="sm" disabled={flow.phase === "starting"} onClick={() => void flow.start(intent)}>
          <ExternalLink aria-hidden />{intent === "sign-up" ? "Create account" : "Sign in"}
        </Button>
      </>}
    >
      <span className="st-signin-dialog-mark"><MatrixMark /></span>
      <h2 className="st-dialog-title">{title}</h2>
      <p className="st-dialog-desc">{intent === "sign-up" ? "An account adds:" : "Sign in adds:"}</p>
      <ul className="st-signin-dialog-benefits">
        {BENEFITS.map(({ icon: Icon, title: name, body }) => (
          <li key={name}>
            <span className="st-signin-dialog-benefit-icon"><Icon aria-hidden /></span>
            <span><strong>{name}</strong><span>{body}</span></span>
          </li>
        ))}
      </ul>
      <p className="st-signin-dialog-note"><Lock aria-hidden />Local machines stay local unless synced.</p>
    </SignInDialog>
  );
}
