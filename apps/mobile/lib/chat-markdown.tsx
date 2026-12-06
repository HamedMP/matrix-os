import { useState, type ReactNode } from "react";
import { Linking, ScrollView, Text, View, type TextStyle } from "react-native";

import { ChatCodeBlock, CODE_COPY_FAILED } from "@/lib/chat-code-block";
import { copyToClipboard } from "@/lib/copy-to-clipboard";
import { FadeInText } from "@/lib/chat-fade-in-text";
import { readChatMarkdownTables, type ChatMarkdownTable, type ChatTableCell } from "@/lib/chat-markdown-table";
import type { TextFade } from "@/lib/chat-text-fade";
import { borderWidth, radius, space } from "@/lib/theme-v2";

export interface ChatMarkdownTheme {
  textStyle: TextStyle;
  mutedColor: string;
  linkColor: string;
  codeBackground: string;
  codeBorderColor: string;
  monoFontFamily: string;
  boldFontFamily: string;
  headingFontFamily: string;
}

const INLINE_RE = /(\*\*(.+?)\*\*|~~(.+?)~~|\*(.+?)\*|`([^`]+)`|\[([^\]]+)\]\(([^)]+)\))/g;

const INLINE_IMAGE_RE = /!\[([^\]\n]{0,280})\]\((?:<([^>\n]{1,4096})>|([^)\s\n]{1,4096}))(?:[ \t]+"[^"\n]*")?\)/;
const INLINE_WITH_IMAGES_RE = new RegExp(INLINE_RE.source + "|" + INLINE_IMAGE_RE.source, "g");
type CollectChatImage = (source: string, label: string) => boolean;

export function isSafeChatLink(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" || url.protocol === "mailto:";
  } catch (error: unknown) {
    if (error instanceof TypeError) return false;
    throw error;
  }
}

/**
 * Wraps the parts of `text` that are still fading in. `offset` is where `text`
 * starts in the message, which is what the fades are measured in. Text before
 * the first fade has settled and stays a plain string.
 */
export function fadeInSpans(text: string, offset: number, fades: TextFade[]): ReactNode {
  const end = offset + text.length;
  const firstFade = fades[0];
  if (!firstFade || end <= firstFade.from) return text;

  const nodes: ReactNode[] = [];
  if (offset < firstFade.from) nodes.push(text.slice(0, firstFade.from - offset));
  fades.forEach((fade, index) => {
    const from = Math.max(fade.from, offset);
    const to = Math.min(fades[index + 1]?.from ?? end, end);
    if (from >= to) return;
    nodes.push(
      <FadeInText key={fade.from} revealedAt={fade.revealedAt}>
        {text.slice(from - offset, to - offset)}
      </FadeInText>,
    );
  });
  return nodes;
}

/**
 * Inline spans only (bold/strikethrough/italic/code/link). Pure function of
 * `text` -- called fresh on every render with whatever text currently
 * exists, so a growing streamed string re-renders progressively instead of
 * waiting for the message to finish before markdown applies.
 *
 * `offset` is where `text` starts in the whole message: `fades` are measured
 * in message offsets, and markdown syntax (`**`, list markers, ...) means a
 * rendered piece rarely starts where its line does.
 */
function inlineNodes(
  text: string,
  keyPrefix: string,
  theme: ChatMarkdownTheme,
  offset: number,
  fades: TextFade[],
  collectImage?: CollectChatImage,
): ReactNode[] {
  const elements: ReactNode[] = [];
  /** The visible text starting at `index` in `text`, with its still-fading parts wrapped. */
  const piece = (value: string, index: number) => fadeInSpans(value, offset + index, fades);
  let lastIndex = 0;
  for (const match of text.matchAll(collectImage ? INLINE_WITH_IMAGES_RE : INLINE_RE)) {
    if (match.index > lastIndex) {
      elements.push(
        <Text key={`${keyPrefix}-pre${lastIndex}`} style={theme.textStyle}>
          {piece(text.slice(lastIndex, match.index), lastIndex)}
        </Text>,
      );
    }
    if (match[8] !== undefined) {
      const source = match[9] ?? match[10]!;
      if (text[match.index - 1] === "\\" || !collectImage?.(source, match[8])) {
        elements.push(...inlineNodes(match[0], `${keyPrefix}-image${match.index}`, theme, offset + match.index, fades));
      }
    } else if (match[2] !== undefined) {
      elements.push(
        <Text key={`${keyPrefix}-tok${match.index}`} style={[theme.textStyle, { fontFamily: theme.boldFontFamily }]}>
          {piece(match[2], match.index + 2)}
        </Text>,
      );
    } else if (match[3] !== undefined) {
      elements.push(
        <Text
          key={`${keyPrefix}-tok${match.index}`}
          style={[theme.textStyle, { textDecorationLine: "line-through", color: theme.mutedColor }]}
        >
          {piece(match[3], match.index + 2)}
        </Text>,
      );
    } else if (match[4] !== undefined) {
      elements.push(
        <Text key={`${keyPrefix}-tok${match.index}`} style={[theme.textStyle, { fontStyle: "italic" }]}>
          {piece(match[4], match.index + 1)}
        </Text>,
      );
    } else if (match[5] !== undefined) {
      const code = match[5];
      elements.push(
        <Text
          key={`${keyPrefix}-tok${match.index}`}
          // A tap copies the span, as a tap opens a link. A long press stays
          // the reply's own menu, which iOS opens over any press inside it.
          onPress={() => void copyToClipboard(code, { copied: "Code copied", failed: CODE_COPY_FAILED })}
          style={[
            theme.textStyle,
            {
              fontFamily: theme.monoFontFamily,
              fontSize: 13,
              backgroundColor: theme.codeBackground,
            },
          ]}
        >
          {piece(match[5], match.index + 1)}
        </Text>,
      );
    } else if (match[6] !== undefined && match[7] !== undefined) {
      const url = match[7];
      const safe = isSafeChatLink(url);
      elements.push(
        <Text
          key={`${keyPrefix}-tok${match.index}`}
          style={safe ? [theme.textStyle, { color: theme.linkColor, textDecorationLine: "underline" }] : theme.textStyle}
          {...(safe ? { onPress: () => void Linking.openURL(url) } : {})}
        >
          {piece(match[6], match.index + 1)}
        </Text>,
      );
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    elements.push(
      <Text key={`${keyPrefix}-tail${lastIndex}`} style={theme.textStyle}>
        {piece(text.slice(lastIndex), lastIndex)}
      </Text>,
    );
  }
  return elements;
}

const HEADING_RE = /^(#{1,6})\s+(.*)/;
const ORDERED_RE = /^(\s*)(\d+)\.\s+(.*)/;
const UNORDERED_RE = /^(\s*)[-*+]\s+(.*)/;
const BLOCKQUOTE_RE = /^>\s?(.*)/;
const RULE_RE = /^(?:-{3,}|\*{3,}|_{3,})$/;
const FENCE_RE = /^(```|~~~)(\S*)/;

const HEADING_SIZE: Record<number, number> = { 1: 22, 2: 19, 3: 17, 4: 15, 5: 14, 6: 13 };
const TABLE_COLUMN_MIN_WIDTH = 120;

function tableCellNodes(
  cell: ChatTableCell,
  theme: ChatMarkdownTheme,
  fades: TextFade[],
  collectImage?: CollectChatImage,
): ReactNode[] {
  // Remove the table escape before parsing inline formatting and copying code.
  // Translate fade positions by any characters removed before each boundary.
  const escapes: number[] = [];
  const text = cell.text.replace(/\\[\\|]/g, (pair: string, index: number) => {
    if (pair !== "\\|") return pair;
    escapes.push(cell.offset + index);
    return "|";
  });
  let removed = 0;
  const cellFades = escapes.length === 0 ? fades : fades.map((fade) => {
    while (removed < escapes.length && escapes[removed]! < fade.from) removed += 1;
    return { ...fade, from: fade.from - removed };
  });
  return inlineNodes(text, "cell", theme, cell.offset, cellFades, collectImage);
}

function ChatMarkdownTableBlock({ table, theme, rows }: {
  table: ChatMarkdownTable;
  theme: ChatMarkdownTheme;
  rows: ReactNode[][][];
}) {
  const [viewportWidth, setViewportWidth] = useState(0);
  const columns = table.alignment.length;
  // Horizontal scroll content has no width constraint. Giving each cell the
  // same explicit width keeps Yoga from sizing each row to its own text.
  const columnWidth = Math.max(TABLE_COLUMN_MIN_WIDTH, (viewportWidth - 2 * borderWidth.hairline) / columns);
  const headerStyle = { ...theme.textStyle, fontFamily: theme.boldFontFamily };
  return (
    <ScrollView
      testID="chat-markdown-table"
      horizontal
      directionalLockEnabled
      nestedScrollEnabled
      onLayout={(event) => setViewportWidth(event.nativeEvent.layout.width)}
      style={{
        marginVertical: space[4],
        borderColor: theme.codeBorderColor,
        borderWidth: borderWidth.hairline,
        borderRadius: radius.badge,
      }}
    >
      <View role="table" style={{ width: columns * columnWidth }}>
        {rows.map((row, rowIndex) => {
          const header = rowIndex === 0;
          const missingColumns = columns - row.length;
          return (
            <View
              key={rowIndex}
              role="row"
              style={{
                flexDirection: "row",
                backgroundColor: header ? theme.codeBackground : undefined,
                borderColor: theme.codeBorderColor,
                borderBottomWidth: rowIndex < rows.length - 1 ? borderWidth.hairline : 0,
              }}
            >
              {row.map((cell, column) => (
                <Text
                  key={column}
                  accessibilityRole={header ? "header" : undefined}
                  style={[
                    header ? headerStyle : theme.textStyle,
                    {
                      textAlign: table.alignment[column],
                      width: columnWidth,
                      paddingHorizontal: space[12],
                      paddingVertical: space[8],
                    },
                  ]}
                >
                  {cell}
                </Text>
              ))}
              {missingColumns > 0 ? <View style={{ width: missingColumns * columnWidth }} /> : null}
            </View>
          );
        })}
      </View>
    </ScrollView>
  );
}

function codeBlock(
  code: string,
  language: string,
  key: string,
  theme: ChatMarkdownTheme,
  offset: number,
  fades: TextFade[],
): ReactNode {
  return (
    <ChatCodeBlock key={key} code={code} language={language} theme={theme}>
      {fadeInSpans(code, offset, fades)}
    </ChatCodeBlock>
  );
}

/**
 * Block-level markdown -> RN nodes: fenced code blocks (```/~~~, including an
 * unclosed trailing fence mid-stream -- everything after it renders as code
 * until a close arrives), headings, blockquotes, ordered/unordered lists,
 * horizontal rules, tables, and paragraphs of inline spans. The caller can
 * collect images referenced in the text to present with the reply.
 *
 * `fades` marks the chunks of a streaming reply that are still fading in (see
 * `useStreamedTextReveal`); a settled message passes none.
 */
export function renderChatMarkdown(
  text: string,
  theme: ChatMarkdownTheme,
  fades: TextFade[] = [],
  renderDiagram?: (source: string, key: string) => ReactNode,
  collectImage?: CollectChatImage,
): ReactNode[] {
  const lines = text.split(/\r\n?|\n/);
  const tables = readChatMarkdownTables(text, lines);
  // Where each line starts in `text`, to translate positions back to message offsets.
  const lineOffsets: number[] = [];
  let nextLineOffset = 0;
  for (const line of lines) {
    lineOffsets.push(nextLineOffset);
    const lineEnd = nextLineOffset + line.length;
    nextLineOffset = lineEnd + (text.startsWith("\r\n", lineEnd) ? 2 : 1);
  }
  const blocks: ReactNode[] = [];
  let index = 0;
  let blockKey = 0;
  let diagramCount = 0;

  while (index < lines.length) {
    const line = lines[index]!;
    // Block syntax sits at the start of a line, so the content it captures is
    // always the line's tail.
    const lineEnd = lineOffsets[index]! + line.length;
    const tailNodes = (content: string, key: string) =>
      inlineNodes(content, key, theme, lineEnd - content.length, fades, collectImage);
    const fence = line.match(FENCE_RE);
    if (fence) {
      const marker = fence[1];
      index += 1;
      const codeOffset = lineOffsets[index] ?? text.length;
      let codeEnd = codeOffset;
      while (index < lines.length && lines[index] !== marker) {
        codeEnd = lineOffsets[index]! + lines[index]!.length;
        index += 1;
      }
      const code = text.slice(codeOffset, codeEnd);
      const closed = index < lines.length;
      if (closed) index += 1; // consume closing fence
      const key = `code-${blockKey++}`;
      if (closed && fence[2]?.toLowerCase() === "mermaid" && renderDiagram && diagramCount < 10) {
        diagramCount += 1;
        blocks.push(renderDiagram(code, key));
      } else blocks.push(codeBlock(code, fence[2] ?? "", key, theme, codeOffset, fades));
      continue;
    }

    if (RULE_RE.test(line.trim())) {
      blocks.push(
        <View
          key={`rule-${blockKey++}`}
          style={{ height: 1, backgroundColor: theme.codeBorderColor, marginVertical: 8 }}
        />,
      );
      index += 1;
      continue;
    }

    const heading = line.match(HEADING_RE);
    if (heading) {
      const level = heading[1]!.length;
      const nodes = tailNodes(heading[2] ?? "", `h${blockKey}`);
      if (nodes.length > 0) blocks.push(
        <Text
          key={`h-${blockKey++}`}
          style={[
            theme.textStyle,
            {
              fontFamily: theme.headingFontFamily,
              fontSize: HEADING_SIZE[level] ?? 14,
              marginTop: index > 0 ? 6 : 0,
              marginBottom: 2,
            },
          ]}
        >
          {nodes}
        </Text>,
      );
      index += 1;
      continue;
    }

    const quote = line.match(BLOCKQUOTE_RE);
    if (quote) {
      const nodes = tailNodes(quote[1] ?? "", `q${blockKey}`);
      if (nodes.length > 0) blocks.push(
        <View
          key={`q-${blockKey++}`}
          style={{ flexDirection: "row", gap: 8, paddingLeft: 2 }}
        >
          <View style={{ width: 3, borderRadius: 2, backgroundColor: theme.codeBorderColor }} />
          <Text style={[theme.textStyle, { color: theme.mutedColor, flexShrink: 1 }]}>
            {nodes}
          </Text>
        </View>,
      );
      index += 1;
      continue;
    }

    const ordered = line.match(ORDERED_RE);
    if (ordered) {
      const indent = ordered[1]?.length ?? 0;
      const nodes = tailNodes(ordered[3] ?? "", `ol${blockKey}`);
      if (nodes.length > 0) blocks.push(
        <Text key={`ol-${blockKey++}`} style={theme.textStyle}>
          <Text>{"  ".repeat(indent)}{ordered[2]}. </Text>
          {nodes}
        </Text>,
      );
      index += 1;
      continue;
    }

    const unordered = line.match(UNORDERED_RE);
    if (unordered) {
      const indent = unordered[1]?.length ?? 0;
      const nodes = tailNodes(unordered[2] ?? "", `ul${blockKey}`);
      if (nodes.length > 0) blocks.push(
        <Text key={`ul-${blockKey++}`} style={theme.textStyle}>
          <Text>{"  ".repeat(indent)}{"•  "}</Text>
          {nodes}
        </Text>,
      );
      index += 1;
      continue;
    }

    const table = tables[index];
    if (table) {
      const headerTheme = { ...theme, textStyle: { ...theme.textStyle, fontFamily: theme.boldFontFamily } };
      const rows = table.rows.map((row, rowIndex) => row.slice(0, table.alignment.length).map((cell) =>
        tableCellNodes(cell, rowIndex === 0 ? headerTheme : theme, fades, collectImage),
      ));
      blocks.push(<ChatMarkdownTableBlock key={`table-${blockKey++}`} table={table} theme={theme} rows={rows} />);
      index = table.endLine;
      continue;
    }

    if (line.trim().length === 0) {
      blocks.push(<View key={`sp-${blockKey++}`} style={{ height: 6 }} />);
      index += 1;
      continue;
    }

    const nodes = tailNodes(line, `p${blockKey}`);
    if (nodes.length > 0) blocks.push(
      <Text key={`p-${blockKey++}`} style={theme.textStyle}>
        {nodes}
      </Text>,
    );
    index += 1;
  }

  return blocks;
}
