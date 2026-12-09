// Screen-manifest fallback for agents that do not report OSC 7501 (spec 2772
// agent-status S4): a TypeScript port of Herdr's rule engine
// (herdrdev/herdr src/detect/manifest.rs, Apache-2.0; see NOTICE). Rules match
// regions of the live screen or the OSC title; the highest priority match wins.
import { identifyAgent } from "@matrix-os/contracts/terminal-agent-status";

export interface AgentDetectionGate {
  all?: AgentDetectionGate[];
  any?: AgentDetectionGate[];
  not?: AgentDetectionGate[];
  contains?: string[];
  regex?: string[];
  line_regex?: string[];
}

export interface AgentDetectionRule extends AgentDetectionGate {
  id: string;
  state?: "idle" | "working" | "blocked" | "unknown";
  priority?: number;
  region?: string;
  visible_idle?: boolean;
  visible_blocker?: boolean;
  visible_working?: boolean;
  skip_state_update?: boolean;
}

export interface AgentDetectionManifest {
  id: string;
  version?: string | null;
  aliases?: string[];
  rules: AgentDetectionRule[];
}

interface CompiledGate {
  all: CompiledGate[];
  any: CompiledGate[];
  not: CompiledGate[];
  contains: string[];
  regex: RegExp[];
  lineRegex: RegExp[];
}

interface CompiledRule {
  rule: AgentDetectionRule;
  gate: CompiledGate;
}

export interface CompiledAgentManifests {
  agents: ReadonlyMap<string, readonly CompiledRule[]>;
  errors: string[];
}

export interface AgentScreenInput {
  screen: string;
  oscTitle: string;
  oscProgress?: string;
}

export interface AgentScreenDetection {
  agent: string;
  state: "idle" | "working" | "blocked" | "unknown";
  ruleId: string;
  priority: number;
  visibleBlocker: boolean;
  skipStateUpdate: boolean;
}

/** The most screen the engine reads: the bottom of the screen is what matters. */
export const AGENT_DETECTION_MAX_SCREEN_CHARS = 32_768;
const MAX_TITLE_CHARS = 512;

/**
 * Rust regex syntax → JavaScript: leading inline flags become flags, `\x{…}`
 * becomes `\u{…}` (with the u flag), `\A`/`\z` become lookarounds.
 */
export function rustRegexToJs(pattern: string): RegExp {
  let source = pattern;
  let flags = "u";
  let verbose = false;
  const inline = /^\(\?([imsx]+)\)/.exec(source);
  if (inline) {
    for (const flag of inline[1]!) {
      if (flag === "x") verbose = true;
      else if (!flags.includes(flag)) flags += flag;
    }
    source = source.slice(inline[0].length);
  }
  if (verbose) source = stripVerbose(source);
  source = source
    .replace(/\\x\{([0-9A-Fa-f]{1,6})\}/g, "\\u{$1}")
    .replace(/\\A/g, "(?<![\\s\\S])")
    .replace(/\\z/g, "(?![\\s\\S])");
  return new RegExp(source, flags);
}

/** Rust's `x` mode: whitespace and `#` comments outside classes are not part of the pattern. */
function stripVerbose(source: string): string {
  let out = "";
  let inClass = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (char === "\\") {
      out += char + (source[index + 1] ?? "");
      index += 1;
      continue;
    }
    if (inClass) {
      if (char === "]") inClass = false;
      out += char;
      continue;
    }
    if (char === "[") {
      inClass = true;
      out += char;
      continue;
    }
    if (char === "#") {
      while (index < source.length && source[index] !== "\n") index += 1;
      continue;
    }
    if (/\s/.test(char)) continue;
    out += char;
  }
  return out;
}

function compileGate(gate: AgentDetectionGate): CompiledGate {
  return {
    all: (gate.all ?? []).map(compileGate),
    any: (gate.any ?? []).map(compileGate),
    not: (gate.not ?? []).map(compileGate),
    contains: (gate.contains ?? []).map((needle) => needle.toLowerCase()),
    regex: (gate.regex ?? []).map(rustRegexToJs),
    lineRegex: (gate.line_regex ?? []).map(rustRegexToJs),
  };
}

export function compileAgentManifests(manifests: Readonly<Record<string, AgentDetectionManifest>>): CompiledAgentManifests {
  const agents = new Map<string, CompiledRule[]>();
  const errors: string[] = [];
  for (const [label, manifest] of Object.entries(manifests)) {
    const rules: CompiledRule[] = [];
    for (const rule of manifest.rules) {
      try {
        rules.push({ rule, gate: compileGate(rule) });
      } catch (error: unknown) {
        errors.push(`${label}/${rule.id}: ${error instanceof Error ? error.message : "invalid"}`);
      }
    }
    const id = identifyAgent(label) ?? identifyAgent(manifest.id) ?? label;
    agents.set(id, rules);
  }
  return { agents, errors };
}

function gateMatches(gate: CompiledGate, text: string, lower: string, lines: readonly string[]): boolean {
  if (!gate.contains.every((needle) => lower.includes(needle))) return false;
  if (!gate.regex.every((regex) => { regex.lastIndex = 0; return regex.test(text); })) return false;
  if (!gate.lineRegex.every((regex) => lines.some((line) => { regex.lastIndex = 0; return regex.test(line); }))) return false;
  if (!gate.all.every((nested) => gateMatches(nested, text, lower, lines))) return false;
  if (gate.any.length > 0 && !gate.any.some((nested) => gateMatches(nested, text, lower, lines))) return false;
  if (gate.not.some((nested) => gateMatches(nested, text, lower, lines))) return false;
  return true;
}

// --- Regions (Herdr's region names and semantics) ---

const lineList = (content: string) => content.split("\n");
const fromLine = (lines: readonly string[], index: number) => lines.slice(index).join("\n");
const untilLine = (lines: readonly string[], index: number) => (index <= 0 ? "" : `${lines.slice(0, index).join("\n")}\n`);

function isHorizontalRule(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  let count = 0;
  for (const char of trimmed) {
    if (char !== "─") break;
    count += 1;
  }
  if (count === 0) return false;
  const suffix = [...trimmed].slice(count).join("").trimStart();
  return suffix === "" || count >= 3;
}

const codexPromptLine = (line: string) => line === "›" || line.startsWith("› ");
const codexBlockMarkerLine = (line: string) => /^[•■✗✓]/u.test(line);

function lastIndex<T>(items: readonly T[], test: (item: T) => boolean): number {
  for (let index = items.length - 1; index >= 0; index -= 1) if (test(items[index]!)) return index;
  return -1;
}

function currentCodexPromptIndex(lines: readonly string[]): number {
  const prompt = lastIndex(lines, codexPromptLine);
  if (prompt < 0 || lines.slice(prompt + 1).some(codexBlockMarkerLine)) return -1;
  return prompt;
}

function promptBoxTop(lines: readonly string[]): number {
  let borders = 0;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (isHorizontalRule(lines[index]!) && ++borders === 2) return index;
  }
  return -1;
}

function nonEmptyIndexes(lines: readonly string[]): number[] {
  return lines.flatMap((line, index) => (line.trim() ? [index] : []));
}

function region(input: AgentScreenInput, spec: string): string {
  const name = spec.trim();
  if (name === "osc_title") return input.oscTitle;
  if (name === "osc_progress") return input.oscProgress ?? "";
  const content = input.screen;
  const lines = lineList(content);
  switch (name) {
    case "whole_recent": return content;
    case "after_last_prompt_marker": {
      const index = lastIndex(lines, codexPromptLine);
      return index < 0 ? content : fromLine(lines, index + 1);
    }
    case "before_current_prompt_marker": {
      const index = currentCodexPromptIndex(lines);
      return index < 0 ? content : untilLine(lines, index);
    }
    case "whole_recent_without_current_prompt_marker":
      return currentCodexPromptIndex(lines) >= 0 ? "" : content;
    case "current_prompt_block_marker": {
      const prompt = currentCodexPromptIndex(lines);
      if (prompt < 0) return "";
      const block = lastIndex(lines.slice(0, prompt), codexBlockMarkerLine);
      return block < 0 ? "" : lines[block]!;
    }
    case "after_current_prompt_block_marker": {
      const prompt = currentCodexPromptIndex(lines);
      if (prompt < 0) return "";
      const block = lastIndex(lines.slice(0, prompt), codexBlockMarkerLine);
      return block < 0 ? "" : fromLine(lines, block);
    }
    case "prompt_box_body": {
      const top = promptBoxTop(lines);
      if (top < 0) return "";
      const end = lines.findIndex((line, index) => index > top && isHorizontalRule(line));
      return lines.slice(top + 1, end < 0 ? lines.length : end).join("\n");
    }
    case "above_prompt_box": {
      const top = promptBoxTop(lines);
      return top < 0 ? content : untilLine(lines, top);
    }
    case "last_non_empty_above_prompt_box": {
      const top = promptBoxTop(lines);
      const above = top < 0 ? lines : lines.slice(0, top);
      return above[lastIndex(above, (line) => line.trim() !== "")] ?? "";
    }
    case "after_last_horizontal_rule": {
      const index = lastIndex(lines, isHorizontalRule);
      return index < 0 ? content : fromLine(lines, index + 1);
    }
    default: {
      const counted = /^(bottom_lines|bottom_non_empty_lines|top_non_empty_lines)\(([1-9][0-9]{0,4})\)$/.exec(name);
      if (!counted) return "";
      const count = Number(counted[2]);
      if (counted[1] === "bottom_lines") return fromLine(lines, Math.max(0, lines.length - count));
      const indexes = nonEmptyIndexes(lines);
      if (indexes.length === 0) return "";
      if (counted[1] === "bottom_non_empty_lines") return fromLine(lines, indexes[Math.max(0, indexes.length - count)]!);
      return untilLine(lines, indexes[Math.min(count, indexes.length) - 1]! + 1);
    }
  }
}

/**
 * The highest priority rule of this agent's manifest that matches the screen
 * and OSC title (ties keep the earlier rule, as Herdr), or null when the agent
 * has no manifest or nothing matches.
 */
export function detectAgentScreen(compiled: CompiledAgentManifests, agent: string, input: AgentScreenInput): AgentScreenDetection | null {
  const id = identifyAgent(agent) ?? agent;
  const rules = compiled.agents.get(id);
  if (!rules) return null;
  const bounded: AgentScreenInput = {
    screen: input.screen.length > AGENT_DETECTION_MAX_SCREEN_CHARS ? input.screen.slice(-AGENT_DETECTION_MAX_SCREEN_CHARS) : input.screen,
    oscTitle: input.oscTitle.slice(0, MAX_TITLE_CHARS),
    ...(input.oscProgress !== undefined ? { oscProgress: input.oscProgress.slice(0, MAX_TITLE_CHARS) } : {}),
  };
  let best: AgentDetectionRule | null = null;
  for (const { rule, gate } of rules) {
    if (best && (best.priority ?? 0) >= (rule.priority ?? 0)) continue;
    const text = region(bounded, rule.region ?? "whole_recent");
    if (gateMatches(gate, text, text.toLowerCase(), text.split("\n"))) best = rule;
  }
  if (!best) return null;
  const state = best.state ?? "unknown";
  return {
    agent: id,
    state,
    ruleId: best.id,
    priority: best.priority ?? 0,
    visibleBlocker: Boolean(best.visible_blocker) && state === "blocked",
    skipStateUpdate: Boolean(best.skip_state_update),
  };
}
