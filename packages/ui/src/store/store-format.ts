import type { StoreIcon, StoreListingView } from "@matrix-os/contracts/store";

/** Figma app/store (`3188:146334`): Made by Matrix listings show their sculpted gallery art
 * (`gallery-<id>`, the icon the installed app gets); other listings keep their own icon. */
export function storeListingIcon(listing: Pick<StoreListingView, "firstParty" | "slug" | "icon">): StoreIcon {
  if (!listing.firstParty || listing.icon.type !== "system") return listing.icon;
  const slug = `gallery-${listing.slug}`;
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(slug) ? { type: "system", slug } : listing.icon;
}

/** "2.1k", "18k": compact install counts for tiles and rows. */
export function formatInstalls(count: number): string {
  if (count >= 1000) return `${(count / 1000).toFixed(count >= 10_000 ? 0 : 1).replace(/\.0$/, "")}k`;
  return String(count);
}
