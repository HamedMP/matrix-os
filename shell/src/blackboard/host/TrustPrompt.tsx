"use client";

/**
 * Trust prompts (spec 2797 → Protected core): command approvals and decision
 * gates. Only the host draws the buttons that answer them; theme tokens apply,
 * but the layout, the wording of the risk and the answers stay here. While one
 * is open the host layer makes every view inert (see HostLayer), so a view's
 * own "Approve" can never answer it. Design: `SysWork` → chat.command,
 * decision.gate.
 */
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { APP_OS_SCOPES } from "@matrix-os/contracts/app-os";
import { OWNER_BLOCK_CAPABILITY_LABELS } from "@matrix-os/contracts/blackboard";
import type { TrustAnswer, TrustRequest } from "./types";

const LETTERS = "ABCDEFGHIJ";

export interface TrustPromptProps {
  request: TrustRequest;
  onAnswer(id: string, answer: TrustAnswer): void;
}

export function TrustPrompt({ request, onAnswer }: TrustPromptProps) {
  const titleId = useId();
  const firstRef = useRef<HTMLButtonElement>(null);
  // Focus moves into the prompt so the keyboard answers it, not the board behind.
  useEffect(() => {
    firstRef.current?.focus();
  }, [request.id]);

  return (
    // A native dialog, shown in place (not in the top layer) so it stays inside the host layer.
    <dialog open role="alertdialog" aria-modal="true" aria-labelledby={titleId} className="bb-trust" data-host-surface="trust">
      {request.kind === "permission" ? (
        <PermissionPrompt request={request} titleId={titleId} firstRef={firstRef} onAnswer={onAnswer} />
      ) : request.kind === "grant" ? (
        <GrantPrompt request={request} titleId={titleId} firstRef={firstRef} onAnswer={onAnswer} />
      ) : request.kind === "publish" ? (
        <PublishPrompt request={request} titleId={titleId} firstRef={firstRef} onAnswer={onAnswer} />
      ) : request.kind === "import" ? (
        <ImportPrompt request={request} titleId={titleId} firstRef={firstRef} onAnswer={onAnswer} />
      ) : request.kind === "command" ? (
        <CommandPrompt request={request} titleId={titleId} firstRef={firstRef} onAnswer={onAnswer} />
      ) : (
        <DecisionPrompt key={request.id} request={request} titleId={titleId} firstRef={firstRef} onAnswer={onAnswer} />
      )}
    </dialog>
  );
}

interface PartProps<T extends TrustRequest["kind"]> {
  request: Extract<TrustRequest, { kind: T }>;
  titleId: string;
  firstRef: RefObject<HTMLButtonElement | null>;
  onAnswer(id: string, answer: TrustAnswer): void;
}

/** A view's action needs a risky scope. The risk is worded from the host's own scope list. */
function PermissionPrompt({ request, titleId, firstRef, onAnswer }: PartProps<"permission">) {
  const { title, warning } = APP_OS_SCOPES[request.scope];
  const answer = (decision: "approve" | "deny") => onAnswer(request.id, { kind: "permission", decision });
  return (
    <>
      <h2 className="bb-trust-head">
        <span id={titleId}>{`Allow ${request.view} to ${title.charAt(0).toLowerCase()}${title.slice(1)}?`}</span>
        <span className="bb-trust-badge">needs you</span>
      </h2>
      <p className="bb-trust-detail" data-tone="risk">{warning}</p>
      <div className="bb-trust-actions">
        {/* Deny comes first and takes the focus: Enter never grants by accident. */}
        <button ref={firstRef} type="button" className="bb-trust-button" onClick={() => answer("deny")}>Deny</button>
        <button type="button" className="bb-trust-button" data-primary="" onClick={() => answer("approve")}>Allow for this view</button>
      </div>
    </>
  );
}

/** An owner-made block asks for more than props, theme and emit. Each power is worded from the host's own list. */
function GrantPrompt({ request, titleId, firstRef, onAnswer }: PartProps<"grant">) {
  const answer = (decision: "approve" | "deny") => onAnswer(request.id, { kind: "grant", decision });
  return (
    <>
      <h2 className="bb-trust-head">
        <span id={titleId}>{`Let the ${request.block} block do more?`}</span>
        <span className="bb-trust-badge">needs you</span>
      </h2>
      <ul className="bb-trust-detail" data-tone="risk">
        {request.capabilities.map((capability) => <li key={capability}>{OWNER_BLOCK_CAPABILITY_LABELS[capability]}</li>)}
      </ul>
      <div className="bb-trust-actions">
        {/* Deny comes first and takes the focus: Enter never grants by accident. */}
        <button ref={firstRef} type="button" className="bb-trust-button" onClick={() => answer("deny")}>Deny</button>
        <button type="button" className="bb-trust-button" data-primary="" onClick={() => answer("approve")}>Allow for this block</button>
      </div>
    </>
  );
}

/**
 * A publish: nothing leaves until the owner presses Publish here, which is
 * what mints the publish token. A page lists the sources that will be public
 * and a sample of their values; a gallery share says no data travels.
 */
function PublishPrompt({ request, titleId, firstRef, onAnswer }: PartProps<"publish">) {
  const answer = (decision: "approve" | "deny") => onAnswer(request.id, { kind: "publish", decision });
  const page = request.destination === "page";
  return (
    <>
      <h2 className="bb-trust-head">
        <span id={titleId}>{page ? `Publish ${request.title} to matrix.page?` : `Share ${request.title} to the gallery?`}</span>
        <span className="bb-trust-badge">needs you</span>
      </h2>
      {page ? (
        request.sources.length > 0 ? (
          <>
            <p className="bb-trust-detail" data-tone="risk">{`Anyone with the link will see: ${request.sources.join(", ")}`}</p>
            {request.sample.length > 0 ? <pre className="bb-trust-code">{request.sample.join("\n")}</pre> : null}
          </>
        ) : (
          <p className="bb-trust-detail">No data is public. Only the layout and your own words are shown.</p>
        )
      ) : (
        <p className="bb-trust-detail">The design and bindings are shared. Your data never is.</p>
      )}
      {request.risky.length > 0 ? (
        <ul className="bb-trust-detail">
          {request.risky.map((scope) => <li key={scope}>{`People who install it will be asked to ${APP_OS_SCOPES[scope].title.toLowerCase()}`}</li>)}
        </ul>
      ) : null}
      <div className="bb-trust-actions">
        <button ref={firstRef} type="button" className="bb-trust-button" onClick={() => answer("deny")}>Cancel</button>
        <button type="button" className="bb-trust-button" data-primary="" onClick={() => answer("approve")}>{page ? "Publish" : "Share"}</button>
      </div>
    </>
  );
}

/** An import from the gallery: its risky scopes, apps and block powers, before anything is installed. */
function ImportPrompt({ request, titleId, firstRef, onAnswer }: PartProps<"import">) {
  const answer = (decision: "approve" | "deny") => onAnswer(request.id, { kind: "import", decision });
  const asks = [
    ...request.risky.map((scope) => ({ key: scope, text: APP_OS_SCOPES[scope].warning })),
    ...request.capabilities.map((capability) => ({ key: capability, text: `${OWNER_BLOCK_CAPABILITY_LABELS[capability]} (off until you allow it)` })),
  ];
  return (
    <>
      <h2 className="bb-trust-head">
        <span id={titleId}>{`Install ${request.name}?`}</span>
        <span className="bb-trust-badge">needs you</span>
      </h2>
      <p className="bb-trust-detail">{`It runs with your own data${request.apps.length > 0 ? ` from ${request.apps.join(", ")}` : ""}.`}</p>
      {asks.length > 0 ? (
        <ul className="bb-trust-detail" data-tone="risk">
          {asks.map((ask) => <li key={ask.key}>{ask.text}</li>)}
        </ul>
      ) : null}
      <div className="bb-trust-actions">
        <button ref={firstRef} type="button" className="bb-trust-button" onClick={() => answer("deny")}>Cancel</button>
        <button type="button" className="bb-trust-button" data-primary="" onClick={() => answer("approve")}>Install</button>
      </div>
    </>
  );
}

function CommandPrompt({ request, titleId, firstRef, onAnswer }: PartProps<"command">) {
  const answer = (decision: "approve" | "approve-chat" | "deny") => onAnswer(request.id, { kind: "command", decision });
  return (
    <>
      <h2 className="bb-trust-head">
        <span id={titleId}>{`${request.actor} wants to run a command`}</span>
        <span className="bb-trust-badge">needs you</span>
      </h2>
      <pre className="bb-trust-code">{request.command}</pre>
      <div className="bb-trust-actions">
        <button ref={firstRef} type="button" className="bb-trust-button" data-primary="" onClick={() => answer("approve")}>Approve</button>
        {request.allowChat === false ? null : (
          <button type="button" className="bb-trust-button" onClick={() => answer("approve-chat")}>Approve for this chat</button>
        )}
        <button type="button" className="bb-trust-button" data-quiet="" onClick={() => answer("deny")}>Deny</button>
        {request.where ? <span className="bb-trust-where">{request.where}</span> : null}
      </div>
    </>
  );
}

function DecisionPrompt({ request, titleId, firstRef, onAnswer }: PartProps<"decision">) {
  const [choice, setChoice] = useState(request.options[0]?.id ?? "");
  const index = Math.max(0, request.options.findIndex((option) => option.id === choice));
  const name = useId();
  return (
    <>
      <h2 className="bb-trust-head"><span id={titleId}>{request.title}</span></h2>
      {request.detail ? <p className="bb-trust-detail">{request.detail}</p> : null}
      <div role="radiogroup" aria-labelledby={titleId} className="bb-trust-options">
        {request.options.map((option, position) => (
          <label key={option.id} className="bb-trust-option">
            <input type="radio" name={name} value={option.id} checked={option.id === choice} onChange={() => setChoice(option.id)} />
            <span className="bb-trust-letter" aria-hidden>{LETTERS[position]}</span>
            {option.label}
            {option.source ? <span className="bb-trust-source">{option.source}</span> : null}
          </label>
        ))}
      </div>
      <div className="bb-trust-actions">
        <button ref={firstRef} type="button" className="bb-trust-button" data-primary="" disabled={!choice} onClick={() => onAnswer(request.id, { kind: "decision", optionId: choice })}>
          {`Approve ${LETTERS[index]}`}
        </button>
        <button type="button" className="bb-trust-button" onClick={() => onAnswer(request.id, { kind: "decision", ask: true })}>Ask coordinator</button>
      </div>
    </>
  );
}
