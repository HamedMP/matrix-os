import { describe, expect, it } from "vitest";
import {
  AppDataKeySchema,
  AppDataRequestSchema,
  decodeAppDataValue,
  encodeAppDataValue,
  isAppDataChangeForIdentity,
  isAppDataRequestWithinLimit,
} from "../../packages/contracts/src/app-data";
import { MAX_APP_KV_REQUEST_BYTES } from "../../packages/contracts/src/app-capabilities";
import { decodeBridgeStoredValue, encodeBridgeStoredValue } from "../../shell/src/lib/os-bridge";
import { decodeNativeAppStoredValue, encodeNativeAppStoredValue } from "../../desktop/src/shared/native-app-files";

describe("app key-value contract", () => {
  it("lets an app read on one host what it wrote on the other", () => {
    for (const value of ["plain", "{\"looks\":\"json\"}", { notes: [{ id: 1, text: "hi" }] }, 0, false, null, undefined]) {
      expect(decodeNativeAppStoredValue(encodeBridgeStoredValue(value))).toEqual(value);
      expect(decodeBridgeStoredValue(encodeNativeAppStoredValue(value))).toEqual(value);
      expect(decodeAppDataValue(encodeAppDataValue(value))).toEqual(value);
    }
    // Values written before the envelope existed are returned unchanged.
    expect(decodeAppDataValue("legacy")).toBe("legacy");
    expect(decodeAppDataValue("__matrix_os_value_v1__:{broken")).toBe("__matrix_os_value_v1__:{broken");
  });

  it("accepts the keys the gateway can store and refuses the rest before a request", () => {
    expect(AppDataKeySchema.safeParse("notes.v2").success).toBe(true);
    for (const key of ["", "...", "x".repeat(513), 7, null]) expect(AppDataKeySchema.safeParse(key).success, String(key)).toBe(false);
    expect(AppDataRequestSchema.safeParse({ action: "write", key: "notes", value: 1 }).success).toBe(false);
    expect(AppDataRequestSchema.safeParse({ action: "read", key: "notes", app: "mail" }).success).toBe(false);
  });

  it("holds writes to the gateway request limit", () => {
    const fits = { action: "write" as const, key: "k", value: "x".repeat(MAX_APP_KV_REQUEST_BYTES - 100) };
    expect(isAppDataRequestWithinLimit("notes", fits)).toBe(true);
    expect(isAppDataRequestWithinLimit("notes", { ...fits, value: "x".repeat(MAX_APP_KV_REQUEST_BYTES) })).toBe(false);
  });

  it("matches a change the gateway reports under a nested identity's storage name", () => {
    expect(isAppDataChangeForIdentity("games/snake", "gamessnake")).toBe(true);
    expect(isAppDataChangeForIdentity("games/snake", "games/snake")).toBe(true);
    expect(isAppDataChangeForIdentity("win-sticky-notes", "win-sticky-notes")).toBe(true);
    expect(isAppDataChangeForIdentity("games/snake", "snake")).toBe(false);
  });
});
