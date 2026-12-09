import { useEffect, useState } from "react";
import type { RabbitTemplateSummary } from "@matrix-os/contracts/rabbits";
import { RabbitsClientError, type RabbitsClient } from "../rabbits-client.js";
import { TEMPLATE_GROUP_LABEL } from "./TemplateGallery.js";

const STRIP_SIZE = 4;

/**
 * 3d.1 "Start from a template" (live Figma 3043:6398): the catalog's first four, each opening Hatch from it. A catalog
 * that fails to load leaves no strip; the full gallery stays one step away in the Rabbits app.
 */
export function TemplateStrip({ client, onPick }: { client: Pick<RabbitsClient, "templates">; onPick: (template: RabbitTemplateSummary) => void }) {
  const [templates, setTemplates] = useState<RabbitTemplateSummary[] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    client.templates(controller.signal).then((list) => setTemplates(list.slice(0, STRIP_SIZE)), (error: unknown) => {
      if (controller.signal.aborted) return;
      console.warn("[rabbits] template strip unavailable", error instanceof RabbitsClientError ? error.code : "UnknownError");
      setTemplates([]);
    });
    return () => { controller.abort(); };
  }, [client]);
  if (!templates || templates.length === 0) return null;
  return (
    <section className="matrix-rabbit-template-strip" aria-labelledby="rabbit-template-strip">
      <h2 id="rabbit-template-strip">Start from a template</h2>
      <ul>
        {templates.map((entry) => (
          <li key={entry.templateId}>
            <button type="button" onClick={() => onPick(entry)} aria-label={`${entry.name}: ${entry.description}`}>
              <span className="matrix-rabbit-template-strip-group">{TEMPLATE_GROUP_LABEL[entry.group]}</span>
              <span className="matrix-rabbit-template-strip-name">{entry.name}</span>
              <span className="matrix-rabbit-template-description">{entry.description}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
