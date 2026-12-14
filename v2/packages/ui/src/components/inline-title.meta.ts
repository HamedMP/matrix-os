import type { ComponentMeta } from "../meta";

export const inlineTitleMeta = {
  component: "InlineTitle",
  whenNotToUse: [
    {
      when: "A title the person cannot rename (computers, Settings pages)",
      why: "The pencil promises an edit; showing it on fixed titles misleads.",
      instead: '<h1 className="text-title">',
    },
    {
      when: "A field inside a form",
      why: "Forms save on submit; an inline title saves on Enter or blur.",
      instead: "<TextField>",
    },
  ],
  allowedClasses: [],
  allowedStyles: [],
  example: '<InlineTitle value={project.name} editLabel="Rename project" onCommit={rename} />',
} satisfies ComponentMeta;
