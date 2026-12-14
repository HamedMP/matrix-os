import type { ComponentMeta } from "../meta";

export const sidebarRowMeta = {
  component: "SidebarRow",
  whenNotToUse: [
    {
      when: "A list inside the workspace (cards, tables, the Live now list)",
      why: "Sidebar rows use chrome hover colours and a 29 px height that only fit the sidebar.",
      instead: "a row built from text-body/text-caption inside a <Card>",
    },
  ],
  limits: { maxLabelChars: 40 },
  aliases: ["nav item", "library row"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<SidebarRow icon={<Folder />} label={project.name} meta={count} render={<Link to="/projects/$projectId" params={{ projectId }} />} />',
} satisfies ComponentMeta;
