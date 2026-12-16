"use client";

/**
 * An owner-made block on the board (spec 2797 → Owner-made blocks). It draws
 * through the same states as a built-in (`BlockView`: loading, empty, error,
 * too small), and when ready runs in the app sandbox: a `srcdoc` frame with a
 * null origin, the app CSP (`connect-src 'self'`) and a narrowed bridge
 * (`OwnerBlockBridge.ts`) instead of the app's. The frame sits inside the
 * views layer, clipped to its box, so nothing it draws can cover the host
 * layer. A render error inside the frame shows the block's error state; the
 * rest of the view keeps drawing, and safe mode leaves owner-made blocks out.
 * A surface that cannot run the frame yet (`framed={false}`: Electron Desktop,
 * whose renderer CSP a srcdoc frame inherits, so the block's scripts would be
 * refused) keeps the block's box and states and says where it runs, without
 * loading it or asking for its grants.
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { z } from "zod/v4";
import { parseShape, ShapeSyntaxError, type DataShape, type OwnerBlockInfo, type Theme, type ViewNode } from "@matrix-os/contracts/blackboard";
import { BlockView, type BlockDefinition, type BlockRenderProps, type BlockStatus } from "@matrix-os/blocks";
import { resolveBlackboardTheme } from "@matrix-os/brand/themes/blackboard/index";
import { injectScriptIntoAppHtml } from "../../components/app-viewer-helpers";
import { openAppSession } from "../../lib/app-session";
import type { ThemeVars } from "../../lib/os-bridge";
import { buildOwnerBlockBridgeScript, handleOwnerBlockMessage, OWNER_BLOCK_SANDBOX, type OwnerBlockFrameProps } from "./OwnerBlockBridge";
import { gatewayHref } from "./gateway-href";
import { markBlockDrawn, requestBlockGrants } from "./useOwnerBlocks";

const LOAD_TIMEOUT_MS = 10_000;
const AnyProps = z.record(z.string(), z.unknown());

interface FrameHost {
  block: OwnerBlockInfo;
  gatewayUrl: string;
  theme: ThemeVars;
  failed(): void;
}

const FrameHostContext = createContext<FrameHost | null>(null);

const CLIP: CSSProperties = { position: "relative", isolation: "isolate", contain: "paint", overflow: "hidden", borderRadius: "var(--r2)" };

/**
 * The block's manifest in the shape the built-in states read. Its JSON Schema
 * props are documentation for the kernel, never executed: any props pass and
 * the block reads what it knows.
 */
function ownerBlockDefinition(block: OwnerBlockInfo, Component: BlockDefinition<Record<string, unknown>>["Component"]): BlockDefinition<Record<string, unknown>> {
  const { manifest } = block;
  const binds: Record<string, DataShape> = {};
  for (const [prop, text] of Object.entries(manifest.binds)) {
    try {
      binds[prop] = parseShape(text);
    } catch (error) {
      if (!(error instanceof ShapeSyntaxError)) throw error;
    }
  }
  return {
    manifest: {
      type: manifest.type, version: manifest.version, category: manifest.category, summary: manifest.summary,
      props: AnyProps, binds, events: Object.fromEntries(Object.keys(manifest.events).map((name) => [name, z.unknown()])),
      size: manifest.size, use: manifest.use, avoid: manifest.avoid, examples: [], empty: manifest.empty, a11y: manifest.a11y,
    },
    Component,
  };
}

async function loadFrameHtml(host: FrameHost, frame: OwnerBlockFrameProps): Promise<string> {
  const { block, gatewayUrl } = host;
  await openAppSession(block.appSlug, { gatewayUrl });
  const baseHref = gatewayHref(gatewayUrl, `/apps/${block.appSlug}/`);
  const response = await fetch(baseHref, { signal: AbortSignal.timeout(LOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Block request failed (${response.status})`);
  const script = buildOwnerBlockBridgeScript({ type: block.type, appSlug: block.appSlug, theme: host.theme, frame, grants: block.grants });
  return injectScriptIntoAppHtml(await response.text(), script, baseHref);
}

function OwnerBlockFrame({ props, data, width, emit }: BlockRenderProps<Record<string, unknown>>) {
  const host = useContext(FrameHostContext)!;
  const { block, gatewayUrl } = host;
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [html, setHtml] = useState<string | null>(null);
  const latest = useRef<OwnerBlockFrameProps>({ props, data, width });
  const hostRef = useRef(host);
  const emitRef = useRef(emit);
  const grantsKey = block.grants.join(",");
  const themeKey = JSON.stringify(host.theme);

  useEffect(() => {
    latest.current = { props, data, width };
    hostRef.current = host;
    emitRef.current = emit;
  });

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- the block's document is loaded imperatively into a sandboxed srcdoc frame (like AppViewer); the fetch carries AbortSignal.timeout and the cancelled flag guards late writes.
  useEffect(() => {
    let cancelled = false;
    loadFrameHtml(hostRef.current, latest.current)
      .then((next) => {
        if (!cancelled) setHtml(next);
      })
      .catch((error: unknown) => {
        console.warn("[blackboard] owner-made block failed to load:", error instanceof Error ? error.name : "UnknownError");
        if (!cancelled) hostRef.current.failed();
      });
    markBlockDrawn(gatewayUrl, block.type);
    requestBlockGrants(gatewayUrl, hostRef.current.block);
    return () => {
      cancelled = true;
    };
  }, [gatewayUrl, block.type, block.appSlug, block.revision, grantsKey, themeKey]);

  // New bound data reaches the running block without reloading it.
  useEffect(() => {
    frameRef.current?.contentWindow?.postMessage({ type: "bb:block-props", block: block.type, props: { props, data, width } }, "*");
  }, [block.type, props, data, width]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const current = hostRef.current;
      handleOwnerBlockMessage(event, {
        frame: frameRef.current?.contentWindow ?? null, type: current.block.type, appSlug: current.block.appSlug, gatewayUrl: current.gatewayUrl,
        events: Object.keys(current.block.manifest.events), grants: current.block.grants,
        onEmit: (name, payload) => emitRef.current(name, payload),
        onFail: () => current.failed(),
      });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const resend = () => {
    frameRef.current?.contentWindow?.postMessage({ type: "bb:block-props", block: block.type, props: latest.current }, "*");
  };

  return (
    <div data-owner-block={block.type} style={CLIP}>
      <iframe
        ref={frameRef}
        title={block.manifest.a11y.label}
        sandbox={OWNER_BLOCK_SANDBOX}
        src={html ? undefined : "about:blank"}
        srcDoc={html ?? undefined}
        onLoad={resend}
        style={{ display: "block", width: "100%", height: Math.max(block.manifest.size.minHeight, 120), border: 0, background: "transparent" }}
      />
    </div>
  );
}

const AWAY: CSSProperties = {
  display: "grid", alignContent: "center", justifyItems: "center", gap: "var(--space)", minHeight: 120, padding: "var(--space)",
  borderRadius: "var(--r2)", border: "1px dashed var(--ln)", color: "var(--mu)", textAlign: "center", fontSize: 14,
};

/** The block's ready state where its frame cannot run: its name and where it does. */
function OwnerBlockAway(_props: BlockRenderProps<Record<string, unknown>>) {
  const { block } = useContext(FrameHostContext)!;
  return (
    <div data-owner-block={block.type} data-owner-block-away="" style={{ ...AWAY, minHeight: Math.max(block.manifest.size.minHeight, 120) }}>
      <strong style={{ color: "var(--tx)", fontWeight: 500 }}>{block.manifest.a11y.label}</strong>
      <span>Runs in Matrix on the web for now.</span>
    </div>
  );
}

export interface OwnerBlockProps {
  block: OwnerBlockInfo;
  node: ViewNode;
  data: Record<string, unknown>;
  status: BlockStatus;
  width: number;
  theme: Theme;
  gatewayUrl: string;
  /** False where the surface cannot run the block's sandboxed frame. */
  framed?: boolean;
  onEvent(event: string, payload: unknown): void;
}

/** Keyed by type and revision by the renderer, so a rebuilt block starts without its old error. */
export function OwnerBlock({ block, node, data, status, width, theme, gatewayUrl, framed = true, onEvent }: OwnerBlockProps) {
  const [failed, setFailed] = useState(false);
  const definition = useMemo(() => ownerBlockDefinition(block, framed ? OwnerBlockFrame : OwnerBlockAway), [block, framed]);
  const themeKey = JSON.stringify(theme);
  const vars = useMemo(() => resolveBlackboardTheme(JSON.parse(themeKey) as Theme).vars as ThemeVars, [themeKey]);
  const host = useMemo<FrameHost>(() => ({ block, gatewayUrl, theme: vars, failed: () => setFailed(true) }), [block, gatewayUrl, vars]);
  return (
    <FrameHostContext.Provider value={host}>
      <BlockView definition={definition} node={node} data={data} status={failed ? "error" : status} width={width} onEvent={onEvent} />
    </FrameHostContext.Provider>
  );
}
