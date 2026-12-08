import type { BrainDailyResponse } from "@matrix-os/contracts/brain";
import { dailyPath, dailyTemplate, type BrainCaptureService } from "./capture-service.js";
import { BrainError } from "./errors.js";
import { BrainNoteConflict, type VaultService } from "./vault-service.js";

const ON_THIS_DAY_YEARS = 5;

function excerpt(content: string): string {
  return content.split("\n").filter((line) => line.trim() && !line.startsWith("#") && !line.includes("<!--")).join(" ").slice(0, 300);
}

/** Daily notes: `Daily/YYYY-MM-DD.md` from `Templates/Daily.md`, plus the live panels beside it. */
export class BrainDailyService {
  constructor(private readonly vault: VaultService, private readonly captures: BrainCaptureService) {}

  private async readOrNull(path: string) {
    try {
      return await this.vault.read(path);
    } catch (error: unknown) {
      if (error instanceof BrainError && error.code === "not_found") return null;
      throw error;
    }
  }

  async get(ownerId: string, date: string): Promise<BrainDailyResponse> {
    const path = dailyPath(date);
    const [note, captured] = await Promise.all([this.readOrNull(path), this.captures.capturedOn(ownerId, date)]);
    const onThisDay: BrainDailyResponse["onThisDay"] = [];
    const year = Number(date.slice(0, 4));
    for (let back = 1; back <= ON_THIS_DAY_YEARS; back++) {
      const earlier = `${year - back}${date.slice(4)}`;
      const previous = await this.readOrNull(dailyPath(earlier));
      if (previous) onThisDay.push({ path: previous.path, date: earlier, excerpt: excerpt(previous.content) });
    }
    return {
      date, path, note,
      captured: captured.map((row) => ({ id: row.id, text: row.text, createdAt: new Date(row.created_at).toISOString(), channel: row.channel as BrainDailyResponse["captured"][number]["channel"] })),
      onThisDay,
      // swarm-stub: calendar (WS-10), tasks (Todo/Subscriptions/Chores, 7C), morning brief (WS-6) — hidden until they land.
      unavailablePanels: ["calendar", "tasks", "brief"],
    };
  }

  /** Opens the day's note, creating it from the template once (`wx` semantics through the etag-null save). */
  async open(ownerId: string, date: string): Promise<BrainDailyResponse> {
    const path = dailyPath(date);
    if (!(await this.readOrNull(path))) {
      const template = await this.readOrNull("Templates/Daily.md");
      try {
        await this.vault.write({ path, content: dailyTemplate(date, template?.content), baseEtag: null });
      } catch (error: unknown) {
        if (!(error instanceof BrainNoteConflict)) throw error;
      }
    }
    return this.get(ownerId, date);
  }
}
