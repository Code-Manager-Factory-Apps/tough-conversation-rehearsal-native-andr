# Cross-platform qualification and release handoff

Updated 27 December 2026. Evidence below describes this slice-11 worktree only. Record the commit SHA, artifact checksum, tester, OS/device model, and date when rerunning in the integrated release tree.

## Automated evidence in this lane

| Check | Result | Evidence |
| --- | --- | --- |
| TypeScript + Vite production web build | PASS | `npm run build`; generated production bundle successfully. |
| Simulation unit suite | PASS | `npm test`; 8 tests passed. |
| Combined-tree security regression scan | PASS | `node scripts/security-regression.mjs`; 27 source files scanned. Checks for `eval`, HTML-string assignments, hardcoded remote service URLs, likely hardcoded credentials, and unguarded Tauri bridge calls. |
| Standalone browser journey | BLOCKED | `npx playwright test -c playwright.config.ts` runs in Chromium with the native global absent, but fails at the transition into the practice screen. This tree's `main.ts` does not register the feature views; the shell shows its placeholder practice page. The eight-turn, local persistence, and no-external-request assertions therefore remain unverified. |
| Native package build | PENDING | No `app/src-tauri/` exists in this worktree. `rustc`, `cargo`, and `tauri` are installed, but Android/iOS/macOS/Windows targets and host SDKs are not available here. |

The Playwright check observed no external requests before the placeholder transition failed. Treat that as a partial observation, not a successful full-journey local-only qualification. The security scanner is a regression tripwire, not a replacement for a full SAST/dependency audit.

## Per-platform release evidence

| Target | Required package | Install and launch evidence | Current status |
| --- | --- | --- | --- |
| Android | Signed `.apk` for direct install and `.aab` for store distribution | Install APK on a supported physical device, launch offline, complete a practice, force-stop/relaunch and confirm local records persist. | PENDING: no native host, SDK build, APK/AAB, or device available. |
| iOS | Signed `.ipa` (archive/export) | Install on a supported physical iPhone, launch offline, complete a practice, force-quit/relaunch and confirm local records persist. | PENDING: no native host, Xcode, signing identity, IPA, or device available. |
| macOS | `.dmg` and/or signed `.app` bundle | Install on a clean supported Mac, launch, complete a practice, quit/relaunch and confirm local records persist. | PENDING: this Linux host cannot produce or verify a macOS package; no host/package available. |
| Windows | Signed `.msi` and/or `.exe` NSIS installer | Install on a clean supported Windows machine, launch, complete a practice, quit/relaunch and confirm local records persist. | PENDING: no Windows host/package available. |

For every artifact, attach the actual versioned filename, SHA-256, build log, install log or screen recording, launch result, and OS/device details. Do not mark a target qualified from compilation alone.

## Two-device sharing qualification

Status: **PENDING — no two physical devices or integrated sharing implementation in this lane.** A same-browser/BroadcastChannel test does not qualify this requirement. In the integrated build, pair two independently networked devices using the displayed QR flow, verify the shared comparison value on both, share only a selected scenario, import it on device B, and confirm the scenario content and approved-copy disclosure. Repeat with both devices offline using the QR bundle fallback; verify missing-frame recovery, receipt, duplicate replay handling, and unpair. Record device models, OS versions, network condition, result, and redacted evidence.

## Publication verification

Status: **PENDING — nothing has been published from this lane.** After harness publication, verify the public release page exposes all five expected downloadable artifacts (Android APK/AAB, iOS IPA, macOS installer, Windows installer), download each artifact from a clean session, compare checksums with the release manifest, and record URLs plus UTC timestamp. Open the here.now URL in a clean browser with native globals absent; verify the app loads standalone, completes the same practice journey, retains local data after reload, and makes no service requests beyond the site origin. Record URL, timestamp, browser/OS, journey result, and network capture. A missing artifact or unavailable site remains **PENDING/UNAVAILABLE**; do not infer success from a build or deployment log.

## Handoff sequence

1. Integrate the feature view registry and finish the browser journey. Run all four automated checks above and resolve the currently failing Playwright transition.
2. Ensure Playwright is a declared shared dev dependency and the app scripts expose stable `e2e` and `security` commands.
3. Build and install each native package on its target platform, then attach the evidence listed above.
4. Run two-device pairing and both online/offline share paths.
5. After publication, perform the public download and here.now checks and replace each pending status with linked evidence or an explicit unavailable reason.
