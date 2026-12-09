import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublicTalkPage } from "@/components/discovery/PublicTalkPage";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  title: "Interview | Matrix OS",
  description: "A short interview about how your work gets done.",
};

const SLUG = /^[a-z2-7]{26}$/;

/** Public interview link (spec 2790 R6): no Matrix account; served by the platform-owned app shell. */
export default async function TalkPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!SLUG.test(slug)) notFound();
  return <PublicTalkPage slug={slug} />;
}
