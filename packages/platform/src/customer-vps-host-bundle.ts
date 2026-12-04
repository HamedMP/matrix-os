import type { HostBundleReleaseRecord, PlatformDB } from './db.js';
import {
  getHostBundleRelease,
  getHostBundleReleaseByChannel,
} from './db.js';
import type { CustomerVpsConfig } from './customer-vps-config.js';
import { CustomerVpsError, logCustomerVpsError } from './customer-vps-errors.js';
import { resolvePinnedPreviewTestSnapshotBundle } from './golden-snapshot-preview-test.js';
import { hostBundleSupportsImage } from './host-bundle-supported-images.js';

const HOST_BUNDLE_CHANNELS = new Set(['stable', 'canary', 'beta', 'dev']);

export interface HostBundleRef {
  imageVersion: string;
  hostBundleUrl: string;
  sha256?: string | null;
}

function tryPinHostBundleUrlForImageVersion(
  config: CustomerVpsConfig,
  imageVersion: string,
): string | undefined {
  const currentSegment = `/system-bundles/${encodeURIComponent(config.imageVersion)}/`;
  const url = new URL(config.hostBundleUrl);
  if (!url.pathname.includes(currentSegment)) return undefined;
  const pinnedSegment = `/system-bundles/${encodeURIComponent(imageVersion)}/`;
  url.pathname = url.pathname.replaceAll(currentSegment, pinnedSegment);
  return url.toString();
}

export function hostBundleUrlForImageVersion(
  config: CustomerVpsConfig,
  imageVersion: string,
): string {
  const pinnedUrl = tryPinHostBundleUrlForImageVersion(config, imageVersion);
  if (pinnedUrl) return pinnedUrl;
  // Defensive fallback for future URL-template changes. The current generated
  // URL always contains the encoded image-version segment above.
  const url = new URL(config.hostBundleUrl);
  url.pathname = `/system-bundles/${encodeURIComponent(imageVersion)}/matrix-host-bundle.tar.gz`;
  return url.toString();
}

/**
 * Resolves the host bundle a new server will install and refuses, before any
 * provider server exists, a bundle that does not declare support for the
 * configured clean base image. A bundle without a release row counts as
 * Ubuntu 24.04 only, so 24.04 keeps every existing fallback.
 */
export async function resolveHostBundleRef(
  db: PlatformDB,
  config: CustomerVpsConfig,
  previewTestSnapshotId?: string,
  previewBundleVersion?: string,
): Promise<HostBundleRef> {
  const { ref, release } = await resolveHostBundleRelease(
    db, config, previewTestSnapshotId, previewBundleVersion,
  );
  assertReleaseSupportsImage(release, config.image, ref.imageVersion);
  return ref;
}

/** The host bundle a provider create installs and the base image it boots. */
export interface ServerCreateImage {
  bundleVersion: string;
  baseImage: string;
}

/**
 * Checks the exact pair going into one provider create. Durable jobs keep the
 * bundle they resolved, but the server boots the image configured when the job
 * runs, so a resolve-time check alone can pair an old bundle with a new image.
 */
export async function assertHostBundleSupportsServerImage(
  db: PlatformDB,
  target: ServerCreateImage,
): Promise<void> {
  const release = await getHostBundleRelease(db, target.bundleVersion);
  assertReleaseSupportsImage(release, target.baseImage, target.bundleVersion);
}

function assertReleaseSupportsImage(
  release: HostBundleReleaseRecord | undefined,
  image: string,
  bundleVersion: string,
): void {
  if (hostBundleSupportsImage(release, image)) return;
  logCustomerVpsError(
    `host bundle does not support base image image=${image} bundle=${bundleVersion}`,
    new Error(release
      ? `release supports ${release.supportedImages.join(',')}`
      : 'no release row records the bundle\'s supported images'),
  );
  throw new CustomerVpsError(409, 'invalid_state', 'Provisioning unavailable');
}

async function resolveHostBundleRelease(
  db: PlatformDB,
  config: CustomerVpsConfig,
  previewTestSnapshotId?: string,
  previewBundleVersion?: string,
): Promise<{ ref: HostBundleRef; release: HostBundleReleaseRecord | undefined }> {
  if (previewTestSnapshotId) {
    const ref = await resolvePinnedPreviewTestSnapshotBundle({
      db,
      snapshotId: previewTestSnapshotId,
      currentBundleVersion: config.imageVersion,
      currentBundleUrl: config.hostBundleUrl,
    });
    return { ref, release: await getHostBundleRelease(db, ref.imageVersion) };
  }
  if (previewBundleVersion) {
    const release = await getHostBundleRelease(db, previewBundleVersion);
    if (!release) {
      throw new CustomerVpsError(409, 'invalid_state', 'Provisioning unavailable');
    }
    return {
      ref: {
        imageVersion: release.version,
        hostBundleUrl: hostBundleUrlForImageVersion(config, release.version),
        sha256: release.sha256,
      },
      release,
    };
  }
  if (config.hostBundleUrlOverride || !HOST_BUNDLE_CHANNELS.has(config.imageVersion)) {
    const release = await getHostBundleRelease(db, config.imageVersion);
    return {
      ref: {
        imageVersion: config.imageVersion,
        hostBundleUrl: config.hostBundleUrl,
        sha256: release?.sha256 ?? null,
      },
      release,
    };
  }

  const release = await getHostBundleReleaseByChannel(db, config.imageVersion);
  if (!release) {
    logCustomerVpsError(
      `host bundle channel missing release channel=${config.imageVersion}`,
      new Error('falling back to configured host bundle URL without immutable version pin'),
    );
    return {
      ref: { imageVersion: config.imageVersion, hostBundleUrl: config.hostBundleUrl, sha256: null },
      release: undefined,
    };
  }

  return {
    ref: {
      imageVersion: release.version,
      hostBundleUrl: hostBundleUrlForImageVersion(config, release.version),
      sha256: release.sha256,
    },
    release,
  };
}
