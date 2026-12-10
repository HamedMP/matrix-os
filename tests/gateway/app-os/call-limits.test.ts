import { expect, it, vi } from "vitest";
import { APP_OS_CALLS_IN_FLIGHT_PER_APP, APP_OS_CALLS_PER_MINUTE, appOsFailure } from "@matrix-os/contracts/app-os";
import { createAppOsAdmission, createAppOsCallRoutes } from "../../../packages/gateway/src/app-os/routes";

// Fault detected: an app over its limits still makes the gateway search the app directories for every call.
function open() {
  const identify = vi.fn(async (name: string): Promise<string | null> => ["term", "terminal"].includes(name) ? "term" : name === "other" ? name : null);
  const authorize = vi.fn(async () => appOsFailure("denied"));
  const routes = createAppOsCallRoutes({
    identify, isInstalled: async (name) => name === "other" || name === "broken", authorize, admission: createAppOsAdmission(), dispatch: vi.fn(), served: async () => true, isClosed: () => false, deps: {} as never,
    resolveOwner: () => ({ ok: true, principal: { userId: "user_owner", source: "jwt" } }),
  });
  const call = async (app: string) => {
    const response = await routes.request("/", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ app, operation: "terminal.tabs.list", input: {}, installation: "a".repeat(64) }) });
    return (await response.json() as ReturnType<typeof appOsFailure>).error.code;
  };
  return { identify, authorize, call };
}

it("refuses an app over its rate before it looks the app up, under each of its names", async () => {
  const { identify, call } = open();
  for (let index = 0; index < APP_OS_CALLS_PER_MINUTE; index++) expect(await call("term")).toBe("denied");
  // A second name is no second budget. It is looked up once.
  expect([await call("terminal"), await call("other")]).toEqual(["busy", "denied"]);
  identify.mockClear();
  for (const name of ["term", "terminal"]) expect(await call(name)).toBe("busy");
  expect(identify).not.toHaveBeenCalled();
});

it("refuses an app with too many calls in flight before it looks the app up", async () => {
  const { identify, authorize, call } = open();
  await call("term");
  authorize.mockReturnValue(new Promise(() => {}));
  for (let index = 0; index < APP_OS_CALLS_IN_FLIGHT_PER_APP; index++) void call("term");
  await vi.waitFor(() => expect(authorize).toHaveBeenCalledTimes(1 + APP_OS_CALLS_IN_FLIGHT_PER_APP));
  identify.mockClear();
  expect(await call("term")).toBe("busy");
  expect(identify).not.toHaveBeenCalled();
});

it("has one rate for names it does not know, and looks up none above it", async () => {
  const { identify, call } = open();
  for (let index = 0; index < APP_OS_CALLS_PER_MINUTE; index++) expect(await call(`made-up-${index}`)).toBe("denied");
  identify.mockClear();
  expect(await call("made-up-more")).toBe("busy");
  expect(identify).not.toHaveBeenCalled();
  // An installed app still gets its first call. One whose manifest names no app has its own rate.
  expect(await call("other")).toBe("denied");
  for (let index = 0; index < APP_OS_CALLS_PER_MINUTE; index++) await call("broken");
  identify.mockClear();
  expect(await call("broken")).toBe("busy");
  expect(identify).not.toHaveBeenCalled();
});
