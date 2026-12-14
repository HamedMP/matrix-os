import { bundledWallpapers, type DesktopWallpaper } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { FileButton } from "@mos/ui/components/file-button";
import { Kbd } from "@mos/ui/components/kbd";
import { SettingSection } from "@mos/ui/components/setting-row";
import { WallpaperTile } from "@mos/ui/components/wallpaper-tile";
import { ImagePlus } from "lucide-react";
import { useRef, useState } from "react";

import { settingAnchor } from "../settings/pages";
import { useDesktopPreferences } from "./preferences";
import { wallpaperData } from "./wallpaper-image";

const labels = ["Dawn", "Dusk", "Night", "Lake", "Light", "Bliss", "Bloom"];

export const wallpaperUrl = (wallpaper: DesktopWallpaper): string | undefined => {
  if (wallpaper.kind === "bundled") return `${import.meta.env.BASE_URL}wallpapers/${wallpaper.name}`;
  if (wallpaper.kind === "photo") return wallpaper.url;
  return undefined;
};

export const WallpaperSettings = () => {
  const { desktop, update } = useDesktopPreferences();
  const importing = useRef(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const pick = async (file?: File) => {
    if (importing.current) return;
    importing.current = true;
    setBusy(true);
    setProblem("");
    try {
      const chosen = file ?? (await window.matrixDesktop?.chooseWallpaperPhoto());
      if (!chosen || ("status" in chosen && chosen.status === "cancelled")) return;
      if ("status" in chosen && chosen.status !== "chosen") {
        setProblem(
          chosen.status === "invalid"
            ? "Choose a JPEG, PNG or WebP photo up to 10 MB."
            : "Could not open the photo. Try again.",
        );
        return;
      }
      const url = await wallpaperData(chosen instanceof File ? chosen : chosen.bytes);
      if (!update({ wallpaper: { kind: "photo", url } })) setProblem("Could not keep this photo. Try again.");
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      setProblem("Could not use this photo. Choose a readable JPEG, PNG or WebP image up to 10 MB.");
    } finally {
      importing.current = false;
      setBusy(false);
    }
  };
  const choose = (wallpaper: DesktopWallpaper) => {
    setProblem("");
    update({ wallpaper });
  };
  const wallpaper = desktop.wallpaper;
  return (
    <SettingSection
      id={settingAnchor("appearance", "wallpaper")}
      title="Wallpaper"
      actions={
        window.matrixDesktop ? (
          <Button onClick={() => void pick()} disabled={busy}>
            <ImagePlus />
            {busy ? "Opening photo…" : "Choose a photo…"}
            <Kbd>↵</Kbd>
          </Button>
        ) : busy ? null : (
          <span className="flex items-center gap-1">
            <FileButton
              accept="image/jpeg,image/png,image/webp"
              icon={<ImagePlus />}
              onFile={(file) => void pick(file)}
            >
              Choose a photo…
            </FileButton>
            <Kbd>↵</Kbd>
          </span>
        )
      }
    >
      <div className="grid grid-cols-2 gap-2 @min-xs:grid-cols-3">
        <WallpaperTile
          label="Matrix gradient"
          selected={wallpaper.kind === "calm"}
          disabled={busy}
          onClick={() => choose({ kind: "calm" })}
        />
        {bundledWallpapers.map((name, index) => {
          const option = { kind: "bundled", name } as const;
          return (
            <WallpaperTile
              key={name}
              label={labels[index] ?? name}
              url={wallpaperUrl(option)}
              selected={wallpaper.kind === "bundled" && wallpaper.name === name}
              disabled={busy}
              onClick={() => choose(option)}
            />
          );
        })}
        {wallpaper.kind === "photo" ? (
          <WallpaperTile
            label="Your photo"
            url={wallpaper.url}
            selected
            onClick={() => choose(wallpaper)}
            disabled={busy}
          />
        ) : null}
      </div>
      {busy ? (
        <p role="status" className="text-small text-muted-foreground">
          Preparing your photo…
        </p>
      ) : null}
      {problem ? (
        <p role="alert" className="text-small text-destructive">
          {problem}
        </p>
      ) : null}
    </SettingSection>
  );
};
