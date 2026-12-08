// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TERMINAL_APPEARANCE } from "@matrix-os/contracts/terminal-appearance";
import { BUILTIN_TERMINAL_THEMES } from "@matrix-os/terminal-themes";
import { TerminalLooksPanel, useTerminalLooks, type AppearanceRequest } from "../../packages/ui/src/terminal-appearance";

afterEach(cleanup);

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const doc = (appearance = DEFAULT_TERMINAL_APPEARANCE) => ({ revision: 1, appearance, updatedAt: "2026-12-08T07:00:00.000Z" });

function Harness({ request }: { request: AppearanceRequest }) {
  const looks = useTerminalLooks(request, "dark");
  return <><span data-testid="look">{looks.look?.id ?? ""}</span><TerminalLooksPanel looks={looks} /></>;
}

describe("Terminal looks panel", () => {
  it("keeps failed files available after rate limits and resumes only the unfinished import", async () => {
    const accepted = { ...BUILTIN_TERMINAL_THEMES[0], id: "sample-light", name: "Sample Light", source: "imported" };
    const submissions: string[][] = [];
    const request = vi.fn<AppearanceRequest>(async (path, init) => {
      if (path !== "/api/terminal/themes") return json(doc());
      if (init?.method !== "POST") return json({ themes: [] });
      const { themes } = JSON.parse(init.body!) as { themes: Array<{ name: string }> };
      submissions.push(themes.map((theme) => theme.name));
      if (submissions.length === 1) return json({ error: "rate_limited" }, 429);
      if (submissions.length === 2) return json({
        imported: [accepted], skipped: [{ index: 1, name: "Retry", reason: "theme_limit_reached" }],
      }, 201);
      return json({ imported: [{ ...accepted, id: "retry", name: "Retry" }], skipped: [] }, 201);
    });
    render(<Harness request={request} />);
    fireEvent.click(await screen.findByRole("button", { name: "Import…" }));
    const preset = readFileSync(join(__dirname, "../terminal-themes/fixtures/sample-light.itermcolors"), "utf8");
    fireEvent.change(screen.getByLabelText("Choose theme files"), {
      target: { files: [new File([preset], "Sample Light.itermcolors"), new File([preset], "Retry.itermcolors")] },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Import 2 themes" }));
    await screen.findByText(/Imported 0 themes/);
    fireEvent.click(screen.getByRole("button", { name: "Import 2 themes" }));
    await screen.findByText(/Imported 1 theme/);
    expect(screen.queryByText(/Sample Light\.itermcolors ·/)).toBeNull();
    expect(screen.getByText(/Retry\.itermcolors ·/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Import 1 theme" }));
    await screen.findByRole("button", { name: "Import 0 themes" });
    expect(submissions).toEqual([["Sample Light", "Retry"], ["Sample Light", "Retry"], ["Retry"]]);
  });

  // Fault detected (review of #4092): a rejected save left Save disabled for good.
  it("a failed theme save shows an error and Save can be used again", async () => {
    const request = vi.fn<AppearanceRequest>(async (path, init) => {
      if (path === "/api/terminal/themes" && init?.method === "POST") throw new TypeError("network down");
      return json(path === "/api/terminal/themes" ? { themes: [] } : doc());
    });
    render(<Harness request={request} />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit colors" }));
    const save = await screen.findByRole("button", { name: /save/i });
    fireEvent.click(save);
    expect(await screen.findByText("Couldn't save this theme. Try again.")).toBeTruthy();
    await waitFor(() => expect((screen.getByRole("button", { name: /save/i }) as HTMLButtonElement).disabled).toBe(false));
  });

  // Fault detected (review of #4092): a theme another window imported and selected never loaded here.
  it("a selected theme this window does not know is fetched again", async () => {
    const night = BUILTIN_TERMINAL_THEMES.find((theme) => theme.id === "matrix-night")!;
    const imported = { ...night, id: "ocean", name: "Ocean", source: "imported" as const };
    let listCalls = 0;
    const request = vi.fn<AppearanceRequest>(async (path) => {
      if (path === "/api/terminal/themes") { listCalls += 1; return json({ themes: listCalls === 1 ? [] : [imported] }); }
      return json(doc({ ...DEFAULT_TERMINAL_APPEARANCE, darkThemeId: "ocean", pinnedThemeId: "ocean" }));
    });
    render(<Harness request={request} />);
    await waitFor(() => expect(screen.getByTestId("look").textContent).toBe("ocean"));
    expect(listCalls).toBe(2);
  });
});
