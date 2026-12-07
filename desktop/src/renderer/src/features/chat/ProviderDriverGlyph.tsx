import type { CanonicalProviderDriverKind } from "@matrix-os/contracts";
import { rabbitMarkSvg } from "@matrix-os/brand/marks";
import { CODING_AGENT_ARTWORK } from "@matrix-os/ui";
import { Cpu } from "@renderer/lib/hugeicons";
import hermesProviderIcon from "../../assets/providers/hermes-provider.png";

const ANTIGRAVITY_TILE_EDGE = "inset 0 0 0 1px rgb(0 0 0 / 0.12)";
// Stable markup identity preserves a pressed SVG across catalog refreshes.
const MATRIX_RABBIT_HTML = { __html: rabbitMarkSvg("matrix-chat-rabbit-mark") };

export function ProviderDriverGlyph({ kind, size = 15 }: {
  kind: CanonicalProviderDriverKind;
  size?: number;
}) {
  if (kind === "kernel") {
    return <span aria-hidden data-provider-glyph={kind} className="inline-flex shrink-0 [&_svg]:size-full"
      style={{ height: size, width: size }} dangerouslySetInnerHTML={MATRIX_RABBIT_HTML} />;
  }
  if (kind === "hermes") {
    return <img aria-hidden alt="" data-provider-glyph={kind} src={hermesProviderIcon}
      width={size} height={size} className="shrink-0 object-cover"
      style={{ borderRadius: Math.max(3, Math.round(size * 0.2)), height: size, width: size }} />;
  }
  if (kind === "openclaw") {
    return <span aria-hidden data-provider-glyph={kind}
      className="inline-flex items-center justify-center leading-none"
      style={{ fontSize: size + 2, height: size, width: size }}>🦞</span>;
  }
  if (kind === "claude_code" || kind === "codex" || kind === "opencode" || kind === "pi" || kind === "antigravity") {
    const artwork = CODING_AGENT_ARTWORK[kind === "claude_code" ? "claude" : kind];
    const imageSize = Math.round(size * 0.68);
    return <span aria-hidden data-provider-glyph={kind}
      className="inline-flex shrink-0 items-center justify-center overflow-hidden"
      style={{ background: artwork.background, borderRadius: Math.max(3, Math.round(size * 0.2)), height: size, width: size,
        // Antigravity's tile is white, so it keeps a hairline edge on light surfaces.
        ...(kind === "antigravity" ? { boxShadow: ANTIGRAVITY_TILE_EDGE } : {}) }}>
      <img alt="" draggable={false} src={`.${artwork.src}`} width={imageSize} height={imageSize}
        className="block object-contain" style={{ width: imageSize, height: imageSize }} />
    </span>;
  }
  return <Cpu data-provider-glyph={kind} size={size} aria-hidden />;
}
