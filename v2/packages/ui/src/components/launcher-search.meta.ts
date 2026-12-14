import type { ComponentMeta } from "../meta";

export const launcherSearchMeta = {
  component: "LauncherSearch",
  whenNotToUse: [
    {
      when: "A field in a form or settings page",
      why: "The launcher search is a wide pill over the wallpaper that filters the app grid as you type.",
      instead: "<TextField>",
    },
    {
      when: "Opening search from the sidebar or title bar",
      why: "Those are buttons that open the ⌘K picker; they hold no text.",
      instead: "<SearchField>",
    },
  ],
  limits: { maxLabelChars: 24 },
  allowedClasses: [],
  allowedStyles: [],
  example: '<LauncherSearch label="Search apps" value={query} onValueChange={setQuery} onKeyDown={onKey} />',
} satisfies ComponentMeta;
