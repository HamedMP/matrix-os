/** Compile-time checks of the generated namespaces. Never imported at runtime. */
import { createMatrixClient } from "./client.js";

async function check() {
  const client = createMatrixClient({ platformUrl: "", gatewayUrl: "", auth: { kind: "session" } });
  const list = await client.terminal.tabs.list();
  const ref: { workspaceId: string; tabId: string } | undefined = list.workspaces[0]?.tabs[0]?.ref;
  const description = await client.system.describe();
  const version: string = description.version;
  const flag: boolean = client.flags.get("studio_v2_api");
  // @ts-expect-error unknown flags are a type error
  client.flags.get("nope");
  // @ts-expect-error host-only operations are not on the client
  client.kernel?.submit;
  // @ts-expect-error strict input
  await client.terminal.tabs.list({ extra: 1 });
  return { ref, version, flag };
}
void check;
