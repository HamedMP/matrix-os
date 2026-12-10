// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { BrainOnboardingState } from "@matrix-os/contracts/brain";
import { afterEach, expect, it, vi } from "vitest";
import { LifeInterview } from "../../../packages/ui/src/brain-onboarding/LifeInterview.js";

const session: BrainOnboardingState = {
  id: "11111111-1111-4111-8111-111111111111", stage: "life", revision: 1,
  noted: [{ id: "person-sam", kind: "person", label: "Sam", detail: "housemate" }],
  transcript: [], notedBy: { kind: "local_rules", label: "On your computer" },
  startedAt: "2026-12-11T00:00:00Z", expiresAt: "2026-12-12T00:00:00Z",
};

afterEach(cleanup);

it("shows the connection phase before it presents any live transcript", () => {
  const props = { session, busy: false, onAnswer: vi.fn(), onNoted: vi.fn(), onDone: vi.fn() };
  const voice = { talking: true, phase: "connecting" as const, label: "Connecting…", caption: null, error: null, onStart: vi.fn(), onStop: vi.fn() };
  const { rerender } = render(<LifeInterview {...props} voice={voice} />);
  expect(screen.getByRole("status")).toHaveTextContent("Connecting…");
  expect(screen.queryByText("You · live")).not.toBeInTheDocument();
  expect(screen.queryByText(/Listening/)).not.toBeInTheDocument();

  rerender(<LifeInterview {...props} voice={{ ...voice, phase: "listening", label: "Listening", caption: { text: "I live with Sam.", provisional: true } }} />);
  expect(screen.getByRole("status")).toHaveTextContent("Listening");
  expect(screen.getByText("I live with Sam.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Remove Sam" })).toBeVisible();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});

it("keeps the typed draft through listening and stops voice when switching back to typing", () => {
  const props = { session, busy: false, onAnswer: vi.fn(), onNoted: vi.fn(), onDone: vi.fn() };
  const onStop = vi.fn();
  const voice = { talking: false, phase: "idle" as const, label: "", caption: null, error: null, onStart: vi.fn(), onStop };
  const { rerender } = render(<LifeInterview {...props} voice={voice} />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "I work at a studio." } });
  rerender(<LifeInterview {...props} voice={{ ...voice, talking: true, phase: "listening", label: "Listening" }} />);
  fireEvent.click(screen.getByRole("button", { name: "Type instead" }));
  expect(onStop).toHaveBeenCalledOnce();
  rerender(<LifeInterview {...props} voice={voice} />);
  expect(screen.getByRole("textbox")).toHaveValue("I work at a studio.");
  expect(screen.getByRole("textbox")).toHaveFocus();
});
