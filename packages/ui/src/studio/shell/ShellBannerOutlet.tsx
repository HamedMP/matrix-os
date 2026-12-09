import { useRegistry } from "../registry/create-registry.js";
import { shellBanners, visibleEntries, type ShellBanner } from "../registry/registries.js";
import { PaneErrorBoundary } from "./PaneErrorBoundary.js";

/**
 * One link of the priority chain: asks its banner whether it is visible (a hook, so every link always calls
 * it) and renders the banner, or hands over to the next link. The first visible banner wins.
 */
function BannerLink({ banners, index }: { banners: readonly ShellBanner[]; index: number }) {
  const banner = banners[index]!;
  const visible = banner.useVisible();
  if (visible) {
    const Banner = banner.component;
    return (
      <PaneErrorBoundary name={`shell-banner:${banner.id}`} silent>
        <div className="st-shell-banner" data-banner={banner.id}><Banner /></div>
      </PaneErrorBoundary>
    );
  }
  return index + 1 < banners.length ? <BannerLink key={banners[index + 1]!.id} banners={banners} index={index + 1} /> : null;
}

/**
 * The signed-in Studio banner outlet (R12 `registerShellBanner`): the highest-priority banner whose owner flag
 * is on and whose `useVisible()` is true, one at a time. Owners (WS-16 first agent, activation, credit) register
 * the banners; both Studio hosts pass this to `ShellLayout`'s `banner` slot.
 */
export function ShellBannerOutlet({ isFlagOn }: { isFlagOn: (flag: string) => boolean }) {
  const banners = visibleEntries(useRegistry(shellBanners), isFlagOn);
  if (banners.length === 0) return null;
  return (
    <PaneErrorBoundary name="shell-banners" silent>
      <BannerLink key={banners[0]!.id} banners={banners} index={0} />
    </PaneErrorBoundary>
  );
}
