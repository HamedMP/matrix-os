import type { ComponentMeta } from "../meta";

export const chatMessageMeta = {
  component: "UserMessage",
  aliases: ["MessageMeta", "ThinkingLine", "chat bubble"],
  whenNotToUse: [
    {
      when: "The agent's answer",
      why: "Answers sit on the page without a bubble so long markdown reads like a document.",
      instead: "the Markdown renderer followed by <MessageMeta>",
    },
    {
      when: "A system notice or an error inside the transcript",
      why: "Bubbles are only for what the person wrote.",
      instead: "<StateMessage> or a status pill",
    },
  ],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<UserMessage images={<ImageThumb size="lg" … />}>{text}</UserMessage> · <MessageMeta text={answer} detail="Sonnet 5.5 · 14s" />',
} satisfies ComponentMeta;
