import { useId, type ReactNode } from "react";
import { Input } from "../Input.js";
import { RABBIT_WORK_INPUTS, type RabbitWorkEditor } from "./use-rabbit-work-fields.js";

export function RabbitWorkSection({ work, children }: { work: RabbitWorkEditor; children?: ReactNode }) {
  const id = useId();
  return (
    <section className="matrix-rabbit-section" aria-labelledby={id}>
      <h2 id={id}>Work</h2>
      {RABBIT_WORK_INPUTS.map(({ field, label, maxLength, message, ...input }) => (
        <Input key={field} {...input} tone="studio" id={`${id}-${field}`} label={label} maxLength={maxLength}
          inputMode={field === "email" ? "email" : undefined} value={work.value(field)}
          error={work.error(field) ? message : undefined} onBlur={() => work.blur(field)}
          onChange={(event) => work.change(field, event.target.value)} />
      ))}
      {children}
    </section>
  );
}
