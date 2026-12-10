import { create } from "zustand";
import { useShellOrganizationsFor } from "./useShellOrganizations";

// This choice lives for the current page, including Settings and Team remounts.
const usePreviewState = create(() => ({ selectedId: null as string | null, revision: 0 }));

export function isLocalOrganizationPreview(userId: string | null | undefined, organizationId: string | null | undefined) {
  return !userId && !organizationId && typeof document !== "undefined"
    && document.documentElement.dataset.matrixDevOwnerInventory === "1"
    && ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
}

export function selectPreviewOrganization(organizationId: string) {
  usePreviewState.setState({ selectedId: organizationId });
}

export function refreshPreviewDirectory() {
  usePreviewState.setState(({ revision }) => ({ revision: revision + 1 }));
}

export function useDirectoryWithLocalPreview(
  preview: boolean, autoSelect: "first" | "only", accountId: string | null = null, refreshKey = 0,
) {
  const choice = usePreviewState((state) => preview ? state : null);
  const scope = preview ? "local-preview-directory" : accountId;
  const listing = useShellOrganizationsFor(scope, choice?.revision ?? refreshKey);
  const rows = choice && listing.state === "loaded" && listing.complete ? listing.organizations : [];
  const selected = rows.find((org) => org.organizationId === choice?.selectedId);
  const defaultOrganization = autoSelect === "first" || rows.length === 1 ? rows[0] : null;
  return { listing, previewOrganization: selected ?? defaultOrganization ?? null, scope };
}
