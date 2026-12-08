import { Readable } from "node:stream";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import { buildFileKey, buildManifestKey } from "./r2-keys.js";

async function loadS3() {
  const [s3, presigner] = await Promise.all([
    import("@aws-sdk/client-s3"),
    import("@aws-sdk/s3-request-presigner"),
  ]);
  return { ...s3, getSignedUrl: presigner.getSignedUrl };
}

const DEFAULT_PRESIGN_EXPIRY = 900;
const R2_READ_TIMEOUT_MS = 10_000;
const R2_WRITE_TIMEOUT_MS = 30_000;

export interface R2ClientConfig {
  accountId?: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  bucket: string;
  endpoint?: string;
  publicEndpoint?: string;
  forcePathStyle?: boolean;
}

export interface R2Client {
  getPresignedGetUrl(key: string, expiresIn?: number): Promise<string>;
  getPresignedPutUrl(key: string, size: number, expiresIn?: number): Promise<string>;
  listMultipartUploads(key: string): Promise<{ key: string; uploadId: string }[]>;
  createMultipartUpload(key: string): Promise<string>;
  getPresignedPartUrl(key: string, uploadId: string, partNumber: number, expiresIn?: number): Promise<string>;
  completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: Array<{ partNumber: number; etag: string }>,
  ): Promise<{ etag?: string }>;
  abortMultipartUpload(key: string, uploadId: string): Promise<void>;
  getObject(
    key: string,
    options?: { signal?: AbortSignal },
  ): Promise<{ body: ReadableStream | null; etag?: string; contentLength?: number }>;
  putObject(
    key: string,
    body: string | Uint8Array | ReadableStream<Uint8Array>,
    options?: { signal?: AbortSignal; contentLength?: number },
  ): Promise<{ etag?: string }>;
  headObject(
    key: string,
    options?: { signal?: AbortSignal },
  ): Promise<{ exists: boolean; etag?: string }>;
  deleteObject(key: string, options?: { signal?: AbortSignal }): Promise<void>;
  /** One page (at most 500 keys) under a prefix, with each object's last write time. */
  listObjects(
    prefix: string,
    options?: { cursor?: string; signal?: AbortSignal },
  ): Promise<{ objects: { key: string; lastModified: Date | null }[]; nextCursor: string | null }>;
  destroy(): void;
}

function normalizeConfigValue(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export async function createR2Client(config: R2ClientConfig): Promise<R2Client> {
  const accountId = normalizeConfigValue(config.accountId);
  const accessKeyId = normalizeConfigValue(config.accessKeyId);
  const secretAccessKey = normalizeConfigValue(config.secretAccessKey);
  const sessionToken = normalizeConfigValue(config.sessionToken);
  const bucket = normalizeConfigValue(config.bucket);
  const endpoint =
    normalizeConfigValue(config.endpoint) ??
    (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : null);
  const publicEndpoint = normalizeConfigValue(config.publicEndpoint);
  if (!endpoint) {
    throw new Error("R2 client requires either accountId or endpoint");
  }
  if (!accessKeyId || !secretAccessKey || !bucket) {
    throw new Error("R2 client requires access key, secret key, and bucket");
  }

  const {
    S3Client,
    GetObjectCommand,
    PutObjectCommand,
    HeadObjectCommand,
    DeleteObjectCommand,
    ListObjectsV2Command,
    CreateMultipartUploadCommand,
    ListMultipartUploadsCommand,
    UploadPartCommand,
    CompleteMultipartUploadCommand,
    AbortMultipartUploadCommand,
    getSignedUrl,
  } = await loadS3();
  const s3Config = {
    region: "auto",
    endpoint,
    forcePathStyle: config.forcePathStyle ?? false,
    credentials: { accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) },
  };
  const s3 = new S3Client(s3Config);
  const presignS3 = publicEndpoint
    ? new S3Client({ ...s3Config, endpoint: publicEndpoint })
    : s3;

  return {
    async getPresignedGetUrl(
      key: string,
      expiresIn = DEFAULT_PRESIGN_EXPIRY,
    ): Promise<string> {
      const command = new GetObjectCommand({ Bucket: bucket, Key: key });
      // AWS SDK version mismatch: S3Client and getSignedUrl have divergent
      // generics across @aws-sdk/client-s3 and @aws-sdk/s3-request-presigner.
      // Runtime behavior is correct; the cast only avoids cross-package type skew.
      return getSignedUrl(presignS3 as any, command as any, {
        expiresIn,
        signingDate: new Date(),
      });
    },

    async getPresignedPutUrl(
      key: string,
      size: number,
      expiresIn = DEFAULT_PRESIGN_EXPIRY,
    ): Promise<string> {
      const command = new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        ContentLength: size,
      });
      // AWS SDK version mismatch: S3Client and getSignedUrl have divergent
      // generics across @aws-sdk/client-s3 and @aws-sdk/s3-request-presigner.
      // Runtime behavior is correct; the cast only avoids cross-package type skew.
      return getSignedUrl(presignS3 as any, command as any, {
        expiresIn,
        signingDate: new Date(),
        unhoistableHeaders: new Set(["content-length"]),
      });
    },

    async listMultipartUploads(key: string): Promise<{ key: string; uploadId: string }[]> {
      const response = await s3.send(new ListMultipartUploadsCommand({ Bucket: bucket, Prefix: key, MaxUploads: 11 }), {
        abortSignal: AbortSignal.timeout(R2_READ_TIMEOUT_MS),
      });
      if (response.IsTruncated) throw new Error("Storage recovery capacity exceeded");
      const matches = (response.Uploads ?? []).filter(upload => upload.Key === key);
      if (matches.length > 10 || matches.some(upload => !upload.UploadId)) throw new Error("Storage recovery capacity exceeded");
      return matches.map(upload => ({ key, uploadId: upload.UploadId! }));
    },

    async createMultipartUpload(key: string): Promise<string> {
      const command = new CreateMultipartUploadCommand({ Bucket: bucket, Key: key });
      const response = await s3.send(command, {
        abortSignal: AbortSignal.timeout(R2_WRITE_TIMEOUT_MS),
      });
      if (!response.UploadId) {
        throw new Error("Failed to create multipart upload: no UploadId returned");
      }
      return response.UploadId;
    },

    async getPresignedPartUrl(
      key: string,
      uploadId: string,
      partNumber: number,
      expiresIn = DEFAULT_PRESIGN_EXPIRY,
    ): Promise<string> {
      const command = new UploadPartCommand({
        Bucket: bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      });
      // AWS SDK version mismatch: S3Client and getSignedUrl have divergent
      // generics across @aws-sdk/client-s3 and @aws-sdk/s3-request-presigner.
      // Runtime behavior is correct; the cast only avoids cross-package type skew.
      return getSignedUrl(presignS3 as any, command as any, {
        expiresIn,
        signingDate: new Date(),
      });
    },

    async completeMultipartUpload(
      key: string,
      uploadId: string,
      parts: Array<{ partNumber: number; etag: string }>,
    ): Promise<{ etag?: string }> {
      const command = new CompleteMultipartUploadCommand({
        Bucket: bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: parts.map((part) => ({
            PartNumber: part.partNumber,
            ETag: part.etag,
          })),
        },
      });
      const response = await s3.send(command, {
        abortSignal: AbortSignal.timeout(R2_WRITE_TIMEOUT_MS),
      });
      return { etag: response.ETag ?? undefined };
    },

    async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
      const command = new AbortMultipartUploadCommand({
        Bucket: bucket,
        Key: key,
        UploadId: uploadId,
      });
      try {
        await s3.send(command, { abortSignal: AbortSignal.timeout(R2_WRITE_TIMEOUT_MS) });
      } catch (error: unknown) {
        if (!(error instanceof Error) || error.name !== "NoSuchUpload") throw error;
      }
    },

    async getObject(
      key: string,
      options?: { signal?: AbortSignal },
    ): Promise<{ body: ReadableStream | null; etag?: string; contentLength?: number }> {
      const command = new GetObjectCommand({ Bucket: bucket, Key: key });
      const response = await s3.send(command, {
        abortSignal: options?.signal ?? AbortSignal.timeout(R2_READ_TIMEOUT_MS),
      });
      return {
        body: (response.Body as ReadableStream | undefined) ?? null,
        etag: response.ETag ?? undefined,
        contentLength: response.ContentLength ?? undefined,
      };
    },

    async putObject(
      key: string,
      body: string | Uint8Array | ReadableStream<Uint8Array>,
      options?: { signal?: AbortSignal; contentLength?: number },
    ): Promise<{ etag?: string }> {
      // The SDK's checksum middleware cannot hash a web stream or a stream of unknown length.
      if (body instanceof ReadableStream && options?.contentLength === undefined) {
        throw new Error("Streaming uploads require a content length");
      }
      const command = new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body instanceof ReadableStream ? Readable.fromWeb(body as NodeWebReadableStream<Uint8Array>) : body,
        ...(options?.contentLength !== undefined ? { ContentLength: options.contentLength } : {}),
      });
      const response = await s3.send(command, {
        abortSignal: options?.signal ?? AbortSignal.timeout(R2_WRITE_TIMEOUT_MS),
      });
      return { etag: response.ETag ?? undefined };
    },

    async headObject(
      key: string,
      options?: { signal?: AbortSignal },
    ): Promise<{ exists: boolean; etag?: string }> {
      const command = new HeadObjectCommand({ Bucket: bucket, Key: key });
      try {
        const response = await s3.send(command, {
          abortSignal: options?.signal ?? AbortSignal.timeout(R2_READ_TIMEOUT_MS),
        });
        return { exists: true, etag: response.ETag ?? undefined };
      } catch (error: unknown) {
        const providerError = error as {
          name?: string;
          $metadata?: { httpStatusCode?: number };
        };
        if (
          providerError.name === "NoSuchKey" ||
          providerError.name === "NotFound" ||
          providerError.$metadata?.httpStatusCode === 404
        ) {
          return { exists: false };
        }
        throw error;
      }
    },

    async deleteObject(
      key: string,
      options?: { signal?: AbortSignal },
    ): Promise<void> {
      const command = new DeleteObjectCommand({ Bucket: bucket, Key: key });
      await s3.send(command, {
        abortSignal: options?.signal ?? AbortSignal.timeout(R2_WRITE_TIMEOUT_MS),
      });
    },

    async listObjects(
      prefix: string,
      options?: { cursor?: string; signal?: AbortSignal },
    ): Promise<{ objects: { key: string; lastModified: Date | null }[]; nextCursor: string | null }> {
      const command = new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        MaxKeys: 500,
        ...(options?.cursor ? { ContinuationToken: options.cursor } : {}),
      });
      const response = await s3.send(command, {
        abortSignal: options?.signal ?? AbortSignal.timeout(R2_READ_TIMEOUT_MS),
      });
      // A truncated page without a continuation token cannot be resumed: say so instead of
      // reporting a complete listing.
      if (response.IsTruncated && !response.NextContinuationToken) {
        throw new Error("R2 listing incomplete");
      }
      const objects: { key: string; lastModified: Date | null }[] = [];
      for (const entry of response.Contents ?? []) {
        if (entry.Key) objects.push({ key: entry.Key, lastModified: entry.LastModified ?? null });
      }
      return { objects, nextCursor: response.IsTruncated ? response.NextContinuationToken ?? null : null };
    },

    destroy(): void {
      s3.destroy();
      if (presignS3 !== s3) presignS3.destroy();
    },
  };
}

export { buildFileKey, buildManifestKey } from "./r2-keys.js";
