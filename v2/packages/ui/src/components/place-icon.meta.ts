import type { ComponentMeta } from "../meta";

export const placeIconMeta = {
  component: "PlaceIcon",
  whenNotToUse: [
    {
      when: "Showing the state of a session or computer",
      why: "Tag colours are a person's label for a project or Space; state has its own colours.",
      instead: "<StatusDot> or <StatusPill>",
    },
  ],
  aliases: ["project avatar", "space icon"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<PlaceIcon icon={project.icon === "letter" ? null : <Rocket />} letter={project.name} color={project.color} />',
} satisfies ComponentMeta;
