import type { TabSurfaceProps } from "@matrix-os/ui/studio";

/** The capture request carried by a legacy Studio tab ref. */
export function captureKeyFor(props: Partial<TabSurfaceProps>): string | null {
  const ref = props.tabRef;
  if (!ref || ref.kind !== "builtin" || ref.params?.view !== "capture") return null;
  return `${props.tabId ?? ""}:${ref.instance ?? ""}:capture`;
}
