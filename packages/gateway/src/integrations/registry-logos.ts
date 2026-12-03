import { INTEGRATION_VENDOR_LOGOS } from "@matrix-os/contracts";

// Genuine catalog/vendor assets verified on 2026-10-07.
// Keep these available even when authenticated catalog enrichment is unavailable.
export const INTEGRATION_LOGOS: Readonly<Record<string, string>> = {
  ...INTEGRATION_VENDOR_LOGOS,
  "airtable": "https://static.airtable.com/images/favicon/favicon-32x32.png",
  "asana": "https://asana.com/favicon.ico",
  "box": "https://developer.box.com/mintlify-assets/_mintlify/favicons/box/ZCmC4_xrCUAVE-ZZ/_generated/favicon/apple-touch-icon.png",
  "clickup": "https://clickup.com/favicons/apple-touch-icon.png",
  "dropbox": "https://cfl.dropboxstatic.com/static/images/favicon.ico",
  "figma": "https://pipedream.com/s.v0/app_OkrhRR/logo/96",
  "microsoft_outlook_calendar": "https://pipedream.com/s.v0/app_XbPhEP/logo/96",
  "quickbooks": "https://quickbooks.intuit.com/cas/dam/IMAGE/A7mjJ5rpg/apple-touch-icon-196x196.png",
  "xero_accounting_api": "https://www.xero.com/content/dam/xero/pilot-images/admin/icons/favicon/apple-touch-icon.png",
  "zendesk": "https://developer.zendesk.com/icons/icon-96x96.png",
  "intercom": "https://www.intercom.com/intercom-marketing-site/favicons/favicon-32x32.png",
  "loops": "https://pipedream.com/s.v0/app_WnhP8N/logo/96",
  "lemlist": "https://pipedream.com/s.v0/app_1gKhnN/logo/96",
  "bokio": "https://www.bokio.se/assets/images/icons/favicon.ico",
  "posthog_oauth": "https://pipedream.com/s.v0/app_mo7h7A/logo/96",
  "granola": "https://www.granola.ai/favicon/favicon-96x96.png",
  "hubspot": "https://www.hubspot.com/hubfs/HubSpot_Logos/HubSpot-Inversed-Favicon.png",
  "jira": "https://dac-static.atlassian.com/_static/JiraV2.svg",
  "microsoft_onedrive": "https://pipedream.com/s.v0/app_mjEhWP/logo/96",
  "microsoft_outlook": "https://pipedream.com/s.v0/app_XbPhEP/logo/96",
  "microsoft_teams": "https://pipedream.com/s.v0/app_1M0hlk/logo/96",
  "posthog": "https://pipedream.com/s.v0/app_mo7h7A/logo/96",
  "stripe": "https://stripe.com/favicon.ico",
  "todoist": "https://www.todoist.com/static/favicon-32x32.png",
  "zoom": "https://pipedream.com/s.v0/app_m5ghAd/logo/96",
};
