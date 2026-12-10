// Hamed decision 16:2x (2026-12-10): a new computer is named after its device when that name means something; a
// generic name (ubuntu-4gb, localhost, raw hostnames) or a duplicate gets a friendly name from the owner's theme,
// the same on every reload. Rename and add offer suggestion chips: a Places row and a theme row, skipping taken names.
import { describe, expect, it } from "vitest";
import {
  COMPUTER_NAME_THEMES, COMPUTER_PLACE_SUGGESTIONS, computerDisplayName, computerNameSuggestions, defaultComputerName, isMeaningfulDeviceName,
} from "../../packages/contracts/src/studio/index.js";

describe("computer name themes", () => {
  it("offers three curated themes of about forty distinct, short, title-case words", () => {
    expect(Object.keys(COMPUTER_NAME_THEMES)).toEqual(["plants", "places", "sky"]);
    expect(Object.values(COMPUTER_NAME_THEMES).map((theme) => theme.label)).toEqual(["Plants & flowers", "Places & landscapes", "Sky & space"]);
    const all: string[] = [];
    for (const theme of Object.values(COMPUTER_NAME_THEMES)) {
      expect(theme.words.length).toBeGreaterThanOrEqual(36);
      expect(theme.words.length).toBeLessThanOrEqual(44);
      for (const word of theme.words) expect(word).toMatch(/^[A-Z][a-z]+$/);
      all.push(...theme.words);
    }
    expect(new Set(all.map((word) => word.toLowerCase())).size).toBe(all.length);
    expect(COMPUTER_PLACE_SUGGESTIONS).toEqual(["Home", "Work", "Studio", "Office", "Bedroom", "Cloud"]);
  });
});

describe("meaningful device names", () => {
  it("keeps names a person gave the device and refuses generic ones", () => {
    for (const name of ["Hameds-MacBook-Pro", "kiki", "build-server", "old-thinkpad", "Living room PC"]) expect(isMeaningfulDeviceName(name)).toBe(true);
    for (const name of ["", " ", "localhost", "ubuntu", "ubuntu-4gb", "Ubuntu-noble-latest-amd64-base.zst", "debian-s-1vcpu-1gb-fra1-01",
      "ip-10-0-0-12", "10.0.0.12", "DESKTOP-7QK2H9F", "raspberrypi", "a3f9c2e1b7d4", "84a35041-c77f-4272-887c-bda44724ae09", "vps-123456", "x"]) {
      expect(isMeaningfulDeviceName(name)).toBe(false);
    }
  });
});

describe("default computer name", () => {
  const machineId = "84a35041-c77f-4272-887c-bda44724ae09";

  it("uses a meaningful device name, trimmed and without .local", () => {
    expect(defaultComputerName({ deviceName: " Hameds-MacBook-Pro.local ", machineId, theme: "plants", taken: [] })).toBe("Hameds-MacBook-Pro");
  });

  it("gives a generic device the same theme word on every call", () => {
    const first = defaultComputerName({ deviceName: "ubuntu-4gb", machineId, theme: "sky", taken: [] });
    expect(COMPUTER_NAME_THEMES.sky.words).toContain(first);
    expect(defaultComputerName({ deviceName: "ubuntu-4gb", machineId, theme: "sky", taken: [] })).toBe(first);
    expect(defaultComputerName({ deviceName: "localhost", machineId: "6f1e0c2a-0000-4000-8000-000000000002", theme: "sky", taken: [] })).not.toBe(undefined);
  });

  it("skips names already taken (case-insensitive), so a duplicate device name gets a theme word", () => {
    const word = defaultComputerName({ deviceName: "localhost", machineId, theme: "plants", taken: [] });
    const next = defaultComputerName({ deviceName: "localhost", machineId, theme: "plants", taken: [word.toUpperCase()] });
    expect(next).not.toBe(word);
    expect(COMPUTER_NAME_THEMES.plants.words).toContain(next);
    const duplicate = defaultComputerName({ deviceName: "kiki", machineId, theme: "places", taken: ["Kiki"] });
    expect(COMPUTER_NAME_THEMES.places.words).toContain(duplicate);
  });

  it("numbers a theme word only when every word is taken", () => {
    const words = COMPUTER_NAME_THEMES.places.words;
    const name = defaultComputerName({ deviceName: "localhost", machineId, theme: "places", taken: words });
    expect(name).toMatch(new RegExp(`^(${words.join("|")}) 2$`));
  });
});

describe("name suggestions", () => {
  it("offer the places row and a theme row, skipping taken names, stable per seed", () => {
    const suggestions = computerNameSuggestions({ theme: "plants", taken: ["home", "Fern"], seed: "computer:primary" });
    expect(suggestions.places).toEqual(["Work", "Studio", "Office", "Bedroom", "Cloud"]);
    expect(suggestions.theme).toHaveLength(6);
    expect(suggestions.theme).not.toContain("Fern");
    for (const word of suggestions.theme) expect(COMPUTER_NAME_THEMES.plants.words).toContain(word);
    expect(computerNameSuggestions({ theme: "plants", taken: ["home", "Fern"], seed: "computer:primary" })).toEqual(suggestions);
  });
});

// Orchestrator: the identity-store name is the one display name for every computer (Settings writes it, the CLI and
// every Studio surface read it); one helper resolves it the same way everywhere.
describe("computerDisplayName", () => {
  const machineId = "84a35041-c77f-4272-887c-bda44724ae09";
  it("is the owner's name, else the meaningful device name, else the themed default", () => {
    expect(computerDisplayName({ name: "Build box", deviceName: "kiki", machineId, theme: "plants", taken: [] })).toBe("Build box");
    expect(computerDisplayName({ name: null, deviceName: "kiki", machineId, theme: "plants", taken: [] })).toBe("kiki");
    const themed = computerDisplayName({ name: null, deviceName: "ubuntu-4gb", machineId, theme: "plants", taken: [] });
    expect(themed).toBe(defaultComputerName({ deviceName: "ubuntu-4gb", machineId, theme: "plants", taken: [] }));
    expect(COMPUTER_NAME_THEMES.plants.words).toContain(themed);
  });
});
