import type { ComponentMeta } from "../meta";

export const chatComposerMeta = {
  component: "ChatComposer",
  whenNotToUse: [
    {
      when: "A single-line field in a form or dialog",
      why: "The composer sends on Enter and owns the send/stop button; a form field does neither.",
      instead: "<TextField>",
    },
    {
      when: "Editing a document or a long note",
      why: "The composer grows to 240 px and then scrolls; documents need a full editor.",
      instead: "the Files text editor",
    },
  ],
  limits: { maxLabelChars: 48 },
  aliases: ["prompt input", "message box"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<ChatComposer label="Ask anything" placeholder="Ask anything. @ files, / commands" value={draft} onValueChange={setDraft} canSubmit={!!draft.trim()} onSubmit={send} controls={<ModelPicker … />} />',
} satisfies ComponentMeta;
