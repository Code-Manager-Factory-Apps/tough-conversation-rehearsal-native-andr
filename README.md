# Tough Conversation Rehearsal

An offline-first practice space for preparing difficult conversations. The other person is a built-in simulation, not a live AI or a prediction of how a real person will respond.

## Browser and qualification checks

From this directory, install the app dependencies and Playwright's Chromium once:

```sh
npm ci
npm install --no-save --package-lock=false @playwright/test
npx playwright install chromium
```

`@playwright/test` must be added to the shared development manifest before the harness is published. Then run:

```sh
npm run build
npm test
node scripts/security-regression.mjs
npx playwright test -c playwright.config.ts
```

The Playwright journey explicitly leaves `window.__TAURI_INTERNALS__` absent, records every request outside the local Vite origin, completes eight replies, and checks local browser persistence. `e2e/fixtures/sample-transcript.json` is original fictional fixture data. See [qualification and release evidence](docs/qualification.md) for current results and handoff requirements.

## Native packaging

Prerequisites: Node.js/npm, Rust stable with the targets for the platform being built, and the platform SDK/toolchain listed in the [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/). Install JS dependencies with `npm ci`; install Rust dependencies from `src-tauri/Cargo.toml` once that host is present.

Typical Tauri v2 packaging commands (run from `app/` after the host and CLI are integrated):

```sh
npx tauri android init
npx tauri android build --apk
npx tauri android build --aab
npx tauri ios init
npx tauri ios build
npx tauri build --bundles app,dmg       # macOS
npx tauri build --bundles nsis,msi      # Windows
```

Android needs Android Studio/SDK and a JDK. iOS needs macOS, Xcode, and Apple signing setup for distribution. macOS and Windows installers must be built and smoke-tested on their respective operating systems. The current lane does not contain `src-tauri/`, so these commands are handoff guidance, not evidence of successful native builds.
