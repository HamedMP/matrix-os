"use client";

import { useState } from "react";
import { createFixtureProjectBoardClient, type FixtureProjectBoardClient } from "./fixture-client.js";
import type { PreferenceStorage } from "./board-preferences.js";
import { ProjectBoard } from "./ProjectBoard.js";
import { PrototypeDataPill } from "./PrototypeDataPill.js";

interface FixtureEntry { key: string; client: FixtureProjectBoardClient; empty: boolean }

// Sample data survives switching between Overview and Board until reload; a few projects at most.
const MAX_CACHED_FIXTURES = 8;
let fixtureCache: FixtureEntry[] = [];

function cachedFixture(key: string | undefined): FixtureEntry {
  const found = key ? fixtureCache.find((entry) => entry.key === key) : undefined;
  if (found) return found;
  return storeFixture({ key: key ?? "", client: createFixtureProjectBoardClient(), empty: false });
}

function storeFixture(entry: FixtureEntry): FixtureEntry {
  if (!entry.key) return entry;
  fixtureCache = [...fixtureCache.filter((candidate) => candidate.key !== entry.key), entry].slice(-MAX_CACHED_FIXTURES);
  return entry;
}

/**
 * The board on in-memory sample data, for UI review before the gateway routes
 * exist. `cacheKey` keeps one project's sample data across remounts; the pill
 * offers the demo toggles.
 */
export function FixtureProjectBoard({ cacheKey, preferencesKey, storage, active }: {
  cacheKey?: string; preferencesKey?: string; storage?: PreferenceStorage; active?: boolean;
}) {
  const [fixture, setFixture] = useState(() => ({ ...cachedFixture(cacheKey), generation: 0 }));
  const [simulateFailure, setSimulateFailure] = useState(() => fixture.client.simulatingFailure);
  const replace = (empty: boolean) => {
    const client = createFixtureProjectBoardClient({ empty });
    client.setSimulateFailure(simulateFailure);
    const entry = storeFixture({ key: cacheKey ?? "", client, empty });
    setFixture((current) => ({ ...entry, generation: current.generation + 1 }));
  };
  return <ProjectBoard key={fixture.generation} client={fixture.client} preferencesKey={preferencesKey} storage={storage} active={active}
    // Prototype stand-in for a Linear import: it loads the sample tasks.
    onImportLinear={() => replace(false)}
    accessory={<PrototypeDataPill simulateFailure={simulateFailure} empty={fixture.empty}
      onSimulateFailureChange={(on) => { setSimulateFailure(on); fixture.client.setSimulateFailure(on); }}
      onEmptyChange={replace} onReset={() => replace(false)} />} />;
}
