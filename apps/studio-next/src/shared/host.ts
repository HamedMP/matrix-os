import type { z } from "zod/v4";
import type { LocalTerminalFact, LOCAL_TERMINAL_INVOKE } from "./local-terminals";
import type { LocalTerminalDisplayFacts } from "./local-terminal-stream-bridge";
import type { AppIntent } from "./window-channels";

/**
 * What the Electron preload exposes as `window.studioHost`. Absent when the
 * renderer runs as a web page, so feature-detect it there. The contract is
 * written up in studio-v2-swarm/requests/studio-next-gaps.md ("electron-main contract").
 */
export interface StudioHostBridge {
  kind: "electron";
  platform: "mac" | "windows" | "linux";
  /** The bearer for the dev door, minted in main. */
  bearer(): Promise<string>;
  /** Window controls for frameless (non-mac) windows. */
  window(action: "close" | "minimize" | "zoom"): void;
  /** This Mac's terminals through the app's private herdr-core. */
  localTerminals: LocalTerminalsBridge;
  /** Adding a computer over SSH (Figma 3a.2-3a.5). Keys stay on disk; a password lives for one request. */
  ssh: StudioSshBridge;
  /** Native menu items that name a renderer command id (items without a key, such as "theme.toggle"). */
  onCommand(listener: (commandId: string) => void): () => void;
  /** `matrixos://` links. Links that arrived before the first listener (cold start) are delivered to it. */
  onDeepLink(listener: (link: StudioDeepLink) => void): () => void;
  /** The native browser for Browser tabs rendered as `<webview>`. */
  browser: StudioBrowserBridge;
  /** Gateway apps (Docs, Sheets, Calendar, Mail, ...) with `window.MatrixOS`, in a `<webview>`. */
  apps: StudioAppsBridge;
  /** The `matrix` CLI on this device: its version (`matrix --version`), or null when not installed. */
  cli: { version(): Promise<string | null> };
}

// ---- Gateway apps ------------------------------------------------------------

export interface StudioAppsBridge {
  /**
   * `<webview partition={partition} src={src} />` attributes for an app on a computer (slot,
   * default "primary"). The page gets the same `window.MatrixOS` as Web Desktop (db, readData/
   * writeData, files, officeHome, ai, capabilities); its requests go to that computer's gateway.
   * Null for an invalid slug or slot. Query keys such as `path` and `template` pass through.
   */
  frame(app: string, computer?: string, query?: Record<string, string>): { partition: string; src: string } | null;
  /**
   * An app asked the host to act: `open-app` (MatrixOS.openApp name/path), `generate` (ask an agent
   * with context) or `navigate`. App and computer come from the app's origin, never the page.
   */
  onIntent(listener: (intent: AppIntent) => void): () => void;
}

// ---- Browser -----------------------------------------------------------------

export interface StudioBrowserNetworkEntry {
  at: number; method: string; url: string; status: number | null; error?: string; resourceType?: string;
  /** The computer whose route carried the request. */
  via: string;
}

export interface StudioBrowserBridge {
  /**
   * The `<webview partition>` for a Browser tab: `persist:browser` for This Mac (null or
   * "this-mac"), or a routed partition for a Matrix computer slot ("primary", "owned-…"): every
   * request and DNS lookup of that tab then goes through that computer. Rejects with a short
   * message when the computer can't route. Webviews with any other partition are refused.
   */
  partitionFor(computer: string | null): Promise<string>;
  /** The last 500 requests a computer's routed tabs made (devtools Network panel). */
  networkLog(computer: string): Promise<StudioBrowserNetworkEntry[]>;
  /** Opens Chromium DevTools for a webview this window hosts (`webview.getWebContentsId()`). */
  openDevTools(webContentsId: number, mode?: "bottom" | "right" | "detach"): Promise<boolean>;
  /** A page asked for a new window (target=_blank, window.open): open it as a Browser tab. */
  onOpenTab(listener: (url: string) => void): () => void;
  /** A computer's route changed: "routed" = pages go through it; "route_lost" = its tabs fail closed. */
  onRouteState(listener: (computer: string, state: "idle" | "connecting" | "routed" | "route_lost") => void): () => void;
}

// ---- This Mac terminals ------------------------------------------------------

type Invoke = typeof LOCAL_TERMINAL_INVOKE;
export type LocalTerminalChannel = keyof Invoke;
export type LocalTerminalRequest<C extends LocalTerminalChannel> = z.input<Invoke[C]["request"]>;
export type LocalTerminalResponse<C extends LocalTerminalChannel> = z.output<Invoke[C]["response"]>;

export interface LocalTerminalStreamHandle {
  /** Output bytes (when `stream` was called without handlers). Output that arrived first is replayed (bounded). */
  onData(listener: (data: Uint8Array) => void): () => void;
  /** The attachment ended (the program exited or the core let it go). */
  onClosed(listener: () => void): () => void;
  /** Same as `input(text, false)`. */
  write(text: string): void;
  /** Keystrokes and pastes; `binary` when each char is one byte (xterm's onBinary). */
  input(data: string, binary: boolean): void;
  /** How many output messages the page has written, so the core lets more through. */
  ack(count: number): void;
  focus(focused: boolean): void;
  /** Colours and cell size the core answers the program's queries from. */
  facts(display: LocalTerminalDisplayFacts): void;
  close(): void;
}

export interface LocalTerminalsBridge {
  /**
   * Every `local-terminal:*` operation (list, create, attach, resize, detach, kill, remove, rename,
   * put, watch, read, seen, agents, machines, machine-add/-install/-update/-remove/-connect/-login,
   * ssh-login, tailscale-peers). Checked in the preload and again in main. A status of
   * "not-installed" means this build has no herdr-core (set MATRIX_DESKTOP_HC_PATH in dev).
   */
  invoke<C extends LocalTerminalChannel>(channel: C, request: LocalTerminalRequest<C>): Promise<LocalTerminalResponse<C>>;
  /**
   * Status facts after `local-terminal:watch` (title, agent state, turn, seen, finished). A new
   * listener first gets the latest snapshot the preload has seen (from watch or an earlier event).
   */
  onFacts(listener: (terminals: LocalTerminalFact[]) => void): () => void;
  /**
   * The byte stream of an attachment from `local-terminal:attach`. Either pass handlers, or
   * subscribe with `onData`/`onClosed` on the handle. Null for an invalid attach id.
   */
  stream(attachId: number, handlers?: { output(data: Uint8Array): void; closed(): void }): LocalTerminalStreamHandle | null;
}

// ---- SSH (structurally the computers feature's SshBridge) --------------------

export type StudioSshSignIn = "agent" | "key" | "password";
export interface StudioSshTarget { name: string; host: string; user: string; port: number; signIn: StudioSshSignIn; keyPath?: string; password?: string }
export type StudioSshReach = { ok: true; ms: number; hostKey: string; tofu: boolean } | { ok: false; address: string | null; timeoutS: number };
export type StudioSshAuth = { ok: true; method: string; keyType: string } | { ok: false; tried: string };
export interface StudioSshSystem { os: string; arch: string; distro: string; freeBytes: number; tools: string[]; root: boolean }
export interface StudioSshProbe { reach: StudioSshReach; auth?: StudioSshAuth; system?: StudioSshSystem }
export interface StudioSshProgress { pct: number; label: string; log: string[] }

export interface StudioSshBridge {
  probe(target: StudioSshTarget, signal?: AbortSignal): Promise<StudioSshProbe>;
  /** Installs the app's herdr-core there and adds the machine to This Mac's core; rejects with a short, safe message. */
  install(target: StudioSshTarget, onProgress: (progress: StudioSshProgress) => void, signal?: AbortSignal): Promise<void>;
  /** `Host` entries from ~/.ssh/config (no wildcards), with their HostName. */
  configHosts(): Promise<Array<{ name: string; address: string }>>;
}

// ---- Deep links --------------------------------------------------------------

export type StudioDeepLink =
  /** `matrixos://auth?status=approved`: only a focus signal; sign-in completes by polling. */
  | { kind: "auth"; status: "approved" | "denied" | "unknown" }
  /** `matrixos://open/<target>/<id>[?computer=<slot>]`: open a chat, terminal, project, app or computer. */
  | { kind: "open"; target: "chat" | "terminal" | "project" | "app" | "computer"; id: string; computer?: string };
