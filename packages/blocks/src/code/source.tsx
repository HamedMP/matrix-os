/** terminal, code and diff. Output and source are text, never markup; terminal escape sequences are stripped. */
import type { CSSProperties } from "react";
import { codeManifest, diffManifest, terminalManifest } from "../manifests/code.js";
import { defineBlock } from "../manifest.js";
import { label, surface } from "../styles.js";
import { record, text } from "../values.js";

const MONO = "ui-monospace, \"SF Mono\", Menlo, monospace";
const MAX_OUTPUT_CHARS = 256 * 1024;
const MAX_LINES = 2000;
const MAX_LINE_CHARS = 2000;

// eslint-disable-next-line no-control-regex -- matching terminal control sequences is the point
const ESCAPES = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
// eslint-disable-next-line no-control-regex -- keep tabs and newlines, drop every other control character
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

/** Text from a string, a list of strings, or a list of output frames (`{ data }`), keeping the newest part. */
function outputText(value: unknown): string {
  let raw = "";
  if (typeof value === "string") raw = value;
  else if (Array.isArray(value)) raw = value.slice(-2000).map((item) => (typeof item === "string" ? item : text(record(item).data, 64 * 1024))).join("");
  return raw.slice(-MAX_OUTPUT_CHARS).replace(/\r\n?/g, "\n").replace(ESCAPES, "").replace(CONTROLS, "");
}

const panel: CSSProperties = { ...surface, padding: 0, overflow: "hidden", display: "grid" };
const header: CSSProperties = { ...label, fontSize: 12, fontFamily: MONO, display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space)", minHeight: 40, padding: "0 calc(var(--space) * 2)", borderBottom: "1px solid var(--ln)" };
const body: CSSProperties = { margin: 0, padding: "calc(var(--space) * 2)", fontFamily: MONO, fontSize: 13, lineHeight: 1.6, overflowX: "auto", whiteSpace: "pre", color: "var(--tx)" };

export const terminal = defineBlock({
  manifest: terminalManifest,
  Component: ({ node, props, data, emit }) => {
    const lines = outputText(data.output).split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    return (
      <div style={panel}>
        <div style={header}>
          <span>{props.title || "Terminal"}</span>
          {node.actions?.open ? (
            <button type="button" onClick={() => emit("open", {})} style={{ minHeight: 44, padding: "0 calc(var(--space) * 1.5)", background: "transparent", border: 0, color: "var(--tx)", font: "inherit", fontSize: 12, cursor: "pointer" }}>
              Open terminal
            </button>
          ) : null}
        </div>
        <pre role="log" aria-label={props.title || "Terminal output"} style={body}>{lines.slice(-props.lines).join("\n")}</pre>
      </div>
    );
  },
});

const numberCell: CSSProperties = { ...label, fontFamily: MONO, fontSize: 12, textAlign: "end", padding: "0 calc(var(--space) * 1.5) 0 calc(var(--space) * 2)", userSelect: "none", verticalAlign: "top", width: 1 };
const lineCell: CSSProperties = { fontFamily: MONO, fontSize: 13, lineHeight: 1.6, whiteSpace: "pre", paddingInlineEnd: "calc(var(--space) * 2)" };

export const code = defineBlock({
  manifest: codeManifest,
  Component: ({ props, data }) => {
    const path = text(data.path, 200);
    const lines = text(data.code, MAX_LINES * 80).split("\n").slice(0, MAX_LINES);
    return (
      <figure aria-label={path || "Code"} style={{ ...panel, margin: 0 }}>
        {path ? <figcaption style={header}>{path}</figcaption> : null}
        <div style={{ overflowX: "auto", padding: "calc(var(--space) * 1.5) 0" }}>
          <table style={{ borderCollapse: "collapse" }}>
            <tbody>
              {lines.map((line, index) => (
                <tr key={`line-${props.start + index}`}>
                  <td style={numberCell}>{props.start + index}</td>
                  <td style={lineCell}>{line.slice(0, MAX_LINE_CHARS)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </figure>
    );
  },
});

type Change = "context" | "added" | "removed";

interface DiffLine {
  key: string;
  change: Change;
  number: number;
  text: string;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

function parseDiff(source: string): { path: string; lines: DiffLine[]; added: number; removed: number } {
  let path = "";
  let oldLine = 1;
  let newLine = 1;
  let added = 0;
  let removed = 0;
  const lines: DiffLine[] = [];
  for (const raw of source.split("\n").slice(0, MAX_LINES)) {
    const hunk = HUNK.exec(raw);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      continue;
    }
    if (raw.startsWith("+++ ")) {
      path = raw.slice(4).replace(/^b\//, "").trim().slice(0, 200);
      continue;
    }
    if (raw.startsWith("--- ") || raw.startsWith("diff ") || raw.startsWith("index ") || raw.startsWith("\\")) continue;
    const marker = raw.slice(0, 1);
    const body = raw.slice(1, MAX_LINE_CHARS + 1);
    if (marker === "+") {
      lines.push({ key: `a${newLine}`, change: "added", number: newLine, text: body });
      newLine += 1;
      added += 1;
    } else if (marker === "-") {
      lines.push({ key: `r${oldLine}`, change: "removed", number: oldLine, text: body });
      oldLine += 1;
      removed += 1;
    } else if (lines.length > 0 || raw !== "") {
      lines.push({ key: `c${newLine}`, change: "context", number: newLine, text: body });
      oldLine += 1;
      newLine += 1;
    }
  }
  return { path, lines, added, removed };
}

const TINT: Record<Change, string> = {
  context: "transparent",
  added: "color-mix(in srgb, var(--ok) 14%, transparent)",
  removed: "color-mix(in srgb, var(--er) 14%, transparent)",
};
const SIGN: Record<Change, string> = { context: " ", added: "+", removed: "-" };

export const diff = defineBlock({
  manifest: diffManifest,
  Component: ({ data }) => {
    const parsed = parseDiff(text(data.diff, MAX_OUTPUT_CHARS));
    const path = text(data.path, 200) || parsed.path || "Changes";
    return (
      <figure aria-label={`${path}: ${parsed.added} added, ${parsed.removed} removed`} style={{ ...panel, margin: 0 }}>
        <figcaption style={header}>
          <span>{path}</span>
          <span aria-hidden>
            <span style={{ color: "var(--ok)" }}>{`+${parsed.added}`}</span> <span style={{ color: "var(--er)" }}>{`−${parsed.removed}`}</span>
          </span>
        </figcaption>
        <div style={{ overflowX: "auto", padding: "var(--space) 0" }}>
          <table style={{ borderCollapse: "collapse", width: "100%" }}>
            <tbody>
              {parsed.lines.map((line) => (
                <tr key={line.key} data-change={line.change} style={{ background: TINT[line.change] }}>
                  <td style={numberCell}>{line.number}</td>
                  <td aria-hidden style={{ ...lineCell, color: "var(--mu)", width: 1, paddingInlineEnd: "var(--space)" }}>{SIGN[line.change]}</td>
                  <td style={lineCell}>{line.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </figure>
    );
  },
});
