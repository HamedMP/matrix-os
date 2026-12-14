import type { AppError, AppIntegration, AppSharing, InstalledApp, StoreApp } from "@mos/client";
import { AppIcon } from "@mos/ui/components/app-icon";
import { AppWindow, Folder, Laptop, NotebookPen, Settings, SquareTerminal } from "lucide-react";

const icons = {
  computers: Laptop,
  files: Folder,
  notes: NotebookPen,
  settings: Settings,
  terminal: SquareTerminal,
} as const;

type IconApp = InstalledApp | StoreApp;

export const AppArtwork = ({ app, small = false }: { readonly app: IconApp; readonly small?: boolean }) => {
  if ("kind" in app) {
    if (app.kind === "folder") return <AppWindow aria-hidden="true" className={small ? "size-4" : "size-6"} />;
    if (small) {
      const Icon = icons[app.id];
      return <Icon aria-hidden="true" />;
    }
  }
  return <AppIcon name={app.id} />;
};

export const integrationCopy: Readonly<Record<AppIntegration, { readonly name: string; readonly access: string }>> = {
  files: { name: "Files", access: "Read and manage files in your home folder through Matrix Files." },
  terminals: { name: "Terminal", access: "Run commands as you on this computer when you open a terminal." },
};

export const sharingLabel = (sharing: AppSharing) => {
  switch (sharing.kind) {
    case "personal":
      return "Only you";
    case "organization":
      return sharing.name;
    case "shared":
      return sharing.by;
  }
};

const errors: Readonly<Record<AppError, string>> = {
  invalid: "Check the app and computer selection.",
  offline: "The selected computer is offline. Reconnect it and try again.",
  unavailable: "This app’s runtime is unavailable on the selected computer.",
  "not-found": "This app is no longer installed on the selected computer.",
  "invalid-folder": "Choose a folder in your home directory with a self-contained index.html file.",
  limit: "The app list is full. Uninstall an app and try again.",
  failed: "Matrix couldn’t finish the request. Try again.",
};

export const appErrorCopy = (error: AppError) => errors[error];

export const lastOpenedLabel = (date: string | null) => {
  if (!date) return "—";
  const when = new Date(date);
  const elapsed = (Date.now() - when.valueOf()) / 60_000;
  if (elapsed < 1) return "Just now";
  if (elapsed < 60) return `${Math.floor(elapsed)}m`;
  if (elapsed < 24 * 60) return `${Math.floor(elapsed / 60)}h`;
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(when);
};
