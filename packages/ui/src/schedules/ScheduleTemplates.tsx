import { Plus } from "lucide-react";
import type { z } from "zod/v4";
import type { ScheduleTemplateSchema } from "@matrix-os/contracts/schedules";
import type { ScheduleDraftSeed } from "./NewScheduleDialog.js";

type Template = z.infer<typeof ScheduleTemplateSchema>;

/** Figma 3e.1: no schedules yet, start from a template or from scratch. */
export function ScheduleTemplates({ templates, disabled, onPick }: { templates: readonly Template[]; disabled: boolean; onPick: (seed: ScheduleDraftSeed | null) => void }) {
  return (
    <section className="sch-empty" aria-labelledby="sch-empty-title">
      <h2 id="sch-empty-title">No schedules yet</h2>
      <p>Run prompts on a schedule, even offline.</p>
      <h3 id="sch-templates-title">Start from a template</h3>
      <ul className="sch-templates" aria-labelledby="sch-templates-title">
        {templates.map((t) => (
          <li key={t.id}>
            <button type="button" className="sch-template" disabled={disabled} onClick={() => onPick({ name: t.name, prompt: t.prompt, trigger: t.trigger })}>
              <span className="sch-template-category">{t.category}</span><strong>{t.name}</strong><span>{t.summary}</span>
            </button>
          </li>
        ))}
        <li>
          <button type="button" className="sch-template sch-template-scratch" disabled={disabled} onClick={() => onPick(null)}>
            <Plus size={14} aria-hidden /> Start from scratch
          </button>
        </li>
      </ul>
    </section>
  );
}
