import type { MatrixHostedBillingPlanSlug, MatrixHostedBillingRegionSlug } from "@matrix-os/contracts";
import type { FreeOfferState, MachineCatalog } from "@matrix-os/contracts/lifecycle";
import type { ReactNode } from "react";
import { FreeOfferSlot } from "./FreeOfferSlot.js";
import { FREE_CARD_MODEL, planCardModels } from "./plan-presentation.js";

export type PlanChoice = MatrixHostedBillingPlanSlug | "matrix_free";

export interface PlanCardsProps {
  regionSlug: MatrixHostedBillingRegionSlug;
  selected: PlanChoice | null;
  onSelect(choice: PlanChoice): void;
  /** Free card state from `GET /billing/offers`; null while loading. Omit to hide the Free card. */
  freeOffer?: FreeOfferState | null;
  /** WS-16 `WaitlistCard` mount (81.1), shown when free is full or closed (decision D6). */
  waitlist?: () => ReactNode;
  /** The catalog checkout sells (from `/billing/offers`); omitted shows today's shapes. */
  catalog?: MachineCatalog;
  /** Paid plans the owner may not pick here (for example above an entitlement). */
  disabledPlans?: readonly MatrixHostedBillingPlanSlug[];
}

function Card({
  label, price, detail, badge, selected, disabled, onSelect,
}: {
  label: string; price: string; detail: string; badge: string | null;
  selected: boolean; disabled?: boolean; onSelect(): void;
}) {
  return (
    <button
      type="button"
      className="mx-plan-card"
      data-selected={selected ? "true" : undefined}
      aria-pressed={selected}
      disabled={disabled}
      onClick={onSelect}
    >
      <span className="mx-plan-card__head">
        <span className="mx-plan-card__name">{label}</span>
        {badge ? <span className="mx-plan-card__badge">{badge}</span> : null}
      </span>
      <span className="mx-plan-card__price">
        {price}
        <span className="mx-plan-card__interval"> /month</span>
      </span>
      <span className="mx-plan-card__detail">{detail}</span>
      <span className="mx-plan-card__action">{selected ? "Selected" : "Choose"}</span>
    </button>
  );
}

/** L4.1 plan cards (Figma 3183:123715): Free, Starter, Builder, Max, monthly only. */
export function PlanCards({ regionSlug, selected, onSelect, freeOffer, waitlist, catalog = "current", disabledPlans = [] }: PlanCardsProps) {
  const plans = planCardModels(regionSlug, catalog);
  const disabled = new Set(disabledPlans);
  return (
    <div className="mx-plan-cards" role="group" aria-label="Plans">
      {freeOffer !== undefined ? (
        <FreeOfferSlot
          state={freeOffer}
          waitlist={waitlist}
          freeCard={(
            <Card
              label={FREE_CARD_MODEL.label}
              price={FREE_CARD_MODEL.priceLabel}
              detail={`${FREE_CARD_MODEL.detail} · ${FREE_CARD_MODEL.hosting}`}
              badge={null}
              selected={selected === "matrix_free"}
              onSelect={() => onSelect("matrix_free")}
            />
          )}
        />
      ) : null}
      {plans.map((plan) => (
        <Card
          key={plan.slug}
          label={plan.label}
          price={plan.priceLabel}
          detail={plan.detail}
          badge={plan.badge}
          selected={selected === plan.slug}
          disabled={disabled.has(plan.slug)}
          onSelect={() => onSelect(plan.slug)}
        />
      ))}
    </div>
  );
}
