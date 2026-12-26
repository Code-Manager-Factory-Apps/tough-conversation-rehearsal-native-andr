export interface RuntimeCapabilities {
  cameraScan: boolean;
  imageImport: boolean;
  localPersistence: boolean;
}

export interface RuntimeInfo {
  runtime: "tauri" | "web";
  platform: string;
  isMobile: boolean;
  appVersion: string;
  bundleIdentifier: string;
  capabilities: RuntimeCapabilities;
}

interface TauriInternals {
  invoke: <T = unknown>(command: string, args?: Record<string, unknown>) => Promise<T>;
}

type TauriWindow = Window & {
  __TAURI_INTERNALS__?: TauriInternals;
};

/**
 * Returns true only when running inside a Tauri v2 webview host.
 * Web builds must never import native Tauri modules.
 */
export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * Invokes a scoped Tauri command when running in the native host,
 * returning null on standalone web builds.
 */
export async function invokeNative<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const internals = (window as TauriWindow).__TAURI_INTERNALS__;
  if (!internals || typeof internals.invoke !== "function") {
    return null;
  }
  return internals.invoke<T>(command, args);
}

function detectWebMobile(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

function hasWebCameraApi(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices !== "undefined" &&
    typeof navigator.mediaDevices.getUserMedia === "function"
  );
}

/**
 * Returns runtime capabilities for either the native Tauri host or standalone Web.
 */
export async function getRuntimeInfo(): Promise<RuntimeInfo> {
  const nativeInfo = await invokeNative<RuntimeInfo>("get_runtime_info");
  if (nativeInfo) {
    return nativeInfo;
  }

  return {
    runtime: "web",
    platform: "browser",
    isMobile: detectWebMobile(),
    appVersion: "0.1.0",
    bundleIdentifier: "app.talkitthrough.rehearsal",
    capabilities: {
      cameraScan: hasWebCameraApi(),
      imageImport: true,
      localPersistence: true,
    },
  };
}
