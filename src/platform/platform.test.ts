import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getRuntimeInfo,
  invokeNative,
  isTauriRuntime,
  requestCameraStream,
  validateLocalQrImage,
} from "./index";

describe("platform runtime bridge", () => {
  const originalWindow = globalThis.window;
  const originalNavigator = globalThis.navigator;

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "navigator", {
      value: originalNavigator,
      configurable: true,
      writable: true,
    });
  });

  it("reports web runtime and returns null for invokeNative when __TAURI_INTERNALS__ is absent", async () => {
    Object.defineProperty(globalThis, "window", {
      value: {},
      configurable: true,
      writable: true,
    });

    expect(isTauriRuntime()).toBe(false);
    await expect(invokeNative("get_runtime_info")).resolves.toBeNull();

    const info = await getRuntimeInfo();
    expect(info.runtime).toBe("web");
    expect(info.capabilities.imageImport).toBe(true);
    expect(info.capabilities.localPersistence).toBe(true);
  });

  it("delegates to __TAURI_INTERNALS__.invoke when running inside Tauri", async () => {
    const invoke = vi.fn().mockResolvedValue({
      runtime: "tauri",
      platform: "linux",
      isMobile: false,
      appVersion: "0.1.0",
      bundleIdentifier: "app.talkitthrough.rehearsal",
      capabilities: {
        cameraScan: true,
        imageImport: true,
        localPersistence: true,
      },
    });

    Object.defineProperty(globalThis, "window", {
      value: { __TAURI_INTERNALS__: { invoke } },
      configurable: true,
      writable: true,
    });

    expect(isTauriRuntime()).toBe(true);
    const info = await getRuntimeInfo();
    expect(invoke).toHaveBeenCalledWith("get_runtime_info", undefined);
    expect(info.runtime).toBe("tauri");
  });

  it("leaves local QR image import available when camera access is denied", async () => {
    Object.defineProperty(globalThis, "window", {
      value: {},
      configurable: true,
      writable: true,
    });
    const deniedError = new Error("Permission denied");
    deniedError.name = "NotAllowedError";

    Object.defineProperty(globalThis, "navigator", {
      value: {
        mediaDevices: {
          getUserMedia: vi.fn().mockRejectedValue(deniedError),
        },
      },
      configurable: true,
      writable: true,
    });

    const camera = await requestCameraStream();
    expect(camera.status).toBe("denied");
    expect(camera.stream).toBeNull();
    expect(camera.fallbackAvailable).toBe(true);

    const validPng = new Blob(
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])],
      { type: "image/png" },
    );
    const result = await validateLocalQrImage(validPng);
    expect(result).toEqual({ accepted: true, detectedFormat: "png" });
  });

  it("rejects spoofed or unsupported QR image files", async () => {
    Object.defineProperty(globalThis, "window", {
      value: {},
      configurable: true,
      writable: true,
    });

    const spoofed = new Blob([new TextEncoder().encode("<svg></svg>")], {
      type: "image/png",
    });
    await expect(validateLocalQrImage(spoofed)).rejects.toThrow(/header/i);

    const unsupported = new Blob([new Uint8Array([1, 2, 3, 4])], {
      type: "image/svg+xml",
    });
    await expect(validateLocalQrImage(unsupported)).rejects.toThrow(/PNG, JPEG, and WebP/i);
  });
});
