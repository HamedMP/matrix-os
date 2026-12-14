import type { ComponentMeta } from "../meta";

export const viewSwitcherMeta = {
  component: "ViewSwitcher",
  whenNotToUse: [
    {
      when: "Choosing a setting inside a page (theme, density, a filter)",
      why: "The switcher changes the whole window's presentation and lives only in the title bar; a page control would read as a mode change.",
      instead: "<ChoiceCards> or <PageTabs>",
    },
    {
      when: "Offering a view that is not built yet",
      why: "Every row switches the window immediately; a row that does nothing is a fake button.",
      instead: "leave the view out of `views` until it works",
    },
  ],
  limits: { maxLabelChars: 24 },
  aliases: ["mode switcher", "view picker"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<ViewSwitcher trigger="chip" heading="View" views={views} value={mode} onValueChange={setMode} shortcut="⌘⇧D" footer={{ icon: <RefreshCw />, text: "Open tabs stay running." }} />',
} satisfies ComponentMeta;
