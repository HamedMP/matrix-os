import { maxImageBytes } from "@mos/contracts";
import { dismissToast, toast } from "@mos/ui/lib/toast";

export const quotePath = (path: string) => "'" + path.replaceAll("'", "'\\''") + "' ";

const imageFile = (data: DataTransfer | null) =>
  Array.from(data?.files ?? []).find((file) => file.type.startsWith("image/"));

export const receiveImages = (element: HTMLElement, save: (file: File) => Promise<void>) => {
  const upload = async (file: File) => {
    if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type) || !file.size || file.size > maxImageBytes) {
      toast({ title: "Can’t paste this image", body: "Use a PNG, JPEG, GIF or WebP up to 8 MB.", tone: "failed" });
      return;
    }
    const progress = toast({ title: "Sending image to the terminal…", durationMs: 0 });
    try {
      await save(file);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      toast({
        title: "Couldn’t paste the image",
        body: "Check the terminal connection and paste again with ⌘V.",
        tone: "failed",
      });
    } finally {
      dismissToast(progress);
    }
  };
  const paste = (event: ClipboardEvent) => {
    const image = imageFile(event.clipboardData);
    if (!image) return;
    event.preventDefault();
    event.stopPropagation();
    void upload(image);
  };
  const over = (event: DragEvent) => {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
  };
  const drop = (event: DragEvent) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    const image = imageFile(event.dataTransfer);
    if (image) void upload(image);
  };
  element.addEventListener("paste", paste, true);
  element.addEventListener("dragover", over);
  element.addEventListener("drop", drop, true);
  return () => {
    element.removeEventListener("paste", paste, true);
    element.removeEventListener("dragover", over);
    element.removeEventListener("drop", drop, true);
  };
};
