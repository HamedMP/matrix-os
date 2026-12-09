import github from "../assets/logos/brands/github.svg";
import gitlab from "../assets/logos/brands/gitlab.svg";
import gmail from "../assets/logos/brands/gmail.svg";
import googledrive from "../assets/logos/brands/googledrive.svg";
import jira from "../assets/logos/brands/jira.svg";
import linear from "../assets/logos/brands/linear.svg";
import slack from "../assets/logos/brands/slack.svg";
import stripe from "../assets/logos/brands/stripe.svg";
import { cx } from "../lib/cx";

/**
 * Figma `logo/*` (3074:25388 github, 3074:25391 gitlab, 3074:25394 gmail, 3074:25400 googledrive,
 * 3074:25409 jira, 3074:25412 linear, 3074:25424 slack, 3074:25427 stripe): third-party marks used in
 * Team, AI employee and Store rows. Colour marks render as drawn; monochrome marks (GitHub) follow
 * the text colour so they read in Light and Dark.
 */
export const BRAND_LOGOS = {
  github: { src: github, label: "GitHub", mono: true },
  gitlab: { src: gitlab, label: "GitLab", mono: false },
  gmail: { src: gmail, label: "Gmail", mono: false },
  googledrive: { src: googledrive, label: "Google Drive", mono: false },
  jira: { src: jira, label: "Jira", mono: false },
  linear: { src: linear, label: "Linear", mono: false },
  slack: { src: slack, label: "Slack", mono: false },
  stripe: { src: stripe, label: "Stripe", mono: false },
} as const;

export type BrandName = keyof typeof BRAND_LOGOS;

export function isBrandName(value: string): value is BrandName {
  return Object.hasOwn(BRAND_LOGOS, value);
}

export function BrandLogo({ brand, size = 14, label, className }: { brand: BrandName; size?: 12 | 14 | 16 | 20 | 24; label?: string; className?: string }) {
  const logo = BRAND_LOGOS[brand];
  const name = label ?? logo.label;
  if (logo.mono) {
    return (
      <span
        role="img"
        aria-label={name}
        className={cx("inline-block shrink-0 bg-current text-text-primary", className)}
        style={{ width: size, height: size, maskImage: `url("${logo.src}")`, maskSize: "contain", maskRepeat: "no-repeat", WebkitMaskImage: `url("${logo.src}")`, WebkitMaskSize: "contain", WebkitMaskRepeat: "no-repeat" }}
      />
    );
  }
  return <img alt={name} src={logo.src} width={size} height={size} className={cx("inline-block shrink-0", className)} />;
}
