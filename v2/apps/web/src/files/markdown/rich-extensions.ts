import Image from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";

export const documentExtensions = [
  StarterKit.configure({ underline: false, link: { openOnClick: false, autolink: true } }),
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: { resizable: false } }),
  Image,
];

export const richExtensions = [...documentExtensions, Markdown.configure({ indentation: { style: "space", size: 2 } })];

export const tidyMarkdown = (markdown: string) => `${markdown.replace(/\n{3,}/g, "\n\n").trim()}\n`;
