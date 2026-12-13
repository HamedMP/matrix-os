import Script from "next/script";
import type { Metadata, Viewport } from "next";
import "./fonts.css";
import { ClerkProvider } from "@clerk/nextjs";
import { platformShellAssetPath } from "@/lib/platform-shell-assets";
import { buildShellMetadata } from "@/lib/shell-metadata";
import "@xterm/xterm/css/xterm.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/fira-code/400.css";
import "@fontsource/fira-code/500.css";
import "./globals.css";
import { PwaRegister } from "@/components/pwa/PwaRegister";
import { InstallPrompt } from "@/components/pwa/InstallPrompt";
import { PostHogIdentify } from "@/components/PostHogIdentify";
import { DefaultOrganization } from "@/components/DefaultOrganization";
import { OrganizationStateProvider } from "@/lib/collaboration-organization-state";
import { Toaster } from "@/components/ui/sonner";
import { AppProviders } from "./providers";
import { clerkAllowedRedirectOrigins } from "@/lib/clerk-satellite-return";
import { SLACK_DEV_OAUTH_SCRUB_SCRIPT } from "@/lib/slack-dev-oauth-privacy";

// Lets sign-ins on this primary domain return to the Clerk satellite
// (ai-insights.app) while keeping Clerk's default redirect origins.
const clerkRedirectOrigins = clerkAllowedRedirectOrigins(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);

export async function generateMetadata(): Promise<Metadata> {
  const metadata = await buildShellMetadata(process.env.GATEWAY_URL);
  return {
    ...metadata,
    // apple-touch-icon for iOS home-screen install. Next emits this from
    // icons.apple; reuse the existing app icon (iOS scales 192px down to its
    // expected 180px target).
    icons: {
      icon: [
        { url: platformShellAssetPath("/icon-192.png"), sizes: "192x192", type: "image/png" },
        { url: platformShellAssetPath("/icon-512.png"), sizes: "512x512", type: "image/png" },
      ],
      apple: [{
        url: platformShellAssetPath("/icon-192.png"),
        sizes: "192x192",
        type: "image/png",
      }],
    },
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  // Cover the notch/safe-area; let the layout opt into safe-area insets.
  viewportFit: "cover",
  // On-screen keyboard resizes the layout viewport instead of overlaying it,
  // so keyboard-aware UI (terminal key bar, toasts) tracks the real height.
  interactiveWidget: "resizes-content",
  // Brand-aligned status-bar tint: cream surface in light, forest in dark.
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#E0E1CA" },
    { media: "(prefers-color-scheme: dark)", color: "#434E3F" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const selfHostedMode = process.env.MATRIX_SELF_HOSTED === "1";
  const app = <AppProviders>{children}</AppProviders>;
  const renderDocument = (withClerk: boolean, content: React.ReactNode) => {
    const bodyContent = (
      <>
        <Script id="matrix-slack-dev-oauth-privacy" strategy="beforeInteractive">{SLACK_DEV_OAUTH_SCRUB_SCRIPT}</Script>
        {!selfHostedMode ? <Script {...{ src: "/billing/tracking.js" }} strategy="beforeInteractive" /> : null}
        {content}
        {withClerk ? <PostHogIdentify /> : null}
        <PwaRegister />
        <InstallPrompt />
        <Toaster />
      </>
    );
    return (
      <html
        lang="en"
        data-matrix-dev-owner-inventory={process.env.MATRIX_AUTH_ALLOW_INSECURE_DEV === "1" && process.env.MATRIX_DEV_APP_AUTH_BYPASS === "1" ? "1" : undefined}
        data-matrix-self-hosted={selfHostedMode ? "1" : undefined}
        // Spec 2707: a self-hosted computer enrolled through the platform manages
        // owned computers with the owner's account session.
        data-matrix-substrate={process.env.MATRIX_SUBSTRATE === "owned" ? "owned" : undefined}
        // Runtime replay kill switch: read on the server per request, so
        // setting POSTHOG_DISABLE_REPLAY and restarting matrix-shell stops
        // replay without rebuilding the bundle.
        data-posthog-disable-replay={process.env.POSTHOG_DISABLE_REPLAY ? "1" : undefined}
      >
        <body className="matrix-shell-fonts">
          {/* Clerk Core 3 requires ClerkProvider inside <body>, not around <html>.
              ClerkProvider reads NEXT_PUBLIC_CLERK_SIGN_IN_URL / _SIGN_UP_URL to keep
              sign-in/up cross-links on the in-app routes. Those vars are baked at
              build time (default /sign-in and /sign-up); without them Clerk falls
              back to the hosted Account Portal (accounts.matrix-os.com).
              allowedRedirectOrigins adds the exact Clerk satellite origins. */}
          {withClerk ? <ClerkProvider allowedRedirectOrigins={clerkRedirectOrigins}>{bodyContent}</ClerkProvider> : bodyContent}
        </body>
      </html>
    );
  };

  if (selfHostedMode) {
    return renderDocument(false, (
      <OrganizationStateProvider value={{ status: "none", organizationId: null }}>
        {app}
      </OrganizationStateProvider>
    ));
  }

  const content = process.env.NEXT_PUBLIC_E2E_TEST_BYPASS === "1"
    ? <OrganizationStateProvider value={{ status: "loading", organizationId: null }}>{app}</OrganizationStateProvider>
    : <DefaultOrganization>{app}</DefaultOrganization>;

  // react-doctor-disable-next-line react-doctor/no-render-in-render -- pre-existing document helper selects whether Clerk and PostHog identity are included while preserving one shared html/body definition; it returns only this request's static document tree and owns no component state.
  return renderDocument(true, content);
}
