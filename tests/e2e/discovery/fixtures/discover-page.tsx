// Browser fixture for tests/e2e/discovery/discover-journeys.e2e.test.ts: the production Discover
// components inside a fixed-size, clipping host (a Web Desktop window or a Studio pane), talking to
// the real gateway routes served from the same origin.
import { createRoot } from "react-dom/client";
import { DiscoverApp } from "../../../../packages/ui/src/discovery/DiscoverApp.js";
import { createDiscoveryClient } from "../../../../packages/ui/src/discovery/client/discovery-client.js";
import { PublicTalkPage } from "../../../../shell/src/components/discovery/PublicTalkPage";
import { WebDiscoverWindow } from "./web-discover-window";

const params = new URLSearchParams(location.search);
const width = Number(params.get("w") ?? 1200);
const height = Number(params.get("h") ?? 800);
const studio = params.get("studio") === "1";
const presentation = params.get("host");
const root = createRoot(document.getElementById("root")!);
const host = { width, height, overflow: "hidden" } as const;
const talk = /^\/talk\/([a-z2-7]{26})$/.exec(location.pathname);

if (talk) {
  root.render(<PublicTalkPage slug={talk[1]!} />);
} else if (presentation === "desktop" || presentation === "canvas") {
  root.render(<WebDiscoverWindow presentation={presentation} width={width} height={height} />);
} else {
  const client = createDiscoveryClient({ baseUrl: location.origin, headers: () => ({ "x-test-actor": "admin" }) });
  root.render(<div className="discover-host" style={host}><DiscoverApp client={client} studio={studio} pollMs={60_000} /></div>);
}
