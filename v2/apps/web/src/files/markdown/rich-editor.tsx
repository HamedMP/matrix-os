import { RichTextSurface } from "@mos/ui/components/rich-text-surface";
import { EditorContent, useEditor } from "@tiptap/react";
import { useEffect, useRef } from "react";

import { richExtensions, tidyMarkdown } from "./rich-extensions";

type RichEditorProps = {
  readonly label: string;
  readonly text: string;
  readonly onEdit: (text: string) => void;
};

export const RichEditor = ({ label, text, onEdit }: RichEditorProps) => {
  const emitted = useRef(text);
  const editor = useEditor({
    extensions: richExtensions,
    content: text,
    contentType: "markdown",
    autofocus: "start",
    editorProps: { attributes: { "aria-label": label, spellcheck: "true" } },
    onUpdate: ({ editor: current }) => {
      const next = tidyMarkdown(current.getMarkdown());
      emitted.current = next;
      onEdit(next);
    },
  });

  useEffect(() => {
    if (text === emitted.current) return;
    emitted.current = text;
    editor.commands.setContent(text, { contentType: "markdown", emitUpdate: false });
  }, [editor, text]);

  return (
    <RichTextSurface>
      <EditorContent editor={editor} className="min-h-full" />
    </RichTextSurface>
  );
};

export default RichEditor;
