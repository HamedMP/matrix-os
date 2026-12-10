import { Gauge, KeyRound, SquareTerminal } from "lucide-react";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { AUTH_KIND, MAYBE_INPUT_KIND, OUT_OF_USAGE_KIND, type InboxRowModel } from "./inbox-model.js";
import "./agents-page.css";

/** Actions the blocked kinds offer beyond Open. A host shows each one only when it can run it. */
export type BlockedAction = "sign_in" | "switch_account" | "move" | "wait_for_reset" | "not_blocked";
export type BlockedActions = Partial<Record<BlockedAction, (row: InboxRowModel) => void>>;

const BLOCKED_KINDS: ReadonlySet<string> = new Set([AUTH_KIND, OUT_OF_USAGE_KIND, MAYBE_INPUT_KIND]);
export function isBlockedRow({ item }: InboxRowModel): boolean {
  return BLOCKED_KINDS.has(item.kind);
}

const HARNESS: Record<string, string> = { claude: "Claude", codex: "Codex", opencode: "OpenCode", pi: "Pi", agy: "Antigravity", hermes: "Hermes" };

/**
 * Figma 85.11 cards: a signed-out harness, a plan out of usage, and a guessed "maybe waiting for input" agent.
 * Open always works; the other actions appear when the host passes their handler.
 */
export function BlockedRow({ row, actions, onOpen }: { row: InboxRowModel; actions?: BlockedActions; onOpen(): void }) {
  const { item } = row;
  const harness = item.harness ? HARNESS[item.harness] ?? item.harness : "the agent";
  const maybe = item.kind === MAYBE_INPUT_KIND;
  const spec = item.kind === AUTH_KIND
    ? { icon: KeyRound, pill: "Sign in", tone: "needs-you" as const, buttons: [["sign_in", `Sign in to ${harness}`], ["switch_account", "Use another account"]] as const }
    : item.kind === OUT_OF_USAGE_KIND
      ? { icon: Gauge, pill: "Out of usage", tone: "failed" as const, buttons: [["move", "Move to another agent"], ["switch_account", "Switch account"], ["wait_for_reset", "Wait for reset"]] as const }
      : { icon: SquareTerminal, pill: "Maybe", tone: "neutral" as const, buttons: [] as const };
  const Icon = spec.icon;
  const shown = spec.buttons.filter(([action]) => actions?.[action]);
  return <article aria-label={item.title} className="agents-blocked" data-maybe={maybe ? "true" : undefined}>
    <header className="agents-blocked-meta">
      <Icon aria-hidden size={15} strokeWidth={1.75} />
      <span>{[item.harness, row.computerName].filter(Boolean).join(" · ")}</span>
      {maybe ? <span className="agents-blocked-guess">Guessed from output</span> : null}
      <Pill tone={spec.tone}>{spec.pill}</Pill>
    </header>
    <h3>{item.title}</h3>
    {item.preview ? <p>{item.preview}</p> : null}
    <div className="agents-blocked-actions">
      {shown.map(([action, label], index) => <Button key={action} tone="studio" size="sm" variant={index === 0 ? "primary" : "secondary"}
        onClick={() => actions?.[action]?.(row)}>{label}</Button>)}
      {item.target.kind !== "none" ? <Button tone="studio" size="sm" variant={maybe ? "secondary" : "ghost"} onClick={onOpen}>{maybe ? "Open pane" : "Open"}</Button> : null}
      {maybe && actions?.not_blocked ? <Button tone="studio" size="sm" variant="ghost" onClick={() => actions.not_blocked?.(row)}>Not blocked</Button> : null}
    </div>
  </article>;
}
