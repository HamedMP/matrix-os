/**
 * Linear agent configuration (spec 2730 "Platform pieces" 4). All variables
 * unset means the Linear factory routes are not mounted; a partial or invalid
 * set throws at startup so a misconfiguration is never silent.
 */
import { z } from "zod/v4";
import { assertSealingKey } from "./secret-box.js";

export interface FactoryLinearConfig {
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  tokenEncryptionKey: string;
  /** `https://app.matrix-os.com/`: the OAuth redirect and install origin. */
  publicBaseUrl: string;
}

const NAMES = [
  "MATRIX_FACTORY_LINEAR_CLIENT_ID",
  "MATRIX_FACTORY_LINEAR_CLIENT_SECRET",
  "MATRIX_FACTORY_LINEAR_WEBHOOK_SECRET",
  "MATRIX_FACTORY_LINEAR_TOKEN_ENCRYPTION_KEY",
  "MATRIX_FACTORY_LINEAR_PUBLIC_BASE_URL",
] as const;

const Secret = z.string().min(16).max(512);

export function loadFactoryLinearConfig(env: Record<string, string | undefined>): FactoryLinearConfig | null {
  if (NAMES.every((name) => !env[name])) return null;
  const missing = NAMES.filter((name) => !env[name]);
  if (missing.length > 0) throw new Error(`Linear factory configuration incomplete: ${missing.join(", ")}`);
  const config: FactoryLinearConfig = {
    clientId: z.string().regex(/^[A-Za-z0-9]{8,128}$/).parse(env.MATRIX_FACTORY_LINEAR_CLIENT_ID),
    clientSecret: Secret.parse(env.MATRIX_FACTORY_LINEAR_CLIENT_SECRET),
    webhookSecret: Secret.parse(env.MATRIX_FACTORY_LINEAR_WEBHOOK_SECRET),
    tokenEncryptionKey: z.string().min(1).parse(env.MATRIX_FACTORY_LINEAR_TOKEN_ENCRYPTION_KEY),
    publicBaseUrl: z.url().parse(env.MATRIX_FACTORY_LINEAR_PUBLIC_BASE_URL),
  };
  assertPublicOrigin(config.publicBaseUrl);
  assertSealingKey(config.tokenEncryptionKey);
  return config;
}

export function assertPublicOrigin(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.pathname !== "/" || url.username || url.password || url.search || url.hash) {
    throw new Error("Linear factory public origin unavailable");
  }
  return url;
}
