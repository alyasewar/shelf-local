import { convertFileSrc, invoke } from "@tauri-apps/api/core";

export type Decision = "" | "keep" | "maybe" | "dispose";
export type MediaKind = "image" | "video" | "file";

export type AssetTag = {
  name: string;
  category: string;
};

export type Asset = {
  id: number;
  path: string;
  name: string;
  folder: string;
  ext: string;
  kind: MediaKind;
  size: number;
  mtime: number;
  date_taken: string | null;
  year: number | null;
  folder_year: number | null;
  device_make: string | null;
  device_model: string | null;
  width: number | null;
  height: number | null;
  source: string;
  decision: Decision;
  rating: number | null;
  missing: boolean;
  tags: AssetTag[];
};

export type SearchFilters = {
  q: string;
  decision: Decision | "all";
  kind: MediaKind | "all";
  year: string;
  start_date: string;
  end_date: string;
  device: string;
  folder: string;
  tag: string;
  year_mismatch: boolean;
  show_missing: boolean;
  limit: number;
  offset: number;
};

export type SearchResult = {
  total: number;
  assets: Asset[];
};

export type LibraryStats = {
  total: number;
  unreviewed: number;
  keep: number;
  maybe: number;
  dispose: number;
  mismatches: number;
  missing: number;
  db_path: string;
  years: Array<{ year: number; count: number }>;
  devices: Array<{ device: string; count: number }>;
  tags: Array<{ name: string; category: string; count: number }>;
};

export type ScanResult = {
  root: string;
  inserted: number;
  updated: number;
  skipped: number;
  metadata_updated: number;
  total: number;
};

export type DigikamImportResult = {
  imported: number;
  tagged: number;
  missing: number;
  total: number;
};

export type CzkawkaResult = {
  status: string;
  result_file: string | null;
  output: string;
  preview: string;
  groups: number;
};

export type DuplicateGroup = {
  id: number;
  mode: string;
  label: string;
  size_bytes: number | null;
  created_at: string;
  items: Asset[];
};

export type CropSettings = {
  top: number;
  right: number;
  bottom: number;
  left: number;
  limit: number;
};

export type CropResult = {
  output_dir: string;
  processed: number;
  skipped: number;
};

export function searchAssets(filters: SearchFilters) {
  return invoke<SearchResult>("search_assets", { filters });
}

export function getStats() {
  return invoke<LibraryStats>("get_stats");
}

export function scanFolder(path: string, readMetadata: boolean) {
  return invoke<ScanResult>("scan_folder", { path, readMetadata });
}

export function setDecision(assetId: number, decision: Decision) {
  return invoke<Asset>("set_decision", { assetId, decision });
}

export function setTags(assetId: number, tags: AssetTag[]) {
  return invoke<Asset>("set_tags", { assetId, tags });
}

export function importDigikam(databasePath: string, rootOverride: string) {
  return invoke<DigikamImportResult>("import_digikam", { databasePath, rootOverride });
}

export function runCzkawka(mode: string, folderPath: string, similarity: string) {
  return invoke<CzkawkaResult>("run_czkawka", { mode, folderPath, similarity });
}

export function listDuplicateGroups(limit = 80, offset = 0) {
  return invoke<DuplicateGroup[]>("list_duplicate_groups", { limit, offset });
}

export function exportReviewList(decision: Decision, outputPath?: string) {
  return invoke<string>("export_review_list", { decision, outputPath });
}

export function resetLibrary() {
  return invoke<void>("reset_library");
}

export function bulkCropAssets(filters: SearchFilters, outputDir: string, settings: CropSettings) {
  return invoke<CropResult>("bulk_crop_assets", { filters, outputDir, settings });
}

export function revealAsset(assetId: number) {
  return invoke<void>("reveal_asset", { assetId });
}

export function openAsset(assetId: number) {
  return invoke<void>("open_asset", { assetId });
}

export function markMissing() {
  return invoke<number>("mark_missing");
}

export function mediaSrc(asset: Asset) {
  return convertFileSrc(asset.path);
}
