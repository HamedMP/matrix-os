import { AssumeRoleWithWebIdentityCommand, STSClient, type AssumeRoleWithWebIdentityCommandInput,
  type AssumeRoleWithWebIdentityCommandOutput } from "@aws-sdk/nested-clients/sts";
import { readBoundedText } from "./funded-relay-platform-client.js";

const METADATA_IDENTITY_URL = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity";
const AWS_AUDIENCE = "https://matrix-os.com/aws/bedrock/relay";
const IDENTITY_TIMEOUT_MS = 3_000;
const STS_TIMEOUT_MS = 3_000;
const MAX_IDENTITY_BYTES = 16_384;
const IDENTITY_ERROR = "Bedrock workload identity unavailable";

interface GoogleCredentialOptions {
  fetchToken?: typeof fetch;
  assumeRole?: (
    input: AssumeRoleWithWebIdentityCommandInput,
    options: { abortSignal: AbortSignal },
  ) => Promise<Pick<AssumeRoleWithWebIdentityCommandOutput, "Credentials">>;
}

export function createBedrockGoogleCredentials(
  config: { roleArn: string; region: string },
  options: GoogleCredentialOptions = {},
) {
  const fetchToken = options.fetchToken ?? fetch;
  const assumeRole = options.assumeRole ?? (async (input, requestOptions) => {
    const sts = new STSClient({ region: config.region, maxAttempts: 1 });
    try {
      return await sts.send(new AssumeRoleWithWebIdentityCommand(input), requestOptions);
    } finally {
      sts.destroy();
    }
  });
  const identityUrl = new URL(METADATA_IDENTITY_URL);
  identityUrl.searchParams.set("audience", AWS_AUDIENCE);

  return async () => {
    const response = await fetchToken(identityUrl, {
      headers: { "Metadata-Flavor": "Google" },
      redirect: "error",
      signal: AbortSignal.timeout(IDENTITY_TIMEOUT_MS),
    });
    if (!response.ok || response.headers.get("Metadata-Flavor") !== "Google") {
      await response.body?.cancel();
      throw new Error(IDENTITY_ERROR);
    }
    const token = (await readBoundedText(response, MAX_IDENTITY_BYTES, IDENTITY_ERROR)).trim();
    if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw new Error(IDENTITY_ERROR);

    const { Credentials: credentials } = await assumeRole({
      RoleArn: config.roleArn,
      RoleSessionName: "matrix-bedrock-relay",
      WebIdentityToken: token,
    }, { abortSignal: AbortSignal.timeout(STS_TIMEOUT_MS) });
    if (!credentials?.AccessKeyId || !credentials.SecretAccessKey || !credentials.SessionToken
      || !credentials.Expiration || !(credentials.Expiration.getTime() > Date.now())) {
      throw new Error(IDENTITY_ERROR);
    }
    return {
      accessKeyId: credentials.AccessKeyId,
      secretAccessKey: credentials.SecretAccessKey,
      sessionToken: credentials.SessionToken,
      expiration: credentials.Expiration,
    };
  };
}

export type BedrockGoogleCredentials = ReturnType<typeof createBedrockGoogleCredentials>;
