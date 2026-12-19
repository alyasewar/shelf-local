import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import type { Asset, Decision, DuplicateGroup } from "./api";
export type Item = Omit<Asset, "kind"> & {
  kind: "image" | "video" | "file";
  print: boolean;
  screenshot: boolean;
};
export type Job = {
  id: number;
  kind: string;
  root: string;
  status: string;
  current: number;
  errors: number;
  detail: string;
};
export type Camera = { make: string; model: string; count: number };
export type Overview = {
  cameras: Camera[];
  unread: number;
  total: number;
  bytes: number;
  candidates: number;
  candidate_bytes: number;
  prints: number;
  cache_bytes: number;
  folders: { path: string; bytes: number; count: number }[];
  sources: { id: number; root: string; volume: string }[];
  jobs: Job[];
};
export type Browse = {
  q: string;
  folder: string;
  kind: string;
  decision: string;
  print: boolean;
  screenshot: boolean;
  tag: string;
  camera: string;
  sort: string;
  offset: number;
};
export type Edit = {
  ids: number[];
  decision?: Decision;
  print?: boolean;
  screenshot?: boolean;
  tag?: string;
  category?: string;
  remove?: boolean;
};
export type ActionPlan = {
  id: number;
  operation: string;
  bytes: number;
  files: {
    id: number;
    path: string;
    size: number;
    fingerprint: string;
    decision: string;
    print: boolean;
    paired: boolean;
  }[];
};
export const overview = () => invoke<Overview>("work_overview");
export const browse = (filter: Browse) =>
  invoke<{ items: Item[]; total: number }>("work_browse", { filter });
export const editItems = (edit: Edit) => invoke<void>("work_edit", { edit });
export const undo = () => invoke<void>("work_undo");
export const start = (kind: string, path: string) =>
  invoke<number>("work_start", { kind, path });
export const control = (id: number, action: string) =>
  invoke<void>("work_control", { id, action });
export const duplicates = () => invoke<DuplicateGroup[]>("work_duplicates");
export const relink = (sourceId: number, path: string) =>
  invoke<void>("work_relink", { sourceId, path });
export const plan = (ids: number[], operation: string) =>
  invoke<ActionPlan>("work_plan", { ids, operation });
export const execute = (planId: number, destination?: string) =>
  invoke<number>("work_execute", { planId, destination });
export const exportList = (ids: number[], path: string) =>
  invoke<void>("work_export_list", { ids, path });
export const results = (jobId: number) =>
  invoke<{ path: string; outcome: string; success: boolean }[]>(
    "work_results",
    { jobId },
  );

// A single UI queue prevents offscreen thumbnails from flooding native decoding.
const pending: {
  id: number;
  large: boolean;
  resolve: (v: string) => void;
  reject: (e: unknown) => void;
  signal: AbortSignal;
}[] = [];
let active = 0;
const MAX_CONCURRENT = 2;
let visible = true;
export function setPreviewVisible(value: boolean) {
  visible = value;
  invoke("work_visible", { visible: value })
    .catch(() => {})
    .finally(() => {
      if (visible) drain();
    });
}
function drain() {
  if (!visible) return;
  while (active < MAX_CONCURRENT && pending.length && visible) {
    const task = pending.shift()!;
    if (task.signal.aborted) continue;
    active++;
    invoke<string>("work_preview", {
      id: task.id,
      large: task.large,
    })
      .then(
        (path) => {
          if (!task.signal.aborted) task.resolve(convertFileSrc(path));
        },
        (e) => {
          if (task.signal.aborted) return;
          if (!visible || String(e).toLowerCase().includes("paused while window is hidden")) {
            pending.unshift(task);
            return;
          }
          task.reject(e);
        },
      )
      .finally(() => {
        active--;
        drain();
      });
  }
}
export function preview(
  id: number,
  large: boolean,
  signal: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const task = { id, large, signal, resolve, reject };
    const onAbort = () => {
      const idx = pending.indexOf(task);
      if (idx >= 0) pending.splice(idx, 1);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (large) pending.unshift(task);
    else pending.push(task);
    void drain();
  });
}
export const originalForPlayback = (id: number) =>
  invoke<string>("work_playback", { id }).then(convertFileSrc);

export type PrintTone = {
  exposure: number; // -1.0 .. +1.5 EV
  shadows: number; // 0 .. 100 (lifts dark faces/shadows)
  highlights: number; // -100 .. +100 (negative recovers bright sky)
  contrast: number; // -30 .. +40
  warmth: number; // -30 .. +30
};
export type PrintSheet = {
  id: number;
  x: number;
  y: number;
  whole: boolean;
  copies: number;
} & Partial<PrintTone>;
export type Printer = { name: string; preferred: boolean; borderless: boolean };
export const printers = () => invoke<Printer[]>("work_printers");
export const print = (sheet: PrintSheet, printer: string, fine: boolean) =>
  invoke<string>("work_print", { sheet, printer, fine });
export const printQueue = () => invoke<string[]>("work_print_queue");
export const printCancel = (jobs: string[]) =>
  invoke<void>("work_print_cancel", { jobs });

export type ApplePhoto = {
  id: string;
  width: number;
  height: number;
  video: boolean;
  date: string;
};
const apple = <T,>(op: string, album = "", offset = 0) =>
  invoke<T>("work_photos", { op, album, offset });
export const appleState = (ask: boolean) =>
  apple<{ state: "allowed" | "limited" | "unasked" | "denied" }>(
    ask ? "ask" : "state",
  ).then((r) => r.state);
export const appleAlbums = () =>
  apple<{ albums: { id: string; name: string; count: number }[] }>(
    "albums",
  ).then((r) => r.albums);
export const applePhotos = (album: string, offset: number) =>
  apple<{ items: ApplePhoto[]; total: number }>("list", album, offset);
export const appleCopy = (folder: string, id: string) =>
  invoke<string>("work_photos_copy", { folder, id });
let appleTurn: Promise<unknown> = Promise.resolve();
/** One at a time, and not at all once the tile has gone. */
export function applePreview(id: string, signal: AbortSignal): Promise<string> {
  const next = appleTurn.then(() => {
    if (signal.aborted) throw new Error("Gone");
    return invoke<string>("work_photos_preview", { id }).then(convertFileSrc);
  });
  appleTurn = next.catch(() => {});
  return next;
}
