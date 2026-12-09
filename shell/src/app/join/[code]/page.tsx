import type { Metadata } from "next";
import { JoinPageClient } from "@/components/organization/JoinPageClient";

/**
 * Org invite join page (spec 2789 R-14..R-16, frames L8.3–L8.5). Served by the platform app shell,
 * so it works before the user has a computer. The code is never sent as a Referer.
 */
export const metadata: Metadata = { title: "Join an organization · Matrix OS", referrer: "no-referrer", robots: { index: false, follow: false } };

export default async function JoinPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <JoinPageClient code={code} />;
}
