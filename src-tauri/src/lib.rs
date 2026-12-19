mod workbench;
use chrono::{DateTime, Local};
use regex::Regex;
use rusqlite::types::Value;
use rusqlite::{params, params_from_iter, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use tauri::Emitter;
use walkdir::WalkDir;

const IMAGE_EXTS: &[&str] = &[
    "jpg", "jpeg", "png", "gif", "heic", "heif", "tif", "tiff", "webp", "bmp", "raw", "arw", "cr2",
    "cr3", "dng", "nef", "orf", "raf", "rw2", "sr2",
];
const VIDEO_EXTS: &[&str] = &[
    "mov", "mp4", "m4v", "avi", "mkv", "webm", "3gp", "mts", "m2ts", "mpeg", "mpg",
];
const SKIP_DIRS: &[&str] = &[
    ".git",
    ".shelf-local",
    ".Spotlight-V100",
    ".Trashes",
    ".fseventsd",
    "node_modules",
];

struct AppState {
    library: Mutex<Library>,
}

struct Library {
    conn: Connection,
    db_path: PathBuf,
}

#[derive(Debug, Clone, Serialize)]
struct AssetTag {
    name: String,
    category: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
struct AssetTagInput {
    name: String,
    category: String,
}

#[derive(Debug, Clone, Serialize)]
struct Asset {
    id: i64,
    path: String,
    name: String,
    folder: String,
    ext: String,
    kind: String,
    size: i64,
    mtime: f64,
    date_taken: Option<String>,
    year: Option<i64>,
    folder_year: Option<i64>,
    device_make: Option<String>,
    device_model: Option<String>,
    width: Option<i64>,
    height: Option<i64>,
    source: String,
    decision: String,
    rating: Option<i64>,
    missing: bool,
    tags: Vec<AssetTag>,
}

#[derive(Debug, Deserialize)]
struct SearchFilters {
    q: String,
    decision: String,
    kind: String,
    year: String,
    start_date: String,
    end_date: String,
    device: String,
    folder: String,
    tag: String,
    year_mismatch: bool,
    show_missing: bool,
    limit: i64,
    offset: i64,
}

#[derive(Debug, Serialize)]
struct SearchResult {
    total: i64,
    assets: Vec<Asset>,
}

#[derive(Debug, Serialize)]
struct StatRow {
    year: Option<i64>,
    device: Option<String>,
    name: Option<String>,
    category: Option<String>,
    count: i64,
}

#[derive(Debug, Serialize)]
struct LibraryStats {
    total: i64,
    unreviewed: i64,
    keep: i64,
    maybe: i64,
    dispose: i64,
    mismatches: i64,
    missing: i64,
    db_path: String,
    years: Vec<StatRow>,
    devices: Vec<StatRow>,
    tags: Vec<StatRow>,
}

#[derive(Debug, Serialize)]
struct ScanResult {
    root: String,
    inserted: i64,
    updated: i64,
    skipped: i64,
    metadata_updated: i64,
    total: i64,
}

#[derive(Debug, Clone, Serialize)]
struct ScanProgress {
    phase: String,
    current: i64,
    total: Option<i64>,
    inserted: i64,
    updated: i64,
    skipped: i64,
    metadata_queued: i64,
    current_path: Option<String>,
}

#[derive(Debug, Serialize)]
struct DigikamImportResult {
    imported: i64,
    tagged: i64,
    missing: i64,
    total: i64,
}

#[derive(Debug, Serialize)]
struct CzkawkaResult {
    status: String,
    result_file: Option<String>,
    output: String,
    preview: String,
    groups: i64,
}

#[derive(Debug, Serialize)]
struct DuplicateGroup {
    id: i64,
    mode: String,
    label: String,
    size_bytes: Option<i64>,
    created_at: String,
    items: Vec<Asset>,
}

#[derive(Debug, Deserialize)]
struct CropSettings {
    top: f64,
    right: f64,
    bottom: f64,
    left: f64,
    limit: i64,
}

#[derive(Debug, Serialize)]
struct CropResult {
    output_dir: String,
    processed: i64,
    skipped: i64,
}

#[derive(Debug, Clone, Serialize)]
struct CropProgress {
    current: i64,
    total: i64,
    processed: i64,
    skipped: i64,
    current_path: Option<String>,
}

#[derive(Debug)]
struct AssetDraft {
    path: String,
    name: String,
    folder: String,
    ext: String,
    kind: String,
    size: i64,
    mtime: f64,
    date_taken: Option<String>,
    year: Option<i64>,
    folder_year: Option<i64>,
    device_make: Option<String>,
    device_model: Option<String>,
    width: Option<i64>,
    height: Option<i64>,
    source: String,
    rating: Option<i64>,
    missing: bool,
    digikam_id: Option<i64>,
}

struct ParsedCzkawkaGroup {
    label: String,
    size_bytes: Option<i64>,
    paths: Vec<String>,
}

impl Library {
    fn new() -> Result<Self, String> {
        let db_path = app_db_path()?;
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let conn = Connection::open(&db_path).map_err(|error| error.to_string())?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(|error| error.to_string())?;
        let library = Self { conn, db_path };
        library.init()?;
        if !table_exists(&library.conn, "review_flags")? && library.count_assets()? > 0 {
            let backup = library.db_path.with_file_name("shelf-before-workbench.db");
            if !backup.exists() {
                library
                    .conn
                    .execute("VACUUM INTO ?", [backup.to_string_lossy().as_ref()])
                    .map_err(|e| e.to_string())?;
            }
        }
        workbench::migrate(&library.conn)?;
        Ok(library)
    }

    fn init(&self) -> Result<(), String> {
        self.conn
            .execute_batch(
                "
                CREATE TABLE IF NOT EXISTS assets (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    path TEXT NOT NULL UNIQUE,
                    name TEXT NOT NULL,
                    folder TEXT NOT NULL,
                    ext TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    size INTEGER NOT NULL,
                    mtime REAL NOT NULL,
                    date_taken TEXT,
                    year INTEGER,
                    folder_year INTEGER,
                    device_make TEXT,
                    device_model TEXT,
                    width INTEGER,
                    height INTEGER,
                    source TEXT NOT NULL DEFAULT 'scan',
                    decision TEXT NOT NULL DEFAULT '',
                    rating INTEGER,
                    missing INTEGER NOT NULL DEFAULT 0,
                    digikam_id INTEGER,
                    added_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_assets_date ON assets(date_taken);
                CREATE INDEX IF NOT EXISTS idx_assets_folder ON assets(folder);
                CREATE INDEX IF NOT EXISTS idx_assets_decision ON assets(decision);
                CREATE INDEX IF NOT EXISTS idx_assets_kind ON assets(kind);

                CREATE TABLE IF NOT EXISTS tags (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL UNIQUE,
                    category TEXT NOT NULL DEFAULT 'tag'
                );

                CREATE TABLE IF NOT EXISTS asset_tags (
                    asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
                    tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
                    PRIMARY KEY (asset_id, tag_id)
                );

                CREATE TABLE IF NOT EXISTS czkawka_runs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    mode TEXT NOT NULL,
                    path TEXT NOT NULL,
                    result_file TEXT,
                    status TEXT NOT NULL,
                    output TEXT,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS duplicate_groups (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    run_id INTEGER NOT NULL REFERENCES czkawka_runs(id) ON DELETE CASCADE,
                    mode TEXT NOT NULL,
                    label TEXT NOT NULL,
                    size_bytes INTEGER,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS duplicate_items (
                    group_id INTEGER NOT NULL REFERENCES duplicate_groups(id) ON DELETE CASCADE,
                    asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
                    path TEXT NOT NULL,
                    PRIMARY KEY (group_id, asset_id)
                );
                ",
            )
            .map_err(|error| error.to_string())
    }

    fn scan_folder(
        &mut self,
        path: &str,
        read_metadata: bool,
        mut progress: impl FnMut(ScanProgress),
    ) -> Result<ScanResult, String> {
        let root = expanded_path(path);
        if !root.is_dir() {
            return Err(format!("Folder does not exist: {}", root.display()));
        }
        progress(ScanProgress {
            phase: "counting".to_string(),
            current: 0,
            total: None,
            inserted: 0,
            updated: 0,
            skipped: 0,
            metadata_queued: 0,
            current_path: Some(root.to_string_lossy().to_string()),
        });
        let mut media_total = 0;
        let mut visited = 0;
        for entry in WalkDir::new(&root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|entry| should_visit(entry.path()))
            .filter_map(Result::ok)
        {
            visited += 1;
            if entry.file_type().is_file() && media_kind(entry.path()).is_some() {
                media_total += 1;
            }
            if visited % 1000 == 0 {
                progress(ScanProgress {
                    phase: "counting".to_string(),
                    current: media_total,
                    total: None,
                    inserted: 0,
                    updated: 0,
                    skipped: 0,
                    metadata_queued: 0,
                    current_path: Some(entry.path().to_string_lossy().to_string()),
                });
            }
        }
        let mut inserted = 0;
        let mut updated = 0;
        let mut skipped = 0;
        let mut processed = 0;
        let mut changed_paths = Vec::new();
        progress(ScanProgress {
            phase: "indexing".to_string(),
            current: 0,
            total: Some(media_total),
            inserted,
            updated,
            skipped,
            metadata_queued: 0,
            current_path: None,
        });

        for entry in WalkDir::new(&root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|entry| should_visit(entry.path()))
            .filter_map(Result::ok)
        {
            if !entry.file_type().is_file() {
                continue;
            }
            let media_kind = match media_kind(entry.path()) {
                Some(kind) => kind,
                None => continue,
            };
            processed += 1;
            let metadata = entry.metadata().map_err(|error| error.to_string())?;
            let path_string = entry.path().to_string_lossy().to_string();
            let existing: Option<(
                i64,
                i64,
                f64,
                Option<String>,
                Option<String>,
                Option<String>,
                Option<i64>,
                Option<i64>,
            )> = self
                .conn
                .query_row(
                    "SELECT id, size, mtime, date_taken, device_make, device_model, width, height FROM assets WHERE path = ?",
                    [&path_string],
                    |row| {
                        Ok((
                            row.get(0)?,
                            row.get(1)?,
                            row.get(2)?,
                            row.get(3)?,
                            row.get(4)?,
                            row.get(5)?,
                            row.get(6)?,
                            row.get(7)?,
                        ))
                    },
                )
                .optional()
                .map_err(|error| error.to_string())?;
            let mtime = metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|duration| duration.as_secs_f64())
                .unwrap_or(0.0);
            if let Some((
                _,
                size,
                stored_mtime,
                stored_date,
                device_make,
                device_model,
                width,
                height,
            )) = existing
            {
                if size == metadata.len() as i64 && (stored_mtime - mtime).abs() < 0.001 {
                    let filename_date = date_from_name(entry.path());
                    let filename_date_disagrees = filename_date
                        .as_ref()
                        .zip(stored_date.as_ref())
                        .map(|(from_name, stored)| from_name.get(0..10) != stored.get(0..10))
                        .unwrap_or(false);
                    if read_metadata
                        && (filename_date_disagrees
                            || device_make.is_none()
                            || device_model.is_none()
                            || width.is_none()
                            || height.is_none())
                    {
                        changed_paths.push(path_string);
                    }
                    skipped += 1;
                    if processed % 250 == 0 || processed == media_total {
                        progress(ScanProgress {
                            phase: "indexing".to_string(),
                            current: processed,
                            total: Some(media_total),
                            inserted,
                            updated,
                            skipped,
                            metadata_queued: changed_paths.len() as i64,
                            current_path: Some(entry.path().to_string_lossy().to_string()),
                        });
                    }
                    continue;
                }
                updated += 1;
            } else {
                inserted += 1;
            }
            let draft = basic_asset(entry.path(), &metadata, media_kind, "scan");
            self.upsert_asset(&draft)?;
            changed_paths.push(path_string);
            if processed % 250 == 0 || processed == media_total {
                progress(ScanProgress {
                    phase: "indexing".to_string(),
                    current: processed,
                    total: Some(media_total),
                    inserted,
                    updated,
                    skipped,
                    metadata_queued: changed_paths.len() as i64,
                    current_path: Some(entry.path().to_string_lossy().to_string()),
                });
            }
        }

        let metadata_updated = if read_metadata && !changed_paths.is_empty() {
            progress(ScanProgress {
                phase: "metadata".to_string(),
                current: 0,
                total: Some(changed_paths.len() as i64),
                inserted,
                updated,
                skipped,
                metadata_queued: changed_paths.len() as i64,
                current_path: None,
            });
            self.refresh_metadata(&changed_paths, |current, total, current_path| {
                progress(ScanProgress {
                    phase: "metadata".to_string(),
                    current,
                    total: Some(total),
                    inserted,
                    updated,
                    skipped,
                    metadata_queued: changed_paths.len() as i64,
                    current_path,
                });
            })?
        } else {
            0
        };
        progress(ScanProgress {
            phase: "done".to_string(),
            current: media_total,
            total: Some(media_total),
            inserted,
            updated,
            skipped,
            metadata_queued: changed_paths.len() as i64,
            current_path: None,
        });

        Ok(ScanResult {
            root: root.to_string_lossy().to_string(),
            inserted,
            updated,
            skipped,
            metadata_updated,
            total: self.count_assets()?,
        })
    }

    fn upsert_asset(&self, draft: &AssetDraft) -> Result<i64, String> {
        let now = now_string();
        self.conn
            .execute(
                "
                INSERT INTO assets (
                    path, name, folder, ext, kind, size, mtime, date_taken, year, folder_year,
                    device_make, device_model, width, height, source, rating, missing, digikam_id,
                    added_at, updated_at
                )
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)
                ON CONFLICT(path) DO UPDATE SET
                    name = excluded.name,
                    folder = excluded.folder,
                    ext = excluded.ext,
                    kind = excluded.kind,
                    size = excluded.size,
                    mtime = excluded.mtime,
                    date_taken = COALESCE(excluded.date_taken, assets.date_taken),
                    year = COALESCE(excluded.year, assets.year),
                    folder_year = excluded.folder_year,
                    device_make = COALESCE(excluded.device_make, assets.device_make),
                    device_model = COALESCE(excluded.device_model, assets.device_model),
                    width = COALESCE(excluded.width, assets.width),
                    height = COALESCE(excluded.height, assets.height),
                    source = excluded.source,
                    rating = COALESCE(excluded.rating, assets.rating),
                    missing = excluded.missing,
                    digikam_id = COALESCE(excluded.digikam_id, assets.digikam_id),
                    updated_at = excluded.updated_at
                ",
                params![
                    draft.path,
                    draft.name,
                    draft.folder,
                    draft.ext,
                    draft.kind,
                    draft.size,
                    draft.mtime,
                    draft.date_taken,
                    draft.year,
                    draft.folder_year,
                    draft.device_make,
                    draft.device_model,
                    draft.width,
                    draft.height,
                    draft.source,
                    draft.rating,
                    if draft.missing { 1 } else { 0 },
                    draft.digikam_id,
                    now,
                    now,
                ],
            )
            .map_err(|error| error.to_string())?;
        self.conn
            .query_row(
                "SELECT id FROM assets WHERE path = ?",
                [&draft.path],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())
    }

    fn refresh_metadata(
        &self,
        paths: &[String],
        mut progress: impl FnMut(i64, i64, Option<String>),
    ) -> Result<i64, String> {
        if which("exiftool").is_none() {
            return Ok(0);
        }
        let mut updated = 0;
        let total = paths.len() as i64;
        for batch in paths.chunks(32) {
            let output = Command::new("exiftool")
                .args(["-j", "-n", "-api", "QuickTimeUTC=1"])
                .args([
                    "-DateTimeOriginal",
                    "-CreateDate",
                    "-MediaCreateDate",
                    "-TrackCreateDate",
                    "-FileModifyDate",
                    "-ModifyDate",
                    "-Make",
                    "-Model",
                    "-CameraModelName",
                    "-DeviceManufacturer",
                    "-DeviceModelName",
                    "-ImageWidth",
                    "-ImageHeight",
                    "-SourceImageWidth",
                    "-SourceImageHeight",
                    "-ExifImageWidth",
                    "-ExifImageHeight",
                ])
                .args(batch)
                .output()
                .map_err(|error| error.to_string())?;
            if output.stdout.is_empty() {
                continue;
            }
            let rows: Vec<JsonValue> = serde_json::from_slice(&output.stdout).unwrap_or_default();
            for item in rows {
                let source = item
                    .get("SourceFile")
                    .and_then(JsonValue::as_str)
                    .unwrap_or("");
                if source.is_empty() {
                    continue;
                }
                let date_taken = first_date(&item);
                let year = date_taken
                    .as_ref()
                    .and_then(|date| date.get(0..4))
                    .and_then(|year| year.parse::<i64>().ok());
                let make = first_string(&item, &["Make", "DeviceManufacturer"]);
                let model = first_string(&item, &["Model", "CameraModelName", "DeviceModelName"]);
                let width = first_int(&item, &["ImageWidth", "SourceImageWidth", "ExifImageWidth"]);
                let height = first_int(
                    &item,
                    &["ImageHeight", "SourceImageHeight", "ExifImageHeight"],
                );
                self.conn
                    .execute(
                        "
                        UPDATE assets
                        SET date_taken = CASE WHEN ?1 IS NOT NULL THEN ?1 ELSE date_taken END,
                            year = CASE WHEN ?2 IS NOT NULL THEN ?2 ELSE year END,
                            device_make = COALESCE(?3, device_make),
                            device_model = COALESCE(?4, device_model),
                            width = COALESCE(?5, width),
                            height = COALESCE(?6, height),
                            updated_at = ?7
                        WHERE path = ?8
                        ",
                        params![
                            date_taken,
                            year,
                            make,
                            model,
                            width,
                            height,
                            now_string(),
                            source
                        ],
                    )
                    .map_err(|error| error.to_string())?;
                updated += 1;
            }
            progress(updated.min(total), total, batch.last().cloned());
        }
        Ok(updated)
    }

    fn search_assets(&self, filters: SearchFilters) -> Result<SearchResult, String> {
        let mut where_parts = vec!["1 = 1".to_string()];
        let mut values = Vec::<Value>::new();

        if !filters.q.trim().is_empty() {
            let like = format!("%{}%", filters.q.trim());
            where_parts.push(
                "(name LIKE ? OR path LIKE ? OR COALESCE(device_make, '') LIKE ? OR COALESCE(device_model, '') LIKE ? OR EXISTS (
                    SELECT 1 FROM asset_tags at JOIN tags t ON t.id = at.tag_id
                    WHERE at.asset_id = assets.id AND t.name LIKE ?
                ))"
                .to_string(),
            );
            for _ in 0..5 {
                values.push(Value::Text(like.clone()));
            }
        }
        if filters.decision != "all" {
            where_parts.push("decision = ?".to_string());
            values.push(Value::Text(filters.decision));
        }
        if filters.kind != "all" {
            where_parts.push("kind = ?".to_string());
            values.push(Value::Text(filters.kind));
        }
        if let Ok(year) = filters.year.trim().parse::<i64>() {
            where_parts.push("year = ?".to_string());
            values.push(Value::Integer(year));
        }
        if !filters.start_date.trim().is_empty() {
            where_parts.push("substr(date_taken, 1, 10) >= ?".to_string());
            values.push(Value::Text(normalize_digits(filters.start_date.trim())));
        }
        if !filters.end_date.trim().is_empty() {
            where_parts.push("substr(date_taken, 1, 10) <= ?".to_string());
            values.push(Value::Text(normalize_digits(filters.end_date.trim())));
        }
        if !filters.device.trim().is_empty() {
            where_parts.push(
                "(COALESCE(device_make, '') || ' ' || COALESCE(device_model, '')) LIKE ?"
                    .to_string(),
            );
            values.push(Value::Text(format!("%{}%", filters.device.trim())));
        }
        if !filters.folder.trim().is_empty() {
            where_parts.push("folder LIKE ?".to_string());
            values.push(Value::Text(format!("%{}%", filters.folder.trim())));
        }
        if !filters.tag.trim().is_empty() {
            where_parts.push(
                "EXISTS (SELECT 1 FROM asset_tags at JOIN tags t ON t.id = at.tag_id WHERE at.asset_id = assets.id AND t.name = ?)"
                    .to_string(),
            );
            values.push(Value::Text(filters.tag));
        }
        if filters.year_mismatch {
            where_parts.push(
                "year IS NOT NULL AND folder_year IS NOT NULL AND year != folder_year".to_string(),
            );
        }
        if !filters.show_missing {
            where_parts.push("missing = 0".to_string());
        }

        let where_sql = where_parts.join(" AND ");
        let total: i64 = self
            .conn
            .query_row(
                &format!("SELECT COUNT(*) FROM assets WHERE {where_sql}"),
                params_from_iter(values.iter()),
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;

        let limit = filters.limit.clamp(1, 500);
        let offset = filters.offset.max(0);
        let mut page_values = values.clone();
        page_values.push(Value::Integer(limit));
        page_values.push(Value::Integer(offset));
        let mut stmt = self
            .conn
            .prepare(&format!(
                "SELECT * FROM assets WHERE {where_sql} ORDER BY date_taken DESC, id DESC LIMIT ? OFFSET ?"
            ))
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map(params_from_iter(page_values.iter()), |row| {
                self.asset_from_row(row)
            })
            .map_err(|error| error.to_string())?;
        let mut assets = Vec::new();
        for row in rows {
            let mut asset = row.map_err(|error| error.to_string())?;
            asset.tags = self.tags_for_asset(asset.id)?;
            assets.push(asset);
        }

        Ok(SearchResult { total, assets })
    }

    fn asset_from_row(&self, row: &rusqlite::Row<'_>) -> rusqlite::Result<Asset> {
        Ok(Asset {
            id: row.get("id")?,
            path: row.get("path")?,
            name: row.get("name")?,
            folder: row.get("folder")?,
            ext: row.get("ext")?,
            kind: row.get("kind")?,
            size: row.get("size")?,
            mtime: row.get("mtime")?,
            date_taken: row.get("date_taken")?,
            year: row.get("year")?,
            folder_year: row.get("folder_year")?,
            device_make: row.get("device_make")?,
            device_model: row.get("device_model")?,
            width: row.get("width")?,
            height: row.get("height")?,
            source: row.get("source")?,
            decision: row.get("decision")?,
            rating: row.get("rating")?,
            missing: row.get::<_, i64>("missing")? == 1,
            tags: Vec::new(),
        })
    }

    fn get_asset(&self, asset_id: i64) -> Result<Asset, String> {
        let mut asset = self
            .conn
            .query_row("SELECT * FROM assets WHERE id = ?", [asset_id], |row| {
                self.asset_from_row(row)
            })
            .map_err(|error| error.to_string())?;
        asset.tags = self.tags_for_asset(asset.id)?;
        Ok(asset)
    }

    fn set_decision(&self, asset_id: i64, decision: &str) -> Result<Asset, String> {
        if !["", "keep", "maybe", "dispose"].contains(&decision) {
            return Err("Decision must be keep, maybe, dispose, or blank.".to_string());
        }
        self.conn
            .execute(
                "UPDATE assets SET decision = ?, updated_at = ? WHERE id = ?",
                params![decision, now_string(), asset_id],
            )
            .map_err(|error| error.to_string())?;
        self.get_asset(asset_id)
    }

    fn set_tags(&mut self, asset_id: i64, tags: Vec<AssetTagInput>) -> Result<Asset, String> {
        let transaction = self.conn.transaction().map_err(|error| error.to_string())?;
        transaction
            .execute("DELETE FROM asset_tags WHERE asset_id = ?", [asset_id])
            .map_err(|error| error.to_string())?;
        for tag in tags {
            let name = tag.name.trim();
            if name.is_empty() {
                continue;
            }
            let category = if tag.category.trim().is_empty() {
                "tag"
            } else {
                tag.category.trim()
            };
            transaction
                .execute(
                    "INSERT OR IGNORE INTO tags(name, category) VALUES(?, ?)",
                    params![name, category],
                )
                .map_err(|error| error.to_string())?;
            let tag_id: i64 = transaction
                .query_row("SELECT id FROM tags WHERE name = ?", [name], |row| {
                    row.get(0)
                })
                .map_err(|error| error.to_string())?;
            transaction
                .execute(
                    "INSERT OR IGNORE INTO asset_tags(asset_id, tag_id) VALUES(?, ?)",
                    params![asset_id, tag_id],
                )
                .map_err(|error| error.to_string())?;
        }
        transaction.commit().map_err(|error| error.to_string())?;
        self.get_asset(asset_id)
    }

    fn tags_for_asset(&self, asset_id: i64) -> Result<Vec<AssetTag>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "
                SELECT t.name, t.category
                FROM tags t
                JOIN asset_tags at ON at.tag_id = t.id
                WHERE at.asset_id = ?
                ORDER BY t.category, t.name
                ",
            )
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([asset_id], |row| {
                Ok(AssetTag {
                    name: row.get(0)?,
                    category: row.get(1)?,
                })
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())
    }

    fn stats(&self) -> Result<LibraryStats, String> {
        let total = self.count_assets()?;
        let count = |decision: &str| -> Result<i64, String> {
            self.conn
                .query_row(
                    "SELECT COUNT(*) FROM assets WHERE decision = ?",
                    [decision],
                    |row| row.get(0),
                )
                .map_err(|error| error.to_string())
        };
        let unreviewed = count("")?;
        let keep = count("keep")?;
        let maybe = count("maybe")?;
        let dispose = count("dispose")?;
        let mismatches: i64 = self
            .conn
            .query_row(
                "SELECT COUNT(*) FROM assets WHERE year IS NOT NULL AND folder_year IS NOT NULL AND year != folder_year",
                [],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        let missing: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM assets WHERE missing = 1", [], |row| {
                row.get(0)
            })
            .map_err(|error| error.to_string())?;

        Ok(LibraryStats {
            total,
            unreviewed,
            keep,
            maybe,
            dispose,
            mismatches,
            missing,
            db_path: self.db_path.to_string_lossy().to_string(),
            years: self.stat_years()?,
            devices: self.stat_devices()?,
            tags: self.stat_tags()?,
        })
    }

    fn stat_years(&self) -> Result<Vec<StatRow>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT year, COUNT(*) FROM assets WHERE year IS NOT NULL GROUP BY year ORDER BY year DESC LIMIT 30")
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(StatRow {
                    year: row.get(0)?,
                    device: None,
                    name: None,
                    category: None,
                    count: row.get(1)?,
                })
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())
    }

    fn stat_devices(&self) -> Result<Vec<StatRow>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "
                SELECT TRIM(COALESCE(device_make, '') || ' ' || COALESCE(device_model, '')) AS device, COUNT(*)
                FROM assets
                WHERE device != ''
                GROUP BY device
                ORDER BY COUNT(*) DESC, device ASC
                LIMIT 40
                ",
            )
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(StatRow {
                    year: None,
                    device: row.get(0)?,
                    name: None,
                    category: None,
                    count: row.get(1)?,
                })
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())
    }

    fn stat_tags(&self) -> Result<Vec<StatRow>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "
                SELECT t.name, t.category, COUNT(at.asset_id)
                FROM tags t
                LEFT JOIN asset_tags at ON at.tag_id = t.id
                GROUP BY t.id
                ORDER BY COUNT(at.asset_id) DESC, t.name ASC
                LIMIT 80
                ",
            )
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(StatRow {
                    year: None,
                    device: None,
                    name: row.get(0)?,
                    category: row.get(1)?,
                    count: row.get(2)?,
                })
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())
    }

    fn count_assets(&self) -> Result<i64, String> {
        self.conn
            .query_row("SELECT COUNT(*) FROM assets", [], |row| row.get(0))
            .map_err(|error| error.to_string())
    }

    fn mark_missing(&self) -> Result<i64, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, path FROM assets")
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| error.to_string())?;
        let mut missing = 0;
        for row in rows {
            let (id, path) = row.map_err(|error| error.to_string())?;
            let is_missing = !Path::new(&path).exists();
            if is_missing {
                missing += 1;
            }
            self.conn
                .execute(
                    "UPDATE assets SET missing = ? WHERE id = ?",
                    params![if is_missing { 1 } else { 0 }, id],
                )
                .map_err(|error| error.to_string())?;
        }
        Ok(missing)
    }

    fn reset_library(&self) -> Result<(), String> {
        self.conn
            .execute_batch(
                "
                DELETE FROM file_facts;
                DELETE FROM review_flags;
                DELETE FROM sources;
                DELETE FROM job_dirs;
                DELETE FROM job_seen;
                DELETE FROM content_cache;
                DELETE FROM exact_pairs;
                DELETE FROM undo_review;
                DELETE FROM action_plans;
                DELETE FROM preview_failures;
                DELETE FROM disk_jobs;
                DELETE FROM duplicate_items;
                DELETE FROM duplicate_groups;
                DELETE FROM czkawka_runs;
                DELETE FROM asset_tags;
                DELETE FROM tags;
                DELETE FROM assets;
                VACUUM;
                ",
            )
            .map_err(|error| error.to_string())
    }

    fn import_digikam(
        &mut self,
        database_path: &str,
        root_override: &str,
    ) -> Result<DigikamImportResult, String> {
        let db = expanded_path(database_path);
        if !db.exists() {
            return Err(format!("digiKam database not found: {}", db.display()));
        }
        let digikam = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|error| error.to_string())?;
        if !table_exists(&digikam, "Images")? || !table_exists(&digikam, "Albums")? {
            return Err("This does not look like a digiKam core database. Choose the main digikam4.db file.".to_string());
        }
        let image_columns = table_columns(&digikam, "Images")?;
        let album_columns = table_columns(&digikam, "Albums")?;
        let has_album_roots =
            table_exists(&digikam, "AlbumRoots")? && album_columns.contains("albumRoot");
        let album_root_columns = if has_album_roots {
            table_columns(&digikam, "AlbumRoots")?
        } else {
            HashSet::new()
        };
        let has_info_table = table_exists(&digikam, "ImageInformation")?;
        let mut info_columns = if has_info_table {
            table_columns(&digikam, "ImageInformation")?
        } else {
            HashSet::new()
        };
        let has_info = has_info_table && find_column(&info_columns, "imageid").is_some();
        if !has_info {
            info_columns = HashSet::new();
        }

        let file_size_expr =
            optional_column_expr("i", &image_columns, &["fileSize", "filesize"], "0");
        let relative_path_expr = optional_column_expr("a", &album_columns, &["relativePath"], "''");
        let album_root_join = if has_album_roots {
            "LEFT JOIN AlbumRoots ar ON ar.id = a.albumRoot"
        } else {
            ""
        };
        let identifier_expr = if has_album_roots {
            optional_column_expr("ar", &album_root_columns, &["identifier"], "''")
        } else {
            "''".to_string()
        };
        let specific_path_expr = if has_album_roots {
            optional_column_expr("ar", &album_root_columns, &["specificPath"], "''")
        } else {
            "''".to_string()
        };
        let info_join = if has_info {
            "LEFT JOIN ImageInformation info ON info.imageid = i.id"
        } else {
            ""
        };
        let rating_expr = optional_column_expr("info", &info_columns, &["rating"], "NULL");
        let creation_expr = optional_coalesce_expr(
            "info",
            &info_columns,
            &["creationDate", "digitizationDate"],
            "NULL",
        );
        let width_expr = optional_column_expr("info", &info_columns, &["width"], "NULL");
        let height_expr = optional_column_expr("info", &info_columns, &["height"], "NULL");
        let make_expr =
            optional_column_expr("info", &info_columns, &["make", "cameraMake"], "NULL");
        let model_expr =
            optional_column_expr("info", &info_columns, &["model", "cameraModel"], "NULL");
        let query = format!(
            "
                SELECT
                    i.id,
                    i.name,
                    COALESCE({file_size_expr}, 0),
                    COALESCE({relative_path_expr}, ''),
                    COALESCE({identifier_expr}, ''),
                    COALESCE({specific_path_expr}, ''),
                    {rating_expr},
                    {creation_expr},
                    {width_expr},
                    {height_expr},
                    {make_expr},
                    {model_expr}
                FROM Images i
                JOIN Albums a ON a.id = i.album
                {album_root_join}
                {info_join}
                "
        );
        let mut stmt = digikam
            .prepare(&query)
            .map_err(|error| format!("Unable to read digiKam tables: {error}"))?;

        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, Option<i64>>(6)?,
                    row.get::<_, Option<String>>(7)?,
                    row.get::<_, Option<i64>>(8)?,
                    row.get::<_, Option<i64>>(9)?,
                    row.get::<_, Option<String>>(10)?,
                    row.get::<_, Option<String>>(11)?,
                ))
            })
            .map_err(|error| error.to_string())?;

        let mut imported = 0;
        let mut tagged = 0;
        let mut missing = 0;
        for row in rows {
            let (
                image_id,
                name,
                file_size,
                relative,
                identifier,
                specific,
                rating,
                creation,
                width,
                height,
                make,
                model,
            ) = row.map_err(|error| error.to_string())?;
            let full_path = digikam_path(root_override, &identifier, &specific, &relative, &name);
            let path = PathBuf::from(&full_path);
            let exists = path.exists();
            let metadata = fs::metadata(&path).ok();
            let mtime = metadata
                .as_ref()
                .and_then(|meta| meta.modified().ok())
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|duration| duration.as_secs_f64())
                .unwrap_or(0.0);
            let date_taken = clean_date(creation.as_deref()).or_else(|| date_from_name(&path));
            let draft = AssetDraft {
                path: full_path.clone(),
                name: name.clone(),
                folder: path
                    .parent()
                    .unwrap_or(Path::new(""))
                    .to_string_lossy()
                    .to_string(),
                ext: path
                    .extension()
                    .and_then(|ext| ext.to_str())
                    .unwrap_or("")
                    .to_lowercase(),
                kind: media_kind(&path).unwrap_or("image").to_string(),
                size: metadata
                    .as_ref()
                    .map(|meta| meta.len() as i64)
                    .unwrap_or(file_size),
                mtime,
                year: year_from_date(date_taken.as_deref()),
                folder_year: folder_year(&full_path),
                date_taken,
                device_make: clean_optional(make),
                device_model: clean_optional(model),
                width,
                height,
                source: "digikam".to_string(),
                rating,
                missing: !exists,
                digikam_id: Some(image_id),
            };
            let asset_id = self.upsert_asset(&draft)?;
            tagged += self.import_digikam_tags(&digikam, image_id, asset_id)?;
            imported += 1;
            if !exists {
                missing += 1;
            }
        }

        Ok(DigikamImportResult {
            imported,
            tagged,
            missing,
            total: self.count_assets()?,
        })
    }

    fn import_digikam_tags(
        &self,
        digikam: &Connection,
        image_id: i64,
        asset_id: i64,
    ) -> Result<i64, String> {
        let mut stmt = match digikam.prepare(
            "
            SELECT t.name
            FROM ImageTags it
            JOIN Tags t ON t.id = it.tagid
            WHERE it.imageid = ?
            ",
        ) {
            Ok(stmt) => stmt,
            Err(_) => return Ok(0),
        };
        let rows = stmt
            .query_map([image_id], |row| row.get::<_, String>(0))
            .map_err(|error| error.to_string())?;
        let mut count = 0;
        for row in rows {
            let name = row.map_err(|error| error.to_string())?;
            if name.trim().is_empty() {
                continue;
            }
            let category = if name.to_lowercase().contains("people") {
                "person"
            } else {
                "digikam"
            };
            self.conn
                .execute(
                    "INSERT OR IGNORE INTO tags(name, category) VALUES(?, ?)",
                    params![name, category],
                )
                .map_err(|error| error.to_string())?;
            let tag_id: i64 = self
                .conn
                .query_row("SELECT id FROM tags WHERE name = ?", [&name], |row| {
                    row.get(0)
                })
                .map_err(|error| error.to_string())?;
            self.conn
                .execute(
                    "INSERT OR IGNORE INTO asset_tags(asset_id, tag_id) VALUES(?, ?)",
                    params![asset_id, tag_id],
                )
                .map_err(|error| error.to_string())?;
            count += 1;
        }
        Ok(count)
    }

    fn run_czkawka(
        &self,
        mode: &str,
        folder_path: &str,
        similarity: &str,
    ) -> Result<CzkawkaResult, String> {
        if !["dup", "image", "video"].contains(&mode) {
            return Err("Czkawka mode must be dup, image, or video.".to_string());
        }
        let command = which("czkawka_cli").or_else(|| which("czkawka")).ok_or_else(|| {
            "Czkawka CLI is not installed or not on PATH. Install Czkawka, then rerun the review scan.".to_string()
        })?;
        let folder = expanded_path(folder_path);
        if !folder.is_dir() {
            return Err(format!("Folder does not exist: {}", folder.display()));
        }
        let output_dir = self
            .db_path
            .parent()
            .unwrap_or(Path::new("."))
            .join("czkawka");
        fs::create_dir_all(&output_dir).map_err(|error| error.to_string())?;
        let result_file = output_dir.join(format!(
            "{mode}-{}.txt",
            Local::now().format("%Y%m%d-%H%M%S")
        ));
        let mut cmd = Command::new(command);
        cmd.arg(mode)
            .arg("-d")
            .arg(&folder)
            .arg("-f")
            .arg(&result_file)
            .arg("-W");
        match mode {
            "image" => {
                cmd.arg("-s").arg(image_difference_for_preset(similarity));
            }
            "video" => {
                cmd.arg("-t").arg(video_tolerance_for_preset(similarity));
            }
            _ => {}
        }
        let output = cmd.output().map_err(|error| error.to_string())?;
        let status = if output.status.success() {
            "ok"
        } else {
            "error"
        }
        .to_string();
        let output_text = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        let preview = fs::read_to_string(&result_file).unwrap_or_default();
        self.conn
            .execute(
                "INSERT INTO czkawka_runs(mode, path, result_file, status, output, created_at) VALUES(?, ?, ?, ?, ?, ?)",
                params![
                    mode,
                    folder.to_string_lossy().to_string(),
                    result_file.to_string_lossy().to_string(),
                    status,
                    output_text,
                    now_string()
                ],
            )
            .map_err(|error| error.to_string())?;
        let run_id = self.conn.last_insert_rowid();
        let groups = if status == "ok" {
            self.import_czkawka_groups(run_id, mode, &preview)?
        } else {
            0
        };
        Ok(CzkawkaResult {
            status,
            result_file: Some(result_file.to_string_lossy().to_string()),
            output: output_text,
            preview,
            groups,
        })
    }

    fn list_duplicate_groups(
        &self,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<DuplicateGroup>, String> {
        if self.count_duplicate_groups()? == 0 {
            self.backfill_latest_czkawka_groups()?;
        }
        let mut stmt = self
            .conn
            .prepare(
                "
                SELECT id, mode, label, size_bytes, created_at
                FROM duplicate_groups
                ORDER BY id DESC
                LIMIT ? OFFSET ?
                ",
            )
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map(params![limit.clamp(1, 200), offset.max(0)], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                    row.get::<_, String>(4)?,
                ))
            })
            .map_err(|error| error.to_string())?;
        let mut groups = Vec::new();
        for row in rows {
            let (id, mode, label, size_bytes, created_at) =
                row.map_err(|error| error.to_string())?;
            let items = self.assets_for_duplicate_group(id)?;
            if items.len() > 1 {
                groups.push(DuplicateGroup {
                    id,
                    mode,
                    label,
                    size_bytes,
                    created_at,
                    items,
                });
            }
        }
        Ok(groups)
    }

    fn count_duplicate_groups(&self) -> Result<i64, String> {
        self.conn
            .query_row("SELECT COUNT(*) FROM duplicate_groups", [], |row| {
                row.get(0)
            })
            .map_err(|error| error.to_string())
    }

    fn assets_for_duplicate_group(&self, group_id: i64) -> Result<Vec<Asset>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "
                SELECT a.*
                FROM duplicate_items di
                JOIN assets a ON a.id = di.asset_id
                WHERE di.group_id = ?
                ORDER BY a.missing ASC, a.size DESC, a.folder ASC, a.name ASC
                ",
            )
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([group_id], |row| self.asset_from_row(row))
            .map_err(|error| error.to_string())?;
        let mut assets = Vec::new();
        for row in rows {
            let mut asset = row.map_err(|error| error.to_string())?;
            asset.tags = self.tags_for_asset(asset.id)?;
            assets.push(asset);
        }
        Ok(assets)
    }

    fn backfill_latest_czkawka_groups(&self) -> Result<(), String> {
        let latest: Option<(i64, String, Option<String>)> = self
            .conn
            .query_row(
                "
                SELECT id, mode, result_file
                FROM czkawka_runs
                WHERE status = 'ok' AND result_file IS NOT NULL
                ORDER BY id DESC
                LIMIT 1
                ",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(|error| error.to_string())?;
        if let Some((run_id, mode, Some(result_file))) = latest {
            let text = fs::read_to_string(result_file).unwrap_or_default();
            if !text.is_empty() {
                self.import_czkawka_groups(run_id, &mode, &text)?;
            }
        }
        Ok(())
    }

    fn import_czkawka_groups(&self, run_id: i64, mode: &str, text: &str) -> Result<i64, String> {
        self.conn
            .execute(
                "DELETE FROM duplicate_items WHERE group_id IN (SELECT id FROM duplicate_groups WHERE run_id = ?)",
                [run_id],
            )
            .map_err(|error| error.to_string())?;
        self.conn
            .execute("DELETE FROM duplicate_groups WHERE run_id = ?", [run_id])
            .map_err(|error| error.to_string())?;

        let parsed = parse_czkawka_groups(text);
        let mut imported = 0;
        for group in parsed {
            let mut asset_ids = Vec::new();
            for path in group.paths {
                if let Some(asset_id) = self
                    .conn
                    .query_row("SELECT id FROM assets WHERE path = ?", [&path], |row| {
                        row.get::<_, i64>(0)
                    })
                    .optional()
                    .map_err(|error| error.to_string())?
                {
                    if !asset_ids
                        .iter()
                        .any(|(id, _): &(i64, String)| *id == asset_id)
                    {
                        asset_ids.push((asset_id, path));
                    }
                }
            }
            if asset_ids.len() < 2 {
                continue;
            }
            self.conn
                .execute(
                    "INSERT INTO duplicate_groups(run_id, mode, label, size_bytes, created_at) VALUES(?, ?, ?, ?, ?)",
                    params![run_id, mode, group.label, group.size_bytes, now_string()],
                )
                .map_err(|error| error.to_string())?;
            let group_id = self.conn.last_insert_rowid();
            for (asset_id, path) in asset_ids {
                self.conn
                    .execute(
                        "INSERT OR IGNORE INTO duplicate_items(group_id, asset_id, path) VALUES(?, ?, ?)",
                        params![group_id, asset_id, path],
                    )
                    .map_err(|error| error.to_string())?;
            }
            imported += 1;
        }
        Ok(imported)
    }

    fn export_review_list(
        &self,
        decision: &str,
        output_path: Option<&str>,
    ) -> Result<String, String> {
        let output = if let Some(path) = output_path.filter(|path| !path.trim().is_empty()) {
            expanded_path(path)
        } else {
            let output_dir = self
                .db_path
                .parent()
                .unwrap_or(Path::new("."))
                .join("exports");
            fs::create_dir_all(&output_dir).map_err(|error| error.to_string())?;
            output_dir.join(format!(
                "{decision}-{}.csv",
                Local::now().format("%Y%m%d-%H%M%S")
            ))
        };
        if let Some(parent) = output.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let mut csv = "id,decision,path,date_taken,device,size\n".to_string();
        let mut stmt = self
            .conn
            .prepare(
                "
                SELECT id, decision, path, date_taken, TRIM(COALESCE(device_make, '') || ' ' || COALESCE(device_model, '')), size
                FROM assets
                WHERE decision = ?
                ORDER BY folder, name
                ",
            )
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([decision], |row| {
                Ok(vec![
                    row.get::<_, i64>(0)?.to_string(),
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?.unwrap_or_default(),
                    row.get::<_, String>(4)?,
                    row.get::<_, i64>(5)?.to_string(),
                ])
            })
            .map_err(|error| error.to_string())?;
        for row in rows {
            csv.push_str(
                &row.map_err(|error| error.to_string())?
                    .into_iter()
                    .map(csv_escape)
                    .collect::<Vec<_>>()
                    .join(","),
            );
            csv.push('\n');
        }
        fs::write(&output, csv).map_err(|error| error.to_string())?;
        Ok(output.to_string_lossy().to_string())
    }

    fn bulk_crop_assets(
        &self,
        mut filters: SearchFilters,
        output_dir: &str,
        settings: CropSettings,
        mut progress: impl FnMut(CropProgress),
    ) -> Result<CropResult, String> {
        let output_dir = expanded_path(output_dir);
        fs::create_dir_all(&output_dir).map_err(|error| error.to_string())?;
        filters.kind = "image".to_string();
        filters.limit = settings.limit.clamp(1, 5000);
        filters.offset = 0;
        let assets = self.search_assets(filters)?.assets;
        let total = assets.len() as i64;
        let mut processed = 0;
        let mut skipped = 0;

        for (index, asset) in assets.iter().enumerate() {
            progress(CropProgress {
                current: index as i64,
                total,
                processed,
                skipped,
                current_path: Some(asset.path.clone()),
            });

            if asset.missing || !Path::new(&asset.path).exists() {
                skipped += 1;
                continue;
            }
            let Some((width, height)) = image_dimensions(asset)? else {
                skipped += 1;
                continue;
            };
            let left = percent_pixels(settings.left, width);
            let right = percent_pixels(settings.right, width);
            let top = percent_pixels(settings.top, height);
            let bottom = percent_pixels(settings.bottom, height);
            let crop_width = width - left - right;
            let crop_height = height - top - bottom;
            if crop_width < 20 || crop_height < 20 {
                skipped += 1;
                continue;
            }

            let output = output_dir.join(unique_crop_name(asset));
            if output.exists() {
                skipped += 1;
                continue;
            }
            let status = Command::new("sips")
                .arg("--cropOffset")
                .arg(top.to_string())
                .arg(left.to_string())
                .arg("--cropToHeightWidth")
                .arg(crop_height.to_string())
                .arg(crop_width.to_string())
                .arg(&asset.path)
                .arg("--out")
                .arg(&output)
                .status()
                .map_err(|error| error.to_string())?;
            if status.success() {
                processed += 1;
            } else {
                skipped += 1;
            }
        }
        progress(CropProgress {
            current: total,
            total,
            processed,
            skipped,
            current_path: None,
        });

        Ok(CropResult {
            output_dir: output_dir.to_string_lossy().to_string(),
            processed,
            skipped,
        })
    }
}

#[tauri::command]
fn scan_folder(
    app: tauri::AppHandle,
    state: tauri::State<AppState>,
    path: String,
    read_metadata: bool,
) -> Result<ScanResult, String> {
    state
        .library
        .lock()
        .map_err(|error| error.to_string())?
        .scan_folder(&path, read_metadata, |payload| {
            let _ = app.emit("scan-progress", payload);
        })
}

#[tauri::command]
fn search_assets(
    state: tauri::State<AppState>,
    filters: SearchFilters,
) -> Result<SearchResult, String> {
    state
        .library
        .lock()
        .map_err(|error| error.to_string())?
        .search_assets(filters)
}

#[tauri::command]
fn get_stats(state: tauri::State<AppState>) -> Result<LibraryStats, String> {
    state
        .library
        .lock()
        .map_err(|error| error.to_string())?
        .stats()
}

#[tauri::command]
fn set_decision(
    state: tauri::State<AppState>,
    asset_id: i64,
    decision: String,
) -> Result<Asset, String> {
    state
        .library
        .lock()
        .map_err(|error| error.to_string())?
        .set_decision(asset_id, &decision)
}

#[tauri::command]
fn set_tags(
    state: tauri::State<AppState>,
    asset_id: i64,
    tags: Vec<AssetTagInput>,
) -> Result<Asset, String> {
    state
        .library
        .lock()
        .map_err(|error| error.to_string())?
        .set_tags(asset_id, tags)
}

#[tauri::command]
async fn import_digikam(
    database_path: String,
    root_override: String,
) -> Result<DigikamImportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        workbench::connection()?.import_digikam(&database_path, &root_override)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn run_czkawka(
    mode: String,
    folder_path: String,
    similarity: String,
) -> Result<CzkawkaResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        workbench::connection()?.run_czkawka(&mode, &folder_path, &similarity)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn list_duplicate_groups(
    state: tauri::State<AppState>,
    limit: i64,
    offset: i64,
) -> Result<Vec<DuplicateGroup>, String> {
    state
        .library
        .lock()
        .map_err(|error| error.to_string())?
        .list_duplicate_groups(limit, offset)
}

#[tauri::command]
fn reset_library(state: tauri::State<AppState>) -> Result<(), String> {
    state
        .library
        .lock()
        .map_err(|error| error.to_string())?
        .reset_library()
}

#[tauri::command]
fn export_review_list(
    state: tauri::State<AppState>,
    decision: String,
    output_path: Option<String>,
) -> Result<String, String> {
    state
        .library
        .lock()
        .map_err(|error| error.to_string())?
        .export_review_list(&decision, output_path.as_deref())
}

#[tauri::command]
async fn bulk_crop_assets(
    app: tauri::AppHandle,
    filters: SearchFilters,
    output_dir: String,
    settings: CropSettings,
) -> Result<CropResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        workbench::connection()?.bulk_crop_assets(filters, &output_dir, settings, |payload| {
            let _ = app.emit("crop-progress", payload);
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn mark_missing(state: tauri::State<AppState>) -> Result<i64, String> {
    state
        .library
        .lock()
        .map_err(|error| error.to_string())?
        .mark_missing()
}

#[tauri::command]
fn reveal_asset(state: tauri::State<AppState>, asset_id: i64) -> Result<(), String> {
    let asset = state
        .library
        .lock()
        .map_err(|error| error.to_string())?
        .get_asset(asset_id)?;
    Command::new("open")
        .arg("-R")
        .arg(asset.path)
        .spawn()
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
fn open_asset(state: tauri::State<AppState>, asset_id: i64) -> Result<(), String> {
    let asset = state
        .library
        .lock()
        .map_err(|error| error.to_string())?
        .get_asset(asset_id)?;
    Command::new("open")
        .arg(asset.path)
        .spawn()
        .map_err(|error| error.to_string())?;
    Ok(())
}

pub fn run() {
    let library = Library::new().expect("failed to initialize Shelf Local database");
    workbench::install_helper().expect("failed to install native helper");
    workbench::recover().expect("failed to recover disk jobs");
    tauri::Builder::default()
        .manage(workbench::WorkState::default())
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            library: Mutex::new(library),
        })
        .invoke_handler(tauri::generate_handler![
            workbench::work_playback,
            workbench::work_overview,
            workbench::work_printers,
            workbench::work_print,
            workbench::work_print_queue,
            workbench::work_print_cancel,
            workbench::work_photos,
            workbench::work_photos_preview,
            workbench::work_photos_copy,
            workbench::work_browse,
            workbench::work_edit,
            workbench::work_undo,
            workbench::work_start,
            workbench::work_control,
            workbench::work_duplicates,
            workbench::work_visible,
            workbench::work_preview,
            workbench::work_relink,
            workbench::work_plan,
            workbench::work_execute,
            workbench::work_results,
            workbench::work_export_list,
            scan_folder,
            search_assets,
            get_stats,
            set_decision,
            set_tags,
            import_digikam,
            run_czkawka,
            list_duplicate_groups,
            reset_library,
            export_review_list,
            bulk_crop_assets,
            mark_missing,
            reveal_asset,
            open_asset
        ])
        .run(tauri::generate_context!())
        .expect("error while running Shelf Local");
}

fn app_db_path() -> Result<PathBuf, String> {
    if let Some(path) = std::env::var_os("SHELF_LOCAL_DATA_DIR") {
        return Ok(PathBuf::from(path).join("shelf.db"));
    }
    let base = dirs::data_dir().ok_or_else(|| "Cannot find app data directory.".to_string())?;
    Ok(base.join("Shelf Local").join("shelf.db"))
}

fn expanded_path(path: &str) -> PathBuf {
    if let Some(rest) = path.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(path)
}

fn should_visit(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .map(|name| !SKIP_DIRS.contains(&name) && !name.starts_with('.'))
        .unwrap_or(true)
}

fn media_kind(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_lowercase();
    if IMAGE_EXTS.contains(&ext.as_str()) {
        return Some("image");
    }
    if VIDEO_EXTS.contains(&ext.as_str()) {
        return Some("video");
    }
    None
}

fn basic_asset(path: &Path, metadata: &fs::Metadata, kind: &str, source: &str) -> AssetDraft {
    let mtime = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs_f64())
        .unwrap_or(0.0);
    let date_taken = date_from_name(path).or_else(|| {
        metadata.modified().ok().map(|time| {
            DateTime::<Local>::from(time)
                .format("%Y-%m-%dT%H:%M:%S")
                .to_string()
        })
    });
    let path_string = path.to_string_lossy().to_string();
    AssetDraft {
        path: path_string.clone(),
        name: path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("")
            .to_string(),
        folder: path
            .parent()
            .unwrap_or(Path::new(""))
            .to_string_lossy()
            .to_string(),
        ext: path
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or("")
            .to_lowercase(),
        kind: kind.to_string(),
        size: metadata.len() as i64,
        mtime,
        year: year_from_date(date_taken.as_deref()),
        folder_year: folder_year(&path_string),
        date_taken,
        device_make: None,
        device_model: None,
        width: None,
        height: None,
        source: source.to_string(),
        rating: None,
        missing: false,
        digikam_id: None,
    }
}

fn date_from_name(path: &Path) -> Option<String> {
    let raw_name = path.file_name()?.to_str()?;
    let name = normalize_digits(raw_name);
    let patterns = [
        r"(?:IMG|VID|PXL|MVIMG|Screenshot)[_-]?(\d{4})(\d{2})(\d{2})[_ -]?(\d{2})(\d{2})(\d{2})?",
        r"Screenshot[_ -](\d{4})-(\d{2})-(\d{2})[_ -]at[_ -](\d{1,2})[._-](\d{2})[._-](\d{2})",
        r"CleanShot[_ -](\d{4})-(\d{2})-(\d{2})[_ -]at[_ -](\d{1,2})[._-](\d{2})[._-](\d{2})",
        r"(\d{4})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})",
        r"(\d{4})-(\d{2})-(\d{2})",
    ];
    for pattern in patterns {
        if let Ok(re) = Regex::new(pattern) {
            if let Some(captures) = re.captures(&name) {
                let year = captures.get(1)?.as_str();
                let month = captures.get(2)?.as_str();
                let day = captures.get(3)?.as_str();
                let hour = captures.get(4).map(|m| m.as_str()).unwrap_or("00");
                let minute = captures.get(5).map(|m| m.as_str()).unwrap_or("00");
                let second = captures.get(6).map(|m| m.as_str()).unwrap_or("00");
                if valid_date_parts(year, month, day, hour, minute, second) {
                    return Some(format!(
                        "{year}-{:0>2}-{:0>2}T{:0>2}:{:0>2}:{:0>2}",
                        month, day, hour, minute, second
                    ));
                }
            }
        }
    }
    None
}

fn valid_date_parts(
    year: &str,
    month: &str,
    day: &str,
    hour: &str,
    minute: &str,
    second: &str,
) -> bool {
    let parsed = || -> Option<(i64, i64, i64, i64, i64, i64)> {
        Some((
            year.parse().ok()?,
            month.parse().ok()?,
            day.parse().ok()?,
            hour.parse().ok()?,
            minute.parse().ok()?,
            second.parse().ok()?,
        ))
    };
    let Some((year, month, day, hour, minute, second)) = parsed() else {
        return false;
    };
    (1900..=2100).contains(&year)
        && (1..=12).contains(&month)
        && (1..=31).contains(&day)
        && (0..=23).contains(&hour)
        && (0..=59).contains(&minute)
        && (0..=59).contains(&second)
}

fn normalize_digits(value: &str) -> String {
    value
        .chars()
        .map(|ch| match ch {
            '٠' | '۰' => '0',
            '١' | '۱' => '1',
            '٢' | '۲' => '2',
            '٣' | '۳' => '3',
            '٤' | '۴' => '4',
            '٥' | '۵' => '5',
            '٦' | '۶' => '6',
            '٧' | '۷' => '7',
            '٨' | '۸' => '8',
            '٩' | '۹' => '9',
            _ => ch,
        })
        .collect()
}

fn folder_year(path: &str) -> Option<i64> {
    let re = Regex::new(r"(?<!\d)((?:19|20)\d{2})(?!\d)").ok()?;
    re.captures_iter(path)
        .filter_map(|capture| capture.get(1)?.as_str().parse::<i64>().ok())
        .last()
}

fn year_from_date(date: Option<&str>) -> Option<i64> {
    date?.get(0..4)?.parse::<i64>().ok()
}

fn first_date(item: &JsonValue) -> Option<String> {
    for key in [
        "DateTimeOriginal",
        "CreateDate",
        "MediaCreateDate",
        "TrackCreateDate",
        "ModifyDate",
        "FileModifyDate",
    ] {
        if let Some(value) = item
            .get(key)
            .and_then(JsonValue::as_str)
            .and_then(|value| clean_date(Some(value)))
        {
            return Some(value);
        }
    }
    None
}

fn clean_date(value: Option<&str>) -> Option<String> {
    let mut text = normalize_digits(value?.trim()).replace('\0', "");
    if text.is_empty() || text == "0000:00:00 00:00:00" {
        return None;
    }
    if Regex::new(r"^\d{4}:\d{2}:\d{2}").ok()?.is_match(&text) {
        text = text.replacen(':', "-", 1).replacen(':', "-", 1);
    }
    let text = text.replace(' ', "T");
    let re = Regex::new(r"^(\d{4})-(\d{2})-(\d{2})T?(\d{2})?:?(\d{2})?:?(\d{2})?").ok()?;
    if let Some(captures) = re.captures(&text) {
        let year = captures.get(1)?.as_str();
        let month = captures.get(2)?.as_str();
        let day = captures.get(3)?.as_str();
        let hour = captures.get(4).map(|m| m.as_str()).unwrap_or("00");
        let minute = captures.get(5).map(|m| m.as_str()).unwrap_or("00");
        let second = captures.get(6).map(|m| m.as_str()).unwrap_or("00");
        if valid_date_parts(year, month, day, hour, minute, second) {
            return Some(text);
        }
    }
    None
}

fn first_string(item: &JsonValue, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(value) = item.get(*key).and_then(JsonValue::as_str) {
            let clean = value.trim();
            if !clean.is_empty() {
                return Some(clean.to_string());
            }
        }
    }
    None
}

fn first_int(item: &JsonValue, keys: &[&str]) -> Option<i64> {
    for key in keys {
        if let Some(value) = item.get(*key).and_then(JsonValue::as_i64) {
            return Some(value);
        }
    }
    None
}

fn clean_optional(value: Option<String>) -> Option<String> {
    let text = value?.trim().to_string();
    if text.is_empty() || text == "-" || text == "(null)" {
        None
    } else {
        Some(text)
    }
}

fn table_exists(conn: &Connection, table: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?)",
        [table],
        |row| row.get::<_, i64>(0),
    )
    .map(|exists| exists == 1)
    .map_err(|error| error.to_string())
}

fn table_columns(conn: &Connection, table: &str) -> Result<HashSet<String>, String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({})", quote_identifier(table)))
        .map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<HashSet<_>, _>>()
        .map_err(|error| error.to_string())
}

fn optional_column_expr(
    alias: &str,
    columns: &HashSet<String>,
    candidates: &[&str],
    fallback: &str,
) -> String {
    for candidate in candidates {
        if let Some(column) = find_column(columns, candidate) {
            return format!("{alias}.{}", quote_identifier(column));
        }
    }
    fallback.to_string()
}

fn optional_coalesce_expr(
    alias: &str,
    columns: &HashSet<String>,
    candidates: &[&str],
    fallback: &str,
) -> String {
    let expressions = candidates
        .iter()
        .filter_map(|candidate| find_column(columns, candidate))
        .map(|column| format!("{alias}.{}", quote_identifier(column)))
        .collect::<Vec<_>>();
    match expressions.len() {
        0 => fallback.to_string(),
        1 => expressions[0].clone(),
        _ => format!("COALESCE({})", expressions.join(", ")),
    }
}

fn find_column<'a>(columns: &'a HashSet<String>, wanted: &str) -> Option<&'a str> {
    columns
        .iter()
        .find(|column| column.eq_ignore_ascii_case(wanted))
        .map(String::as_str)
}

fn quote_identifier(identifier: &str) -> String {
    format!("\"{}\"", identifier.replace('"', "\"\""))
}

fn digikam_path(
    root_override: &str,
    identifier: &str,
    specific: &str,
    relative: &str,
    name: &str,
) -> String {
    let root_override = root_override.trim();
    if !root_override.is_empty() {
        let root = expanded_path(root_override);
        let candidates = [
            root.join(specific.trim_start_matches('/'))
                .join(relative.trim_start_matches('/'))
                .join(name),
            root.join(relative.trim_start_matches('/')).join(name),
            root.join(name),
        ];
        if let Some(existing) = candidates.iter().find(|candidate| candidate.exists()) {
            return existing.to_string_lossy().to_string();
        }
        return candidates[1].to_string_lossy().to_string();
    }

    let root = if identifier.starts_with("file://") {
        identifier.trim_start_matches("file://").to_string()
    } else if identifier.starts_with('/') {
        identifier.to_string()
    } else if !specific.trim().is_empty() {
        specific.to_string()
    } else {
        expanded_path(root_override).to_string_lossy().to_string()
    };
    let root = PathBuf::from(root);
    let specific = specific.trim_start_matches('/');
    let path = if !specific.is_empty() && !root.ends_with(specific) {
        root.join(specific)
            .join(relative.trim_start_matches('/'))
            .join(name)
    } else {
        root.join(relative.trim_start_matches('/')).join(name)
    };
    path.to_string_lossy().to_string()
}

fn which(command: &str) -> Option<String> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        let candidate = dir.join(command);
        if candidate.is_file() {
            return Some(candidate.to_string_lossy().to_string());
        }
    }
    None
}

fn parse_czkawka_groups(text: &str) -> Vec<ParsedCzkawkaGroup> {
    let mut groups = Vec::new();
    let mut current_label = String::new();
    let mut current_size = None;
    let mut current_paths = Vec::new();

    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("----") {
            push_parsed_group(
                &mut groups,
                &mut current_label,
                &mut current_size,
                &mut current_paths,
            );
            current_label = trimmed.trim_matches('-').trim().to_string();
            current_size = parse_size_bytes(trimmed);
            continue;
        }
        if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() > 1 {
            let path = trimmed.trim_matches('"').replace("\\\"", "\"");
            if media_kind(Path::new(&path)).is_some() {
                current_paths.push(path);
            }
        }
    }
    push_parsed_group(
        &mut groups,
        &mut current_label,
        &mut current_size,
        &mut current_paths,
    );
    groups
}

fn push_parsed_group(
    groups: &mut Vec<ParsedCzkawkaGroup>,
    label: &mut String,
    size_bytes: &mut Option<i64>,
    paths: &mut Vec<String>,
) {
    if paths.len() > 1 {
        groups.push(ParsedCzkawkaGroup {
            label: if label.is_empty() {
                "Duplicate group".to_string()
            } else {
                label.clone()
            },
            size_bytes: *size_bytes,
            paths: std::mem::take(paths),
        });
    } else {
        paths.clear();
    }
    label.clear();
    *size_bytes = None;
}

fn parse_size_bytes(line: &str) -> Option<i64> {
    let re = Regex::new(r"\((\d+)\)").ok()?;
    re.captures(line)
        .and_then(|capture| capture.get(1))
        .and_then(|match_| match_.as_str().parse::<i64>().ok())
}

fn image_difference_for_preset(preset: &str) -> &'static str {
    match preset {
        "VeryHigh" => "2",
        "Medium" => "10",
        "Small" => "20",
        _ => "5",
    }
}

fn video_tolerance_for_preset(preset: &str) -> &'static str {
    match preset {
        "VeryHigh" => "3",
        "Medium" => "12",
        "Small" => "18",
        _ => "8",
    }
}

fn image_dimensions(asset: &Asset) -> Result<Option<(i64, i64)>, String> {
    if let (Some(width), Some(height)) = (asset.width, asset.height) {
        if width > 0 && height > 0 {
            return Ok(Some((width, height)));
        }
    }
    let output = Command::new("sips")
        .arg("-g")
        .arg("pixelWidth")
        .arg("-g")
        .arg("pixelHeight")
        .arg(&asset.path)
        .output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Ok(None);
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let width = parse_sips_dimension(&text, "pixelWidth");
    let height = parse_sips_dimension(&text, "pixelHeight");
    Ok(width.zip(height))
}

fn parse_sips_dimension(text: &str, key: &str) -> Option<i64> {
    text.lines().find_map(|line| {
        let line = line.trim();
        if !line.starts_with(key) {
            return None;
        }
        line.split(':').nth(1)?.trim().parse().ok()
    })
}

fn percent_pixels(percent: f64, size: i64) -> i64 {
    (((percent.clamp(0.0, 90.0) / 100.0) * size as f64).round() as i64).clamp(0, size)
}

fn unique_crop_name(asset: &Asset) -> String {
    let stem = Path::new(&asset.name)
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("image");
    let ext = Path::new(&asset.name)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("jpg");
    format!("{}-shelf-crop-{}.{}", stem, asset.id, ext)
}

fn now_string() -> String {
    Local::now().format("%Y-%m-%dT%H:%M:%S").to_string()
}

fn csv_escape(value: String) -> String {
    if value.contains(',') || value.contains('"') || value.contains('\n') {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value
    }
}
