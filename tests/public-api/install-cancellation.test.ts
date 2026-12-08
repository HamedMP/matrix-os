import { afterEach, expect, it } from "vitest";
import { appOsFailure } from "@matrix-os/contracts/app-os";
import { createAppOsDispatch } from "../../packages/gateway/src/app-os/dispatch.js";
import { createFeatureGate } from "../../packages/gateway/src/public-api/feature-gate.js";
import { clearOperationHandlers, createOperationHandlerLookup, registerOperationHandler } from "../../packages/gateway/src/public-api/operation-handlers.js";
import { createPublicApiRoutes } from "../../packages/gateway/src/public-api/routes.js";

afterEach(clearOperationHandlers);

it("aborts the install preview handler when the requesting client disconnects", async () => {
  const entered = Promise.withResolvers<AbortSignal | undefined>();
  const release = Promise.withResolvers<void>();
  registerOperationHandler("views.install.preview", async (_principal, _input, context) => {
    entered.resolve(context.signal);
    await release.promise;
    return appOsFailure("unavailable");
  });
  const gate = createFeatureGate({ env: { MATRIX_FLAGS: "studio_v2,studio_v2_api" } });
  const operationHandler = createOperationHandlerLookup({ isEnabled: gate.isEnabled });
  const dispatch = createAppOsDispatch({ terminal: null, terminalOwnerIds: [], operationHandler });
  const { routes } = createPublicApiRoutes({
    dispatch, resolveOwner: () => ({ ok: true, principal: { userId: "owner", source: "configured-container" } }),
    gate, runtimeSlot: "primary",
  });
  const controller = new AbortController();
  const response = routes.request("/views.install.preview", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ source: { git: "https://github.com/acme/views" } }), signal: controller.signal,
  });
  try {
    const handlerSignal = await Promise.race([entered.promise, response.then(() => undefined)]);
    expect(handlerSignal).toBeInstanceOf(AbortSignal);
    expect(handlerSignal?.aborted).toBe(false);
    controller.abort();
    expect(handlerSignal?.aborted).toBe(true);
    expect((await response).status).toBe(503);
  } finally { release.resolve(); }
});
