import { invokeNative, isTauriRuntime } from "./runtime";

export const MAX_QR_IMAGE_BYTES = 5 * 1024 * 1024;

export type CameraAccessStatus = "granted" | "denied" | "unavailable";

export interface CameraGuidance {
  purpose: string;
  prompt: string;
  fallbackAvailable: boolean;
}

export interface CameraAccessResult {
  status: CameraAccessStatus;
  stream: MediaStream | null;
  fallbackAvailable: true;
  message: string;
  stop: () => void;
}

export interface QrImageValidationResult {
  accepted: boolean;
  detectedFormat: "png" | "jpeg" | "webp";
}

function noop(): void {
  // No-op cleanup when no active camera stream exists.
}

function stopStream(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

/**
 * Requests short-lived camera access for QR pairing.
 * If camera access is denied or unavailable, returns a non-throwing result
 * with fallbackAvailable: true so local QR image import remains available.
 */
export async function requestCameraStream(options: {
  facingMode?: "environment" | "user";
} = {}): Promise<CameraAccessResult> {
  if (isTauriRuntime()) {
    await invokeNative<CameraGuidance>("validate_camera_purpose", {
      request: { purpose: "qr-pairing" },
    });
  }

  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== "function"
  ) {
    return {
      status: "unavailable",
      stream: null,
      fallbackAvailable: true,
      message: "Camera scanning is unavailable on this device. You can import a saved QR image instead.",
      stop: noop,
    };
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: options.facingMode ?? "environment" },
      audio: false,
    });
    return {
      status: "granted",
      stream,
      fallbackAvailable: true,
      message: "Camera ready for QR scanning.",
      stop: () => stopStream(stream),
    };
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    const denied = name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError";
    return {
      status: denied ? "denied" : "unavailable",
      stream: null,
      fallbackAvailable: true,
      message: denied
        ? "Camera access was declined. You can still import a QR image from your device."
        : "No usable camera was found. You can still import a QR image from your device.",
      stop: noop,
    };
  }
}

function detectImageFormat(bytes: Uint8Array): "png" | "jpeg" | "webp" | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "webp";
  }
  return null;
}

/**
 * Validates a locally selected QR image (PNG, JPEG, or WebP) up to 5 MiB.
 * Remains available regardless of camera permission state.
 */
export async function validateLocalQrImage(
  file: Blob,
  mimeTypeOverride?: string,
): Promise<QrImageValidationResult> {
  if (file.size <= 0 || file.size > MAX_QR_IMAGE_BYTES) {
    throw new Error("Image size must be between 1 byte and 5 MiB.");
  }

  const mimeType = (mimeTypeOverride ?? file.type ?? "").toLowerCase();
  if (mimeType !== "image/png" && mimeType !== "image/jpeg" && mimeType !== "image/webp") {
    throw new Error("Only PNG, JPEG, and WebP images are supported.");
  }

  const headerSlice = file.slice(0, 16);
  const headerBytes = new Uint8Array(await headerSlice.arrayBuffer());
  const detectedFormat = detectImageFormat(headerBytes);
  if (!detectedFormat) {
    throw new Error("Image header does not match PNG, JPEG, or WebP.");
  }

  if (isTauriRuntime()) {
    const nativeResult = await invokeNative<QrImageValidationResult>("validate_qr_image", {
      request: {
        mimeType,
        byteLength: file.size,
        headerBytes: Array.from(headerBytes),
      },
    });
    if (nativeResult) {
      return nativeResult;
    }
  }

  return {
    accepted: true,
    detectedFormat,
  };
}
