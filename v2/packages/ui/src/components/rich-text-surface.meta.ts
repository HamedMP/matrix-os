import type { ComponentMeta } from "../meta";

export const richTextSurfaceMeta = {
  component: "RichTextSurface",
  whenNotToUse: [
    {
      when: "Chat messages",
      why: "Chat uses AI Elements with its own message layout.",
      instead: "the chat message components",
    },
    {
      when: "A short label or description",
      why: "The surface sets page typography, scrolling and a 3xl measure for whole documents.",
      instead: "plain text with a type class",
    },
  ],
  aliases: ["prose", "WYSIWYG surface", "markdown editor surface"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    "<RichTextSurface><EditorContent editor={editor} /></RichTextSurface> — styles the ProseMirror document (headings, lists, task lists, tables, code) with role tokens.",
} satisfies ComponentMeta;
