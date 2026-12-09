import type { PaneLayout } from "./layout";
import type { TerminalFacts } from "./model";

/**
 * DESIGN FIXTURE (dev builds, `?fixture=figma` only): the two panes of Figma 3b.1 / 4.1
 * (`3035:1000`, `3064:22782`), drawn through the real xterm with ANSI colours that map to
 * the `term/*` tokens. Never shown with live data; used for pixel comparison.
 */

const G = "\x1b[32m", B = "\x1b[34m", C = "\x1b[36m", R = "\x1b[31m", Y = "\x1b[33m", M = "\x1b[35m", D = "\x1b[90m", F = "\x1b[39m";
const HIDE_CURSOR = "\x1b[?25l";
const rule = "─".repeat(48);

const CLAUDE = [
  `${G}● ${F}Read ${B}packages/gateway/src/terminal/reconnect.ts${F}`,
  `${G}● ${F}Ran ${C}bun run test -- terminal/reconnect${F}`,
  `${D}  └ ${G}212 passed${R}  2 failed${D}  (8.4s)${F}`,
  "",
  "● The test races the socket close against the 2s reconnect",
  "  timer. On slow CI the timer fires first.",
  "",
  `${G}● ${F}Edit ${B}reconnect.ts${D}  +2 −1${F}`,
  `${D}  42 ${R}-  setTimeout(reconnect, 2000);${F}`,
  `${D}  42 ${G}+  const timer = deps.timer ?? setTimeout;${F}`,
  `${D}  43 ${G}+  socket.once("close", () => timer(reconnect, 2000));${F}`,
  "",
  `${Y}✻ Running tests again… ${D}(esc to interrupt · 41s)${F}`,
  "",
  `${D}╭${rule}╮${F}`,
  `${D}│ ${F}> _`,
  `${D}╰${rule}╯${F}`,
  `${D}  ▸▸ auto-accept edits off · ? for shortcuts${F}`,
];

const TESTS = [
  `${B}~/matrix-os ${M}fix-ci ${G}❯ ${F}bun run test -- terminal`,
  `${C} RUN ${D} v3.2.4 ~/matrix-os${F}`,
  `${G} ✓ ${F}tests/gateway/terminal/attach.test.ts ${D}(18)${F}`,
  `${G} ✓ ${F}tests/gateway/terminal/tabs.test.ts ${D}(42)${F}`,
  `${G} ✓ ${F}tests/gateway/terminal/events.test.ts ${D}(31)${F}`,
  `${G} ✓ ${F}tests/gateway/terminal/reconnect.test.ts ${D}(9)${F}`,
  "",
  `${D} Test Files  ${G}24 passed ${D}(24)${F}`,
  `${D}      Tests  ${G}214 passed ${D}(214)${F}`,
  `${D}   Duration  ${F}8.1s`,
  "",
  `${B}~/matrix-os ${M}fix-ci ${G}❯ ${F}█`,
];

const W = `tws_${"f".repeat(32)}`;
const T_CLAUDE = `tt_${"1".repeat(32)}`;
const T_TESTS = `tt_${"2".repeat(32)}`;

export const FIXTURE_SCREENS: Record<string, string> = {
  [T_CLAUDE]: HIDE_CURSOR + CLAUDE.join("\r\n"),
  [T_TESTS]: HIDE_CURSOR + TESTS.join("\r\n"),
};

/** Facts the fixture panes show in their headers. */
export const FIXTURE_FACTS: Record<string, Partial<TerminalFacts> & { path: string; agent: string }> = {
  [T_CLAUDE]: { name: "fix-ci", path: "~/matrix-os · fix-ci", agent: "claude", agentStatus: "working", state: "live" },
  [T_TESTS]: { name: "tests", path: "~/matrix-os · zsh", agent: "shell", agentStatus: "done", state: "live", unseenDone: true },
};

/** The 3b.1 split: fix-ci (claude, focused) | tests (zsh). */
export function fixtureLayout(tabId: string): PaneLayout {
  const left = { kind: "leaf" as const, id: `${tabId}-claude`, target: { computer: "primary", workspaceId: W, tabId: T_CLAUDE } };
  const right = { kind: "leaf" as const, id: `${tabId}-tests`, target: { computer: "primary", workspaceId: W, tabId: T_TESTS } };
  return { root: { kind: "split", id: `${tabId}-split`, axis: "row", children: [left, right], sizes: [0.5, 0.5] }, focused: left.id, zoomed: null };
}
