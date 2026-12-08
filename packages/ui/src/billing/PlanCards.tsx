import { MATRIX_LARGE_SHAPE_CONTACT, type MatrixHostedBillingPlanSlug, type MatrixHostedBillingRegionSlug } from "@matrix-os/contracts";
import type { FreeOfferState, MachineCatalog, OfferedMachine } from "@matrix-os/contracts/lifecycle";
import type { ReactNode } from "react";
import { FreeOfferSlot } from "./FreeOfferSlot.js";
import { FREE_CARD_MODEL, freeCardDetail, planCardModels } from "./plan-presentation.js";

export type PlanChoice = MatrixHostedBillingPlanSlug | "matrix_free";

export interface PlanCardsProps {
  regionSlug: MatrixHostedBillingRegionSlug;
  selected: PlanChoice | null;
  onSelect(choice: PlanChoice): void;
  /** Free card state from `GET /billing/offers`; null while loading. Omit to hide the Free card. */
  freeOffer?: FreeOfferState | null;
  /** The Free computer's idle threshold from `GET /billing/offers`; omitted shows the Studio v2 default. */
  freeIdleSleepMinutes?: number;
  /** WS-16 `WaitlistCard` mount (81.1), shown when free is full or closed (decision D6). */
  waitlist?: () => ReactNode;
  /** The catalog checkout sells (from `/billing/offers`); omitted shows today's shapes. */
  catalog?: MachineCatalog;
  /** The memory checkout sells per plan and region (from `/billing/offers`); wins over `catalog` when present. */
  machines?: readonly OfferedMachine[];
  /** Paid plans the owner may not pick here (for example above an entitlement). */
  disabledPlans?: readonly MatrixHostedBillingPlanSlug[];
  /** Entitlement plans for checkout-free setup. Omit for public purchase. */
  grantedPlans?: readonly MatrixHostedBillingPlanSlug[];
  /** WS-16's waitlist mount for 64 GB; without it the 64 GB card offers Contact us only. */
  largeWaitlist?: () => ReactNode;
}

/** 64 GB is not sold (Hamed, 2026-12-08): a lead and waitlist card, never a checkout. */
function LargeShapeCard({ waitlist }: { waitlist?: () => ReactNode }) {
  return (
    <div className="mx-plan-card mx-plan-card--contact" role="group" aria-label={MATRIX_LARGE_SHAPE_CONTACT.headline}>
      <span className="mx-plan-card__head">
        <span className="mx-plan-card__name">{MATRIX_LARGE_SHAPE_CONTACT.headline}</span>
      </span>
      <span className="mx-plan-card__detail">{MATRIX_LARGE_SHAPE_CONTACT.detail}</span>
      <span className="mx-plan-card__contact">
        <a className="mx-plan-card__action" href={MATRIX_LARGE_SHAPE_CONTACT.contactHref}>{MATRIX_LARGE_SHAPE_CONTACT.contactLabel}</a>
        {waitlist ? waitlist() : null}
      </span>
    </div>
  );
}

function Card({
  label, price, detail, badge, selected, disabled, onSelect,
}: {
  label: string; price: string | null; detail: string; badge: string | null;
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
      {price !== null ? <span className="mx-plan-card__price">
        {price}
        <span className="mx-plan-card__interval"> /month</span>
      </span> : null}
      <span className="mx-plan-card__detail">{detail}</span>
      <span className="mx-plan-card__action">{selected ? "Selected" : "Choose"}</span>
    </button>
  );
}

/** L4.1 plan cards (Figma 3183:123715): Free, Starter, Builder, then "Need 64 GB?", monthly only. */
export function PlanCards({ regionSlug, selected, onSelect, freeOffer, freeIdleSleepMinutes, waitlist, catalog = "current", machines, disabledPlans = [], grantedPlans, largeWaitlist }: PlanCardsProps) {
  const plans = planCardModels(regionSlug, catalog, machines, grantedPlans);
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
              detail={`${freeCardDetail(freeIdleSleepMinutes)} · ${FREE_CARD_MODEL.hosting}`}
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
          disabled={disabled.has(plan.slug) || plan.unavailable}
          onSelect={() => onSelect(plan.slug)}
        />
      ))}
      {grantedPlans ? null : <LargeShapeCard waitlist={largeWaitlist} />}
    </div>
  );
}
