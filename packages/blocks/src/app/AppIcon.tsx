/** An app's shipped icon, or its initial when the slug is unsafe or the icon fails to load. */
import { useEffect, useRef, useState } from "react";
import { SLUG } from "../manifests/app.js";

export function AppIcon({ slug, name, size }: { slug: string; name: string; size: number }) {
  // Remember which slug failed, so a new app gets a fresh try (AGENTS.md: reset imgFailed when the icon URL changes).
  const [failedSlug, setFailedSlug] = useState<string | null>(null);
  const showIcon = SLUG.test(slug) && failedSlug !== slug;
  const image = useRef<HTMLImageElement>(null);
  // A server-rendered image can fail before React attaches onError; check once mounted.
  useEffect(() => {
    const element = image.current;
    if (element && element.complete && element.naturalWidth === 0 && element.currentSrc) setFailedSlug(slug);
  }, [slug]);
  if (showIcon) {
    return <img ref={image} src={`/icons/${slug}.png`} alt="" width={size} height={size} onError={() => setFailedSlug(slug)} style={{ borderRadius: "var(--r2)", display: "block" }} />;
  }
  return (
    <span aria-hidden style={{ width: size, height: size, borderRadius: "var(--r2)", background: "var(--s3)", display: "grid", placeItems: "center", color: "var(--mu)", fontSize: size / 2.5 }}>
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}
