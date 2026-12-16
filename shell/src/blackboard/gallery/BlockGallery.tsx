"use client";

/**
 * Every built-in blackboard block in every theme and state, for design review
 * and PR screenshots (spec 2797 plan → A4). Fixture data only. Behind the
 * `blackboard-shell` PostHog flag.
 */
import { useState } from "react";
import { BLACKBOARD_PRESETS, type BlackboardPreset } from "@matrix-os/brand/themes/blackboard/index";
import { useFeatureFlag, type FeatureFlagSource } from "@matrix-os/ui/feature-flags";
import { BLOCK_SAMPLES, BlockThemeProvider, BlockView, BUILT_IN_BLOCKS, type BlockStatus } from "@matrix-os/blocks";
import { BLACKBOARD_FLAG } from "../flag";

const CARD_WIDTH = 360;
const STATES: BlockStatus[] = ["loading", "empty", "error"];
const PRESET_NAMES: Record<BlackboardPreset, string> = {
  night: "Night",
  studio: "Studio",
  paper: "Paper",
  ember: "Ember",
  grove: "Grove",
  contrast: "Contrast",
};

function placeholderChildren(type: string) {
  if (!type.startsWith("layout.")) return undefined;
  const count = type === "layout.split" || type === "layout.tabs" ? 2 : 3;
  return Array.from({ length: count }, (_, index) => (
    <div key={`pane-${index + 1}`} style={{ minHeight: 48, borderRadius: "var(--r2)", border: "1px dashed var(--ln2)" }} />
  ));
}

export function BlockGallery({ featureFlags }: { featureFlags?: FeatureFlagSource }) {
  const enabled = useFeatureFlag(featureFlags, BLACKBOARD_FLAG);
  const [preset, setPreset] = useState<BlackboardPreset>("night");
  if (enabled === null) return null;
  if (!enabled) return <p style={{ padding: 32 }}>The block gallery is not available.</p>;

  return (
    <BlockThemeProvider theme={{ preset }}>
      <main style={{ minHeight: "100vh", padding: "32px 24px", display: "grid", gap: 32, alignContent: "start" }}>
        <header style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 400 }}>Blocks</h1>
          <div role="radiogroup" aria-label="Theme" style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {BLACKBOARD_PRESETS.map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={option === preset}
                onClick={() => setPreset(option)}
                style={{ minHeight: 44, padding: "0 16px", borderRadius: 22, border: "1px solid var(--ln2)", background: option === preset ? "var(--tx)" : "transparent", color: option === preset ? "var(--bg)" : "var(--tx)", font: "inherit", cursor: "pointer" }}
              >
                {PRESET_NAMES[option]}
              </button>
            ))}
          </div>
        </header>
        <section aria-label="Blocks" style={{ display: "grid", gridTemplateColumns: `repeat(auto-fill, minmax(min(${CARD_WIDTH}px, 100%), 1fr))`, gap: 24 }}>
          {BUILT_IN_BLOCKS.map(({ manifest }, index) => {
            const sample = BLOCK_SAMPLES[manifest.type];
            return (
              <article key={manifest.type} data-gallery-block={manifest.type} style={{ display: "grid", gap: 8, alignContent: "start" }}>
                <h2 style={{ margin: 0, fontSize: 12, fontFamily: "var(--font)", color: "var(--mu)", fontWeight: 400 }}>{manifest.type}</h2>
                <BlockView
                  definition={BUILT_IN_BLOCKS[index]!}
                  node={{ id: "n_sample", type: manifest.type, props: sample?.props }}
                  data={sample?.data ?? {}}
                  status="ready"
                  width={CARD_WIDTH}
                  onEvent={() => undefined}
                >
                  {placeholderChildren(manifest.type)}
                </BlockView>
              </article>
            );
          })}
        </section>
        <section aria-label="States" style={{ display: "grid", gridTemplateColumns: `repeat(auto-fill, minmax(min(${CARD_WIDTH}px, 100%), 1fr))`, gap: 24 }}>
          {STATES.map((status) => (
            <article key={status} style={{ display: "grid", gap: 8 }}>
              <h2 style={{ margin: 0, fontSize: 12, color: "var(--mu)", fontWeight: 400 }}>{`table · ${status}`}</h2>
              <BlockView
                definition={BUILT_IN_BLOCKS.find((block) => block.manifest.type === "table")!}
                node={{ id: "n_state", type: "table" }}
                data={{}}
                status={status}
                width={CARD_WIDTH}
                onEvent={() => undefined}
              />
            </article>
          ))}
        </section>
      </main>
    </BlockThemeProvider>
  );
}
