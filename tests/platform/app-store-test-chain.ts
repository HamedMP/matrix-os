import { createPrivateKey, generateKeyPairSync, X509Certificate, type KeyObject } from 'node:crypto';
import { CompactSign } from 'jose';

/**
 * A three-certificate chain shaped like Apple's StoreKit signing chain, for
 * tests only: the intermediate carries Apple's WWDR marker extension
 * (1.2.840.113635.100.6.2.1) and the leaf the receipt-signing marker
 * (1.2.840.113635.100.6.11.1), so `SignedDataVerifier` runs its real chain
 * checks against `TEST_ROOT_DER`. Generated once with OpenSSL 4.1:
 *   openssl ecparam -name prime256v1 -genkey -noout -out root.key
 *   openssl req -x509 -new -key root.key -subj "/CN=Matrix Test App Store Root/O=Matrix OS Tests" \
 *     -not_before 20200101000000Z -not_after 21000101000000Z -addext basicConstraints=critical,CA:TRUE ...
 *   (intermediate and leaf signed with `openssl x509 -req -extfile`, the marker OIDs as ASN1:NULL)
 * The key signs nothing real and is trusted by nothing outside these tests.
 */
const TEST_ROOT_PEM = `-----BEGIN CERTIFICATE-----
MIIBxDCCAWqgAwIBAgIUbfycMjDhU/TIm8T4omtQlje7+IkwCgYIKoZIzj0EAwIw
PzEjMCEGA1UEAwwaTWF0cml4IFRlc3QgQXBwIFN0b3JlIFJvb3QxGDAWBgNVBAoM
D01hdHJpeCBPUyBUZXN0czAgFw0yMDAxMDEwMDAwMDBaGA8yMTAwMDEwMTAwMDAw
MFowPzEjMCEGA1UEAwwaTWF0cml4IFRlc3QgQXBwIFN0b3JlIFJvb3QxGDAWBgNV
BAoMD01hdHJpeCBPUyBUZXN0czBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABNZo
23vh8OOYw6VsZyflRqNB5+oB5BL8ALZCQwklMGB5po/k7PbHlTFCHRxP8/3QP1b1
LRZhc9eaRqa0h/uLYlqjQjBAMB0GA1UdDgQWBBQIW1/IvrcZqX1WZnW81kYrSuG7
/TAPBgNVHRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwIBBjAKBggqhkjOPQQDAgNI
ADBFAiEAvjN4sHeAkM51qbN8CIWmOxGsvO9hH544dtCtVq2K5ZYCIFOTYzJy2giD
Ug/W6C/osLjLJHH6jZ1bh+mgoCxQhl+b
-----END CERTIFICATE-----`;
const TEST_INTERMEDIATE_PEM = `-----BEGIN CERTIFICATE-----
MIIBrDCCAVKgAwIBAgIBAjAKBggqhkjOPQQDAjA/MSMwIQYDVQQDDBpNYXRyaXgg
VGVzdCBBcHAgU3RvcmUgUm9vdDEYMBYGA1UECgwPTWF0cml4IE9TIFRlc3RzMCAX
DTIwMDEwMTAwMDAwMFoYDzIxMDAwMTAxMDAwMDAwWjBHMSswKQYDVQQDDCJNYXRy
aXggVGVzdCBBcHAgU3RvcmUgSW50ZXJtZWRpYXRlMRgwFgYDVQQKDA9NYXRyaXgg
T1MgVGVzdHMwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAATIqj8uTC0NMQDEDHOm
CL3rg/ajVLgfEXvGKU1KLvt2xCGsCqiV97MpOdvc7Ik9Mg9ltN4YtOeQwozxYfKV
M24+ozUwMzAPBgNVHRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwIBBjAQBgoqhkiG
92NkBgIBBAIFADAKBggqhkjOPQQDAgNIADBFAiEAzl8xMMDt3YS/CQ4MH3fLQe0C
GumNVQDJ7Uy3BeEgFeUCIB9BEU2BxzAc3zWUQ/tPXmmeTZowm5t/4WZ9d5RbMIFm
-----END CERTIFICATE-----`;
const TEST_LEAF_PEM = `-----BEGIN CERTIFICATE-----
MIIBrDCCAVKgAwIBAgIBAzAKBggqhkjOPQQDAjBHMSswKQYDVQQDDCJNYXRyaXgg
VGVzdCBBcHAgU3RvcmUgSW50ZXJtZWRpYXRlMRgwFgYDVQQKDA9NYXRyaXggT1Mg
VGVzdHMwIBcNMjAwMTAxMDAwMDAwWhgPMjEwMDAxMDEwMDAwMDBaMEIxJjAkBgNV
BAMMHU1hdHJpeCBUZXN0IEFwcCBTdG9yZSBTaWduaW5nMRgwFgYDVQQKDA9NYXRy
aXggT1MgVGVzdHMwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAQR2bJpLSd0nfjf
+rKD+gq9X3rYhNqkf8rbPTpGpAhl7xy7uaT0EgrvqWLNqluZPL+tqat/vHJ1/PA3
t/8Nb4ZRozIwMDAMBgNVHRMBAf8EAjAAMA4GA1UdDwEB/wQEAwIHgDAQBgoqhkiG
92NkBgsBBAIFADAKBggqhkjOPQQDAgNIADBFAiEAn+Dsb274ynjn4qdtfNnk+O8k
y06NdnDt41q14eaqL8YCIGIUliLjpevobrh6ItIoajnzfkM8a8GCwCJn1fXDzPe9
-----END CERTIFICATE-----`;
const TEST_LEAF_KEY = createPrivateKey(`-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgsUck29zdgGWtQqlj
kNC6+MZzKUwSWXnQt8aUfMmioAShRANCAAQR2bJpLSd0nfjf+rKD+gq9X3rYhNqk
f8rbPTpGpAhl7xy7uaT0EgrvqWLNqluZPL+tqat/vHJ1/PA3t/8Nb4ZR
-----END PRIVATE KEY-----`);

const der = (pem: string) => new X509Certificate(pem).raw;
export const TEST_ROOT_DER = der(TEST_ROOT_PEM);
const X5C = [TEST_LEAF_PEM, TEST_INTERMEDIATE_PEM, TEST_ROOT_PEM].map((pem) => der(pem).toString('base64'));

/** Signs `payload` the way the App Store does: ES256 with the chain in `x5c`. */
export async function signAppStoreJws(payload: object, key: KeyObject = TEST_LEAF_KEY): Promise<string> {
  return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: 'ES256', x5c: X5C })
    .sign(key);
}

/** A key outside the chain: a JWS it signs carries the genuine `x5c` but a forged signature. */
export const forgedSigningKey = (): KeyObject =>
  generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;

/**
 * A second test chain whose certificates name an OCSP responder at a closed local port, so
 * the library's revocation check (online checks on) fails the way an Apple OCSP outage does.
 * Generated with OpenSSL 4.1 like the chain above, plus authorityInfoAccess=OCSP;URI:http://127.0.0.1:1/ocsp.
 */
const OCSP_ROOT_PEM = `-----BEGIN CERTIFICATE-----
MIIBzTCCAXSgAwIBAgIUJ6lw7ktoPrUyudLsekar1ipVAkYwCgYIKoZIzj0EAwIw
RDEoMCYGA1UEAwwfTWF0cml4IFRlc3QgQXBwIFN0b3JlIE9DU1AgUm9vdDEYMBYG
A1UECgwPTWF0cml4IE9TIFRlc3RzMCAXDTIwMDEwMTAwMDAwMFoYDzIxMDAwMTAx
MDAwMDAwWjBEMSgwJgYDVQQDDB9NYXRyaXggVGVzdCBBcHAgU3RvcmUgT0NTUCBS
b290MRgwFgYDVQQKDA9NYXRyaXggT1MgVGVzdHMwWTATBgcqhkjOPQIBBggqhkjO
PQMBBwNCAAQcQJi5M5pMMnTt1scg01pv6ogDQ35+oxBCkTjPty4vdsFtHiPeP5Dn
tSr7gxwPrGuiND+u2PT+OVgjMl8r5+2xo0IwQDAdBgNVHQ4EFgQUkS+3xaygna/z
3ursVUI0vvLQMskwDwYDVR0TAQH/BAUwAwEB/zAOBgNVHQ8BAf8EBAMCAQYwCgYI
KoZIzj0EAwIDRwAwRAIgU/i7ewFYfVI5r9WWeu/GBZjLMzC8sn/xfp/1RmPRP/MC
IDpm8segisXIJs68f8zN4TxKOSj8dn0NnqRpgInmKvTo
-----END CERTIFICATE-----`;
const OCSP_INT_PEM = `-----BEGIN CERTIFICATE-----
MIIB6zCCAZGgAwIBAgIBAjAKBggqhkjOPQQDAjBEMSgwJgYDVQQDDB9NYXRyaXgg
VGVzdCBBcHAgU3RvcmUgT0NTUCBSb290MRgwFgYDVQQKDA9NYXRyaXggT1MgVGVz
dHMwIBcNMjAwMTAxMDAwMDAwWhgPMjEwMDAxMDEwMDAwMDBaMEwxMDAuBgNVBAMM
J01hdHJpeCBUZXN0IEFwcCBTdG9yZSBPQ1NQIEludGVybWVkaWF0ZTEYMBYGA1UE
CgwPTWF0cml4IE9TIFRlc3RzMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAETcML
y0tSpvNZkQFeGOauEl3sQ6fo4sz7e9PSoLPbnoHxg5SwnAQ6ZYSlkcO1DO7AHUqe
bGG7uVGf6G3E61BEL6NqMGgwDwYDVR0TAQH/BAUwAwEB/zAOBgNVHQ8BAf8EBAMC
AQYwEAYKKoZIhvdjZAYCAQQCBQAwMwYIKwYBBQUHAQEEJzAlMCMGCCsGAQUFBzAB
hhdodHRwOi8vMTI3LjAuMC4xOjEvb2NzcDAKBggqhkjOPQQDAgNIADBFAiEAwd2P
ZDrGFYOLkoLoYfKJ070A775sQpj1s8/n5gl/cCwCIHFoElpq5jNyqDoYn4txki+l
TiJcnArexkZ5JCCAc6b8
-----END CERTIFICATE-----`;
const OCSP_LEAF_PEM = `-----BEGIN CERTIFICATE-----
MIIB6zCCAZGgAwIBAgIBAzAKBggqhkjOPQQDAjBMMTAwLgYDVQQDDCdNYXRyaXgg
VGVzdCBBcHAgU3RvcmUgT0NTUCBJbnRlcm1lZGlhdGUxGDAWBgNVBAoMD01hdHJp
eCBPUyBUZXN0czAgFw0yMDAxMDEwMDAwMDBaGA8yMTAwMDEwMTAwMDAwMFowRzEr
MCkGA1UEAwwiTWF0cml4IFRlc3QgQXBwIFN0b3JlIE9DU1AgU2lnbmluZzEYMBYG
A1UECgwPTWF0cml4IE9TIFRlc3RzMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE
Xdkb8YDjQhxVLAFf16OQufme6QnfSouqyrYMutezEkN3eVkOCit7IYfildGWyNp8
Xyx1K2yGXjpohu8TLF+t6qNnMGUwDAYDVR0TAQH/BAIwADAOBgNVHQ8BAf8EBAMC
B4AwEAYKKoZIhvdjZAYLAQQCBQAwMwYIKwYBBQUHAQEEJzAlMCMGCCsGAQUFBzAB
hhdodHRwOi8vMTI3LjAuMC4xOjEvb2NzcDAKBggqhkjOPQQDAgNIADBFAiEAgcP3
2sEBngoH6/NK8V3n97j8rIGlDAszDym2u1DXmS8CIHJ0NsaDAxqFtsC4OV+AJ+Z8
3zX1REJfCNYpM7KHWeHl
-----END CERTIFICATE-----`;
const OCSP_LEAF_KEY = createPrivateKey(`-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQguVL6IytJov2iwcH7
LjKpKLU1bW75Si5izsEtT1TzN1yhRANCAARd2RvxgONCHFUsAV/Xo5C5+Z7pCd9K
i6rKtgy617MSQ3d5WQ4KK3shh+KV0ZbI2nxfLHUrbIZeOmiG7xMsX63q
-----END PRIVATE KEY-----`);
export const OCSP_TEST_ROOT_DER = der(OCSP_ROOT_PEM);
const OCSP_X5C = [OCSP_LEAF_PEM, OCSP_INT_PEM, OCSP_ROOT_PEM].map((pem) => der(pem).toString('base64'));

/** Signs with the OCSP test chain. */
export async function signWithOcspChain(payload: object): Promise<string> {
  return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: 'ES256', x5c: OCSP_X5C })
    .sign(OCSP_LEAF_KEY);
}

export const TEST_BUNDLE_ID = 'com.matrixos.mobile';
export const TEST_APP_APPLE_ID = 6785629815;

/** A StoreKit 2 signed-transaction payload (JWSTransactionDecodedPayload). */
export function transactionPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const signedDate = Date.parse('2026-12-14T12:00:00.000Z');
  return {
    transactionId: '2000000900000001',
    originalTransactionId: '2000000900000001',
    webOrderLineItemId: '2000000088000001',
    bundleId: TEST_BUNDLE_ID,
    productId: 'com.matrixos.mobile.plan.builder.monthly',
    subscriptionGroupIdentifier: '21500000',
    purchaseDate: signedDate - 60_000,
    originalPurchaseDate: signedDate - 60_000,
    expiresDate: signedDate + 30 * 24 * 60 * 60 * 1000,
    quantity: 1,
    type: 'Auto-Renewable Subscription',
    inAppOwnershipType: 'PURCHASED',
    signedDate,
    environment: 'Production',
    transactionReason: 'PURCHASE',
    storefront: 'USA',
    storefrontId: '143441',
    price: 99990,
    currency: 'USD',
    ...overrides,
  };
}

/** A consumable credit pack payload. */
export function creditPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const base = transactionPayload({
    transactionId: '2000000900000500',
    originalTransactionId: '2000000900000500',
    productId: 'com.matrixos.mobile.credit.usd10',
    type: 'Consumable',
    price: 9990,
    ...overrides,
  });
  delete base.expiresDate;
  delete base.subscriptionGroupIdentifier;
  delete base.webOrderLineItemId;
  return base;
}
