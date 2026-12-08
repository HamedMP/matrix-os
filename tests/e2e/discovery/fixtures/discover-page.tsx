// Browser fixture for tests/e2e/discovery/discover-journeys.e2e.test.ts: the production Discover
// components inside a fixed-size, clipping host (a Web Desktop window or a Studio pane), talking to
// the real gateway routes served from the same origin.
import { createRoot } from "react-dom/client";
import { RespondentSessionSchema } from "@matrix-os/contracts/discovery";
import { DiscoverApp } from "../../../../packages/ui/src/discovery/DiscoverApp.js";
import { createDiscoveryClient } from "../../../../packages/ui/src/discovery/client/discovery-client.js";
import { TranscriptReview } from "../../../../packages/ui/src/discovery/respond/TranscriptReview.js";

const params = new URLSearchParams(location.search);
const width = Number(params.get("w") ?? 1200);
const height = Number(params.get("h") ?? 800);
const studio = params.get("studio") === "1";
const root = createRoot(document.getElementById("root")!);
const host = { width, height, overflow: "hidden" } as const;

if (params.get("surface") === "transcript") {
  // The /talk review step with the respondent's own long answer (a ticket ID with no spaces).
  const session = RespondentSessionSchema.parse({
    id: `dss_${"a".repeat(26)}`, interviewId: `div_${"b".repeat(26)}`, interviewTitle: "How we pay suppliers",
    interviewer: "Tully", state: "ended", mode: "text", revision: 1, topics: [], maxMinutes: 20,
    startedAt: "2026-12-08T10:00:00.000Z", endedAt: "2026-12-08T10:12:00.000Z", hiddenNameLabel: "A person in Finance", displayName: "Sam",
    segments: [
      { seq: 1, speaker: "interviewer", text: "How do invoices reach you?", topicId: null, edited: false, at: "2026-12-08T10:01:00.000Z" },
      { seq: 2, speaker: "respondent", text: `We match them by hand against ${"INV2026".repeat(8)}0042 every Friday.`, topicId: null, edited: true, at: "2026-12-08T10:02:00.000Z" },
    ],
  });
  root.render(<div className="discover-host" style={host}><div className="mdisc-frame"><div className="mdisc-root mdisc-public"><main className="mdisc-main"><div className="mdisc-scroll">
    <TranscriptReview session={session} now={Date.parse("2026-12-08T10:12:00.000Z")} busy={false} onEdit={async () => true} onShare={() => undefined} onDelete={() => undefined} />
  </div></main></div></div></div>);
} else {
  const client = createDiscoveryClient({ baseUrl: location.origin, headers: () => ({ "x-test-actor": "admin" }) });
  root.render(<div className="discover-host" style={host}><DiscoverApp client={client} studio={studio} pollMs={60_000} /></div>);
}
