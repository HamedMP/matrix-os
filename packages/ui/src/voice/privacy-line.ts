/**
 * HR-1: the privacy line follows the real pipeline. It says "on your computer" only
 * when the input engine is on-device; otherwise it names the cloud.
 */
export function voicePrivacyLine(audioLocality: "on_device" | "cloud"): string {
  return audioLocality === "on_device"
    ? "Your voice is turned into text on your computer. Nothing is recorded."
    : "Your voice is turned into text by Matrix's speech service in the cloud. Matrix keeps no audio.";
}

/** The C1/C2 header badge. */
export function voiceProcessingBadge(audioLocality: "on_device" | "cloud"): string {
  return audioLocality === "on_device" ? "Processing on your computer" : "Processing in the cloud";
}
