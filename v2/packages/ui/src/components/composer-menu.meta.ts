import type { ComponentMeta } from "../meta";

export const composerMenuMeta = {
  component: "ComposerMenu",
  whenNotToUse: [
    {
      when: "A menu opened from a button",
      why: "The composer menu follows the text cursor and the keyboard stays in the message box; it has no trigger.",
      instead: "<ActionMenu> or a Base UI Menu",
    },
    {
      when: "Searching places, files or commands across the app",
      why: "The composer menu only completes what is typed after @, $ or / in a message.",
      instead: "the ⌘K go-to palette",
    },
  ],
  aliases: ["mention menu", "slash command menu", "autocomplete"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<ComposerMenu id={menuId} heading="Files" items={items} activeId={active} empty="No matching files or folders." onActive={setActive} onPick={pick} /> — pass it to <ChatComposer menu={…}> with menuId and the active option id so the message box is the combobox.',
} satisfies ComponentMeta;
