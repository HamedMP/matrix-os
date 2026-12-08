"use client";

import { PublicInterview } from "@matrix-os/ui/discovery";
import "@matrix-os/ui/discovery.css";

/** Same-origin: the platform serves `/api/discovery/public/<slug>` next to this page. */
export function PublicTalkPage({ slug }: { slug: string }) {
  return <PublicInterview slug={slug} />;
}
