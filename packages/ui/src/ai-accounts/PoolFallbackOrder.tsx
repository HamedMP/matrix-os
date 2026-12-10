import { useId, useRef } from "react";
import { GripVertical, X } from "lucide-react";
import type { PoolMember } from "@matrix-os/contracts/ai-accounts";
import { InfoTip } from "../studio/primitives/InfoTip.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Button } from "../Button.js";
import { AccountMark, type AccountObservation } from "./AccountQuotaList.js";
import { resetsIn } from "./AccountsOverview.js";

const KIND_LABEL: Record<PoolMember["kind"], string> = {
  personal_subscription: "Subscription",
  team_seat: "Team plan",
  api_key: "Pay as you go",
  // Figma 34.11 sublines name the funding, never repeat the account's name.
  matrix_credit: "Prepaid credit",
};

function tightest(observation?: AccountObservation) {
  return observation?.windows.reduce<AccountObservation["windows"][number] | undefined>(
    (worst, window) => (!worst || window.percent > worst.percent ? window : worst), undefined);
}

/**
 * Figma 34.11 (revised, 3148:94294): the order for new runs as account rows. Each row shows the tightest usage
 * window and a state: Limit reached, Next (where new runs start) or Standby. Rows reorder by drag or arrow keys.
 */
/** WS-15 pool read: present only while a Matrix-local limit observation applies to the member. */
export type ObservedLimit = NonNullable<PoolMember["observedLimit"]>;
export const observedLimitOf = (member: PoolMember): ObservedLimit | undefined => member.observedLimit;

export function PoolFallbackOrder({ members, observations, onReorder, onRemove, now = Date.now(), footer, onResetLimit, resetting = null }: {
  members: PoolMember[];
  observations?: Readonly<Record<string, AccountObservation>>;
  onReorder(members: PoolMember[]): void;
  onRemove(member: PoolMember): void;
  now?: number;
  /** The last row of the card (Add to order). */
  footer?: React.ReactNode;
  /** Figma 34.11 "Reset now": clears the member's Matrix-local limit (WS-15 resetLimit). */
  onResetLimit?(member: PoolMember, limit: ObservedLimit): void;
  /** The member whose reset is in flight. */
  resetting?: string | null;
}) {
  const dragged = useRef<string | null>(null);
  const instructions = useId();
  const eligible = members.filter(member => member.enabled && member.autoSwitchTarget);
  const move = (from: number, to: number) => {
    if (from < 0 || to < 0 || to >= eligible.length || from === to) return;
    const reordered = [...eligible];
    reordered.splice(to, 0, ...reordered.splice(from, 1));
    let position = 0;
    onReorder(members.map(member => member.enabled && member.autoSwitchTarget ? reordered[position++]! : member));
  };
  const limited = (member: PoolMember) => (tightest(observations?.[member.accountRef])?.percent ?? 0) >= 100
    || observedLimitOf(member) !== undefined;
  const nextId = eligible.find(member => !limited(member))?.id;
  // Every enabled member in its recorded position. Ineligible ones (personal subscriptions) are shown with their
  // observed limit and reset but stay manual only: they never reorder or become Next.
  const shown = members.filter(member => member.enabled);
  return <div className="mx-settings-card mx-pool__order-card">
    <span className="sr-only" id={instructions}>Use the up and down arrow keys to change fallback order.</span>
    {shown.length === 0 ? <p className="mx-pool__empty-row">No accounts in the order yet. Add a team seat, API key or credit.</p> : null}
    <ol className="mx-pool__list" aria-label="Fallback order">{shown.map((member) => {
      const index = eligible.indexOf(member);
      const automatic = index >= 0;
      const observed = observations?.[member.accountRef];
      const worst = tightest(observed);
      const localLimit = observedLimitOf(member);
      const atLimit = limited(member);
      // Reset timing is text from a current reading only; resetsIn drops a reset already in the past.
      const subtitle = (atLimit ? resetsIn(worst?.resetsAt ?? localLimit?.cooldownUntil, now) : null) ?? KIND_LABEL[member.kind];
      const usage = worst ? `${worst.label} ${Math.round(worst.percent)}%` : observed?.fallbackDetail;
      return <li className="mx-pool__member" key={member.id} data-manual={automatic ? undefined : "true"}
        onDragOver={event => { if (automatic && dragged.current) event.preventDefault(); }}
        onDrop={event => {
          event.preventDefault();
          if (automatic) move(eligible.findIndex(item => item.id === dragged.current), index);
          dragged.current = null;
        }}>
        {automatic ? <IconButton className="mx-pool__grip" icon={GripVertical} label={`Reorder ${member.label}`} draggable aria-describedby={instructions}
          onDragStart={event => {
            dragged.current = member.id;
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", member.label);
          }}
          onDragEnd={() => { dragged.current = null; }}
          onKeyDown={event => {
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            move(index, index + (event.key === "ArrowUp" ? -1 : 1));
          }} /> : <span className="mx-pool__grip-space" aria-hidden="true" />}
        <AccountMark member={member} observation={observed} />
        <span className="mx-pool__label"><strong>{member.label}</strong><small>{subtitle}</small></span>
        {usage ? <span className="mx-pool__usage">{usage}
          {!worst && observed?.fallbackDetailHint && <> <InfoTip label={`About ${member.label} usage`}>
            {observed.fallbackDetailHint}
          </InfoTip></>}
        </span> : null}
        {atLimit ? <Pill tone="failed">Limit reached</Pill>
          : !automatic ? <Pill title="Used when you choose it; never switched to automatically.">Manual only</Pill>
          : member.id === nextId ? <Pill tone="info">Next</Pill> : <Pill>Standby</Pill>}
        {localLimit && onResetLimit ? (
          <>
            <Button tone="studio" variant="outline" size="sm" aria-label={`Reset now: ${member.label}`}
              disabled={resetting !== null} onClick={() => onResetLimit(member, localLimit)}>Reset now</Button>
            <InfoTip label={`About resetting ${member.label}`}>This clears the cooldown in Matrix. If the provider still limits this account, it will pause again.</InfoTip>
          </>
        ) : null}
        <IconButton className="mx-pool__remove" icon={X} label={`Remove ${member.label}`} onClick={() => onRemove(member)} />
      </li>;
    })}</ol>
    {footer}
  </div>;
}
