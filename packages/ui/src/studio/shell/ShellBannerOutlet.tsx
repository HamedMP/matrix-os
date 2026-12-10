import type { ReactElement } from "react";
import { useRegistry } from "../registry/create-registry.js";
import { shellBanners, visibleEntries, type ShellBanner } from "../registry/registries.js";
import { PaneErrorBoundary } from "./PaneErrorBoundary.js";

interface LinkProps { banners: readonly ShellBanner[]; index: number }

function Shown({ id, children }: { id: string; children: ReactElement }) {
  return (
    <PaneErrorBoundary name={`shell-banner:${id}`} silent>
      <div className="st-shell-banner" data-banner={id}>{children}</div>
    </PaneErrorBoundary>
  );
}

function Next({ banners, index }: LinkProps) {
  const next = banners[index + 1];
  return next ? <BannerLink key={next.id} banners={banners} index={index + 1} /> : null;
}

/** A `useVisible` banner: asks whether it is visible, then renders its component. */
function VisibleLink({ banners, index }: LinkProps) {
  const banner = banners[index]!;
  const visible = banner.useVisible!();
  if (!visible) return <Next banners={banners} index={index} />;
  const Banner = banner.component!;
  return <Shown id={banner.id}><Banner /></Shown>;
}

/** A stateful banner (WS-16): its one hook owns eligibility and the view; null hands over to the next banner. */
function ContentLink({ banners, index }: LinkProps) {
  const banner = banners[index]!;
  const content = banner.useContent!();
  return content ? <Shown id={banner.id}>{content}</Shown> : <Next banners={banners} index={index} />;
}

/**
 * One link of the priority chain. Each link is keyed by its banner's id, so a link always calls the same hooks; a
 * banner below the winner is never reached, so its hook never runs. The first banner with something to show wins.
 */
function BannerLink({ banners, index }: LinkProps) {
  return banners[index]!.useContent ? <ContentLink banners={banners} index={index} /> : <VisibleLink banners={banners} index={index} />;
}

/**
 * The signed-in Studio banner outlet (R12 `registerShellBanner`): the highest-priority banner whose owner flag
 * is on and that has something to show, one at a time. Owners (WS-16 first agent, activation, credit) register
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
