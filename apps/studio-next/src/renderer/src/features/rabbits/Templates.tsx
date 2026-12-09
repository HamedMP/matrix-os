import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { Button, ErrorBanner, RabbitAvatar } from "@matrix-os/studio-ui";
import { startHatch } from "./actions";
import { useTemplatesLive, useTemplates } from "./templates-store";

const GROUPS = [["coding", "Coding"], ["planning", "Planning"], ["releases", "Releases"], ["support", "Support"], ["ops", "Ops"], ["everyday", "Everyday"]] as const;

/** Rabbit templates tab (R.1 Templates, 34.1 cards): server-owned starting points, grouped; Hatch opens the New rabbit dialog on it. */
export function TemplatesSurface() {
  const client = useClient();
  const { templates, status } = useTemplatesLive();
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface-base">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border-default pr-3 pl-5">
        <h1 className="type-body-medium text-text-primary">Rabbit templates</h1>
        {templates.length ? <span className="type-small text-text-muted">{templates.length}</span> : null}
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-5">
        {status === "error" ? (
          <ErrorBanner message="Templates didn’t load." action={<Button size="sm" variant="outline" onClick={() => { useTemplates.setState({ status: "idle" }); void useTemplates.getState().load(); }}>Retry</Button>} />
        ) : null}
        {GROUPS.map(([group, label]) => {
          const items = templates.filter((template) => template.group === group);
          if (!items.length) return null;
          return (
            <section key={group} className="flex flex-col gap-2.5">
              <h2 className="type-heading text-text-primary">{label}</h2>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
                {items.map((template) => (
                  <div key={template.templateId} className="flex items-start gap-3 rounded-xl border border-border-default bg-surface-base p-3.5">
                    <RabbitAvatar fur={template.look.colour} size={40} />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="type-body-medium truncate text-text-primary">{template.name}</span>
                      <span className="type-small text-text-muted">{template.description}</span>
                      <span className="type-caption text-text-faint">{template.trigger}</span>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => startHatch(shellContext(client), template.templateId)}>Hatch</Button>
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
