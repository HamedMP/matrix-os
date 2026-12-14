import type { ComponentMeta } from "../meta";

export const listRowMeta = {
  component: "ListRow",
  whenNotToUse: [
    {
      when: "A row in the sidebar",
      why: "Sidebar rows use chrome colours and number hints.",
      instead: "<SidebarRow>",
    },
    {
      when: "A session with a live status",
      why: "Session lines show status pills and branch chips at a fixed height.",
      instead: "the session line on the computer overview",
    },
  ],
  limits: { maxLabelChars: 60 },
  aliases: ["directory row", "picker row"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<ListRow icon={<PlaceIcon … />} label={project.name} description="This computer · ~/site" render={<Link to="/projects/$projectId" params={{ projectId }} />} />',
} satisfies ComponentMeta;
