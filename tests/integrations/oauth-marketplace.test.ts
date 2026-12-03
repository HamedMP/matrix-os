import { parseAvailableIntegrations } from "@matrix-os/contracts";
import { describe, it, expect, vi } from "vitest";
import { getService, getServiceByPipedreamApp, listServices } from "../../packages/gateway/src/integrations/registry.js";
import { executeIntegrationAction } from "../../packages/gateway/src/integrations/action-execution.js";
import { validateActionParams } from "../../packages/gateway/src/integrations/parameter-validation.js";
import type { PipedreamConnectClient } from "../../packages/gateway/src/integrations/pipedream.js";

const apps = ["asana", "airtable", "clickup", "todoist", "dropbox", "box", "microsoft_outlook", "microsoft_onedrive", "microsoft_teams", "hubspot", "zoom", "google_slides"];
describe("OAuth marketplace expansion", () => {
  it("exposes the expanded OAuth catalog with executable actions", () => {
    expect(listServices()).toHaveLength(37);
    for (const id of apps) {
      const service = getService(id)!;
      expect(service.authType).toBe("oauth");
      expect(service.description).toBeTruthy();
      expect(service.pipedreamApp).toBe(id === "airtable" ? "airtable_oauth" : id);
      expect(Object.keys(service.actions).length).toBeGreaterThanOrEqual(2);
      for (const action of Object.values(service.actions)) {
        expect(action.directApi).toBeDefined();
        expect(["read", "write"]).toContain(action.risk);
      }
    }
  });
  it("provides genuine catalog or vendor logos before remote catalog enrichment", () => {
    const vendorLogos: Readonly<Record<string, string>> = {
      clickup: "https://clickup.com/favicons/apple-touch-icon.png",
      todoist: "https://www.todoist.com/static/favicon-32x32.png",
      hubspot: "https://www.hubspot.com/hubfs/HubSpot_Logos/HubSpot-Inversed-Favicon.png",
      stripe: "https://stripe.com/favicon.ico",
      xero_accounting_api: "https://www.xero.com/content/dam/xero/pilot-images/admin/icons/favicon/apple-touch-icon.png",
      quickbooks: "https://quickbooks.intuit.com/cas/dam/IMAGE/A7mjJ5rpg/apple-touch-icon-196x196.png",
      zoom: "https://www.zoom.com/favicon.ico",
      airtable: "https://static.airtable.com/images/favicon/favicon-32x32.png",
      asana: "https://asana.com/favicon.ico",
      box: "https://developer.box.com/mintlify-assets/_mintlify/favicons/box/ZCmC4_xrCUAVE-ZZ/_generated/favicon/apple-touch-icon.png",
      discord: "https://discord.com/assets/favicon.ico",
      google_contacts: "https://www.gstatic.com/images/branding/product/2x/contacts_2022_48dp.png",
      dropbox: "https://cfl.dropboxstatic.com/static/images/favicon.ico",
      github: "https://github.githubassets.com/favicons/favicon.png",
      gmail: "https://www.gstatic.com/images/branding/product/2x/gmail_96dp.png",
      google_calendar: "https://www.gstatic.com/images/branding/product/2x/calendar_2020q4_48dp.png",
      google_docs: "https://www.gstatic.com/images/branding/product/2x/docs_2020q4_48dp.png",
      google_drive: "https://www.gstatic.com/images/branding/product/2x/drive_2020q4_48dp.png",
      google_sheets: "https://www.gstatic.com/images/branding/product/2x/sheets_2020q4_48dp.png",
      google_slides: "https://www.gstatic.com/images/branding/product/2x/slides_2020q4_48dp.png",
      intercom: "https://www.intercom.com/intercom-marketing-site/favicons/favicon-32x32.png",
      jira: "https://dac-static.atlassian.com/_static/JiraV2.svg",
      linear: "https://linear.app/static/apple-touch-icon.png?v=2",
      notion: "https://www.notion.com/front-static/favicon.ico",
      slack: "https://a.slack-edge.com/9cc0056/img/icons/favicon-32.png",
      zendesk: "https://developer.zendesk.com/icons/icon-96x96.png",
    };
    for (const service of listServices()) {
      if (vendorLogos[service.id]) {
        expect(service.logoUrl).toBe(vendorLogos[service.id]);
        const [parsed] = parseAvailableIntegrations([{ id: service.id }]);
        expect(parsed?.logoUrl).toBe(vendorLogos[service.id]);
      } else if (service.id === "twitter") expect(service.logoUrl).toBe("/integration-logos/x.svg");
      else if (service.id === "granola") expect(service.logoUrl).toBe("https://www.granola.ai/favicon/favicon-96x96.png");
      else if (service.id === "posthog_oauth") expect(service.logoUrl).toBe("https://posthog.com/favicon.ico");
      else if (service.id === "figma") expect(service.logoUrl).toBe("https://www.figma.com/favicon.ico");
      else if (service.id === "bokio") expect(service.logoUrl).toBe("https://www.bokio.se/assets/images/icons/favicon.ico");
      else expect(service.logoUrl).toMatch(/^https:\/\/pipedream\.com\/s\.v0\/app_[A-Za-z0-9]+\/logo\/96$/);
    }
  });
  it("keeps credential-based integrations truthful", () => {
    expect(getService("posthog_oauth")?.authType).toBe("oauth");
    expect(getService("stripe")?.authType).toBe("keys");
  });
  it("uses the OAuth Airtable app and safely encodes validated resource ids", () => {
    expect(getServiceByPipedreamApp("airtable_oauth")?.id).toBe("airtable");
    expect(getServiceByPipedreamApp("airtable")).toBeUndefined();
    const action = getService("airtable")!.actions.list_records;
    expect(validateActionParams(action, { baseId: "app123", tableId: "tbl123" }).valid).toBe(true);
    for (const tableId of ["../secrets", "x/y", "", "a".repeat(200)]) {
      expect(validateActionParams(action, { baseId: "app123", tableId }).valid).toBe(false);
    }
    expect(validateActionParams(action, { baseId: "app123", tableId: "tbl123", limit: Infinity }).valid).toBe(false);
    expect(validateActionParams(action, { baseId: "app123", tableId: "tbl123", limit: 1.5 }).valid).toBe(false);
  });
  it("accepts native OneDrive and Slides IDs while encoding their separators", () => {
    const oneDrive = getService("microsoft_onedrive")!.actions.get_file;
    expect(validateActionParams(oneDrive, { fileId: "A1B2C3!123" }).valid).toBe(true);
    expect(typeof oneDrive.directApi!.url === "function" && oneDrive.directApi!.url({ fileId: "A1B2C3!123" })).toBe("https://graph.microsoft.com/v1.0/me/drive/items/A1B2C3!123");
    const slides = getService("google_slides")!.actions.get_slide;
    expect(validateActionParams(slides, { presentationId: "presentation_123", pageId: "page:123" }).valid).toBe(true);
    expect(typeof slides.directApi!.url === "function" && slides.directApi!.url({ presentationId: "presentation_123", pageId: "page:123" })).toContain("/pages/page%3A123");
  });
  it("executes Outlook reads through the existing owner-bound proxy", async () => {
    const proxyGet = vi.fn().mockResolvedValue({ value: [] });
    const service = getService("microsoft_outlook")!;
    await executeIntegrationAction({
      pipedream: { proxyGet } as unknown as PipedreamConnectClient,
      externalUserId: "owner", connection: { pipedream_account_id: "account" },
      def: service, actionDef: service.actions.list_messages,
      serviceId: service.id, actionId: "list_messages", params: { limit: 20 },
    });
    expect(proxyGet).toHaveBeenCalledWith(expect.objectContaining({
      externalUserId: "owner", accountId: "account", url: "https://graph.microsoft.com/v1.0/me/messages",
      params: expect.objectContaining({ "$top": "20" }),
    }));
  });
});
