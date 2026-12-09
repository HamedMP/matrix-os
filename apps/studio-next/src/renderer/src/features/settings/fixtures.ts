import type { AccountRowView, RouteRow } from "./data/model";

/**
 * DESIGN FIXTURE (dev builds, `?fixture=figma` only): the sample rows drawn in Figma 3g.1
 * (`3048:9886`), 5.5 (`3063:19360`) and 34.11 (`3148:94294`). Never shown with live data.
 */
export const FIGMA_ROUTES: RouteRow[] = [
  { harness: "claude", instanceId: "fixture-claude", name: "Claude", paidThrough: "Your Claude account · Max", model: "Opus 5 · High", status: { label: "Ready", tone: "done" } },
  { harness: "codex", instanceId: "fixture-codex", name: "Codex", paidThrough: "Your ChatGPT account", model: "GPT-5.5", status: { label: "Sign in", tone: "needs-you" } },
  { harness: "pi", instanceId: "fixture-pi", name: "Pi", paidThrough: "Matrix AI", model: "GLM 5.3 Flash", status: { label: "Ready", tone: "done" } },
  { harness: "opencode", instanceId: "fixture-opencode", name: "OpenCode", paidThrough: "Matrix AI", model: "GLM 5.3 Flash", status: { label: "Ready", tone: "done" } },
  { harness: "antigravity", instanceId: "fixture-antigravity", name: "Antigravity", paidThrough: "Your Google account", model: "Gemini 3 Pro", status: { label: "Sign in with Google", tone: "needs-you" } },
  { harness: "hermes", instanceId: "fixture-hermes", name: "Hermes", paidThrough: "OpenRouter key", model: "Kimi K3", status: { label: "Disabled", tone: "neutral" } },
];

export const FIGMA_ACCOUNTS: AccountRowView[] = [
  { id: "fx-max", name: "Claude Max · personal", mark: "claude", source: "Claude Code · subscription", signedIn: true, harnesses: ["claude"], managed: false,
    windows: [{ id: "5h", label: "5h", percent: 82, tone: "warn", caption: "5h 82% · resets 1h 12m" }, { id: "week", label: "week", percent: 46, tone: "ok", caption: "week 46%" }],
    status: { label: "In use · 4 agents", tone: "info" } },
  { id: "fx-pro", name: "Claude Pro · work", mark: "claude", source: "Claude Code · subscription", signedIn: true, harnesses: ["claude"], managed: false,
    windows: [{ id: "5h", label: "5h", percent: 34, tone: "ok", caption: "5h 34%" }, { id: "week", label: "week", percent: 20, tone: "ok", caption: "week 20%" }],
    status: { label: "Fallback 1", tone: "neutral" } },
  { id: "fx-chatgpt", name: "ChatGPT Pro", mark: "codex", source: "Codex · subscription", signedIn: true, harnesses: ["codex"], managed: false,
    windows: [{ id: "5h", label: "5h", percent: 61, tone: "info", caption: "5h 61%" }, { id: "week", label: "week", percent: 72, tone: "info", caption: "week 72%" }],
    status: { label: "In use · 3 agents", tone: "info" } },
  { id: "fx-credit", name: "Matrix AI credit", mark: "matrix", source: "Any harness · managed", signedIn: true, harnesses: [], managed: true,
    windows: [{ id: "credit", label: "Credit", percent: 26, tone: "ok", caption: "$7.40 of $10 left" }],
    status: { label: "Fallback 2", tone: "brand" } },
  { id: "fx-openrouter", name: "OpenRouter key", mark: "opencode", source: "OpenCode, Pi · API key", signedIn: true, harnesses: ["opencode", "pi"], managed: false,
    windows: [{ id: "spend", label: "Spend", percent: 12, tone: "ok", caption: "$12.10 this month" }],
    status: { label: "Idle", tone: "neutral" } },
];

export interface PoolRowView { ref: string; name: string; sub: string; usage: string; status: { label: string; tone: "failed" | "info" | "neutral" | "done" }; resettable?: boolean }

export const FIGMA_POOL: PoolRowView[] = [
  { ref: "fx-max", name: "Personal Max", sub: "resets in 2h 14m", usage: "5h 100%", status: { label: "Limit reached", tone: "failed" }, resettable: true },
  { ref: "fx-team", name: "finna.ai Team", sub: "Team plan", usage: "5h 41%", status: { label: "Next", tone: "info" } },
  { ref: "fx-key", name: "Backup API key", sub: "Pay as you go", usage: "$12 today", status: { label: "Standby", tone: "neutral" } },
];
