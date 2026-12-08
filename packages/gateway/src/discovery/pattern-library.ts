import { countPatternMatches, type AutomationPattern } from "@matrix-os/contracts/discovery";
import { AUTOMATION_PATTERNS } from "./catalog/automation-patterns.js";
import type { DiscoveryDb } from "./database.js";

/** R28 library: the catalogue with "Seen in your discovery" counted against shared findings only. */
export class PatternLibrary {
  constructor(private readonly db: DiscoveryDb, private readonly catalogue: readonly AutomationPattern[] = AUTOMATION_PATTERNS) {}

  async list(programmeId: string | null): Promise<{ total: number; items: Array<AutomationPattern & { seenInDiscovery: number }> }> {
    let statements: string[] = [];
    if (programmeId) {
      const rows = await this.db.selectFrom("discovery_findings").select("statement").where("programme_id", "=", programmeId).where("status", "!=", "dropped").limit(5_000).execute();
      statements = rows.map((r) => r.statement);
    }
    const items = this.catalogue.map((p) => ({ ...p, seenInDiscovery: countPatternMatches(p, statements) }))
      .sort((a, b) => b.seenInDiscovery - a.seenInDiscovery || a.title.localeCompare(b.title));
    return { total: this.catalogue.length, items };
  }
}
