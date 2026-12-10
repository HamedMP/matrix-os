"use client";

import { useState, type ReactNode } from "react";
import { KeyRound } from "lucide-react";
import { TOKEN_SCOPE_BUNDLES, type ApiToken, type CreateApiTokenRequest, type TokenBundle } from "@matrix-os/contracts/public-api";
import { AGENT_CLIENTS, agentConfigSnippet, isTokenExpired, maskedToken, tokenRowDetail, type AgentClient } from "./model.js";

export interface ConnectAgentSectionProps {
  tokens: ApiToken[] | null;
  loading?: boolean;
  error?: string | null;
  offline?: boolean;
  now: number;
  platformUrl: string;
  /** Computers a token can be limited to; the first is the default. */
  computers: readonly { slot: string; label: string }[];
  /** Rejects with a fixed message; the dialog keeps its inputs. */
  onCreate(request: CreateApiTokenRequest): Promise<{ token: ApiToken; secret: string }>;
  /** Resolves after the server confirmed; rows clear only then. */
  onRevoke(id: string): Promise<void>;
  onOpenApi?(): void;
  /** The 22.3 Activity tab content (an `ActivityLog` the host feeds). */
  activity?: ReactNode;
}

const PRIMARY = "var(--text-primary, var(--foreground, #171717))";
const SECONDARY = "var(--text-secondary, var(--muted-foreground, #737373))";
const LINE = "var(--border-default, #e5e5e5)";

function NewTokenForm({ computers, offline, onCreate, onCreated, onCancel }: {
  computers: ConnectAgentSectionProps["computers"]; offline?: boolean;
  onCreate: ConnectAgentSectionProps["onCreate"]; onCreated(result: { token: ApiToken; secret: string }): void; onCancel(): void;
}) {
  const [name, setName] = useState("");
  const [bundle, setBundle] = useState<TokenBundle>("read_only");
  const [selected, setSelected] = useState<string[]>(computers[0] ? [computers[0].slot] : []);
  const [all, setAll] = useState(computers.length === 0);
  const [days, setDays] = useState(30);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = name.trim().length > 0 && name.trim().length <= 80 && (all || selected.length > 0) && days >= 1 && days <= 365;
  const selectedSet = new Set(selected);
  async function submit() {
    if (!valid || pending) return;
    setPending(true);
    setError(null);
    try {
      const result = await onCreate({ name: name.trim(), bundle, computers: all ? "all" : selected, expiresInDays: days });
      setPending(false);
      onCreated(result);
    } catch (reason: unknown) {
      setPending(false);
      setError(reason instanceof Error ? reason.message : "Something went wrong");
    }
  }
  return (
    <form
      aria-label="New token"
      className="flex flex-col gap-3 rounded-lg border p-4"
      style={{ borderColor: LINE }}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className="flex flex-col gap-1 text-[12px]" style={{ color: SECONDARY }}>
        Name
        <input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} placeholder="Claude Code on This computer"
          className="rounded border px-2 py-1 text-[13px]" style={{ borderColor: LINE, color: PRIMARY }} />
      </label>
      <fieldset className="flex flex-col gap-1">
        <legend className="text-[12px]" style={{ color: SECONDARY }}>Access</legend>
        {(Object.keys(TOKEN_SCOPE_BUNDLES) as TokenBundle[]).map((id) => (
          <label key={id} className="flex items-center gap-2 text-[13px]" style={{ color: PRIMARY }}>
            <input type="radio" name="bundle" checked={bundle === id} onChange={() => setBundle(id)} />
            {TOKEN_SCOPE_BUNDLES[id].title} <span className="text-[12px]" style={{ color: SECONDARY }}>· {TOKEN_SCOPE_BUNDLES[id].detail}</span>
          </label>
        ))}
      </fieldset>
      <fieldset className="flex flex-col gap-1">
        <legend className="text-[12px]" style={{ color: SECONDARY }}>Computers</legend>
        <label className="flex items-center gap-2 text-[13px]" style={{ color: PRIMARY }}>
          <input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} /> All computers
        </label>
        {!all ? computers.map((computer) => (
          <label key={computer.slot} className="flex items-center gap-2 text-[13px]" style={{ color: PRIMARY }}>
            <input type="checkbox" checked={selectedSet.has(computer.slot)}
              onChange={(event) => setSelected(event.target.checked ? [...selected, computer.slot] : selected.filter((slot) => slot !== computer.slot))} />
            {computer.label}
          </label>
        )) : null}
      </fieldset>
      <label className="flex items-center gap-2 text-[12px]" style={{ color: SECONDARY }}>
        Expires in
        <input type="number" min={1} max={365} value={days} onChange={(event) => {
          const parsed = Number.parseInt(event.target.value, 10);
          setDays(Number.isFinite(parsed) ? Math.min(365, Math.max(1, parsed)) : 30);
        }}
          className="w-16 rounded border px-2 py-1 text-[13px]" style={{ borderColor: LINE, color: PRIMARY }} />
        days
      </label>
      {error ? <p role="alert" className="text-[12px]" style={{ color: "#dc2626" }}>{error}</p> : null}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-md border px-3 py-1 text-[13px]" style={{ borderColor: LINE, color: PRIMARY }}>Cancel</button>
        <button type="submit" disabled={!valid || pending || offline} className="rounded-md px-3 py-1 text-[13px] disabled:opacity-50"
          style={{ background: PRIMARY, color: "var(--background, #ffffff)" }}>{pending ? "Creating…" : "Create token"}</button>
      </div>
    </form>
  );
}

function TokenRow({ token, first, now, label, confirming, onAsk, onCancel, onConfirm }: {
  token: ApiToken; first: boolean; now: number; label(slot: string): string;
  confirming: boolean; onAsk(): void; onCancel(): void; onConfirm(): void;
}) {
  const expired = isTokenExpired(token, now);
  return (
    <li className="flex items-center gap-3 px-4 py-3" style={{ borderTop: first ? undefined : `1px solid ${LINE}` }}>
      <KeyRound size={14} aria-hidden="true" style={{ color: SECONDARY }} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-[13px] font-medium" style={{ color: PRIMARY }}>
          {token.name}
          <span className="rounded px-1.5 text-[11px]" style={{ background: expired ? "rgba(220,38,38,0.1)" : "rgba(22,163,74,0.12)", color: expired ? "#dc2626" : "#16a34a" }}>
            {expired ? "Expired" : "Active"}
          </span>
        </div>
        <div className="truncate text-[12px]" style={{ color: SECONDARY }}>{tokenRowDetail(token, now, label)}</div>
      </div>
      {confirming ? (
        <span className="flex items-center gap-2 text-[12px]">
          <span style={{ color: SECONDARY }}>Revoke now?</span>
          <button type="button" onClick={onConfirm} className="rounded-md border px-2 py-0.5" style={{ borderColor: "#dc2626", color: "#dc2626" }}>Revoke</button>
          <button type="button" onClick={onCancel} style={{ color: SECONDARY }}>Cancel</button>
        </span>
      ) : (
        <button type="button" aria-label={`${expired ? "Delete" : "Revoke"} ${token.name}`} onClick={onAsk}
          className="rounded-md border px-2.5 py-0.5 text-[12px]" style={{ borderColor: LINE, color: PRIMARY }}>{expired ? "Delete" : "Revoke"}</button>
      )}
    </li>
  );
}

/** Settings → Connect your agent (22.1, 22.2; spec 2773 K1-K3). */
export function ConnectAgentSection(props: ConnectAgentSectionProps) {
  const [client, setClient] = useState<AgentClient>("claude");
  const [creating, setCreating] = useState(false);
  const [fresh, setFresh] = useState<{ id: string; secret: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const label = (slot: string) => props.computers.find((computer) => computer.slot === slot)?.label ?? slot;
  const live = (props.tokens ?? []).find((token) => !isTokenExpired(token, props.now));
  const hint = fresh?.secret ?? (live ? maskedToken(live.last4) : "mtx_live_…");
  async function revoke(id: string) {
    setRevokeError(null);
    try {
      await props.onRevoke(id);
      setConfirming(null);
    } catch (reason: unknown) {
      setRevokeError(reason instanceof Error ? reason.message : "Something went wrong");
    }
  }

  const [page, setPage] = useState<"setup" | "activity">("setup");
  return (
    <div className="flex flex-col gap-6">
      {props.activity ? (
        <div role="tablist" aria-label="Connect your agent" className="flex gap-4 text-[13px]">
          {(["setup", "activity"] as const).map((id) => (
            <button key={id} type="button" role="tab" aria-selected={page === id} onClick={() => setPage(id)}
              style={{ color: page === id ? PRIMARY : SECONDARY, borderBottom: page === id ? `2px solid ${PRIMARY}` : "2px solid transparent" }}>
              {id === "setup" ? "Setup & tokens" : "Activity"}
            </button>
          ))}
        </div>
      ) : null}
      {page === "activity" && props.activity ? props.activity : <>
      <p className="text-[13px]" style={{ color: SECONDARY }}>
        Let a coding agent on your computer control Matrix: list computers, open terminals, start agents, read results and manage apps. Uses MCP or the REST API with scoped tokens.
      </p>
      <section className="flex flex-col gap-2">
        <div role="tablist" aria-label="Agent" className="flex gap-3 text-[13px]">
          {AGENT_CLIENTS.map((agent) => (
            <button key={agent.id} type="button" role="tab" aria-selected={client === agent.id} onClick={() => setClient(agent.id)}
              className="pb-1" style={{ color: client === agent.id ? PRIMARY : SECONDARY, borderBottom: client === agent.id ? `2px solid ${PRIMARY}` : "2px solid transparent" }}>
              {agent.label}
            </button>
          ))}
          {props.onOpenApi ? <button type="button" onClick={props.onOpenApi} className="ml-auto text-[12px] underline" style={{ color: SECONDARY }}>OpenAPI document</button> : null}
        </div>
        <pre aria-label="Agent config" className="overflow-x-auto rounded-lg p-3 text-[12px]" style={{ background: "rgba(127,127,127,0.08)", color: PRIMARY }}>
          {agentConfigSnippet(client, hint, props.platformUrl)}
        </pre>
        <p className="text-[12px]" style={{ color: SECONDARY }}>Paste into the agent&apos;s MCP settings. The token is shown once.</p>
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-[14px] font-semibold" style={{ color: PRIMARY }}>Tokens</h3>
            <p className="text-[12px]" style={{ color: SECONDARY }}>Scoped, expiring and revocable. Every action is attributed to its token.</p>
          </div>
          {!creating ? <button type="button" disabled={props.offline} onClick={() => setCreating(true)} className="rounded-md px-3 py-1 text-[13px] disabled:opacity-50"
            style={{ background: PRIMARY, color: "var(--background, #ffffff)" }}>New token</button> : null}
        </div>
        {props.offline ? <p role="status" className="text-[12px]" style={{ color: SECONDARY }}>Reconnect to create tokens · list may be stale</p> : null}
        {creating ? (
          <NewTokenForm computers={props.computers} offline={props.offline} onCreate={props.onCreate} onCancel={() => setCreating(false)}
            onCreated={(result) => { setCreating(false); setFresh({ id: result.token.id, secret: result.secret }); }} />
        ) : null}
        {fresh ? (
          <div role="status" className="rounded-lg border p-3 text-[12px]" style={{ borderColor: LINE, color: PRIMARY }}>
            <div className="mb-1 font-medium">Copy this token now. It is shown once.</div>
            <code className="break-all">{fresh.secret}</code>
            <div className="mt-2"><button type="button" onClick={() => setFresh(null)} className="underline">Done</button></div>
          </div>
        ) : null}
        {props.tokens === null ? (
          props.error ? <p role="alert" className="text-[12px]" style={{ color: SECONDARY }}>{props.error}</p>
            : props.loading ? <div aria-label="Loading tokens" className="h-16 animate-pulse rounded-lg motion-reduce:animate-none" style={{ background: "rgba(127,127,127,0.08)" }} /> : null
        ) : props.tokens.length === 0 ? (
          <p className="text-[12px]" style={{ color: SECONDARY }}>No tokens yet</p>
        ) : (
          <ul aria-label="Tokens" className="overflow-hidden rounded-lg border" style={{ borderColor: LINE }}>
            {props.tokens.map((token, index) => (
              <TokenRow key={token.id} token={token} first={index === 0} now={props.now} label={label}
                confirming={confirming === token.id} onAsk={() => setConfirming(token.id)} onCancel={() => setConfirming(null)}
                onConfirm={() => { void revoke(token.id); }} />
            ))}
          </ul>
        )}
        {revokeError ? <p role="alert" className="text-[12px]" style={{ color: "#dc2626" }}>{revokeError}</p> : null}
      </section>
      </>}
    </div>
  );
}
