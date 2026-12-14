import type { ToolCall } from "@mos/contracts";

export type ToolKind = "command" | "read" | "edit" | "search" | "web" | "plan" | "agent" | "tool";

export type ToolLabel = { readonly kind: ToolKind; readonly verb: string; readonly detail: string };

const parse = (preview: string): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(preview);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? { ...value } : {};
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return {};
  }
};

const text = (input: Record<string, unknown>, ...keys: string[]) => {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
};

const home = /^\/(?:home|Users)\/[^/]+/;
const short = (path: string) => path.replace(home, "~");

const verbs: Record<ToolKind, { running: string; done: string; failed: string }> = {
  command: { running: "Running", done: "Ran", failed: "Failed" },
  read: { running: "Reading", done: "Read", failed: "Could not read" },
  edit: { running: "Editing", done: "Edited", failed: "Could not edit" },
  search: { running: "Searching", done: "Searched", failed: "Search failed" },
  web: { running: "Fetching", done: "Fetched", failed: "Fetch failed" },
  plan: { running: "Planning", done: "Updated plan", failed: "Plan failed" },
  agent: { running: "Delegating", done: "Delegated", failed: "Delegation failed" },
  tool: { running: "Using", done: "Used", failed: "Failed" },
};

const classify = (call: ToolCall): { kind: ToolKind; detail: string } => {
  const name = call.name;
  const input = parse(call.inputPreview);
  if (name === "Bash" || name === "commandExecution")
    return { kind: "command", detail: text(input, "command") || call.title || call.inputPreview };
  if (name === "Read" || name === "NotebookRead")
    return { kind: "read", detail: short(text(input, "file_path", "path")) };
  if (["Edit", "MultiEdit", "Write", "NotebookEdit"].includes(name))
    return { kind: "edit", detail: short(text(input, "file_path", "notebook_path", "path")) };
  if (name === "fileChange") return { kind: "edit", detail: short(call.title.replace(/^(?:update|add|delete) /, "")) };
  if (name === "Grep" || name === "Glob" || name === "LS")
    return {
      kind: "search",
      detail: [text(input, "pattern"), short(text(input, "path"))].filter(Boolean).join(" in "),
    };
  if (name === "WebFetch" || name === "WebSearch" || name === "webSearch")
    return { kind: "web", detail: text(input, "url", "query") || call.title };
  if (name === "TodoWrite" || name === "plan") return { kind: "plan", detail: "" };
  if (name === "Task" || name === "Agent") return { kind: "agent", detail: text(input, "description", "prompt") };
  return { kind: "tool", detail: call.title && call.title !== name ? call.title : name };
};

export const toolLabel = (call: ToolCall): ToolLabel => {
  const { kind, detail } = classify(call);
  const verb = verbs[kind];
  const state = call.status === "running" ? verb.running : call.status === "failed" ? verb.failed : verb.done;
  const fallback = kind === "tool" ? "" : call.name;
  return { kind, verb: state, detail: (detail || fallback).replace(/\s+/g, " ").slice(0, 400) };
};

export const approvalQuestion = (command: string) => {
  const first = command.split("\n")[0] ?? "";
  if (/^(?:update|add|delete) \S/.test(first)) return "Allow these file changes?";
  if (first.startsWith("Grant permissions")) return "Grant these permissions?";
  if (/^[A-Z][A-Za-z]+ \{/.test(first)) return `Allow ${first.split(" ")[0] ?? "this tool"}?`;
  return "Run this command?";
};
