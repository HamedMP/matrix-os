/** An app's shipped icon (in colour or greyscale), or its initial: chosen, or when the slug is unsafe or the icon fails to load. */
import { useEffect, useRef, useState } from "react";
import { SLUG } from "../manifests/app.js";

export type AppIconStyle = "full" | "mono" | "letter";

export function AppIcon({ slug, name, size, variant = "full" }: { slug: string; name: string; size: number; variant?: AppIconStyle }) {
  // Remember which slug failed, so a new app gets a fresh try (AGENTS.md: reset imgFailed when the icon URL changes).
  const [failedSlug, setFailedSlug] = useState<string | null>(null);
  const showIcon = variant !== "letter" && SLUG.test(slug) && failedSlug !== slug;
  const image = useRef<HTMLImageElement>(null);
  // A server-rendered image can fail before React attaches onError; check once mounted.
  useEffect(() => {
    const element = image.current;
    if (element && element.complete && element.naturalWidth === 0 && element.currentSrc) setFailedSlug(slug);
  }, [slug]);
  if (showIcon) {
    return <img ref={image} src={`/icons/${slug}.png`} alt="" width={size} height={size} onError={() => setFailedSlug(slug)} style={{ borderRadius: "var(--r2)", display: "block", ...(variant === "mono" ? { filter: "grayscale(1) contrast(1.05)", opacity: 0.9 } : {}) }} />;
  }
  return (
    <span aria-hidden style={{ width: size, height: size, boxSizing: "border-box", borderRadius: "var(--r2)", background: variant === "letter" ? "transparent" : "var(--s3)", border: variant === "letter" ? "1px solid var(--ln2)" : 0, display: "grid", placeItems: "center", color: variant === "letter" ? "var(--tx)" : "var(--mu)", fontSize: size / 2.5, fontWeight: 300 }}>
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}
