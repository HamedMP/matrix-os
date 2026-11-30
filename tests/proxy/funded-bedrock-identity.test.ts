import { describe, expect, it, vi } from "vitest";
import { createBedrockGoogleCredentials } from "../../packages/proxy/src/funded-bedrock-identity.js";

const roleArn = "arn:aws:iam::000000000000:role/MatrixBedrockRelay";
const token = "test-header.test-claims.test-signature";
const endpoint = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity";
const audience = "https://matrix-os.com/aws/bedrock/relay";
const awsResponse = {
  Credentials: {
    AccessKeyId: "test-access",
    SecretAccessKey: "test-secret",
    SessionToken: "test-session",
    Expiration: new Date("2099-01-01T00:00:00Z"),
  },
};

function googleResponse(body = token) {
  return new Response(body, { headers: { "Metadata-Flavor": "Google" } });
}

describe("Bedrock credentials for a Google Cloud workload", () => {
  it("uses a purpose-bound Google identity and exchanges it for expiring role credentials", async () => {
    const fetchToken = vi.fn<typeof fetch>().mockImplementation(async () => googleResponse());
    const assumeRole = vi.fn(async () => awsResponse);
    const credentials = createBedrockGoogleCredentials({ roleArn, region: "eu-west-1" }, { fetchToken, assumeRole });
    expect(await credentials()).toEqual({
      accessKeyId: "test-access", secretAccessKey: "test-secret", sessionToken: "test-session",
      expiration: awsResponse.Credentials.Expiration,
    });
    const [url, options] = fetchToken.mock.calls[0]!;
    expect(url.toString()).toBe(endpoint + "?audience=" + encodeURIComponent(audience));
    expect(options).toMatchObject({
      headers: { "Metadata-Flavor": "Google" }, redirect: "error", signal: expect.any(AbortSignal),
    });
    expect(assumeRole).toHaveBeenCalledWith(
      { RoleArn: roleArn, RoleSessionName: "matrix-bedrock-relay", WebIdentityToken: token },
      { abortSignal: expect.any(AbortSignal) },
    );
  });

  it("never submits unverified or oversized metadata to STS", async () => {
    const fetchToken = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(token))
      .mockResolvedValueOnce(googleResponse("a".repeat(16_385)));
    const assumeRole = vi.fn(async () => awsResponse);
    const credentials = createBedrockGoogleCredentials({ roleArn, region: "eu-west-1" }, { fetchToken, assumeRole });
    await expect(credentials()).rejects.toThrow("Bedrock workload identity unavailable");
    await expect(credentials()).rejects.toThrow("Bedrock workload identity unavailable");
    expect(assumeRole).not.toHaveBeenCalled();
  });

  it("does not return incomplete temporary credentials", async () => {
    const fetchToken = vi.fn<typeof fetch>().mockImplementation(async () => googleResponse());
    const assumeRole = vi.fn(async () => ({ Credentials: { ...awsResponse.Credentials, SessionToken: undefined } }));
    const credentials = createBedrockGoogleCredentials({ roleArn, region: "eu-west-1" }, { fetchToken, assumeRole });
    await expect(credentials()).rejects.toThrow("Bedrock workload identity unavailable");
  });
});
