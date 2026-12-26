use serde::{Deserialize, Serialize};
use tauri::Manager;

const MAX_QR_IMAGE_BYTES: usize = 5 * 1024 * 1024; // 5 MiB cap for local QR image import
const MAX_PURPOSE_LEN: usize = 64;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeCapabilities {
    pub camera_scan: bool,
    pub image_import: bool,
    pub local_persistence: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub runtime: &'static str,
    pub platform: &'static str,
    pub is_mobile: bool,
    pub app_version: String,
    pub bundle_identifier: &'static str,
    pub capabilities: RuntimeCapabilities,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraPurposeRequest {
    pub purpose: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CameraGuidance {
    pub purpose: String,
    pub prompt: &'static str,
    pub fallback_available: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QrImageValidationRequest {
    pub mime_type: String,
    pub byte_length: usize,
    pub header_bytes: Vec<u8>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QrImageValidationResult {
    pub accepted: bool,
    pub detected_format: &'static str,
}

fn current_platform() -> (&'static str, bool) {
    #[cfg(target_os = "android")]
    {
        ("android", true)
    }
    #[cfg(target_os = "ios")]
    {
        ("ios", true)
    }
    #[cfg(target_os = "macos")]
    {
        ("macos", false)
    }
    #[cfg(target_os = "windows")]
    {
        ("windows", false)
    }
    #[cfg(target_os = "linux")]
    {
        ("linux", false)
    }
    #[cfg(not(any(
        target_os = "android",
        target_os = "ios",
        target_os = "macos",
        target_os = "windows",
        target_os = "linux"
    )))]
    {
        ("unknown", false)
    }
}

pub fn build_runtime_info(app_version: String) -> RuntimeInfo {
    let (platform, is_mobile) = current_platform();
    RuntimeInfo {
        runtime: "tauri",
        platform,
        is_mobile,
        app_version,
        bundle_identifier: "app.talkitthrough.rehearsal",
        capabilities: RuntimeCapabilities {
            camera_scan: true,
            image_import: true,
            local_persistence: true,
        },
    }
}

/// Validates a camera purpose string in Rust before returning usage guidance.
pub fn validate_camera_purpose_input(purpose: &str) -> Result<CameraGuidance, String> {
    let trimmed = purpose.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_PURPOSE_LEN {
        return Err("Camera purpose must be between 1 and 64 characters.".to_string());
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Camera purpose contains unsupported characters.".to_string());
    }

    match trimmed {
        "qr-pairing" | "qr_pairing" => Ok(CameraGuidance {
            purpose: "qr-pairing".to_string(),
            prompt: "Camera access is used only while scanning a friend's pairing QR code. You can also import a saved QR image.",
            fallback_available: true,
        }),
        _ => Err("Unsupported camera purpose.".to_string()),
    }
}

/// Validates local QR image metadata and magic bytes before decoding in the webview.
pub fn validate_qr_image_input(req: &QrImageValidationRequest) -> Result<QrImageValidationResult, String> {
    if req.byte_length == 0 || req.byte_length > MAX_QR_IMAGE_BYTES {
        return Err("Image size must be between 1 byte and 5 MiB.".to_string());
    }

    let allowed_mime = matches!(
        req.mime_type.as_str(),
        "image/png" | "image/jpeg" | "image/webp"
    );
    if !allowed_mime {
        return Err("Only PNG, JPEG, and WebP images are supported.".to_string());
    }

    let header = &req.header_bytes;
    let is_png = header.len() >= 8 && header[..8] == [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    let is_jpeg = header.len() >= 3 && header[..3] == [0xFF, 0xD8, 0xFF];
    let is_webp = header.len() >= 12 && &header[..4] == b"RIFF" && &header[8..12] == b"WEBP";

    let detected_format = if is_png {
        "png"
    } else if is_jpeg {
        "jpeg"
    } else if is_webp {
        "webp"
    } else {
        return Err("Image header does not match PNG, JPEG, or WebP.".to_string());
    };

    Ok(QrImageValidationResult {
        accepted: true,
        detected_format,
    })
}

#[tauri::command]
fn get_runtime_info(app: tauri::AppHandle) -> RuntimeInfo {
    let version = app.package_info().version.to_string();
    build_runtime_info(version)
}

#[tauri::command]
fn validate_camera_purpose(request: CameraPurposeRequest) -> Result<CameraGuidance, String> {
    validate_camera_purpose_input(&request.purpose)
}

#[tauri::command]
fn validate_qr_image(request: QrImageValidationRequest) -> Result<QrImageValidationResult, String> {
    validate_qr_image_input(&request)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            // Ensure the main window is focused on desktop startup without granting extra navigation scopes.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_title("Talk it through");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_runtime_info,
            validate_camera_purpose,
            validate_qr_image
        ])
        .run(tauri::generate_context!())
        .expect("error while running Talk it through");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runtime_info_exposes_minimal_capabilities() {
        let info = build_runtime_info("0.1.0".to_string());
        assert_eq!(info.runtime, "tauri");
        assert_eq!(info.bundle_identifier, "app.talkitthrough.rehearsal");
        assert!(info.capabilities.image_import);
        assert!(info.capabilities.local_persistence);
    }

    #[test]
    fn camera_purpose_rejects_invalid_and_accepts_qr_pairing() {
        assert!(validate_camera_purpose_input("").is_err());
        assert!(validate_camera_purpose_input("../etc/passwd").is_err());
        assert!(validate_camera_purpose_input("arbitrary-purpose").is_err());
        let ok = validate_camera_purpose_input("qr-pairing").expect("qr-pairing should succeed");
        assert!(ok.fallback_available);
        assert_eq!(ok.purpose, "qr-pairing");
    }

    #[test]
    fn qr_image_validation_checks_size_mime_and_magic_bytes() {
        let valid_png = QrImageValidationRequest {
            mime_type: "image/png".to_string(),
            byte_length: 1024,
            header_bytes: vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A],
        };
        assert_eq!(
            validate_qr_image_input(&valid_png).unwrap().detected_format,
            "png"
        );

        let oversized = QrImageValidationRequest {
            mime_type: "image/png".to_string(),
            byte_length: MAX_QR_IMAGE_BYTES + 1,
            header_bytes: vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A],
        };
        assert!(validate_qr_image_input(&oversized).is_err());

        let spoofed_mime = QrImageValidationRequest {
            mime_type: "image/png".to_string(),
            byte_length: 256,
            header_bytes: b"<svg></svg>".to_vec(),
        };
        assert!(validate_qr_image_input(&spoofed_mime).is_err());
    }
}
