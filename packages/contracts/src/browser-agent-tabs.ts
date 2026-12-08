import { z } from "zod/v4";
import { SHARED_BROWSER_MAX_OWNED_TABS, SharedBrowserStateSchema } from "./shared-browser.js";

export const BrowserAgentTabIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const BrowserAgentComputerIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/);

export const BrowserAgentTabEventSchema = z.strictObject({
  computerId: BrowserAgentComputerIdSchema,
  tabId: BrowserAgentTabIdSchema,
  agent: z.literal(true),
  phase: SharedBrowserStateSchema.shape.phase,
  revision: SharedBrowserStateSchema.shape.revision,
  url: z.string().max(2048).optional(),
  title: z.string().max(160).optional(),
});
export type BrowserAgentTabEvent = z.infer<typeof BrowserAgentTabEventSchema>;

export const BrowserAgentTabListSchema = z.strictObject({
  revision: SharedBrowserStateSchema.shape.revision,
  tabs: z.array(BrowserAgentTabEventSchema).max(SHARED_BROWSER_MAX_OWNED_TABS),
});
export type BrowserAgentTabList = z.infer<typeof BrowserAgentTabListSchema>;
