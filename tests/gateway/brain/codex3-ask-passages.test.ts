import { expect, it, vi } from "vitest";
import { createBrainHarness } from "./brain-test-support.js";

it("ranks the matching passage ahead of loose word matches and sends that passage to Ask", async () => {
  const complete = vi.fn(async () => "It happened by the bay [1].");
  const h = await createBrainHarness({ watchVault: false, answer: {
    describe: async () => ({ available: true, label: "Test", allowsGoogleData: false }),
    complete,
  } });
  try {
    const put = async (path: string, content: string) => {
      expect((await h.request("/notes", { method: "PUT", body: JSON.stringify({ path, content, baseEtag: null }) })).status).toBe(200);
    };
    await put("Inbox/Distractor.md", "signal warning flare warning\n".repeat(900));
    await put("Inbox/Report.md", `signal on duty. Separate flare cleaned.\n${"plain filler words ".repeat(6000)}\nThen came a signal flare over the bay.`);
    const question = '"signal flare"';
    const result = await (await h.request(`/search?q=${encodeURIComponent(question)}`)).json();
    expect(result.groups[0].results[0].snippet.text).toContain("signal flare");

    const ask = await h.request("/ask", { method: "POST", body: JSON.stringify({ question }) });
    const answer = await ask.json();
    expect(answer.status).toBe("answered");
    expect(answer.sources[0]).toMatchObject({ path: "Inbox/Report.md", excerpt: expect.stringContaining("signal flare over the bay") });
    expect(complete).toHaveBeenCalledWith(expect.stringContaining("signal flare over the bay"), expect.any(AbortSignal), expect.any(Object), expect.any(Function));
  } finally {
    await h.close();
  }
});
