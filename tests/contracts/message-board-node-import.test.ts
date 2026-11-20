import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

// Fault detected: the packaged MCP CLI runs contracts as stripped TypeScript in plain Node,
// where a relative `./x.js` import of a `.ts` file does not resolve and the CLI fails to start.
it("loads the message board contracts in plain Node, as the packaged MCP CLI does", () => {
  const output = execFileSync(process.execPath, ["--input-type=module", "-e",
    'const m = await import("@matrix-os/contracts/message-board"); console.log(typeof m.LabelsSchema, typeof m.EventsQuerySchema, typeof m.BoardDurationSchema);'],
  { cwd: "packages/integrations-mcp", encoding: "utf8", timeout: 20_000 });
  expect(output.trim()).toBe("object object object");
});

// Fault detected (review): board clients read whole replies before checking their size.
it("stops reading a response once it passes the byte limit", async () => {
  const { BoardResponseTooLargeError, readBoundedText } = await import("../../packages/contracts/src/message-board/bounded-response.js");
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(1024).fill(120));
      if (pulled > 1_000) controller.close();
    },
  });
  await expect(readBoundedText(new Response(body), 4 * 1024)).rejects.toBeInstanceOf(BoardResponseTooLargeError);
  expect(pulled).toBeLessThan(10);
  expect(await readBoundedText(new Response("{\"ok\":true}"), 1024)).toBe("{\"ok\":true}");
});
