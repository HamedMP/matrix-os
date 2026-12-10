// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImportInsightsStep, type ImportInsightsClient, type ImportInsightsReview } from "../../../packages/ui/src/growth/ImportInsightsStep.js";

const review: ImportInsightsReview = {
  chatCount: 1240,
  facts: [
    { id: "newsletter", text: "You run a newsletter every Friday", basis: "Asked for help 31 times" },
    { id: "language", text: "You work in TypeScript", basis: "From 220 coding chats" },
  ],
  suggestions: [
    { id: "quill", title: "Quill", detail: "Drafts your Friday newsletter", artwork: "quill" },
    { id: "planner", title: "Trip planner", detail: "Build an itinerary", artwork: "planner" },
  ],
};

function client(): ImportInsightsClient {
  return { load: vi.fn(async () => review), accept: vi.fn(async () => {}) };
}

afterEach(cleanup);

describe("reviewing an imported chat history", () => {
  it("shows each fact’s evidence and submits only the choices the owner kept", async () => {
    const source = client();
    const onContinue = vi.fn();
    render(<ImportInsightsStep jobId="job-a" client={source} onContinue={onContinue} />);
    const heading = await screen.findByRole("heading", { name: /1,240 chats/ });
    expect(heading).toBeVisible();
    expect(heading.closest(".ph-no-capture")).toContainElement(screen.getByText("Asked for help 31 times"));
    const newsletter = screen.getByText("You run a newsletter every Friday").closest("li")!;
    expect(within(newsletter).getByText("Asked for help 31 times")).toBeVisible();
    fireEvent.click(within(newsletter).getByRole("button", { name: /Forget/ }));
    fireEvent.click(screen.getByRole("switch", { name: /Trip planner/ }));
    expect(source.accept).not.toHaveBeenCalled();
    expect(screen.queryByText("You run a newsletter every Friday")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add 1 and continue" })); });
    expect(source.accept).toHaveBeenCalledExactlyOnceWith("job-a", { factIds: ["language"], suggestionIds: ["quill"] });
    expect(onContinue).toHaveBeenCalledOnce();
  });

  it("leaves all imported chats and choices alone when the owner selects Not now", async () => {
    const source = client();
    const onContinue = vi.fn();
    render(<ImportInsightsStep jobId="job-a" client={source} onContinue={onContinue} />);
    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    expect(onContinue).toHaveBeenCalledOnce();
    expect(source.accept).not.toHaveBeenCalled();
  });

  it("keeps the import available after a review error and retries the same completed job", async () => {
    const source = client();
    vi.mocked(source.load).mockRejectedValueOnce(new Error("synthetic private detail"));
    render(<ImportInsightsStep jobId="job-a" client={source} onContinue={vi.fn()} />);
    const alert = await screen.findByRole("alert");
    expect(alert.closest(".ph-no-capture")).toContainElement(alert);
    expect(alert).toHaveTextContent(/chats/i);
    expect(alert).not.toHaveTextContent("synthetic private detail");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: /1,240 chats/ })).toBeVisible();
    expect(vi.mocked(source.load).mock.calls).toEqual([["job-a"], ["job-a"]]);
    expect(source.accept).not.toHaveBeenCalled();
  });

  it("keeps the selection available for retry when Add fails", async () => {
    const source = client();
    vi.mocked(source.accept).mockRejectedValueOnce(new Error("synthetic private detail"));
    const onContinue = vi.fn();
    render(<ImportInsightsStep jobId="job-a" client={source} onContinue={onContinue} />);
    fireEvent.click(await screen.findByRole("switch", { name: /Trip planner/ }));
    fireEvent.click(screen.getByRole("button", { name: "Add 1 and continue" }));
    expect(await screen.findByRole("alert")).not.toHaveTextContent("synthetic private detail");
    expect(onContinue).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add 1 and continue" })); });
    expect(vi.mocked(source.accept).mock.calls[1]).toEqual(vi.mocked(source.accept).mock.calls[0]);
    expect(onContinue).toHaveBeenCalledOnce();
  });

  it("drops the old job's draft during loading and lets an empty review continue", async () => {
    const source = client();
    const onContinue = vi.fn();
    const view = render(<ImportInsightsStep jobId="job-a" client={source} onContinue={onContinue} />);
    await screen.findByText("You work in TypeScript");
    let finish!: (value: ImportInsightsReview) => void;
    vi.mocked(source.load).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    view.rerender(<ImportInsightsStep jobId="job-b" client={source} onContinue={onContinue} />);
    expect(screen.queryByText("You work in TypeScript")).toBeNull();
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(/loading/i);
    expect(status.closest(".ph-no-capture")).toContainElement(status);
    await act(async () => finish({ chatCount: 3, facts: [], suggestions: [] }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onContinue).toHaveBeenCalledOnce();
    expect(source.accept).not.toHaveBeenCalled();
  });
});
