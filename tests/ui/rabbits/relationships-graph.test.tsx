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
  it("creates a hand-off by dragging one rabbit onto another", async () => {
    const add = vi.fn(async () => undefined);
    const client = { relationships: { list: vi.fn(async () => []), add } } as unknown as RabbitsClient;
    render(<RelationshipsGraph client={client} rabbits={[pixel, scout]} onBack={() => undefined} />);

    const graph = screen.getByRole("img", { name: /Relationships graph/ });
    const source = graph.querySelector(`[data-node="rabbit:${pixel.rabbitId}"]`)!;
    const target = graph.querySelector(`[data-node="rabbit:${scout.rabbitId}"]`)!;
    const dataTransfer = { effectAllowed: "none", dropEffect: "none", setData: vi.fn() };

    fireEvent.drop(target, { dataTransfer });
    fireEvent.dragStart(source, { dataTransfer });
    expect(fireEvent.dragOver(source, { dataTransfer })).toBe(true);
    expect(fireEvent.dragOver(target, { dataTransfer })).toBe(false);
    expect(add).not.toHaveBeenCalled();
    await act(async () => { fireEvent.drop(target, { dataTransfer }); });

    expect(add).toHaveBeenCalledExactlyOnceWith({ fromRabbitId: pixel.rabbitId, toRabbitId: scout.rabbitId, kind: "hands_off_to" });
  });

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
    const add = vi.fn(async () => undefined);
    const client = { relationships: { remove: vi.fn(), add, list: vi.fn(async () => [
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
    const unlinked = screen.getByText("Unlinked rabbits").closest("details")!;
    unlinked.open = true;
    const source = unlinked.querySelector(`[data-node="rabbit:${quill.rabbitId}"]`)!;
    const target = graph.querySelector(`[data-node="rabbit:${pixel.rabbitId}"]`)!;
    expect(source.getAttribute("draggable")).toBe("true");
    const dataTransfer = { effectAllowed: "none", dropEffect: "none", setData: vi.fn() };
    fireEvent.dragStart(source, { dataTransfer });
    await act(async () => { fireEvent.drop(target, { dataTransfer }); });
    expect(add).toHaveBeenCalledExactlyOnceWith({ fromRabbitId: quill.rabbitId, toRabbitId: pixel.rabbitId, kind: "hands_off_to" });
  });

  it("keeps every edge label clear of every node with four linked rabbits and a person (visual-qa R.8 P1)", async () => {
    const quill = rabbit("bot_cccccccccccccccc", "Quill");
    const medic = rabbit("bot_dddddddddddddddd", "Medic");
    const edge = (n: number, from: object, to: object, kind: string) => ({ relationshipId: `rel_000000000000000${n}`, from, to, kind, createdAt: at });
    const r = (target: { rabbitId: string }) => ({ kind: "rabbit", ref: target.rabbitId });
    const client = { relationships: { remove: vi.fn(), add: vi.fn(), list: vi.fn(async () => [
      edge(1, r(pixel), r(scout), "works_with"), edge(2, r(scout), r(quill), "hands_off_to"),
      edge(3, r(quill), r(medic), "reviews"), edge(4, r(medic), { kind: "person", ref: "Hamed" }, "reports_to"),
      edge(5, r(pixel), { kind: "person", ref: "Hamed" }, "reports_to"), edge(6, r(scout), { kind: "person", ref: "Yuhan" }, "reviews"),
    ]) } } as unknown as RabbitsClient;
    render(<RelationshipsGraph client={client} rabbits={[pixel, scout, quill, medic]} onBack={() => undefined} />);
    await screen.findByText(/Pixel works with Scout/);
    const graph = screen.getByRole("img", { name: /Relationships graph/ });
    const point = (element: Element) => ({ x: parseFloat((element as HTMLElement).style.left), y: parseFloat((element as HTMLElement).style.top) });
    const nodes = [...graph.querySelectorAll(".matrix-rabbit-graph-node")].map(point);
    const labels = [...graph.querySelectorAll(".matrix-rabbit-graph-edge-label")].map(point);
    expect(labels).toHaveLength(6);
    // A node draws a 40 px avatar plus a name and caption up to ~100 px wide below it.
    for (const label of labels) for (const node of nodes) {
      const clear = Math.abs(label.x - node.x) > 90 || label.y < node.y - 30 || label.y > node.y + 60;
      expect(clear, `label at ${label.x},${label.y} overlaps node at ${node.x},${node.y}`).toBe(true);
    }
    // Two crossing lines (rabbit → person on each side) share a midpoint; their labels must not stack.
    for (const [index, label] of labels.entries()) for (const other of labels.slice(index + 1)) {
      expect(Math.abs(label.x - other.x) > 70 || Math.abs(label.y - other.y) > 18, `labels stack at ${label.x},${label.y}`).toBe(true);
    }
    // Labels paint above nodes, so a crossing line never hides one.
    const children = [...graph.children];
    expect(children.indexOf(graph.querySelector(".matrix-rabbit-graph-edge-label")!)).toBeGreaterThan(children.indexOf(graph.querySelector(".matrix-rabbit-graph-node")!));
  });
});
