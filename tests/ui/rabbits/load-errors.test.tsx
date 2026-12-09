// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActivityTab } from "../../../packages/ui/src/rabbits/ActivityTab.js";
import { SkillBars } from "../../../packages/ui/src/rabbits/SkillBars.js";
import { TemplateGallery } from "../../../packages/ui/src/rabbits/templates/TemplateGallery.js";
import { DailyRoutine } from "../../../packages/ui/src/rabbits/routine/DailyRoutine.js";
import { RelationshipsGraph } from "../../../packages/ui/src/rabbits/relationships/RelationshipsGraph.js";
import { WarrenView } from "../../../packages/ui/src/rabbits/warren/WarrenView.js";
import { RabbitsClientError, type RabbitsClient } from "../../../packages/ui/src/rabbits/rabbits-client.js";

// Copy pass (quality bar §10): every load error offers its fix. Each view fails once, offers "Try again",
// and the retry reads again and shows the content. Fault caught: a dead-end "couldn't load" line.

afterEach(() => { cleanup(); });
const at = new Date().toISOString();

/** Rejects the first call, then answers. */
function flaky<T>(value: T) {
  let calls = 0;
  return vi.fn(async () => {
    calls += 1;
    if (calls === 1) throw new RabbitsClientError("unavailable");
    return value;
  });
}

const warren = { warrenId: "wrn_loaderror00000001", name: "Release crew", revision: 1, rabbitIds: [], people: 0, members: [], cards: [], memory: [] };

const cases: Array<[string, (client: RabbitsClient) => React.ReactElement, Partial<Record<string, unknown>>, string | RegExp]> = [
  ["Activity", (client) => <ActivityTab client={client} rabbitId="bot_0123456789abcdef" />,
    { activity: flaky({ runs: [], nextCursor: null }) }, "No runs yet."],
  ["Skills", (client) => <SkillBars client={client} rabbitId="bot_0123456789abcdef" />,
    { skills: flaky([]) }, "Level 1 · No measured results yet"],
  ["Templates", (client) => <TemplateGallery client={client} onPick={() => undefined} onScratch={() => undefined} onClose={() => undefined} />,
    { templates: flaky([]) }, /All/],
  ["Daily routine", (client) => <DailyRoutine client={client} rabbits={[]} onBack={() => undefined} timeZone="UTC" />,
    { routineDay: flaky({ blocks: [], frequent: [] }) }, /routine/i],
  ["Relationships", (client) => <RelationshipsGraph client={client} rabbits={[]} onBack={() => undefined} />,
    { relationships: { list: flaky([]) } }, /Relationships/],
  ["Warren", (client) => <WarrenView client={client} warrenId={warren.warrenId} rabbits={[]} onBack={() => undefined} />,
    { warrens: { get: flaky(warren) } }, "Release crew"],
];

describe("load errors offer Try again (copy pass)", () => {
  it.each(cases)("%s", async (_name, view, methods, loaded) => {
    const client = methods as unknown as RabbitsClient;
    render(view(client));
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByRole("alert").textContent).toMatch(/couldn't load/);
    fireEvent.click(retry);
    expect(await screen.findAllByText(loaded)).not.toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    void at;
  });
});
