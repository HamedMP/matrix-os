// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FirstRabbitStep, type FirstRabbitChoices } from "../../../packages/ui/src/brain-onboarding/FirstRabbitStep";

afterEach(cleanup);

it("keeps the selected routine after a failed Hatch and never hatches again after success", async () => {
  const initial: FirstRabbitChoices = { time: "07:30", destinations: ["desktop", "whatsapp"], boldness: 26, initiative: 21 };
  const onHatch = vi.fn().mockRejectedValueOnce(new Error("Offline fixture")).mockResolvedValueOnce(undefined);
  const onDone = vi.fn();
  render(<FirstRabbitStep rabbit={{ name: "Pip", role: "Home & errands", computer: "Main computer", speakingStyle: "Concise" }}
    routineTitle="Morning brief" initial={initial} available={["desktop", "telegram"]}
    renderPreview={choices => <p>Routine preview at {choices.time}</p>} onHatch={onHatch} onDone={onDone} />);

  expect(screen.getByRole("button", { name: "WhatsApp" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "WhatsApp" })).toHaveAttribute("aria-pressed", "false");
  const time = screen.getByLabelText("Every day at");
  fireEvent.click(screen.getByRole("button", { name: "Change" }));
  expect(time).toHaveFocus();
  fireEvent.change(time, { target: { value: "08:10" } });
  fireEvent.change(screen.getByRole("slider", { name: "Careful to bold" }), { target: { value: "60" } });
  fireEvent.click(screen.getByRole("button", { name: "Telegram" }));
  expect(screen.getByText("Routine preview at 08:10")).toBeVisible();
  const hatch = screen.getByRole("button", { name: "Hatch Pip and start" });
  await act(async () => { fireEvent.click(hatch); });

  const choice = { time: "08:10", destinations: ["desktop", "telegram"], boldness: 60, initiative: 21 };
  expect(onHatch).toHaveBeenCalledExactlyOnceWith(choice);
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't finish setting up Pip. Try again.");
  expect(time).toHaveValue("08:10");
  expect(onDone).not.toHaveBeenCalled();

  await act(async () => { fireEvent.click(hatch); });
  expect(onHatch).toHaveBeenLastCalledWith(choice);
  expect(onDone).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(onDone).toHaveBeenCalledTimes(2);
  expect(onHatch).toHaveBeenCalledTimes(2);
});

it("keeps a late Hatch receipt from advancing onboarding after the owner has closed the step", async () => {
  let release!: () => void;
  const onHatch = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
  const onDone = vi.fn();
  const { unmount } = render(<FirstRabbitStep rabbit={{ name: "Pip", role: "Home & errands", computer: "Main computer" }}
    routineTitle="Morning brief" initial={{ time: "07:30", destinations: ["desktop"], boldness: 26, initiative: 21 }} available={["desktop"]}
    renderPreview={() => <p>Routine preview</p>} onHatch={onHatch} onDone={onDone} />);

  fireEvent.click(screen.getByRole("button", { name: "Hatch Pip and start" }));
  expect(onHatch).toHaveBeenCalledOnce();
  unmount();
  await act(async () => { release(); });
  expect(onDone).not.toHaveBeenCalled();
});
