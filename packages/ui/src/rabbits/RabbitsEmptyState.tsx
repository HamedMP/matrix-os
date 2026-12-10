import { MATRIX_RABBIT_LOOK } from "@matrix-os/contracts/rabbits";
import { RabbitFlatAvatar } from "./RabbitFlatAvatar.js";
import { HowToHatch } from "./HowToHatch.js";

/** R.13 / 76-E empty state. Never "All rabbits healthy" over an empty set. */
export function RabbitsEmptyState({ onNewRabbit }: { onNewRabbit?: () => void }) {
  return (
    <>
      <section className="matrix-rabbits-empty" aria-labelledby="matrix-rabbits-empty-title">
        <RabbitFlatAvatar look={MATRIX_RABBIT_LOOK} size={48} />
        <h2 id="matrix-rabbits-empty-title">Make your first rabbit</h2>
        <p>Describe a role to hatch your first rabbit.</p>
        {onNewRabbit ? <button type="button" className="matrix-rabbits-primary" onClick={onNewRabbit}>New rabbit</button> : null}
      </section>
      <HowToHatch />
    </>
  );
}
