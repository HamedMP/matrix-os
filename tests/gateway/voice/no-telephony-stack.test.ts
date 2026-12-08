import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const GATEWAY_SRC = join(process.cwd(), "packages/gateway/src");

async function sourceFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await sourceFiles(path));
    else if (entry.name.endsWith(".ts")) out.push(path);
  }
  return out;
}

// Spec 2791 C5: the unmounted Twilio telephony and TTS stack is gone; live voice
// runs through voice/live and transcription through speech/.
describe("gateway voice import graph", () => {
  it("has no module importing the removed telephony, TTS or tunnel code", async () => {
    const offenders: string[] = [];
    for (const file of await sourceFiles(GATEWAY_SRC)) {
      const text = await readFile(file, "utf8");
      if (/from\s+["'][^"']*voice\/(tts|providers|tunnel|audio|call-manager|call-store|response-generator|webhook|usage|voice-ws|routes|index)(\.js)?["']/.test(text)
        || /from\s+["'][^"']*\/voice\.js["']/.test(text)
        || /from\s+["'][^"']*voice\/stt\//.test(text)) offenders.push(relative(GATEWAY_SRC, file));
    }
    expect(offenders).toEqual([]);
  });

  it("keeps the speech-to-text provider contract under speech/", async () => {
    const contract = await import("../../../packages/gateway/src/speech/stt-provider.js");
    expect(contract).toBeDefined();
  });
});
