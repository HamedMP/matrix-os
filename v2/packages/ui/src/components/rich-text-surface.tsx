import type { ReactNode } from "react";

const RichTextSurface = ({ children }: { readonly children: ReactNode }) => (
  <div
    className={[
      "min-h-0 min-w-0 flex-1 overflow-y-auto text-chat text-foreground",
      "[&_.ProseMirror]:mx-auto [&_.ProseMirror]:flex [&_.ProseMirror]:min-h-full [&_.ProseMirror]:max-w-3xl [&_.ProseMirror]:flex-col [&_.ProseMirror]:gap-3 [&_.ProseMirror]:px-8 [&_.ProseMirror]:py-6 [&_.ProseMirror]:outline-none",
      "[&_h1]:text-title [&_h1]:text-balance [&_h2]:mt-2 [&_h2]:text-heading [&_h3]:text-chat [&_h3]:font-semibold [&_h4]:font-semibold",
      "[&_strong]:font-semibold [&_a]:underline [&_a]:decoration-input [&_a]:underline-offset-2",
      "[&_ul]:flex [&_ul]:list-disc [&_ul]:flex-col [&_ul]:gap-1 [&_ul]:pl-5 [&_ol]:flex [&_ol]:list-decimal [&_ol]:flex-col [&_ol]:gap-1 [&_ol]:pl-5",
      "[&_ul[data-type=taskList]]:list-none [&_ul[data-type=taskList]]:pl-0 [&_li[data-checked]]:flex [&_li[data-checked]]:items-start [&_li[data-checked]]:gap-2 [&_li[data-checked]>label]:mt-0.5 [&_li[data-checked]>div]:min-w-0 [&_li[data-checked]>div]:flex-1 [&_li[data-checked=true]>div]:text-muted-foreground [&_li[data-checked=true]>div]:line-through",
      "[&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground",
      "[&_code]:rounded-sm [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-mono [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0",
      "[&_hr]:border-border [&_img]:max-w-full [&_img]:rounded-md",
      "[&_table]:w-full [&_table]:border-collapse [&_table]:overflow-hidden [&_table]:rounded-md [&_table]:text-small [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-border [&_th]:bg-muted [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-medium",
      "[&_.selectedCell]:bg-accent [&_.ProseMirror-selectednode]:outline [&_.ProseMirror-selectednode]:outline-ring",
    ].join(" ")}
  >
    {children}
  </div>
);

export { RichTextSurface };
