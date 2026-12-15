// Development-only UI fixtures. Never imported by a production build.
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { Browse, Edit, Item } from "./lib/workbench";
const names = [
  "IMG_2041.HEIC",
  "Screenshot_20240618.png",
  "DSCF8102.RAF",
  "Birthday.MOV",
  "Scan_004.jpg",
  "Holiday.jpg",
  "Game archive.zip",
  "IMG_9912.jpg",
  "Receipt.png",
  "Garden.jpg",
  "Screenshot_20240619.png",
  "DSCF8103.JPG",
];
let items: Item[] = names.map((name, index) => ({
  id: index + 1,
  path: `/Volumes/Memories/${index < 6 ? "Family" : "Archive"}/${name}`,
  folder: `/Volumes/Memories/${index < 6 ? "Family" : "Archive"}`,
  name,
  ext: name.split(".").pop()!.toLowerCase(),
  kind: name.endsWith("MOV")
    ? "video"
    : name.endsWith("zip")
      ? "file"
      : "image",
  size: Math.round(850000000 / (index + 1)),
  mtime: 1234,
  date_taken: index % 3 ? "2024-06-18T13:22:00" : null,
  year: 2024,
  folder_year: null,
  device_make: null,
  device_model: null,
  width: null,
  height: null,
  source: "fixture",
  decision: "",
  rating: null,
  missing: false,
  tags: [],
  print: index === 4 || index === 5,
  screenshot: name.startsWith("Screenshot"),
}));
const history: Item[][] = [];
mockWindows("main");
mockIPC(
  (command, args) => {
    const p = args as Record<string, any>;
    switch (command) {
      case "work_visible":
        return;
      case "plugin:window|is_minimized":
        return false;
      case "work_preview":
        throw new Error("Fixture mode: no originals are opened.");
      case "work_overview":
        return {
          total: items.length,
          bytes: items.reduce((s, i) => s + i.size, 0),
          candidates: items.filter((i) => i.decision === "dispose").length,
          candidate_bytes: items
            .filter((i) => i.decision === "dispose")
            .reduce((s, i) => s + i.size, 0),
          prints: items.filter((i) => i.print).length,
          cache_bytes: 0,
          sources: [],
          jobs: [],
          folders: ["Family", "Archive"].map((n) => ({
            path: `/Volumes/Memories/${n}`,
            bytes: 1000000000,
            count: 6,
          })),
        };
      case "work_browse": {
        const f = p.filter as Browse;
        let rows = items.filter(
          (i) =>
            (!f.print || i.print) &&
            (!f.screenshot || i.screenshot) &&
            (!f.folder || i.folder.startsWith(f.folder)) &&
            (f.kind === "all" || i.kind === f.kind) &&
            (f.decision === "all" || i.decision === f.decision) &&
            (!f.tag || i.tags.some((t) => t.name === f.tag)) &&
            i.path.toLowerCase().includes(f.q.toLowerCase()),
        );
        rows.sort(
          f.sort === "size"
            ? (a, b) => b.size - a.size
            : f.sort === "name"
              ? (a, b) => a.name.localeCompare(b.name)
              : (a, b) =>
                  (b.date_taken || "").localeCompare(a.date_taken || ""),
        );
        return {
          total: rows.length,
          items: rows.slice(f.offset, f.offset + 72),
        };
      }
      case "work_edit": {
        history.push(structuredClone(items));
        const e = p.edit as Edit;
        items = items.map((i) =>
          !e.ids.includes(i.id)
            ? i
            : {
                ...i,
                ...(e.decision !== undefined ? { decision: e.decision } : {}),
                ...(e.print !== undefined ? { print: e.print } : {}),
                ...(e.screenshot !== undefined
                  ? { screenshot: e.screenshot }
                  : {}),
                tags: e.tag
                  ? e.remove
                    ? i.tags.filter((t) => t.name !== e.tag)
                    : [
                        ...i.tags,
                        { name: e.tag, category: e.category || "tag" },
                      ]
                  : i.tags,
              },
        );
        return;
      }
      case "work_undo":
        if (!history.length) throw new Error("Nothing to undo");
        items = history.pop()!;
        return;
      case "work_duplicates":
        return [];
      case "work_plan": {
        const rows = items.filter((i) => p.ids.includes(i.id));
        if (
          p.operation === "trash" &&
          rows.some((i) => i.decision !== "dispose")
        )
          throw new Error("Mark the selected files as Delete candidates first");
        return {
          id: 1,
          operation: p.operation,
          bytes: rows.reduce((s, i) => s + i.size, 0),
          files: rows.map((i) => ({
            ...i,
            fingerprint: "fixture",
            paired: false,
          })),
        };
      }
      default:
        throw new Error(`Fixture mode does not execute ${command}`);
    }
  },
  { shouldMockEvents: true },
);
