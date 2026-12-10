"use client";

/** Shown in place of the app frame until the computer has settled the app (Figma: My apps' note). */
export function AppPublicationPending() {
  return (
    <div role="status" className="flex h-full w-full flex-col items-center justify-center gap-2 p-8 text-center">
      <p className="text-sm font-medium">Finishing the install</p>
      <p className="max-w-sm text-xs text-muted-foreground">This app opens once this computer confirms its install or update.</p>
    </div>
  );
}
