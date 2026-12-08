import type { Metadata } from "next";
import { AppViewerPageClient } from "@/components/organization/AppViewerPageClient";

/** Shared app first open (spec 2789 R-22, frames L9.2 and L9.4); hands off to `/shared/app/<scopeId>`. */
export const metadata: Metadata = { title: "Shared app · Matrix OS", referrer: "no-referrer", robots: { index: false, follow: false } };

export default async function AppViewerPage({ params }: { params: Promise<{ appRef: string }> }) {
  const { appRef } = await params;
  return <AppViewerPageClient appRef={appRef} />;
}
