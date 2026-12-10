import {
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  $setSelection,
  SKIP_SCROLL_INTO_VIEW_TAG,
  type BaseSelection,
  type LexicalEditor,
  type PointType,
} from "lexical";

/** The editor's selection when dictation (Figma 18.2) started; opaque to the composer. */
export type ComposerDictationSelection = BaseSelection | null;

function $livePoint(point: PointType): boolean {
  const node = $getNodeByKey(point.key);
  return Boolean(node) && (!$isTextNode(node) || point.offset <= node.getTextContentSize());
}

/** The saved range when it still points into the draft, else the end of the draft. */
function $selectSaved(saved: ComposerDictationSelection): void {
  if ($isRangeSelection(saved) && $livePoint(saved.anchor) && $livePoint(saved.focus)) $setSelection(saved.clone());
  else $getRoot().selectEnd();
}

export function captureDictationSelection(editor: LexicalEditor): ComposerDictationSelection {
  return editor.getEditorState().read(() => $getSelection()?.clone() ?? null);
}

/** Replace only the saved selection with the transcript, tokens included; returns the caret after it. */
export function replaceDictationSelection(editor: LexicalEditor, saved: ComposerDictationSelection, text: string): ComposerDictationSelection {
  let caret = saved;
  editor.update(() => {
    $selectSaved(saved);
    const selection = $getSelection();
    if (!$isRangeSelection(selection)) return;
    selection.insertText(text);
    caret = $getSelection()?.clone() ?? null;
  }, { discrete: true, tag: SKIP_SCROLL_INTO_VIEW_TAG });
  return caret;
}

export function restoreDictationSelection(editor: LexicalEditor, saved: ComposerDictationSelection): void {
  editor.getRootElement()?.focus({ preventScroll: true });
  editor.update(() => $selectSaved(saved), { tag: SKIP_SCROLL_INTO_VIEW_TAG });
}
