import type { ProvisioningStepsModel } from "@matrix-os/contracts/lifecycle";

/** L4.3 (Figma 3183:123887): every step with its state, time left, and Retry at a stalled step. */
export function ProvisioningSteps({ model, onRetry, retrying }: {
  model: ProvisioningStepsModel;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  return (
    <div className="mx-steps">
      <ol className="mx-steps__list" aria-label="Setting up your computer">
        {model.steps.map((step) => (
          <li key={step.id} className="mx-steps__step" data-state={step.state}
            aria-current={step.state === "active" || step.state === "stalled" ? "step" : undefined}>
            <span className="mx-steps__mark" aria-hidden="true">{step.state === "done" ? "✓" : step.state === "stalled" ? "!" : ""}</span>
            <span>{step.label}</span>
            {step.state === "stalled" ? <span className="mx-steps__note">Taking longer than it should</span> : null}
          </li>
        ))}
      </ol>
      {model.minutesLeft !== null ? <p className="mx-steps__eta" aria-live="polite">About {model.minutesLeft} min left</p> : null}
      {model.stalled ? (
        <div className="mx-steps__stalled" role="alert">
          <span>{onRetry ? "This step stopped making progress. Retrying never charges you again." : "This step is taking longer than it should. Matrix keeps trying; contact support if it does not move."}</span>
          {onRetry ? <button type="button" className="mx-button" onClick={onRetry} disabled={retrying}>{retrying ? "Retrying…" : "Retry"}</button> : null}
          <a className="mx-button mx-button--quiet" href="mailto:support@matrix-os.com">Contact support</a>
        </div>
      ) : null}
    </div>
  );
}
