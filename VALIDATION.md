# Validation — 21 September 2026

## Passing checks

- TypeScript typecheck and Vite production build.
- Rust backend compilation and 10 regression tests, using isolated temporary catalogs.
- Native ImageIO JPEG/HEIC/PNG thumbnails and AVFoundation MOV posters, including fallback when ImageIO recognizes a container but cannot produce a thumbnail.
- Native Trash smoke test moved an explicitly created disposable test file to macOS Trash. A sandbox-denied attempt left the file in place. No personal source file was used.
- Tauri packaged a runnable development `.app` bundle. Startup with a temporary empty catalog remained alive with an empty error log; the test process was then closed.
- Browser fixture checks: three views, independent Print and Keep, screenshot filtering, batch decisions, explicit Trash manifest, Print keyboard shortcut, undo, and arrow navigation. Visual layout was inspected at the browser's desktop viewport. Browser fixtures deliberately do not execute disk operations.
- Rust formatting check.

## Measurements

These measurements describe small synthetic fixtures on this Mac, **not a 1 TB portable SSD benchmark**.

| Check | Observation |
|---|---|
| Inventory of 204 synthetic files | About 271 ms |
| First catalog page of 72 entries | About 5.1 ms; excludes thumbnail rendering |
| Empty app process after 3 seconds | 1.5% CPU, 118,896 KB RSS |
| Empty app process after 6 seconds | 0.4% CPU, 119,152 KB RSS |
| Cached-preview source access | Cached preview still returned after the fixture original was removed |
| Catalog edits and source writes | Source file fingerprint unchanged after inventory/tag/review actions |

CPU/RSS samples are brief process-level observations from the development build. They exclude separate WebKit processes and do not establish battery-life, thermal, or sustained idle performance. No disk-byte tracing was performed. The cached/offline test verifies that a cache hit does not require the original to remain accessible.

## Hardware-specific checks still needed

- Real portable-drive disconnect/remount behavior and native Trash on that drive's filesystem. Tests simulate disconnection, identity mismatch, path relinking, and changed files; no portable SSD was mounted during development.
- A representative sample of the user's actual Fujifilm RAW files and differently named Live Photo pairs. Unsupported decoders show a fallback; same-stem media companions are explicitly listed in Trash review.
- Sustained CPU, total process-tree memory, temperature, battery drain, and first-grid latency on the actual collection. No zero-heat or zero-wear claim is made.
- Physical storage-device failure cannot be diagnosed or prevented by this application.

The full fixture suite needs normal macOS media-decoder permissions. Restricted command sandboxes can deny VideoToolbox/system-information access even though application decoding works normally.
