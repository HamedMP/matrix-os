/** The person has not let Matrix OS use the camera; taking a photo needs it allowed in Settings. */
export class CameraPermissionError extends Error {
  constructor() {
    super("Camera not allowed");
    this.name = "CameraPermissionError";
  }
}
