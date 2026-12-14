import type { ComponentMeta } from "../meta";

export const composerNoticeMeta = {
  component: "ComposerNotice",
  whenNotToUse: [
    {
      when: "A message that is not about sending in this chat",
      why: "The notice is tucked under the composer and only makes sense next to it.",
      instead: "a toast or <StateMessage>",
    },
    {
      when: "An error from a turn that already ran",
      why: "Turn failures belong to the turn in the timeline, with Retry.",
      instead: "the failure line in the turn",
    },
  ],
  aliases: ["provider warning", "composer banner"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<ChatComposer notice={<ComposerNotice actions={<Button size="sm" variant="ghost">Sign in</Button>} onDismiss={hide}>The posthog MCP server is not signed in.</ComposerNotice>} … />',
} satisfies ComponentMeta;
