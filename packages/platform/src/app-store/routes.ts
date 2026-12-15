import { Hono } from 'hono';
import { registerAppStoreIntentRoute } from './intents-route.js';
import { registerAppStoreRegionRoute } from './region-route.js';
import { registerAppStoreRestoreRoute } from './restore-route.js';
import type { AppStorePurchaseOptions, AppStoreRouteContext } from './route-helpers.js';
import type { AppStoreStatusOptions } from './status.js';
import { registerAppStoreTransactionRoute } from './transactions-route.js';

export type { AppStorePurchaseOptions } from './route-helpers.js';

export interface AppStoreBillingOptions extends AppStoreStatusOptions {
  purchases?: AppStorePurchaseOptions;
}

/** `/billing/app-store/*`: the only billing mutations the Native Mobile session makes. */
export function createAppStoreRoutes(ctx: AppStoreRouteContext): Hono {
  const app = new Hono();
  registerAppStoreIntentRoute(app, ctx);
  registerAppStoreTransactionRoute(app, ctx);
  registerAppStoreRestoreRoute(app, ctx);
  registerAppStoreRegionRoute(app, ctx);
  return app;
}
