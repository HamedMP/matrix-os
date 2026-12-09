// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RabbitSummarySchema } from "../../../packages/contracts/src/rabbits/index.js";
import { RelationshipsGraph } from "../../../packages/ui/src/rabbits/relationships/RelationshipsGraph.js";
import { RabbitsClientError, type RabbitsClient } from "../../../packages/ui/src/rabbits/rabbits-client.js";
import { chooseOption } from "./select-support.js";

afterEach(cleanup);
const at = new Date().toISOString();
const rabbit = (id: string, name: string) => RabbitSummarySchema.parse({ rabbitId: id, handle: name.toLowerCase(), name, career: "Engineer", isMatrixRabbit: false,
  scope: "personal", look: { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" }, status: { state: "idle", asOf: at },
  home: { computerId: null, label: "Main", kind: "matrix" }, today: { kind: "unknown" }, revision: 1, createdAt: at, updatedAt: at });
const pixel = rabbit("bot_aaaaaaaaaaaaaaaa", "Pixel");
const scout = rabbit("bot_bbbbbbbbbbbbbbbb", "Scout");

describe("RelationshipsGraph (R.8)", () => {
  it("lists links in words and explains a refused cycle", async () => {
    const add = vi.fn(async () => { throw new RabbitsClientError("conflict"); });
    const client = { relationships: { list: vi.fn(async () => [{ relationshipId: "rel_0123456789abcdef", from: { kind: "rabbit", ref: pixel.rabbitId },
      to: { kind: "rabbit", ref: scout.rabbitId }, kind: "hands_off_to", createdAt: at }]), add, remove: vi.fn() } } as unknown as RabbitsClient;
    render(<RelationshipsGraph client={client} rabbits={[pixel, scout]} onBack={() => undefined} />);
    expect(await screen.findByText(/Pixel hands off to Scout/)).toBeTruthy();
    await chooseOption("From", scout.name);
    await chooseOption("To", pixel.name);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add link" })); });
    expect(add).toHaveBeenCalledWith({ fromRabbitId: scout.rabbitId, toRabbitId: pixel.rabbitId, kind: "hands_off_to" });
    expect(screen.getByRole("alert").textContent).toContain("That would make a loop");
  });

  it("draws people and their links too, labels each edge, and leaves unlinked rabbits off the graph (live Figma R.8)", async () => {
    const quill = rabbit("bot_cccccccccccccccc", "Quill");
    const edge = (n: number, from: object, to: object, kind: string) => ({ relationshipId: `rel_000000000000000${n}`, from, to, kind, createdAt: at });
    const client = { relationships: { remove: vi.fn(), add: vi.fn(), list: vi.fn(async () => [
      edge(1, { kind: "rabbit", ref: pixel.rabbitId }, { kind: "person", ref: "Hamed" }, "reports_to"),
      edge(2, { kind: "rabbit", ref: pixel.rabbitId }, { kind: "rabbit", ref: scout.rabbitId }, "works_with"),
      edge(3, { kind: "rabbit", ref: pixel.rabbitId }, { kind: "person", ref: "Yuhan" }, "reviews"),
    ]) } } as unknown as RabbitsClient;
    render(<RelationshipsGraph client={client} rabbits={[pixel, scout, quill]} onBack={() => undefined} />);
    expect(await screen.findByText(/Pixel reports to Hamed/)).toBeTruthy();
    expect(screen.getByText(/Pixel reviews Yuhan/)).toBeTruthy();
    const graph = screen.getByRole("img", { name: /Relationships graph/ });
    const nodes = [...graph.querySelectorAll(".matrix-rabbit-graph-node")].map((node) => node.getAttribute("data-node"));
    expect(nodes.sort()).toEqual(["person:Hamed", "person:Yuhan", `rabbit:${pixel.rabbitId}`, `rabbit:${scout.rabbitId}`].sort());
    expect([...graph.querySelectorAll(".matrix-rabbit-graph-edge-label")].map((label) => label.textContent).sort()).toEqual(["reports to", "reviews", "works with"]);
    // R.8 side legend explains each kind in words.
    expect(screen.getByText("Who it answers to")).toBeTruthy();
  });
});
