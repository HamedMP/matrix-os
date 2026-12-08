import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { applyVoicePreferencesPatch, DEFAULT_VOICE_PREFERENCES, readStoredVoicePreferences, VoicePreferencesPatchSchema } from "@matrix-os/contracts/voice-preferences";
import { createVoicePreferencesStore, VoicePreferencesConflictError, VOICE_PREFERENCES_FILE } from "../../../packages/gateway/src/voice/preferences-store.js";
import { createVoiceRuntime } from "../../../packages/gateway/src/voice/live/runtime.js";
import { authMiddleware } from "../../../packages/gateway/src/auth.js";
import { requireRequestPrincipal } from "../../../packages/gateway/src/request-principal.js";

let home: string;
const TOKEN = "p".repeat(48);
const savedEnv = { ...process.env };
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "voice-prefs-"));
  process.env.MATRIX_AUTH_TOKEN = TOKEN;
  process.env.MATRIX_USER_ID = "owner";
});
afterEach(async () => {
  process.env = { ...savedEnv };
  await rm(home, { recursive: true, force: true });
});

describe("voice preferences contract", () => {
  it("patches one field and rejects unknown keys and out-of-range speed", () => {
    const next = applyVoicePreferencesPatch(DEFAULT_VOICE_PREFERENCES, { voice: { persona: "ember" } });
    expect(next.voice).toEqual({ persona: "ember", speed: 1, captions: true });
    expect(VoicePreferencesPatchSchema.safeParse({ voice: { speed: 2 } }).success).toBe(false);
    expect(VoicePreferencesPatchSchema.safeParse({ voice: { volume: 1 } }).success).toBe(false);
    expect(VoicePreferencesPatchSchema.safeParse({ wakeWord: true }).success).toBe(false);
  });

  it("keeps unknown future fields aside and repairs invalid known ones", () => {
    const read = readStoredVoicePreferences({ version: 1, revision: 4, futureThing: { a: 1 }, voice: { persona: "nobody", speed: 1.2, captions: false } });
    expect(read.unknown).toEqual({ futureThing: { a: 1 } });
    expect(read.preferences.revision).toBe(4);
    expect(read.preferences.voice).toEqual({ persona: "juniper", speed: 1.2, captions: false });
  });
});

describe("voice preferences store", () => {
  it("starts from defaults, writes atomically and bumps the revision", async () => {
    const store = createVoicePreferencesStore({ homePath: home });
    expect(await store.load()).toEqual(DEFAULT_VOICE_PREFERENCES);
    const saved = await store.update({ talk: { turnMode: "push_to_talk" } }, 0);
    expect(saved).toMatchObject({ revision: 1, talk: { turnMode: "push_to_talk", interruptBySpeaking: true } });
    const onDisk = JSON.parse(await readFile(join(home, "system", VOICE_PREFERENCES_FILE), "utf8"));
    expect(onDisk.revision).toBe(1);
  });

  it("lets exactly one of two racing updates win; the other sees a conflict with the current copy", async () => {
    const store = createVoicePreferencesStore({ homePath: home });
    const results = await Promise.allSettled([
      store.update({ voice: { persona: "sage" } }, 0),
      store.update({ voice: { persona: "atlas" } }, 0),
    ]);
    const won = results.filter((result) => result.status === "fulfilled");
    const lost = results.filter((result) => result.status === "rejected");
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    const reason = (lost[0] as PromiseRejectedResult).reason;
    expect(reason).toBeInstanceOf(VoicePreferencesConflictError);
    expect((reason as VoicePreferencesConflictError).current.revision).toBe(1);
  });

  it("keeps fields a newer client wrote, top-level and inside a section", async () => {
    await mkdir(join(home, "system"), { recursive: true });
    await writeFile(join(home, "system", VOICE_PREFERENCES_FILE), JSON.stringify({ ...DEFAULT_VOICE_PREFERENCES, revision: 2, wakeWord: { phrase: "hey" }, voice: { ...DEFAULT_VOICE_PREFERENCES.voice, pitch: 1.1 } }));
    const store = createVoicePreferencesStore({ homePath: home });
    await store.update({ voice: { captions: false } }, 2);
    const onDisk = JSON.parse(await readFile(join(home, "system", VOICE_PREFERENCES_FILE), "utf8"));
    expect(onDisk.wakeWord).toEqual({ phrase: "hey" });
    expect(onDisk.voice.captions).toBe(false);
    expect(onDisk.voice.pitch).toBe(1.1);
  });

  it("loads and preserves stored fields whose names overlap Object.prototype", async () => {
    await mkdir(join(home, "system"), { recursive: true });
    const stored = JSON.parse('{"version":1,"revision":2,"__proto__":{"topLevel":true},"voice":{"constructor":"new","toString":"text","__proto__":{"inside":true}}}');
    await writeFile(join(home, "system", VOICE_PREFERENCES_FILE), JSON.stringify(stored));
    const store = createVoicePreferencesStore({ homePath: home });
    expect(await store.load()).toMatchObject({ revision: 2, voice: DEFAULT_VOICE_PREFERENCES.voice });
    await store.update({ voice: { captions: false } }, 2);
    const onDisk = JSON.parse(await readFile(join(home, "system", VOICE_PREFERENCES_FILE), "utf8"));
    expect(Object.hasOwn(onDisk, "__proto__")).toBe(true);
    expect(onDisk.__proto__).toEqual({ topLevel: true });
    expect(Object.hasOwn(onDisk.voice, "__proto__")).toBe(true);
    expect(onDisk.voice.__proto__).toEqual({ inside: true });
    expect(onDisk.voice).toMatchObject({ captions: false, constructor: "new", toString: "text" });
  });
});

describe("voice preferences routes", () => {
  function app() {
    const voice = createVoiceRuntime({
      env: { NODE_ENV: "test", MATRIX_FLAGS: "all" }, getPrincipal: (c) => requireRequestPrincipal(c), isOwner: () => true,
      preferences: createVoicePreferencesStore({ homePath: home }),
    });
    const hono = new Hono();
    hono.use("*", authMiddleware(TOKEN));
    hono.route("/api/voice", voice.routes);
    return { hono, close: () => voice.shutdown() };
  }
  const headers = { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" };

  it("needs If-Match (428), refuses a stale revision with the current copy (409), and saves a fresh one", async () => {
    const { hono, close } = app();
    try {
      const get = await hono.request("/api/voice/preferences", { headers });
      expect(get.headers.get("ETag")).toBe("0");
      expect((await hono.request("/api/voice/preferences", { method: "PATCH", headers, body: JSON.stringify({ voice: { persona: "sage" } }) })).status).toBe(428);
      const ok = await hono.request("/api/voice/preferences", { method: "PATCH", headers: { ...headers, "If-Match": "0" }, body: JSON.stringify({ voice: { persona: "sage" } }) });
      expect(ok.status).toBe(200);
      expect((await ok.json() as { voice: { persona: string } }).voice.persona).toBe("sage");
      const stale = await hono.request("/api/voice/preferences", { method: "PATCH", headers: { ...headers, "If-Match": "0" }, body: JSON.stringify({ voice: { persona: "atlas" } }) });
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ error: "conflict", current: { revision: 1, voice: { persona: "sage" } } });
      expect((await hono.request("/api/voice/preferences", { method: "PATCH", headers: { ...headers, "If-Match": "1" }, body: JSON.stringify({ voice: { speed: 9 } }) })).status).toBe(400);
    } finally { close(); }
  });
});
