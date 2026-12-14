import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from "electron";
import { maxWallpaperPhotoBytes, wallpaperImageType, wallpaperPhotoChannel, type WallpaperPhoto } from "@mos/contracts";

const readPhoto = async (path: string): Promise<WallpaperPhoto> => {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size === 0 || stat.size > maxWallpaperPhotoBytes) return { status: "invalid" };
    const buffer = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    const bytes = buffer.subarray(0, offset);
    return offset === stat.size && wallpaperImageType(bytes)
      ? { status: "chosen", bytes: new Uint8Array(bytes) }
      : { status: "invalid" };
  } finally {
    await file.close();
  }
};

export const registerWallpaperPhoto = (trustedSender: (event: IpcMainInvokeEvent) => boolean) => {
  let choosing = false;
  ipcMain.handle(wallpaperPhotoChannel, async (event, ...args: unknown[]): Promise<WallpaperPhoto> => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner || !trustedSender(event) || args.length !== 0 || choosing) return { status: "failed" };
    choosing = true;
    try {
      const result = await dialog.showOpenDialog(owner, {
        title: "Choose a photo",
        properties: ["openFile"],
        filters: [{ name: "Photos", extensions: ["jpg", "jpeg", "png", "webp"] }],
      });
      const path = result.filePaths[0];
      return result.canceled || !path ? { status: "cancelled" } : await readPhoto(path);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return { status: "failed" };
    } finally {
      choosing = false;
    }
  });
};
