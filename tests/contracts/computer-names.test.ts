// Hamed decision 16:2x (2026-12-10): a new computer is named after its device when that name means something; a
// generic name (ubuntu-4gb, localhost, raw hostnames) or a duplicate gets a friendly name from the owner's theme,
// the same on every reload. Rename and add offer suggestion chips: a Places row and a theme row, skipping taken names.
import { describe, expect, it } from "vitest";
import {
  COMPUTER_NAME_THEMES, COMPUTER_PLACE_SUGGESTIONS, computerDisplayName, resolveComputerDisplayNames, computerNameSuggestions, defaultComputerName, isMeaningfulDeviceName,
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

// t22n review of 81d600e804: defaults resolve across all of an owner's computers, so a computer joining must not rename
// the others' defaults, except where it wants the very name one of them shows.
describe("resolveComputerDisplayNames", () => {
  const generic = ["localhost", "ubuntu-4gb", "Ubuntu-noble-latest-amd64-base.zst", "raspberrypi", "DESKTOP-7QK2H9F", "10.0.0.4"];
  const meaningful = ["kiki", "Fern", "studio-mac", "hamed-mbp", "Willow"];
  const seeded = (seed: number) => () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 2 ** 32; };
  const computer = (rand: () => number, i: number) => ({
    id: `${["computer", "node", "ssh"][Math.floor(rand() * 3)]}:${Math.floor(rand() * 1e9).toString(36)}-${i}`,
    deviceName: rand() < 0.7 ? generic[Math.floor(rand() * generic.length)]! : meaningful[Math.floor(rand() * meaningful.length)]!,
    machineId: Math.floor(rand() * 1e12).toString(16),
    name: rand() < 0.15 ? `Owned ${i}` : null,
  });

  it("gives owner names, then meaningful device names, then theme words, all distinct", () => {
    const names = resolveComputerDisplayNames([
      { id: "ssh:b", deviceName: "kiki", machineId: "m2", name: null },
      { id: "ssh:a", deviceName: "kiki", machineId: "m1", name: null },
      { id: "node:x", deviceName: "localhost", machineId: "m3", name: "Build box" },
    ], "plants");
    expect(names.get("ssh:a")).toBe("kiki");
    expect(names.get("node:x")).toBe("Build box");
    expect(COMPUTER_NAME_THEMES.plants.words).toContain(names.get("ssh:b"));
  });

  it("lets a device someone named keep a theme word over a generic computer that sorts first", () => {
    const generics = Array.from({ length: 400 }, (_, i) => ({ id: `computer:${i}`, deviceName: "localhost", machineId: `m${i}`, name: null }));
    const wantsFern = generics.find((c) => defaultComputerName({ ...c, theme: "plants", taken: [] }) === "Fern")!;
    const names = resolveComputerDisplayNames([wantsFern, { id: "ssh:zz", deviceName: "Fern", machineId: "mz", name: null }], "plants");
    expect(names.get("ssh:zz")).toBe("Fern");
    expect(names.get(wantsFern.id)).not.toBe("Fern");
  });

  it("does not rename existing computers when one joins, unless it wants a name one of them shows", () => {
    const rand = seeded(42);
    let checked = 0;
    for (let round = 0; round < 60; round++) {
      const existing = Array.from({ length: 2 + Math.floor(rand() * 10) }, (_, i) => computer(rand, i));
      const before = resolveComputerDisplayNames(existing, "plants");
      const shown = new Set([...before.values()].map((name) => name.toLowerCase()));
      const joining = computer(rand, 99);
      const wanted = resolveComputerDisplayNames([joining], "plants").get(joining.id)!;
      if (shown.has(wanted.toLowerCase())) continue;
      checked++;
      const after = resolveComputerDisplayNames([...existing, joining], "plants");
      for (const c of existing) expect(after.get(c.id)).toBe(before.get(c.id));
      expect(new Set(after.values()).size).toBe(after.size);
    }
    expect(checked).toBeGreaterThan(30);
  });
});
