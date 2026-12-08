import { z } from "zod/v4";
import type { SourceDoc } from "../extract/types.js";
import { googleCall, type BrainGoogleRead } from "./google.js";

const EVENTS_PAGE_SIZE = 50;
const eventPage = z.object({
  nextPageToken: z.string().min(1).max(1024).optional(),
  items: z.array(z.object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/), status: z.string().max(40).optional(),
    summary: z.string().max(4096).optional(),
    start: z.object({ date: z.iso.date().optional(), dateTime: z.iso.datetime({ offset: true }).optional() }).optional(),
  })).max(EVENTS_PAGE_SIZE).optional(),
});

export async function calendarStep(read: BrainGoogleRead, signal: AbortSignal, since: number, until: number, pageToken?: string) {
  const raw = await googleCall(signal, (callSignal) => read({
    method: "events.list",
    params: {
      calendarId: "primary", singleEvents: true, maxResults: EVENTS_PAGE_SIZE, pageToken,
      timeMin: new Date(since).toISOString(), timeMax: new Date(until).toISOString(),
      fields: "nextPageToken,items(id,status,summary,start)",
    },
  }, callSignal));
  const page = eventPage.parse(raw);
  const docs = (page.items ?? []).flatMap((entry): SourceDoc[] => {
    const date = entry.start?.dateTime ?? entry.start?.date;
    if (!date || entry.status === "cancelled" || !entry.summary) return [];
    return [{
      itemId: `calendar:${entry.id}`, kind: "calendar", direction: "received", from: { address: "", name: null }, to: [],
      subject: entry.summary.slice(0, 512), date: new Date(date).toISOString(), snippet: "",
    }];
  });
  return { docs, pageToken: page.nextPageToken };
}
