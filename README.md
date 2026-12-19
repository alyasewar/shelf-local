# Shelf Local

A private macOS file manager for photo drives: see what's on them, decide what stays, and print the good ones. Files are reviewed in place and never imported.

![Drives: recent files, how each folder fills the drive, and folders with their photos peeking out](docs/drives.jpg)
![Board: drag files between Unreviewed, Keep, Maybe and Delete](docs/board.jpg)
![Everything taken with one phone, with a closer look open beside it](docs/wall.jpg)
![Print tray: photos on 4 by 6 paper being fed into a printer and coming out the front](docs/print.jpg)

## Using it

1. Choose **Add a folder**. Start with a small folder on the drive. Shelf reads names, types and sizes and makes small previews. Originals are not imported, moved or rewritten.
2. **Drives** shows each drive, how its folders fill it, and how many files in each still need a decision. Open a folder to go inside; the path at the top takes you back.
3. **All files**, or any folder, has three layouts. **Wall** groups photos by month. **List** has columns for decision, tags, folder, size and date. **Board** has a column per decision, and you drag files between them. Filter by type, decision or tag, or search names and folders. Click a file for a closer look. Tick files (or Cmd/Shift-click) to get the selection bar: Keep, Maybe, Delete, Print, Tag, file list, Review Trash.
4. **Triage** shows unreviewed files one card at a time. Swipe or use the keys: → Keep, ← Delete later, ↑ Maybe, P Print, S skip, Cmd-Z undo. A decision only marks the catalog.
5. **Free up space** shows catalog size, what is marked for deletion, the largest folders and the biggest files. You can also start an exact-duplicate scan on an inventoried folder. Duplicate groups never pick a file to delete for you.
6. **Taken with** in the sidebar lists every phone and camera that took your photos. Pick one to see only its photos and videos, or type its name in search. Shelf reads this from each file's header after an inventory. Files with no camera written in them, such as most chat downloads, are under **Not recorded**.
7. **Print tray** collects images marked Print and prints them on 4 × 6 inch borderless paper. Drag a photo to choose what stays in the picture, or show all of it with a white edge. Set copies, choose **Normal** or **Fine**, then hold the button to print. Photos come out of the on-screen printer when the Mac's print queue finishes them. You can also copy the originals for a print shop, or export a CSV list.
8. **Apple Photos** shows your Photos albums after you give permission. Choose photos and copy their originals into a folder, where you can sort, tag and print them. If you edited a photo in Apple Photos, you get the edited version. Shelf only reads from the Photos library.
9. **Review Trash batch** lists every affected path, the total size, media companions and any Keep/Print flags. Confirming moves exactly those files to the macOS Trash. Shelf never empties the Trash.

Keyboard in All files: ←/→ move the closer look; K Keep, M Maybe, D Delete candidate, P toggle Print; / search; Esc close; Cmd-Z undo the latest catalog edit. Shelf remembers the last view, layout and filters. Undo covers catalog edits, not completed file operations. To recover trashed originals, use Finder.

Jobs, sources (refresh, relink) and preview cache size are under **Drives & jobs** in the rail.

For an existing Shelf catalog, add its source folder once to establish source identities and enable cached previews and file operations. Existing tags, ratings, decisions, and digiKam metadata are preserved. The first migration of a populated legacy catalog creates `shelf-before-workbench.db` beside the database.

## Disk activity and recovery

- SQLite catalog, job checkpoints, native helper, operation records, and previews live in `~/Library/Application Support/Shelf Local`. Tags never rewrite originals or create sidecars.
- Previews are generated only for visible tiles or the inspected item, through one queue and one native media worker. The cache is capped at 1 GB; oldest generated previews are evicted, leaving catalog decisions intact. Larger inspection previews are bounded to 1,400 pixels. Video originals open only on request.
- Preview preparation stops while the window is hidden/minimized. No full-library background scan, OCR, face analysis, or similar-photo processing starts automatically.
- Inventory, exact comparison, and file operations run on background workers. Pause/cancel controls checkpoint between files and during chunked comparison/copy. After a restart, interrupted jobs wait for explicit Resume. Disk jobs run one at a time; catalog editing remains available.
- Cameras and dates are read from file headers at the end of an inventory, in small groups that can be paused. A catalog from an earlier version shows **Read more photos** under Taken with.
- Printing makes a temporary 4 × 6 page at 450 dots an inch (Normal) or 600 (Fine), hands it to the macOS print system with `lp`, and deletes it. It uses the printer's own borderless, glossy paper and quality settings. A printer without borderless 4 × 6 is never used.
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

`npm run dev` with `http://127.0.0.1:1420/?demo` enables synthetic UI fixtures in development only. Previews in that mode are drawn on a canvas from the fixture names, and printing and Apple Photos are pretend. It does not open originals or perform file operations. Production builds do not include the fixture loader.

## Verification

```sh
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --lib -- --nocapture
cargo fmt --manifest-path src-tauri/Cargo.toml --check
```

The regression suite uses its own temporary catalog and disposable files. It covers additive migration, preserved tags/decisions, independent Print, bulk undo, screenshot correction, job pause/restart/cancel, file/volume identity changes, explicit relinking, missing-file reconciliation, sampled false positives, exact comparisons, stale duplicate groups, bounded/offline previews, export collisions/space/stale decisions, staged export recovery, paired-media Trash preflight, camera filtering, and 4 × 6 printing against a stand-in for the print system. Tests never reach a real printer or the Photos library. Bundled synthetic JPEG, HEIC, and MOV fixtures test native decoding without requiring encoders at test time. macOS media decoding may be denied by a command sandbox; run those tests with normal local permissions.

See `VALIDATION.md` for measured results and remaining hardware-specific checks.
