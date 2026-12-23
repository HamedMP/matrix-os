import { createHash, generateKeyPairSync, X509Certificate } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { decodeJwt, decodeProtectedHeader, jwtVerify } from 'jose';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppStoreApiClient, importAppStoreApiKey } from '../../packages/platform/src/app-store/api-client.js';
import { appleRootCertificates } from '../../packages/platform/src/app-store/apple-root-certificate.js';
import { AppStoreConfigError, loadAppStoreConfig } from '../../packages/platform/src/app-store/config.js';
import {
  AppStorePurchaseError,
  createAppStoreVerifier,
  withAppStoreTimeout,
} from '../../packages/platform/src/app-store/verifier.js';
import {
  creditPayload,
  forgedSigningKey,
  OCSP_TEST_ROOT_DER,
  signAppStoreJws,
  signWithOcspChain,
  TEST_APP_APPLE_ID,
  TEST_BUNDLE_ID,
  TEST_ROOT_DER,
  transactionPayload,
} from './app-store-test-chain.js';

/**
 * App Store purchase verification (spec 2796, plan layer E2). Faults detected:
 * a forged, re-signed or other-app purchase accepted as paid, an Xcode test
 * purchase (signed by nobody) accepted in production, the shipped Apple root
 * swapped or missing from the built platform, an Apple call that can hang a
 * request, an Apple outage answered as a forged purchase, and an API key Apple
 * would reject that is found only at the first purchase.
 */

// Apple Root CA - G3, as published at https://www.apple.com/certificateauthority/
const APPLE_ROOT_CA_G3_SHA256 = '63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179';

const testVerifier = (allowXcodeEnvironment = false) => createAppStoreVerifier({
  rootCertificates: [TEST_ROOT_DER],
  bundleId: TEST_BUNDLE_ID,
  appAppleId: TEST_APP_APPLE_ID,
  allowXcodeEnvironment,
  // No OCSP responder exists for the test chain; production keeps online checks on.
  enableOnlineChecks: false,
});

async function refusal(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(() => null, (err: unknown) => err);
  expect(error).toBeInstanceOf(AppStorePurchaseError);
  return (error as AppStorePurchaseError).code;
}

describe('Apple root certificates', () => {
  it('trusts only Apple Root CA - G3, pinned by the fingerprint Apple publishes', () => {
    const roots = appleRootCertificates();
    expect(roots.map((cert) => createHash('sha256').update(cert).digest('hex'))).toEqual([APPLE_ROOT_CA_G3_SHA256]);
    expect(new X509Certificate(roots[0]!).subject).toContain('CN=Apple Root CA - G3');
  });

  it('has the root in the built platform, which ships compiled JavaScript and no other files', async () => {
    // Dockerfile.platform copies only `dist`, built by plain tsc: emit the module
    // alone into an empty folder and load it from there.
    const source = await readFile(new URL('../../packages/platform/src/app-store/apple-root-certificate.ts', import.meta.url), 'utf8');
    const built = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    const dist = await mkdtemp(join(tmpdir(), 'app-store-dist-'));
    try {
      await writeFile(join(dist, 'apple-root-certificate.js'), built.outputText);
      const shipped = await import(pathToFileURL(join(dist, 'apple-root-certificate.js')).href) as { appleRootCertificates(): Promise<Buffer[]> | Buffer[] };
      const roots = await shipped.appleRootCertificates();
      expect(roots.map((cert) => createHash('sha256').update(cert).digest('hex'))).toEqual([APPLE_ROOT_CA_G3_SHA256]);
    } finally {
      await rm(dist, { recursive: true, force: true });
    }
  });

  it('refuses a well-formed chain that does not lead to Apple', async () => {
    const verifier = createAppStoreVerifier({
      rootCertificates: appleRootCertificates(),
      bundleId: TEST_BUNDLE_ID,
      appAppleId: TEST_APP_APPLE_ID,
      allowXcodeEnvironment: false,
      enableOnlineChecks: false,
    });
    expect(await refusal(verifier.verifyTransaction(await signAppStoreJws(transactionPayload())))).toBe('invalid_purchase');
  });
});

describe('signed transactions', () => {
  it('accepts a Production subscription and a Sandbox credit pack signed by the trusted chain', async () => {
    const verifier = testVerifier();
    const subscription = await verifier.verifyTransaction(await signAppStoreJws(transactionPayload({
      appAccountToken: '8f6f3c1e-5b5a-4c55-9a3e-1d2b3c4d5e6f',
    })));
    expect(subscription).toMatchObject({
      transactionId: '2000000900000001',
      originalTransactionId: '2000000900000001',
      environment: 'Production',
      product: { kind: 'plan', planSlug: 'matrix_builder' },
      appAccountToken: '8f6f3c1e-5b5a-4c55-9a3e-1d2b3c4d5e6f',
      revokedAt: null,
    });
    expect(subscription.expiresAt?.toISOString()).toBe('2027-01-13T12:00:00.000Z');

    const credit = await verifier.verifyTransaction(await signAppStoreJws(creditPayload({ environment: 'Sandbox' })));
    expect(credit).toMatchObject({ environment: 'Sandbox', product: { kind: 'credit', pack: 'usd_10' }, appAccountToken: null, expiresAt: null });
  });

  it('refuses a forged signature, another app, an unknown product and a family-shared purchase', async () => {
    const verifier = testVerifier();
    const refused = [
      await signAppStoreJws(transactionPayload(), forgedSigningKey()),
      await signAppStoreJws(transactionPayload({ bundleId: 'com.example.other' })),
      await signAppStoreJws(transactionPayload({ productId: 'com.matrixos.mobile.plan.giant.monthly' })),
      await signAppStoreJws(transactionPayload({ productId: 'com.matrixos.mobile.credit.usd10' })),
      await signAppStoreJws(transactionPayload({ inAppOwnershipType: 'FAMILY_SHARED' })),
      await signAppStoreJws(transactionPayload({ expiresDate: undefined })),
      'not-a-jws',
      // A payload that decodes to JSON null, and one that is not JSON at all.
      `e30.${Buffer.from('null').toString('base64url')}.c2ln`,
      `e30.${Buffer.from('nope').toString('base64url')}.c2ln`,
    ];
    for (const signed of refused) expect(await refusal(verifier.verifyTransaction(signed))).toBe('invalid_purchase');
  });

  it('answers unavailable, not a forged purchase, when Apple\'s revocation check cannot be reached', async () => {
    // Online checks on, as in production; the chain's OCSP responder is a closed local port.
    const verifier = createAppStoreVerifier({
      rootCertificates: [OCSP_TEST_ROOT_DER], bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID, allowXcodeEnvironment: false,
    });
    expect(await refusal(verifier.verifyTransaction(await signWithOcspChain(transactionPayload())))).toBe('unavailable');
  });

  it('accepts unsigned Xcode test purchases only on a local platform with the switch on', async () => {
    // Xcode StoreKit configuration purchases are signed by Xcode, not Apple.
    const xcode = await signAppStoreJws(transactionPayload({ environment: 'Xcode' }), forgedSigningKey());
    expect(await refusal(testVerifier(false).verifyTransaction(xcode))).toBe('invalid_purchase');
    await expect(testVerifier(true).verifyTransaction(xcode)).resolves.toMatchObject({ environment: 'Xcode' });

    const configured = (env: NodeJS.ProcessEnv) => loadAppStoreConfig({ ...validEnv(), ...env })?.allowXcodeEnvironment;
    expect(configured({})).toBe(false);
    expect(configured({ APP_STORE_ALLOW_XCODE_ENVIRONMENT: '1', NODE_ENV: 'development' })).toBe(true);
    expect(configured({ APP_STORE_ALLOW_XCODE_ENVIRONMENT: '1', NODE_ENV: 'production' })).toBe(false);
  });

  describe('timeouts', () => {
    afterEach(() => { vi.useRealTimers(); });

    it('answers unavailable when a verification outlives its bound, without an unhandled rejection', async () => {
      vi.useFakeTimers();
      let rejectLate: (reason: Error) => void = () => {};
      const hung = new Promise<never>((_resolve, reject) => { rejectLate = reject; });
      const bounded = withAppStoreTimeout(hung, 10_000);
      vi.advanceTimersByTime(10_000);
      expect(await refusal(bounded)).toBe('unavailable');
      rejectLate(new Error('late OCSP failure'));
    });
  });
});

function validEnv(): NodeJS.ProcessEnv {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return {
    APP_STORE_PURCHASES_ENABLED: 'true',
    APP_STORE_SERVER_API_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    APP_STORE_SERVER_KEY_ID: 'ABC123DEF4',
    APP_STORE_ISSUER_ID: '57246542-96fe-1a63-e053-0824d011072a',
  };
}

describe('configuration', () => {
  it('is off without the capability and fails startup when it is on but incomplete', () => {
    expect(loadAppStoreConfig({})).toBeNull();
    expect(loadAppStoreConfig({ ...validEnv(), APP_STORE_PURCHASES_ENABLED: 'false' })).toBeNull();
    for (const broken of [
      { APP_STORE_SERVER_KEY_ID: 'short' },
      { APP_STORE_ISSUER_ID: 'not-a-uuid' },
      { APP_STORE_SERVER_API_KEY: 'not a key' },
      { APP_STORE_SANDBOX_ALLOWLIST: 'user_ok,not a clerk id' },
    ]) {
      expect(() => loadAppStoreConfig({ ...validEnv(), ...broken })).toThrow(AppStoreConfigError);
    }
  });

  it('reads the sandbox allowlist of test accounts and the escaped key Secret Manager stores', () => {
    const env = validEnv();
    const config = loadAppStoreConfig({
      ...env,
      APP_STORE_SERVER_API_KEY: env.APP_STORE_SERVER_API_KEY?.replace(/\n/g, '\\n'),
      APP_STORE_SANDBOX_ALLOWLIST: 'user_review_demo, user_review_fresh',
    });
    expect(config?.sandboxAllowlist).toEqual(new Set(['user_review_demo', 'user_review_fresh']));
    expect(config).toMatchObject({ bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID });
  });
});

describe('App Store Server API client', () => {
  it('imports only the P-256 PKCS #8 key Apple issues, so a wrong key fails at startup', async () => {
    const pem = (curve: string, type: 'pkcs8' | 'sec1') => generateKeyPairSync('ec', { namedCurve: curve }).privateKey
      .export({ type, format: 'pem' }).toString();
    await expect(importAppStoreApiKey(pem('prime256v1', 'pkcs8'))).resolves.toBeDefined();
    for (const wrong of [pem('secp384r1', 'pkcs8'), pem('prime256v1', 'sec1')]) {
      // Both pass the configuration's EC check; Apple's ES256 signing cannot use them.
      expect(loadAppStoreConfig({ ...validEnv(), APP_STORE_SERVER_API_KEY: wrong })).not.toBeNull();
      await expect(importAppStoreApiKey(wrong)).rejects.toThrow(AppStoreConfigError);
    }
  });

  it('sets the app account token with a short-lived ES256 token and a bounded request', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const client = createAppStoreApiClient({
      signingKey: await importAppStoreApiKey(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()),
      keyId: 'ABC123DEF4',
      issuerId: '57246542-96fe-1a63-e053-0824d011072a',
      bundleId: TEST_BUNDLE_ID,
      fetch: async (url, init) => {
        calls.push({ url: String(url), init: init ?? {} });
        return new Response(null, { status: calls.length === 1 ? 200 : 500 });
      },
    });
    await client.setAppAccountToken({
      environment: 'Sandbox',
      originalTransactionId: '2000000900000001',
      appAccountToken: '8f6f3c1e-5b5a-4c55-9a3e-1d2b3c4d5e6f',
    });
    const [call] = calls;
    expect(call?.url).toBe('https://api.storekit-sandbox.apple.com/inApps/v1/transactions/2000000900000001/appAccountToken');
    expect(call?.init.method).toBe('PUT');
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(call?.init.body))).toEqual({ appAccountToken: '8f6f3c1e-5b5a-4c55-9a3e-1d2b3c4d5e6f' });
    const token = String(new Headers(call?.init.headers).get('authorization')).replace(/^Bearer /, '');
    expect(decodeProtectedHeader(token)).toMatchObject({ alg: 'ES256', kid: 'ABC123DEF4', typ: 'JWT' });
    const { payload } = await jwtVerify(token, publicKey, { audience: 'appstoreconnect-v1', issuer: '57246542-96fe-1a63-e053-0824d011072a' });
    expect(payload.bid).toBe(TEST_BUNDLE_ID);
    expect((decodeJwt(token).exp ?? 0) - (decodeJwt(token).iat ?? 0)).toBeLessThanOrEqual(300);

    await expect(client.setAppAccountToken({
      environment: 'Production', originalTransactionId: '2000000900000001', appAccountToken: '8f6f3c1e-5b5a-4c55-9a3e-1d2b3c4d5e6f',
    })).rejects.toThrow();
    expect(calls[1]?.url).toMatch(/^https:\/\/api\.storekit\.apple\.com\//);
  });
});
