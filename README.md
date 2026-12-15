# Shelf Local

A private macOS organizer for reviewing files in place on portable storage. The main workflow is **Free up space → Review memories → Print collection**.

## Using it

1. Open the built app and choose **Add a folder**. Start with a small folder on the drive. This inventories names, types, and sizes without importing originals.
2. In **Free up space**, sort largest first or explicitly start an exact-duplicate scan on an inventoried folder. Folder totals include descendants. Duplicate groups never automatically pick a file to delete.
3. In **Review memories**, inspect files, select batches, add tags or collections, and mark Keep, Maybe, or Delete candidate. Print is independent of those decisions. Screenshot suggestions use filename and available metadata clues; the inspector allows correction.
4. In **Print collection**, select images and copy originals to a destination folder, or export a CSV file list. These are original-format copies, not converted print-shop JPEGs.
5. **Review Trash batch** shows every affected path, total size, media companions, and Keep/Print flags. Confirming moves the listed files to macOS Trash. Shelf does not empty Trash or claim those bytes have already been reclaimed.

Keyboard: left/right arrows inspect files; K = Keep, M = Maybe, D = Delete candidate, P = toggle Print, Cmd-Z = undo the latest catalog edit. The last view, filters, page, and inspected file are remembered. Undo covers catalog edits, not completed file operations; recover trashed originals through Finder.

For an existing Shelf catalog, add its source folder once to establish source identities and enable cached previews and file operations. Existing tags, ratings, decisions, and digiKam metadata are preserved. The first migration of a populated legacy catalog creates `shelf-before-workbench.db` beside the database.

## Disk activity and recovery

- SQLite catalog, job checkpoints, native helper, operation records, and previews live in `~/Library/Application Support/Shelf Local`. Tags never rewrite originals or create sidecars.
- Previews are generated only for visible tiles or the inspected item, through one queue and one native media worker. The cache is capped at 1 GB; oldest generated previews are evicted, leaving catalog decisions intact. Larger inspection previews are bounded to 1,400 pixels. Video originals open only on request.
- Preview preparation stops while the window is hidden/minimized. No full-library background scan, OCR, face analysis, or similar-photo processing starts automatically.
- Inventory, exact comparison, and file operations run on background workers. Pause/cancel controls checkpoint between files and during chunked comparison/copy. After a restart, interrupted jobs wait for explicit Resume. Disk jobs run one at a time; catalog editing remains available.
- Exact duplicate detection first groups by size, then samples candidates, then compares full bytes. Sample and comparison results are cached against inode, length, and nanosecond modification/change times. No similarity judgment is treated as an exact match.
- Sources are identified by volume UUID. A disconnected drive does not mark the whole library missing. Only a completed, error-free inventory on the expected volume reconciles missing files. Relinking is explicit and validates the same volume and the remaining files.
- Trash validates the whole batch before starting and each file again at action time. Same-stem image/video companions are shown explicitly; differently named Live Photo pairs cannot be inferred reliably. Failures stop a Trash batch and show per-file results; permanent deletion is never a fallback.
- Export checks destination identity and available capacity, copies into hidden staging files, then publishes complete files without overwriting existing names. Recovery cleans owned incomplete staging files and recognizes files published immediately before interruption. A cancelled operation can leave a staging record; failed/interrupted exports can be resumed. Original files remain untouched.

The **Advanced tools** area retains digiKam import, Czkawka comparison, and cropping copies. These are explicitly requested legacy operations; the main review workflow does not require ExifTool, Czkawka, or FFmpeg. Cropping skips existing output names.

## Development

Requires macOS, Xcode Command Line Tools (Swift compiler), Node/npm, and a Rust toolchain.

```sh
npm install
npm run tauri:dev
npm run tauri:build
```

A locally built development app is available at `src-tauri/target/debug/bundle/macos/Shelf Local.app`. A release build uses `src-tauri/target/release/bundle/macos/Shelf Local.app`.

For isolated development, set `SHELF_LOCAL_DATA_DIR` to a temporary directory before launching. This changes the catalog/cache location. Never point test operations at personal photos.

`npm run dev` with `http://127.0.0.1:1420/?demo` enables synthetic UI fixtures in development only. It does not open originals or perform file operations. Production builds do not include the fixture loader.

## Verification

```sh
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --lib -- --nocapture
cargo fmt --manifest-path src-tauri/Cargo.toml --check
```

The regression suite uses its own temporary catalog and disposable files. It covers additive migration, preserved tags/decisions, independent Print, bulk undo, screenshot correction, job pause/restart/cancel, file/volume identity changes, explicit relinking, missing-file reconciliation, sampled false positives, exact comparisons, stale duplicate groups, bounded/offline previews, export collisions/space/stale decisions, staged export recovery, and paired-media Trash preflight. Bundled synthetic JPEG, HEIC, and MOV fixtures test native decoding without requiring encoders at test time. macOS media decoding may be denied by a command sandbox; run those tests with normal local permissions.

See `VALIDATION.md` for measured results and remaining hardware-specific checks.
