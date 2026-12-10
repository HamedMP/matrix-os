/** Compile-time checks of the generated namespaces. Never imported at runtime. */
import { createMatrixClient } from "./client.js";

async function check() {
  const client = createMatrixClient({ platformUrl: "", gatewayUrl: "", auth: { kind: "session" } });
  const list = await client.terminal.tabs.list();
  const ref: { workspaceId: string; tabId: string } | undefined = list.workspaces[0]?.tabs[0]?.ref;
  const rabbits = client.computer("build").rabbits;
  const firstRabbit = (await rabbits.list({ limit: 1 })).rabbits[0];
  const rabbitName: string | undefined = firstRabbit && (await rabbits.get({ rabbitId: firstRabbit.rabbitId })).rabbit.name;
  // @ts-expect-error a rabbit get requires its ID
  await rabbits.get({});
  const schedules = client.computer("build").schedules;
  const firstSchedule = (await schedules.list({})).items[0];
  const nextRunAt: string | null | undefined = firstSchedule?.nextAt;
  const runs = await schedules.runs(firstSchedule ? { scheduleId: firstSchedule.id } : {});
  const runCursor: string | null = runs.nextCursor;
  // @ts-expect-error pausing needs the revision it read
  await schedules.pause({ scheduleId: "job-1" });
  const description = await client.system.describe();
  const version: string = description.version;
  const flag: boolean = client.flags.get("studio_v2_api");
  // @ts-expect-error unknown flags are a type error
  client.flags.get("nope");
  // @ts-expect-error host-only operations are not on the client
  client.kernel?.submit;
  // @ts-expect-error strict input
  await client.terminal.tabs.list({ extra: 1 });
  return { ref, version, flag, rabbitName, nextRunAt, runCursor };
}
void check;
