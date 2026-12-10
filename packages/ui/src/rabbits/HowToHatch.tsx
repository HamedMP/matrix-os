import { useId } from "react";
import { ArrowRight } from "lucide-react";
import { MATRIX_RABBIT_LOOK } from "@matrix-os/contracts/rabbits";
import { RabbitFlatAvatar } from "./RabbitFlatAvatar.js";

const SETUP_PATHS = [
  { label: "Traditional", steps: ["Model", "Prompt", "Tools", "Workflow", "Agent"] },
  { label: "Matrix", steps: ["Purpose", "Personality", "Skills", "Environment", "Rabbit"] },
] as const;

/** The static R.5d explainer, used by empty Hatch and the empty gallery. */
export function HowToHatch() {
  const title = useId();
  return (
    <section className="matrix-hatch-explainer" aria-labelledby={title}>
      <h2 id={title}>How you make an agent</h2>
      <p className="matrix-rabbit-caption">Set up its character first. Configuration is under Advanced.</p>
      {SETUP_PATHS.map(({ label, steps }) => (
        <div key={label} className="matrix-hatch-explainer-path" data-matrix={label === "Matrix" || undefined}>
          <span>{label}</span>
          <ol role="list" aria-label={label}>
            {steps.map((step, index) => (
              <li key={step}>
                {index > 0 ? <ArrowRight size={13} aria-hidden="true" /> : null}
                <span>
                  {step === "Rabbit" ? <RabbitFlatAvatar look={{ ...MATRIX_RABBIT_LOOK, colour: "sky" }} size={28} /> : null}
                  {step}
                </span>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </section>
  );
}
