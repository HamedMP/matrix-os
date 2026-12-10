"use client";

import { useEffect, useRef, useState } from "react";
// react-doctor-disable-next-line react-doctor/prefer-dynamic-import -- already lazy: this whole module is code-split via React.lazy() at its consumers (PreviewTab.tsx and ChatFilePanel.tsx import CodeEditor with `lazy(() => import("./CodeEditor"))`), so the entire @codemirror/* graph is already a separate chunk loaded on demand. CodeMirror is mounted imperatively into a ref in the effect below, so an extra in-effect dynamic import() would only add a redundant code-split layer plus async/unmount race handling with no bundle benefit.
import { EditorView, keymap, lineNumbers, highlightActiveLine } from "@codemirror/view";
// react-doctor-disable-next-line react-doctor/prefer-dynamic-import -- already lazy: see note on the @codemirror/view import above; this module is loaded via React.lazy() at its consumers, so EditorState ships in that on-demand chunk rather than the initial bundle.
import { EditorState, type ChangeSet } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { useTheme } from "@/hooks/useTheme";
import { codeMirrorThemeStyles } from "@matrix-os/brand/themes/editor";
import { getThemeVariant } from "@matrix-os/brand/themes";
// react-doctor-disable-next-line react-doctor/prefer-dynamic-import -- the entire editor module is already loaded by React.lazy; this compartment belongs to the same lazy CodeMirror chunk.
import { Compartment } from "@codemirror/state";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { python } from "@codemirror/lang-python";

function getLanguageExtension(filename: string) {
  const ext = filename.includes(".")
    ? `.${filename.split(".").pop()!.toLowerCase()}`
    : "";
  switch (ext) {
    case ".js":
    case ".jsx":
      return javascript({ jsx: true });
    case ".ts":
    case ".tsx":
      return javascript({ jsx: true, typescript: true });
    case ".json":
      return json();
    case ".md":
      return markdown();
    case ".html":
      return html();
    case ".css":
      return css();
    case ".py":
      return python();
    default:
      return [];
  }
}

interface CodeEditorProps {
  content: string;
  filename: string;
  onChange?: (value: string, changes: ChangeSet) => void;
  readOnly?: boolean;
  ariaLabel?: string;
}

export function CodeEditor({ content, filename, onChange, readOnly = false, ariaLabel }: CodeEditorProps) {
  const theme = useTheme();
  const [themeCompartment] = useState(() => new Compartment());
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);

  const onChangeRef = useRef(onChange);
  // react-doctor-disable-next-line react-hooks-js/refs -- intentional latest-value ref sync so the CodeMirror updateListener (registered once per filename in the effect below) always calls the freshest onChange without tearing down and recreating the editor on every render.
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!containerRef.current) return;

    const state = EditorState.create({
      doc: content,
      extensions: [
        lineNumbers(),
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        EditorView.contentAttributes.of(readOnly ? { "aria-label": `Preview ${filename}`, "aria-readonly": "true" } : ariaLabel ? { "aria-label": ariaLabel } : {}),
        highlightActiveLine(),
        highlightSelectionMatches(),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
        getLanguageExtension(filename),
        themeCompartment.of([]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current?.(update.state.doc.toString(), update.changes);
          }
        }),
        EditorView.theme({
          "&": { height: "100%", fontSize: "13px" },
          ".cm-scroller": { overflow: "auto", fontFamily: "var(--font-mono)" },
        }),
      ],
    });

    const view = new EditorView({ state, parent: containerRef.current });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // react-doctor-disable-next-line react-doctor/exhaustive-deps -- `content` is intentionally omitted: it only seeds the editor's initial `doc` on (re)creation. Ongoing external content changes are applied in-place by the separate effect below; adding `content` here would destroy and rebuild the editor on every keystroke, dropping cursor/scroll/undo state.
  }, [filename, readOnly, ariaLabel]); // Re-create editor when filename changes

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const update = () => {
      const mode = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
      const e = getThemeVariant(theme.appearance?.themeId ?? "matrix", mode, theme.appearance?.customTheme).editor;
      view.dispatch({ effects: themeCompartment.reconfigure([
        EditorView.theme(codeMirrorThemeStyles(e), { dark: mode === "dark" }),
        syntaxHighlighting(HighlightStyle.define([
          { tag: tags.keyword, color: e.keyword }, { tag: tags.string, color: e.string },
          { tag: tags.comment, color: e.comment }, { tag: tags.number, color: e.number },
          { tag: tags.function(tags.variableName), color: e.function }, { tag: tags.typeName, color: e.type },
        ])),
      ]) });
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, [theme, filename, themeCompartment]);

  // Update content when prop changes (external reload)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentDoc = view.state.doc.toString();
    // react-doctor-disable-next-line react-doctor/no-event-handler -- syncs the imperative CodeMirror view with an external prop change (file reloaded from disk), not a side effect derivable from a local UI event; there is no triggering event handler to move this into.
    if (currentDoc !== content) {
      view.dispatch({
        changes: { from: 0, to: currentDoc.length, insert: content },
      });
    }
  }, [content]);

  return <div ref={containerRef} className="h-full" />;
}
