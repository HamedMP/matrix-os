import { expect, it } from "vitest";
import { APP_OS_SOCKET_PATH } from "@matrix-os/contracts/app-os";
import { buildMergedOpenApiDocument } from "../../packages/gateway/src/public-api/openapi-artifact";

it("advertises only the mounted public transports for theme events and terminal attach", () => {
  const { paths } = buildMergedOpenApiDocument();
  const themePath = "/api/v1/stream/themes.events";
  const themes = paths[themePath]?.["x-matrix-stream"];
  expect(themes).toMatchObject({ operation: "themes.events", transport: "sse", path: themePath });
  expect(themes).not.toHaveProperty("socket");
  expect(paths[themePath]?.get).toBeDefined();

  expect(paths["/api/v1/stream/terminal.tab.attach"]).toBeUndefined();
  expect(paths[APP_OS_SOCKET_PATH]?.["x-matrix-stream"]).toMatchObject({
    operation: "terminal.tab.attach", transport: "websocket", socket: APP_OS_SOCKET_PATH,
    input: expect.any(Object), event: expect.any(Object), send: expect.any(Object),
  });
});
