use super::*;
use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::sync::{
    atomic::{AtomicBool, AtomicU8, Ordering},
    Arc,
};
use std::time::{Duration, SystemTime};
use tauri::Manager;

const CACHE_LIMIT: u64 = 1_000_000_000;
static MEDIA_LOCK: Mutex<()> = Mutex::new(());
static VISIBLE: AtomicBool = AtomicBool::new(true);
#[derive(Default)]
pub struct WorkState {
    active: Mutex<HashMap<i64, Arc<AtomicU8>>>,
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn db() -> Result<Library, String> {
    connect(app_db_path()?)
}
pub(super) fn connection() -> Result<Library, String> {
    db()
}
fn connect(path: PathBuf) -> Result<Library, String> {
    let conn = Connection::open(&path).map_err(err)?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(err)?;
    conn.pragma_update(None, "foreign_keys", "ON")
        .map_err(err)?;
    Ok(Library {
        conn,
        db_path: path,
    })
}
pub fn migrate(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS sources(id INTEGER PRIMARY KEY, root TEXT UNIQUE NOT NULL, volume TEXT NOT NULL, relative TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS file_facts(asset_id INTEGER PRIMARY KEY, source_id INTEGER NOT NULL, relative TEXT NOT NULL, fingerprint TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS review_flags(asset_id INTEGER PRIMARY KEY, print INTEGER NOT NULL DEFAULT 0, screenshot INTEGER NOT NULL DEFAULT -1);
        CREATE TABLE IF NOT EXISTS disk_jobs(id INTEGER PRIMARY KEY, kind TEXT NOT NULL, root TEXT NOT NULL, status TEXT NOT NULL, current INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0, detail TEXT NOT NULL DEFAULT '');
        CREATE TABLE IF NOT EXISTS job_seen(job_id INTEGER,asset_id INTEGER,PRIMARY KEY(job_id,asset_id));
        CREATE TABLE IF NOT EXISTS job_dirs(job_id INTEGER NOT NULL, path TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(job_id,path));
        CREATE TABLE IF NOT EXISTS exact_pairs(a INTEGER,b INTEGER,af TEXT,bf TEXT,equal INTEGER,PRIMARY KEY(a,b));
        CREATE TABLE IF NOT EXISTS content_cache(asset_id INTEGER PRIMARY KEY, fingerprint TEXT NOT NULL, sample TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS undo_review(id INTEGER PRIMARY KEY, snapshot TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS action_plans(id INTEGER PRIMARY KEY, payload TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS export_staging(job_id INTEGER,asset_id INTEGER,path TEXT NOT NULL,identity TEXT NOT NULL,target TEXT NOT NULL DEFAULT '',PRIMARY KEY(job_id,asset_id));
        CREATE TABLE IF NOT EXISTS operation_log(id INTEGER PRIMARY KEY, asset_id INTEGER, operation TEXT NOT NULL, outcome TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS preview_failures(cache_key TEXT PRIMARY KEY, reason TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS media_facts(asset_id INTEGER PRIMARY KEY, fingerprint TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS idx_assets_size ON assets(size);
        CREATE INDEX IF NOT EXISTS idx_facts_source ON file_facts(source_id);
        ") .map_err(err)
}
pub fn recover() -> Result<(), String> {
    db()?.conn.execute("UPDATE disk_jobs SET status='paused', detail='Interrupted. Resume to continue.' WHERE status IN ('running','pausing')", []).map_err(err)?;
    Ok(())
}
fn native(args: &[&str]) -> Result<JsonValue, String> {
    serde_json::from_slice(&native_raw(args)?).map_err(err)
}
fn native_raw(args: &[&str]) -> Result<Vec<u8>, String> {
    let dir = app_db_path()?.parent().unwrap().join("native");
    fs::create_dir_all(&dir).map_err(err)?;
    let helper = dir.join("shelf-media-v2");
    // Build embeds the helper; extraction is serialized before any disk workers start.
    if !helper.exists() {
        return Err("Native helper not initialized".into());
    }
    let mut command = Command::new("/usr/bin/nice");
    command.args(["-n", "10"]).arg(helper).args(args);
    let output = if matches!(args.first(), Some(&"preview" | &"photos-preview")) {
        let mut child = command
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .map_err(err)?;
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        loop {
            if child.try_wait().map_err(err)?.is_some() {
                break;
            }
            if std::time::Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Preview timed out. Open this file in its application.".into());
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        child.wait_with_output().map_err(err)?
    } else {
        command.output().map_err(err)?
    };
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).to_string());
    }
    Ok(output.stdout)
}
pub fn install_helper() -> Result<(), String> {
    let dir = app_db_path()?.parent().unwrap().join("native");
    fs::create_dir_all(&dir).map_err(err)?;
    let path = dir.join("shelf-media-v2");
    let bytes = include_bytes!(concat!(env!("OUT_DIR"), "/shelf-media"));
    if fs::read(&path).ok().as_deref() != Some(bytes.as_slice()) {
        let tmp = dir.join("shelf-media.tmp");
        fs::write(&tmp, bytes).map_err(err)?;
        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o700)).map_err(err)?;
        fs::rename(tmp, path).map_err(err)?;
    }
    Ok(())
}
fn volume(path: &Path) -> Result<(String, PathBuf, u64), String> {
    let v = native(&["volume", &path.to_string_lossy()])?;
    Ok((
        v["uuid"].as_str().ok_or("Missing volume UUID")?.into(),
        PathBuf::from(v["mount"].as_str().ok_or("Missing mount")?),
        v["available"].as_u64().unwrap_or(0),
    ))
}
fn fingerprint(meta: &fs::Metadata) -> String {
    format!(
        "{}:{}:{}:{}:{}:{}",
        meta.ino(),
        meta.len(),
        meta.mtime(),
        meta.mtime_nsec(),
        meta.ctime(),
        meta.ctime_nsec()
    )
}
fn canonical_dir(path: &str) -> Result<PathBuf, String> {
    let p = fs::canonicalize(expanded_path(path)).map_err(err)?;
    if !p.is_dir() {
        return Err("Choose a folder".into());
    }
    Ok(p)
}
fn validate(lib: &Library, asset: &Asset) -> Result<fs::Metadata, String> {
    let (root, expected_volume, expected): (String,String,String) = lib.conn.query_row(
        "SELECT s.root,s.volume,f.fingerprint FROM file_facts f JOIN sources s ON s.id=f.source_id WHERE f.asset_id=?",[asset.id],|r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|_| "Inventory this folder before performing file operations".to_string())?;
    let p = Path::new(&asset.path);
    if !p.starts_with(&root) || fs::canonicalize(p).map_err(err)? != p {
        return Err("File path changed or is a symbolic link; inventory again".into());
    }
    if volume(p)?.0 != expected_volume {
        return Err("Source drive identity changed. Reconnect or explicitly relink it.".into());
    }
    let meta = fs::symlink_metadata(p).map_err(err)?;
    if !meta.is_file() || fingerprint(&meta) != expected {
        return Err("File changed since inventory. Inventory this folder again.".into());
    }
    Ok(meta)
}
#[derive(Clone, Serialize)]
pub struct Job {
    id: i64,
    kind: String,
    root: String,
    status: String,
    current: i64,
    errors: i64,
    detail: String,
}
#[derive(Serialize)]
pub struct Source {
    id: i64,
    root: String,
    volume: String,
}
#[derive(Serialize)]
pub struct Folder {
    path: String,
    bytes: i64,
    count: i64,
}
#[derive(Serialize)]
pub struct Camera {
    make: String,
    model: String,
    count: i64,
}
#[derive(Serialize)]
pub struct Overview {
    cameras: Vec<Camera>,
    unread: i64,
    total: i64,
    bytes: i64,
    candidates: i64,
    candidate_bytes: i64,
    prints: i64,
    folders: Vec<Folder>,
    sources: Vec<Source>,
    jobs: Vec<Job>,
    cache_bytes: u64,
}
#[tauri::command]
pub fn work_overview() -> Result<Overview, String> {
    let lib = db()?;
    let mut stmt=lib.conn.prepare("SELECT id,kind,root,status,current,errors,detail FROM disk_jobs ORDER BY id DESC LIMIT 12").map_err(err)?;
    let jobs = stmt
        .query_map([], |r| {
            Ok(Job {
                id: r.get(0)?,
                kind: r.get(1)?,
                root: r.get(2)?,
                status: r.get(3)?,
                current: r.get(4)?,
                errors: r.get(5)?,
                detail: r.get(6)?,
            })
        })
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err)?;
    let mut stmt=lib.conn.prepare("SELECT folder,SUM(size),COUNT(*) FROM assets WHERE missing=0 GROUP BY folder ORDER BY SUM(size) DESC").map_err(err)?;
    let folders = stmt
        .query_map([], |r| {
            Ok(Folder {
                path: r.get(0)?,
                bytes: r.get(1)?,
                count: r.get(2)?,
            })
        })
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err)?;
    let mut stmt = lib
        .conn
        .prepare("SELECT id,root,volume FROM sources ORDER BY root")
        .map_err(err)?;
    let sources: Vec<Source> = stmt
        .query_map([], |r| {
            Ok(Source {
                id: r.get(0)?,
                root: r.get(1)?,
                volume: r.get(2)?,
            })
        })
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err)?;
    let mut totals: BTreeMap<String, (i64, i64)> = BTreeMap::new();
    for folder in folders {
        let stop = sources
            .iter()
            .filter(|s| Path::new(&folder.path).starts_with(&s.root))
            .min_by_key(|s| s.root.len())
            .map(|s| Path::new(&s.root));
        for ancestor in Path::new(&folder.path).ancestors() {
            if stop.is_none() && ancestor != Path::new(&folder.path) {
                break;
            }
            if let Some(stop) = stop {
                if !ancestor.starts_with(stop) {
                    break;
                }
            }
            let total = totals.entry(ancestor.to_string_lossy().into()).or_default();
            total.0 += folder.bytes;
            total.1 += folder.count;
        }
    }
    let mut folders: Vec<Folder> = totals
        .into_iter()
        .map(|(path, (bytes, count))| Folder { path, bytes, count })
        .collect();
    folders.sort_by(|a, b| b.bytes.cmp(&a.bytes).then(a.path.cmp(&b.path)));
    let (total,bytes,candidates,candidate_bytes,prints)=lib.conn.query_row("SELECT COUNT(*),COALESCE(SUM(size),0),COALESCE(SUM(decision='dispose'),0),COALESCE(SUM(CASE WHEN decision='dispose' THEN size ELSE 0 END),0),(SELECT COUNT(*) FROM review_flags f JOIN assets a ON a.id=f.asset_id WHERE f.print=1 AND a.missing=0) FROM assets WHERE missing=0",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).map_err(err)?;
    let mut stmt = lib.conn.prepare("SELECT COALESCE(device_make,''),COALESCE(device_model,''),COUNT(*) FROM assets WHERE missing=0 AND kind IN('image','video') GROUP BY 1,2 ORDER BY 3 DESC,2").map_err(err)?;
    let cameras = stmt
        .query_map([], |r| {
            Ok(Camera {
                make: r.get(0)?,
                model: r.get(1)?,
                count: r.get(2)?,
            })
        })
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err)?;
    let unread = lib
        .conn
        .query_row(&format!("SELECT COUNT(*) {UNREAD}"), [], |r| r.get(0))
        .map_err(err)?;
    Ok(Overview {
        cameras,
        unread,
        total,
        bytes,
        candidates,
        candidate_bytes,
        prints,
        folders,
        sources,
        jobs,
        cache_bytes: cache_entries()?.iter().map(|e| e.2).sum(),
    })
}
#[derive(Deserialize)]
pub struct Browse {
    /// A model name, or "-" for photos that don't say what took them.
    #[serde(default)]
    camera: String,
    q: String,
    folder: String,
    kind: String,
    decision: String,
    print: bool,
    screenshot: bool,
    tag: String,
    sort: String,
    offset: i64,
}
#[derive(Serialize)]
pub struct Item {
    #[serde(flatten)]
    asset: Asset,
    print: bool,
    screenshot: bool,
}
fn item(lib: &Library, asset: Asset) -> Result<Item, String> {
    let flags: Option<(bool, i64)> = lib
        .conn
        .query_row(
            "SELECT print,screenshot FROM review_flags WHERE asset_id=?",
            [asset.id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?;
    let (print, screen) = flags.unwrap_or((false, -1));
    let name = asset.name.to_lowercase();
    let screenshot = if screen == -1 {
        asset.kind == "image"
            && (name.contains("screenshot")
                || name.contains("screen shot")
                || name.contains("screen_shot"))
    } else {
        screen != 0
    };
    Ok(Item {
        asset,
        print,
        screenshot,
    })
}
#[derive(Serialize)]
pub struct Page {
    items: Vec<Item>,
    total: i64,
}
#[tauri::command]
pub fn work_browse(filter: Browse) -> Result<Page, String> {
    let lib = db()?;
    let mut clauses = vec!["a.missing=0".to_string()];
    let mut values: Vec<Value> = vec![];
    if !filter.q.is_empty() {
        clauses.push("(a.name LIKE ? OR a.path LIKE ? OR COALESCE(a.device_make,'')||' '||COALESCE(a.device_model,'') LIKE ?)".into());
        for _ in 0..3 {
            values.push(Value::Text(format!("%{}%", filter.q)));
        }
    }
    if !filter.folder.is_empty() {
        clauses.push("(a.folder=? OR substr(a.folder,1,length(?)+1)=?||'/')".into());
        for _ in 0..3 {
            values.push(Value::Text(filter.folder.trim_end_matches('/').into()));
        }
    }
    if filter.kind != "all" {
        clauses.push("a.kind=?".into());
        values.push(Value::Text(filter.kind));
    }
    if filter.camera == "-" {
        clauses.push(
            "a.kind IN('image','video') AND COALESCE(a.device_model,a.device_make,'')=''".into(),
        );
    } else if !filter.camera.is_empty() {
        clauses.push("COALESCE(NULLIF(a.device_model,''),a.device_make)=?".into());
        values.push(Value::Text(filter.camera));
    }
    if filter.decision != "all" {
        clauses.push("a.decision=?".into());
        values.push(Value::Text(filter.decision));
    }
    if filter.print {
        clauses.push("COALESCE(f.print,0)=1".into());
    }
    if filter.screenshot {
        clauses.push("a.kind='image' AND (f.screenshot IN (1,-2) OR (COALESCE(f.screenshot,-1)=-1 AND (lower(a.name) LIKE '%screenshot%' OR lower(a.name) LIKE '%screen shot%' OR lower(a.name) LIKE '%screen_shot%')))".into());
    }
    if !filter.tag.is_empty() {
        clauses.push("EXISTS(SELECT 1 FROM asset_tags x JOIN tags t ON t.id=x.tag_id WHERE x.asset_id=a.id AND t.name=?)".into());
        values.push(Value::Text(filter.tag));
    }
    let base = format!(
        "FROM assets a LEFT JOIN review_flags f ON f.asset_id=a.id WHERE {}",
        clauses.join(" AND ")
    );
    let total = lib
        .conn
        .query_row(
            &format!("SELECT COUNT(*) {base}"),
            params_from_iter(values.iter()),
            |r| r.get(0),
        )
        .map_err(err)?;
    let order = match filter.sort.as_str() {
        "size" => "a.size DESC,a.id",
        "name" => "a.folder,a.name,a.id",
        _ => "a.date_taken IS NULL,a.date_taken DESC,a.id",
    };
    values.push(Value::Integer(filter.offset.max(0)));
    let mut stmt = lib
        .conn
        .prepare(&format!(
            "SELECT a.* {base} ORDER BY {order} LIMIT 72 OFFSET ?"
        ))
        .map_err(err)?;
    let assets = stmt
        .query_map(params_from_iter(values.iter()), |r| lib.asset_from_row(r))
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err)?;
    let mut items = vec![];
    for mut a in assets {
        a.tags = lib.tags_for_asset(a.id)?;
        items.push(item(&lib, a)?);
    }
    Ok(Page { items, total })
}
#[derive(Deserialize)]
pub struct Edit {
    ids: Vec<i64>,
    decision: Option<String>,
    print: Option<bool>,
    screenshot: Option<bool>,
    tag: Option<String>,
    category: Option<String>,
    remove: Option<bool>,
}
#[derive(Serialize, Deserialize)]
struct Snapshot {
    id: i64,
    decision: String,
    print: bool,
    screenshot: i64,
    tags: Vec<AssetTagInput>,
}
fn snapshot(lib: &Library, id: i64) -> Result<Snapshot, String> {
    let a = lib.get_asset(id)?;
    let (print, screenshot) = lib
        .conn
        .query_row(
            "SELECT print,screenshot FROM review_flags WHERE asset_id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?
        .unwrap_or((false, -1));
    Ok(Snapshot {
        id,
        decision: a.decision,
        print,
        screenshot,
        tags: a
            .tags
            .into_iter()
            .map(|t| AssetTagInput {
                name: t.name,
                category: t.category,
            })
            .collect(),
    })
}
fn transaction<T>(lib: &Library, f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    lib.conn.execute_batch("BEGIN IMMEDIATE").map_err(err)?;
    match f() {
        Ok(v) => {
            lib.conn.execute_batch("COMMIT").map_err(err)?;
            Ok(v)
        }
        Err(e) => {
            let _ = lib.conn.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}
#[tauri::command]
pub fn work_edit(edit: Edit) -> Result<(), String> {
    if edit.ids.is_empty() || edit.ids.len() > 1000 {
        return Err("Select between 1 and 1,000 files".into());
    }
    if let Some(ref d) = edit.decision {
        if !["", "keep", "maybe", "dispose"].contains(&d.as_str()) {
            return Err("Invalid decision".into());
        }
    }
    let lib = db()?;
    transaction(&lib, || {
        let snapshots = edit
            .ids
            .iter()
            .map(|id| snapshot(&lib, *id))
            .collect::<Result<Vec<_>, _>>()?;
        lib.conn
            .execute(
                "INSERT INTO undo_review(snapshot) VALUES(?)",
                [serde_json::to_string(&snapshots).map_err(err)?],
            )
            .map_err(err)?;
        lib.conn.execute("DELETE FROM undo_review WHERE id NOT IN (SELECT id FROM undo_review ORDER BY id DESC LIMIT 20)",[]).map_err(err)?;
        for id in &edit.ids {
            lib.conn
                .execute(
                    "INSERT OR IGNORE INTO review_flags(asset_id) VALUES(?)",
                    [id],
                )
                .map_err(err)?;
            if let Some(ref d) = edit.decision {
                lib.conn
                    .execute("UPDATE assets SET decision=? WHERE id=?", params![d, id])
                    .map_err(err)?;
            }
            if let Some(p) = edit.print {
                let kind: String = lib
                    .conn
                    .query_row("SELECT kind FROM assets WHERE id=?", [id], |r| r.get(0))
                    .map_err(err)?;
                if p && kind != "image" {
                    return Err("Only images can be marked for printing".into());
                }
                lib.conn
                    .execute(
                        "UPDATE review_flags SET print=? WHERE asset_id=?",
                        params![p, id],
                    )
                    .map_err(err)?;
            }
            if let Some(s) = edit.screenshot {
                lib.conn
                    .execute(
                        "UPDATE review_flags SET screenshot=? WHERE asset_id=?",
                        params![s, id],
                    )
                    .map_err(err)?;
            }
            if let Some(ref tag) = edit.tag {
                let tag = tag.trim();
                if tag.is_empty() {
                    return Err("Tag cannot be empty".into());
                }
                if edit.remove.unwrap_or(false) {
                    lib.conn.execute("DELETE FROM asset_tags WHERE asset_id=? AND tag_id IN(SELECT id FROM tags WHERE name=?)",params![id,tag]).map_err(err)?;
                } else {
                    lib.conn
                        .execute(
                            "INSERT OR IGNORE INTO tags(name,category) VALUES(?,?)",
                            params![tag, edit.category.as_deref().unwrap_or("tag")],
                        )
                        .map_err(err)?;
                    lib.conn.execute("INSERT OR IGNORE INTO asset_tags(asset_id,tag_id) SELECT ?,id FROM tags WHERE name=?",params![id,tag]).map_err(err)?;
                }
            }
        }
        Ok(())
    })
}
#[tauri::command]
pub fn work_undo() -> Result<(), String> {
    let lib = db()?;
    transaction(&lib, || {
        let (id, json): (i64, String) = lib
            .conn
            .query_row(
                "SELECT id,snapshot FROM undo_review ORDER BY id DESC LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|_| "Nothing to undo".to_string())?;
        for s in serde_json::from_str::<Vec<Snapshot>>(&json).map_err(err)? {
            lib.conn
                .execute(
                    "UPDATE assets SET decision=? WHERE id=?",
                    params![s.decision, s.id],
                )
                .map_err(err)?;
            lib.conn.execute("INSERT INTO review_flags(asset_id,print,screenshot) VALUES(?,?,?) ON CONFLICT(asset_id) DO UPDATE SET print=excluded.print,screenshot=excluded.screenshot",params![s.id,s.print,s.screenshot]).map_err(err)?;
            lib.conn
                .execute("DELETE FROM asset_tags WHERE asset_id=?", [s.id])
                .map_err(err)?;
            for t in s.tags {
                lib.conn
                    .execute(
                        "INSERT OR IGNORE INTO tags(name,category) VALUES(?,?)",
                        params![t.name, t.category],
                    )
                    .map_err(err)?;
                lib.conn.execute("INSERT INTO asset_tags(asset_id,tag_id) SELECT ?,id FROM tags WHERE name=?",params![s.id,t.name]).map_err(err)?;
            }
        }
        lib.conn
            .execute("DELETE FROM undo_review WHERE id=?", [id])
            .map_err(err)?;
        Ok(())
    })
}
fn checkpoint(lib: &Library, id: i64, control: &AtomicU8) -> Result<(), String> {
    if control.load(Ordering::Relaxed) == 2 {
        return Err("Cancelled".into());
    }
    if control.load(Ordering::Relaxed) == 1 {
        lib.conn
            .execute("UPDATE disk_jobs SET status='paused' WHERE id=?", [id])
            .map_err(err)?;
        while control.load(Ordering::Relaxed) == 1 {
            std::thread::sleep(Duration::from_millis(100));
        }
        if control.load(Ordering::Relaxed) == 2 {
            return Err("Cancelled".into());
        }
        lib.conn
            .execute("UPDATE disk_jobs SET status='running' WHERE id=?", [id])
            .map_err(err)?;
    }
    Ok(())
}
fn progress(lib: &Library, id: i64, count: i64, detail: &str) -> Result<(), String> {
    lib.conn
        .execute(
            "UPDATE disk_jobs SET current=?,detail=? WHERE id=?",
            params![count, detail, id],
        )
        .map_err(err)?;
    Ok(())
}
fn job_error(lib: &Library, id: i64, detail: &str) {
    let _ = lib.conn.execute(
        "UPDATE disk_jobs SET errors=errors+1,detail=? WHERE id=?",
        params![detail, id],
    );
}
#[tauri::command]
pub fn work_start(
    app: tauri::AppHandle,
    state: tauri::State<WorkState>,
    kind: String,
    path: String,
) -> Result<i64, String> {
    if !["inventory", "duplicates", "details"].contains(&kind.as_str()) {
        return Err("Unknown job".into());
    }
    let root = if kind == "details" {
        PathBuf::from("All drives")
    } else {
        canonical_dir(&path)?
    };
    let lib = db()?;
    let mut active = state.active.lock().map_err(err)?;
    if !active.is_empty() {
        return Err(
            "Finish or cancel the current disk job before starting a different one.".into(),
        );
    }
    let root = root.to_string_lossy().to_string();
    lib.conn
        .execute(
            "INSERT INTO disk_jobs(kind,root,status) VALUES(?,?,'running')",
            params![kind, root],
        )
        .map_err(err)?;
    let id = lib.conn.last_insert_rowid();
    let control = Arc::new(AtomicU8::new(0));
    active.insert(id, control.clone());
    spawn_job(app, id, kind, root, control);
    Ok(id)
}
fn spawn_job(app: tauri::AppHandle, id: i64, kind: String, root: String, control: Arc<AtomicU8>) {
    std::thread::spawn(move || {
        if let Ok(lib) = db() {
            let result = if kind == "inventory" {
                inventory(&lib, id, &root, &control)
            } else if kind == "duplicates" {
                duplicates(&lib, id, &root, &control)
            } else if kind == "details" {
                details(&lib, id, &control)
            } else {
                operation(&lib, id, &root, &control)
            };
            let (status, detail) = match result {
                Ok(()) => ("done", "Complete".into()),
                Err(e) if e == "Cancelled" => ("cancelled", e),
                Err(e) => ("failed", e),
            };
            let _ = lib.conn.execute(
                "UPDATE disk_jobs SET status=?,detail=? WHERE id=?",
                params![status, detail, id],
            );
        }
        if let Ok(mut active) = app.state::<WorkState>().active.lock() {
            active.remove(&id);
        };
    });
}
#[tauri::command]
pub fn work_control(
    app: tauri::AppHandle,
    state: tauri::State<WorkState>,
    id: i64,
    action: String,
) -> Result<(), String> {
    let lib = db()?;
    let mut active = state.active.lock().map_err(err)?;
    if let Some(c) = active.get(&id) {
        c.store(
            match action.as_str() {
                "pause" => 1,
                "resume" => 0,
                "cancel" => 2,
                _ => return Err("Invalid job action".into()),
            },
            Ordering::Relaxed,
        );
        lib.conn
            .execute(
                "UPDATE disk_jobs SET status=? WHERE id=?",
                params![
                    if action == "resume" {
                        "running"
                    } else if action == "pause" {
                        "pausing"
                    } else {
                        "running"
                    },
                    id
                ],
            )
            .map_err(err)?;
        return Ok(());
    }
    if action == "cancel" {
        lib.conn.execute("UPDATE disk_jobs SET status='cancelled' WHERE id=? AND status IN ('paused','failed')",[id]).map_err(err)?;
        return Ok(());
    }
    if action != "resume" || !active.is_empty() {
        return Err("Finish the current disk job first".into());
    }
    let (kind, root, status): (String, String, String) = lib
        .conn
        .query_row(
            "SELECT kind,root,status FROM disk_jobs WHERE id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(err)?;
    if !["paused", "failed"].contains(&status.as_str()) {
        return Err("This job cannot be resumed".into());
    }
    lib.conn
        .execute("UPDATE disk_jobs SET status='running' WHERE id=?", [id])
        .map_err(err)?;
    let control = Arc::new(AtomicU8::new(0));
    active.insert(id, control.clone());
    spawn_job(app, id, kind, root, control);
    Ok(())
}
fn inventory_asset(path: &Path, meta: &fs::Metadata, kind: &str) -> AssetDraft {
    AssetDraft {
        path: path.to_string_lossy().into(),
        name: path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into(),
        folder: path
            .parent()
            .unwrap_or(Path::new(""))
            .to_string_lossy()
            .into(),
        ext: path
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase(),
        kind: kind.into(),
        size: meta.len() as i64,
        mtime: meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
            .map(|d| d.as_secs_f64())
            .unwrap_or(0.),
        date_taken: None,
        year: None,
        folder_year: None,
        device_make: None,
        device_model: None,
        width: None,
        height: None,
        source: "inventory".into(),
        rating: None,
        missing: false,
        digikam_id: None,
    }
}
fn inventory(lib: &Library, id: i64, root: &str, control: &AtomicU8) -> Result<(), String> {
    let (uuid, mount, _) = volume(Path::new(root))?;
    let root_device = fs::metadata(root).map_err(err)?.dev();
    let existing: Option<String> = lib
        .conn
        .query_row("SELECT volume FROM sources WHERE root=?", [root], |r| {
            r.get(0)
        })
        .optional()
        .map_err(err)?;
    if existing.as_ref().is_some_and(|v| v != &uuid) {
        return Err("A different drive occupies this path. Relink the source explicitly.".into());
    }
    lib.conn
        .execute(
            "INSERT OR IGNORE INTO sources(root,volume,relative) VALUES(?,?,?)",
            params![
                root,
                uuid,
                Path::new(root)
                    .strip_prefix(mount)
                    .map_err(err)?
                    .to_string_lossy()
            ],
        )
        .map_err(err)?;
    let source: i64 = lib
        .conn
        .query_row("SELECT id FROM sources WHERE root=?", [root], |r| r.get(0))
        .map_err(err)?;
    lib.conn
        .execute(
            "INSERT OR IGNORE INTO job_dirs(job_id,path) VALUES(?,?)",
            params![id, root],
        )
        .map_err(err)?;
    let mut count: i64 = lib
        .conn
        .query_row("SELECT COUNT(*) FROM job_seen WHERE job_id=?", [id], |r| {
            r.get(0)
        })
        .map_err(err)?;
    loop {
        checkpoint(lib, id, control)?;
        let next: Option<String> = lib
            .conn
            .query_row(
                "SELECT path FROM job_dirs WHERE job_id=? AND done=0 ORDER BY path LIMIT 1",
                [id],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        let Some(dir) = next else { break };
        // Validate at directory boundaries; a disconnected/replaced volume stops the job.
        if volume(Path::new(&dir))?.0 != uuid {
            return Err("Source drive changed".into());
        }
        for entry in fs::read_dir(&dir).map_err(err)? {
            checkpoint(lib, id, control)?;
            let entry = match entry {
                Ok(e) => e,
                Err(e) => {
                    job_error(lib, id, &e.to_string());
                    continue;
                }
            };
            let path = entry.path();
            let meta = match fs::symlink_metadata(&path) {
                Ok(m) => m,
                Err(e) => {
                    job_error(lib, id, &e.to_string());
                    continue;
                }
            };
            if meta.file_type().is_symlink()
                || meta.dev() != root_device
                || path.starts_with(lib.db_path.parent().unwrap())
            {
                continue;
            }
            if meta.is_dir() {
                if ![
                    ".Trashes",
                    ".Spotlight-V100",
                    ".fseventsd",
                    ".TemporaryItems",
                ]
                .contains(&entry.file_name().to_string_lossy().as_ref())
                {
                    lib.conn
                        .execute(
                            "INSERT OR IGNORE INTO job_dirs(job_id,path) VALUES(?,?)",
                            params![id, path.to_string_lossy()],
                        )
                        .map_err(err)?;
                }
                continue;
            }
            if !meta.is_file() {
                continue;
            }
            let fp = fingerprint(&meta);
            let name = path.to_string_lossy();
            let old:Option<String>=lib.conn.query_row("SELECT f.fingerprint FROM file_facts f JOIN assets a ON a.id=f.asset_id WHERE a.path=?",[name.as_ref()],|r|r.get(0)).optional().map_err(err)?;
            if old.as_ref() != Some(&fp) {
                let kind = media_kind(&path).unwrap_or("file");
                let mut draft = inventory_asset(&path, &meta, kind);
                // Filesystem dates are not capture dates. Filename clues are not stored as facts.
                draft.date_taken = None;
                draft.year = None;
                transaction(lib, || {
                    let previous_source: Option<String> = lib
                        .conn
                        .query_row(
                            "SELECT source FROM assets WHERE path=?",
                            [name.as_ref()],
                            |r| r.get(0),
                        )
                        .optional()
                        .map_err(err)?;
                    let asset_id = lib.upsert_asset(&draft)?;
                    if old.is_some() || previous_source.as_deref() == Some("scan") {
                        lib.conn.execute("UPDATE assets SET date_taken=NULL,year=NULL,width=NULL,height=NULL,device_make=NULL,device_model=NULL WHERE id=?",[asset_id]).map_err(err)?;
                    }
                    lib.conn.execute("INSERT INTO file_facts(asset_id,source_id,relative,fingerprint) VALUES(?,?,?,?) ON CONFLICT(asset_id) DO UPDATE SET source_id=excluded.source_id,relative=excluded.relative,fingerprint=excluded.fingerprint",params![asset_id,source,path.strip_prefix(root).map_err(err)?.to_string_lossy(),fp]).map_err(err)?;
                    lib.conn
                        .execute("DELETE FROM content_cache WHERE asset_id=?", [asset_id])
                        .map_err(err)?;
                    Ok(())
                })?;
            }
            lib.conn
                .execute(
                    "UPDATE assets SET missing=0 WHERE path=? AND missing!=0",
                    [name.as_ref()],
                )
                .map_err(err)?;
            let added=lib.conn.execute("INSERT OR IGNORE INTO job_seen(job_id,asset_id) SELECT ?,id FROM assets WHERE path=?",params![id,name.as_ref()]).map_err(err)?;
            count += added as i64;
            if count % 50 == 0 {
                progress(lib, id, count, &name)?;
            }
        }
        transaction(lib, || {
            lib.conn
                .execute(
                    "UPDATE job_dirs SET done=1 WHERE job_id=? AND path=?",
                    params![id, dir],
                )
                .map_err(err)?;
            progress(lib, id, count, &dir)
        })?;
    }
    if volume(Path::new(root))?.0 != uuid {
        return Err("Source disconnected before reconciliation".into());
    }
    let errors: i64 = lib
        .conn
        .query_row("SELECT errors FROM disk_jobs WHERE id=?", [id], |r| {
            r.get(0)
        })
        .map_err(err)?;
    if errors == 0 {
        lib.conn.execute("UPDATE assets SET missing=1 WHERE id IN(SELECT a.id FROM assets a JOIN file_facts f ON f.asset_id=a.id JOIN sources s ON s.id=f.source_id WHERE s.volume=? AND (a.folder=? OR substr(a.folder,1,length(?)+1)=?||'/') AND a.id NOT IN(SELECT asset_id FROM job_seen WHERE job_id=?))",params![uuid,root,root,root,id]).map_err(err)?;
    }
    details(lib, id, control)
}
/// Photos and videos whose headers have not been read since they last changed.
const UNREAD: &str = "FROM assets a JOIN file_facts f ON f.asset_id=a.id LEFT JOIN media_facts m ON m.asset_id=a.id AND m.fingerprint=f.fingerprint WHERE a.missing=0 AND a.kind IN('image','video') AND m.asset_id IS NULL";
/// Reads the camera, date and size written in each file. Headers only: no previews, no writing.
fn details(lib: &Library, id: i64, control: &AtomicU8) -> Result<(), String> {
    let mut stmt = lib
        .conn
        .prepare(&format!("SELECT a.id,a.path,f.fingerprint {UNREAD}"))
        .map_err(err)?;
    let todo = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err)?;
    let same = |path: &str, fp: &str| {
        fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && fingerprint(&m) == fp)
    };
    let mut done = 0;
    for batch in todo.chunks(32) {
        checkpoint(lib, id, control)?;
        // An unplugged drive or a changed file is left for the next inventory.
        let batch: Vec<_> = batch.iter().filter(|(_, p, fp)| same(p, fp)).collect();
        let mut args = vec!["facts"];
        args.extend(batch.iter().map(|(_, p, _)| p.as_str()));
        let mut found = if batch.is_empty() {
            vec![]
        } else {
            read_facts(&args).unwrap_or_default()
        };
        if found.len() != batch.len() {
            // One unreadable file stopped the group, so ask about each alone.
            found = batch
                .iter()
                .map(|(_, p, _)| {
                    read_facts(&["facts", p])
                        .ok()
                        .and_then(|mut v| v.pop())
                        .unwrap_or_default()
                })
                .collect();
        }
        transaction(lib, || {
            for ((asset, _, fp), v) in batch.iter().zip(&found) {
                store_facts(lib, *asset, v)?;
                lib.conn.execute("INSERT INTO media_facts(asset_id,fingerprint) VALUES(?,?) ON CONFLICT(asset_id) DO UPDATE SET fingerprint=excluded.fingerprint",params![asset,fp]).map_err(err)?;
            }
            done += batch.len();
            lib.conn
                .execute(
                    "UPDATE disk_jobs SET detail=? WHERE id=?",
                    params![
                        format!("Reading cameras and dates, {done} of {}", todo.len()),
                        id
                    ],
                )
                .map_err(err)?;
            Ok(())
        })?;
    }
    Ok(())
}
fn read_facts(args: &[&str]) -> Result<Vec<JsonValue>, String> {
    String::from_utf8_lossy(&native_raw(args)?)
        .lines()
        .map(|l| serde_json::from_str(l).map_err(err))
        .collect()
}
fn store_facts(lib: &Library, id: i64, v: &JsonValue) -> Result<(), String> {
    if v["screenshot"].as_bool() == Some(true) {
        lib.conn.execute("INSERT INTO review_flags(asset_id,screenshot) VALUES(?,-2) ON CONFLICT(asset_id) DO UPDATE SET screenshot=-2 WHERE screenshot=-1",[id]).map_err(err)?;
    }
    let date = clean_date(v["date"].as_str());
    let year = year_from_date(date.as_deref());
    lib.conn.execute("UPDATE assets SET width=COALESCE(?,width),height=COALESCE(?,height),date_taken=COALESCE(?,date_taken),year=COALESCE(?,year),device_make=COALESCE(?,device_make),device_model=COALESCE(?,device_model) WHERE id=?",params![v["width"].as_i64(),v["height"].as_i64(),date,year,v["make"].as_str(),v["model"].as_str(),id]).map_err(err)?;
    Ok(())
}
fn sample_file(path: &str, meta: &fs::Metadata) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(err)?;
    let mut hash = 14695981039346656037u64;
    let mut buffer = [0u8; 8192];
    for pos in [0, meta.len() / 2, meta.len().saturating_sub(8192)] {
        file.seek(SeekFrom::Start(pos)).map_err(err)?;
        let n = file.read(&mut buffer).map_err(err)?;
        for b in &buffer[..n] {
            hash ^= *b as u64;
            hash = hash.wrapping_mul(1099511628211);
        }
    }
    Ok(format!("{hash:016x}"))
}
fn equal_contents(lib: &Library, job: i64, c: &AtomicU8, a: &str, b: &str) -> Result<bool, String> {
    let mut a = fs::File::open(a).map_err(err)?;
    let mut b = fs::File::open(b).map_err(err)?;
    let mut ab = vec![0; 1024 * 1024];
    let mut bb = vec![0; 1024 * 1024];
    loop {
        checkpoint(lib, job, c)?;
        let n = a.read(&mut ab).map_err(err)?;
        let mut read = 0;
        while read < n {
            let k = b.read(&mut bb[read..n]).map_err(err)?;
            if k == 0 {
                return Ok(false);
            }
            read += k;
        }
        if ab[..n] != bb[..n] {
            return Ok(false);
        }
        if n == 0 {
            return Ok(b.read(&mut bb[..1]).map_err(err)? == 0);
        }
    }
}
fn duplicates(lib: &Library, job: i64, root: &str, c: &AtomicU8) -> Result<(), String> {
    canonical_dir(root)?;
    let covered:bool=lib.conn.query_row("SELECT EXISTS(SELECT 1 FROM sources WHERE root=?1 OR substr(?1,1,length(root)+1)=root||'/')",[root],|r|r.get(0)).map_err(err)?;
    if !covered {
        return Err("Inventory this folder first, then start duplicate checking".into());
    }
    lib.conn.execute_batch("CREATE TABLE IF NOT EXISTS exact_pairs(a INTEGER,b INTEGER,af TEXT,bf TEXT,equal INTEGER,PRIMARY KEY(a,b))").map_err(err)?;
    let mut stmt=lib.conn.prepare("SELECT a.* FROM assets a WHERE missing=0 AND (folder=?1 OR substr(folder,1,length(?1)+1)=?1||'/') AND size IN(SELECT size FROM assets WHERE missing=0 AND (folder=?1 OR substr(folder,1,length(?1)+1)=?1||'/') GROUP BY size HAVING COUNT(*)>1) ORDER BY size DESC,id").map_err(err)?;
    let assets = stmt
        .query_map([root.trim_end_matches('/')], |r| lib.asset_from_row(r))
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err)?;
    let mut buckets: BTreeMap<(i64, String), Vec<Asset>> = BTreeMap::new();
    let mut count = 0;
    for asset in assets {
        checkpoint(lib, job, c)?;
        let meta = match validate(lib, &asset) {
            Ok(m) => m,
            Err(e) => {
                job_error(lib, job, &format!("{}: {e}", asset.name));
                continue;
            }
        };
        let fp = fingerprint(&meta);
        let cached: Option<String> = lib
            .conn
            .query_row(
                "SELECT sample FROM content_cache WHERE asset_id=? AND fingerprint=?",
                params![asset.id, fp],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        let sample = match cached {
            Some(s) => s,
            None => {
                let s = sample_file(&asset.path, &meta)?;
                validate(lib, &asset)?;
                lib.conn.execute("INSERT INTO content_cache(asset_id,fingerprint,sample) VALUES(?,?,?) ON CONFLICT(asset_id) DO UPDATE SET fingerprint=excluded.fingerprint,sample=excluded.sample",params![asset.id,fp,s]).map_err(err)?;
                s
            }
        };
        buckets.entry((asset.size, sample)).or_default().push(asset);
        count += 1;
        progress(lib, job, count, "Narrowing candidates by size and samples")?;
    }
    lib.conn
        .execute(
            "INSERT INTO czkawka_runs(mode,path,status,created_at) VALUES('exact',?,'running',?)",
            params![root, now_string()],
        )
        .map_err(err)?;
    let run = lib.conn.last_insert_rowid();
    for bucket in buckets.values().filter(|b| b.len() > 1) {
        let mut groups: Vec<Vec<&Asset>> = vec![];
        for a in bucket {
            checkpoint(lib, job, c)?;
            let mut placed = false;
            for group in &mut groups {
                let b = group[0];
                let af = fingerprint(&validate(lib, a)?);
                let bf = fingerprint(&validate(lib, b)?);
                let cached: Option<bool> = lib
                    .conn
                    .query_row(
                        "SELECT equal FROM exact_pairs WHERE a=? AND b=? AND af=? AND bf=?",
                        params![a.id, b.id, af, bf],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(err)?;
                let equal = match cached {
                    Some(v) => v,
                    None => {
                        progress(lib, job, count, &format!("Comparing {}", a.name))?;
                        let equal = equal_contents(lib, job, c, &a.path, &b.path)?;
                        validate(lib, a)?;
                        validate(lib, b)?;
                        lib.conn.execute("INSERT INTO exact_pairs(a,b,af,bf,equal) VALUES(?,?,?,?,?) ON CONFLICT(a,b) DO UPDATE SET af=excluded.af,bf=excluded.bf,equal=excluded.equal",params![a.id,b.id,af,bf,equal]).map_err(err)?;
                        equal
                    }
                };
                if equal {
                    group.push(a);
                    placed = true;
                    break;
                }
            }
            if !placed {
                groups.push(vec![a]);
            }
        }
        for group in groups.iter().filter(|g| g.len() > 1) {
            transaction(lib, || {
                lib.conn.execute("INSERT INTO duplicate_groups(run_id,mode,label,size_bytes,created_at) VALUES(?,'exact',?,?,?)",params![run,format!("{} identical files",group.len()),group[0].size,now_string()]).map_err(err)?;
                let group_id = lib.conn.last_insert_rowid();
                for asset in group {
                    lib.conn
                        .execute(
                            "INSERT INTO duplicate_items(group_id,asset_id,path) VALUES(?,?,?)",
                            params![group_id, asset.id, asset.path],
                        )
                        .map_err(err)?;
                }
                Ok(())
            })?;
        }
    }
    lib.conn
        .execute("UPDATE czkawka_runs SET status='done' WHERE id=?", [run])
        .map_err(err)?;
    Ok(())
}
#[tauri::command]
pub fn work_duplicates() -> Result<Vec<DuplicateGroup>, String> {
    let lib = db()?;
    let mut stmt=lib.conn.prepare("SELECT g.id,g.label,g.size_bytes,g.created_at FROM duplicate_groups g JOIN czkawka_runs r ON r.id=g.run_id WHERE g.mode='exact' AND r.status='done' AND r.id IN(SELECT MAX(id) FROM czkawka_runs WHERE mode='exact' AND status='done' GROUP BY path) ORDER BY g.size_bytes DESC LIMIT 200").map_err(err)?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<i64>>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err)?;
    let mut result = vec![];
    for (id, label, size_bytes, created_at) in rows {
        let mut stmt=lib.conn.prepare("SELECT a.* FROM assets a JOIN duplicate_items d ON d.asset_id=a.id WHERE d.group_id=? AND a.missing=0 AND NOT EXISTS(SELECT 1 FROM duplicate_items other JOIN file_facts fa ON fa.asset_id=a.id JOIN file_facts fb ON fb.asset_id=other.asset_id LEFT JOIN exact_pairs p ON (p.a=a.id AND p.b=other.asset_id) OR (p.b=a.id AND p.a=other.asset_id) WHERE other.group_id=d.group_id AND other.asset_id!=a.id AND p.equal=1 AND ((p.a=a.id AND (p.af!=fa.fingerprint OR p.bf!=fb.fingerprint)) OR (p.b=a.id AND (p.bf!=fa.fingerprint OR p.af!=fb.fingerprint))))").map_err(err)?;
        let mut items = stmt
            .query_map([id], |r| lib.asset_from_row(r))
            .map_err(err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(err)?;
        // Stale groups remain review hints; actions always revalidate source fingerprints.
        for a in &mut items {
            a.tags = lib.tags_for_asset(a.id)?;
        }
        if items.len() > 1 {
            result.push(DuplicateGroup {
                id,
                mode: "exact".into(),
                label,
                size_bytes,
                created_at,
                items,
            });
        }
    }
    Ok(result)
}
fn cache_dir() -> Result<PathBuf, String> {
    let path = app_db_path()?.parent().unwrap().join("previews");
    fs::create_dir_all(&path).map_err(err)?;
    Ok(path)
}
fn cache_entries() -> Result<Vec<(SystemTime, PathBuf, u64)>, String> {
    let mut result = vec![];
    for e in fs::read_dir(cache_dir()?).map_err(err)? {
        let e = e.map_err(err)?;
        let m = e.metadata().map_err(err)?;
        if m.is_file() {
            result.push((
                m.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                e.path(),
                m.len(),
            ));
        }
    }
    Ok(result)
}
fn evict(limit: u64) -> Result<(), String> {
    let mut entries = cache_entries()?;
    entries.sort_by_key(|e| e.0);
    let mut size: u64 = entries.iter().map(|e| e.2).sum();
    for (_, p, s) in entries {
        if size <= limit {
            break;
        }
        fs::remove_file(p).map_err(err)?;
        size = size.saturating_sub(s);
    }
    Ok(())
}
#[tauri::command]
pub fn work_visible(visible: bool) {
    VISIBLE.store(visible, Ordering::Relaxed);
}
#[tauri::command]
pub async fn work_preview(id: i64, large: bool) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || preview(id, large))
        .await
        .map_err(err)?
}
fn preview(id: i64, large: bool) -> Result<String, String> {
    use std::hash::{Hash, Hasher};
    let _guard = MEDIA_LOCK.lock().map_err(err)?;
    if !VISIBLE.load(Ordering::Relaxed) {
        return Err("Preview preparation paused while window is hidden".into());
    }
    let lib = db()?;
    let a = lib.get_asset(id)?;
    if a.kind != "image" && a.kind != "video" {
        return Err("Open this file in its application to inspect it".into());
    }
    let fp: Option<String> = lib
        .conn
        .query_row(
            "SELECT fingerprint FROM file_facts WHERE asset_id=?",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    let key = fp.unwrap_or_else(|| format!("{}:{}", a.size, a.mtime));
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    key.hash(&mut hasher);
    let size = if large { 1400 } else { 360 };
    let key = format!("{id}-{}-{size}", hasher.finish());
    let path = cache_dir()?.join(format!("{key}.jpg"));
    if path.exists() {
        return Ok(path.to_string_lossy().into());
    }
    let failure: Option<String> = lib
        .conn
        .query_row(
            "SELECT reason FROM preview_failures WHERE cache_key=?",
            [&key],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    if let Some(e) = failure {
        return Err(e);
    }
    validate(&lib, &a)?;
    let temp = path.with_extension("tmp");
    let result = native(&[
        "preview",
        &a.path,
        &temp.to_string_lossy(),
        &size.to_string(),
    ]);
    match result {
        Ok(v) => {
            if let Err(e) = validate(&lib, &a) {
                let _ = fs::remove_file(&temp);
                return Err(e);
            }
            let len = fs::metadata(&temp).map_err(err)?.len();
            if len > CACHE_LIMIT {
                let _ = fs::remove_file(temp);
                return Err("Preview exceeds cache budget".into());
            }
            evict(CACHE_LIMIT.saturating_sub(len))?;
            fs::rename(&temp, &path).map_err(err)?;
            store_facts(&lib, id, &v)?;
            Ok(path.to_string_lossy().into())
        }
        Err(e) => {
            let _ = fs::remove_file(temp);
            lib.conn
                .execute(
                    "INSERT OR REPLACE INTO preview_failures(cache_key,reason) VALUES(?,?)",
                    params![key, e],
                )
                .map_err(err)?;
            Err(e)
        }
    }
}
fn print_tool(name: &str, args: &[&str]) -> Result<String, String> {
    #[cfg(test)]
    let dir = std::env::var("SHELF_TEST_PRINT_TOOLS").expect("tests never use the real printer");
    #[cfg(not(test))]
    let dir = "/usr/bin";
    let output = Command::new(Path::new(&dir).join(name))
        .env("LC_ALL", "C")
        .args(args)
        .output()
        .map_err(err)?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into())
}
/// The printer's own name for a setting: the first choice of `key` that `pick` accepts.
fn print_choice(options: &str, key: &str, pick: impl Fn(&str) -> bool) -> Option<String> {
    let line = options.lines().find(|l| l.split('/').next() == Some(key))?;
    line.split_once(':')?
        .1
        .split_whitespace()
        .map(|w| w.trim_start_matches('*'))
        .find(|w| pick(&w.to_lowercase()))
        .map(String::from)
}
fn borderless(options: &str) -> Option<String> {
    print_choice(options, "PageSize", |w| {
        w.starts_with("4x6") && (w.contains("fullbleed") || w.contains("borderless"))
    })
}
fn print_settings(options: &str, fine: bool) -> Result<Vec<String>, String> {
    let page = borderless(options).ok_or("This printer doesn't offer borderless 4 × 6")?;
    let mut set = vec![format!("PageSize={page}")];
    let mut add = |key: &str, value: Option<String>| {
        if let Some(v) = value {
            set.push(format!("{key}={v}"));
        }
    };
    add(
        "MediaType",
        print_choice(options, "MediaType", |w| w.contains("photographic-glossy"))
            .or_else(|| print_choice(options, "MediaType", |w| w.contains("photo"))),
    );
    let quality = if fine { "high" } else { "normal" };
    add(
        "cupsPrintQuality",
        print_choice(options, "cupsPrintQuality", |w| w == quality),
    );
    add(
        "ColorModel",
        print_choice(options, "ColorModel", |w| w == "rgb"),
    );
    add("Duplex", print_choice(options, "Duplex", |w| w == "none"));
    Ok(set)
}
#[derive(Serialize)]
pub struct Printer {
    name: String,
    preferred: bool,
    borderless: bool,
}
#[tauri::command]
pub async fn work_printers() -> Result<Vec<Printer>, String> {
    tauri::async_runtime::spawn_blocking(printers)
        .await
        .map_err(err)?
}
fn printers() -> Result<Vec<Printer>, String> {
    let preferred = print_tool("lpstat", &["-d"])
        .ok()
        .and_then(|s| s.rsplit_once(": ").map(|(_, n)| n.trim().to_string()));
    Ok(print_tool("lpstat", &["-e"])
        .unwrap_or_default()
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .map(|name| Printer {
            preferred: preferred.as_ref() == Some(&name),
            borderless: print_tool("lpoptions", &["-p", &name, "-l"])
                .is_ok_and(|o| borderless(&o).is_some()),
            name,
        })
        .collect())
}
#[derive(Deserialize)]
pub struct Sheet {
    id: i64,
    /// Which part of the photo stays in view when it is cropped, 0 to 1 from the top left.
    x: f64,
    y: f64,
    whole: bool,
    copies: u8,
    /// Non-destructive print tone adjustments (applied only to the temporary print sheet).
    #[serde(default)]
    exposure: f64,
    #[serde(default)]
    shadows: f64,
    #[serde(default)]
    highlights: f64,
    #[serde(default)]
    contrast: f64,
    #[serde(default)]
    warmth: f64,
}
/// Prints one photo on 4 × 6 borderless paper and returns the print queue's name for the job.
#[tauri::command]
pub async fn work_print(sheet: Sheet, printer: String, fine: bool) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || print_sheet(sheet, &printer, fine))
        .await
        .map_err(err)?
}
fn print_sheet(sheet: Sheet, printer: &str, fine: bool) -> Result<String, String> {
    if !(1..=20).contains(&sheet.copies) {
        return Err("Print between 1 and 20 copies".into());
    }
    if !printers()?.iter().any(|p| p.name == printer) {
        return Err("That printer is no longer available".into());
    }
    let settings = print_settings(&print_tool("lpoptions", &["-p", printer, "-l"])?, fine)?;
    let lib = db()?;
    let asset = lib.get_asset(sheet.id)?;
    if asset.kind != "image" {
        return Err("Only photos can be printed".into());
    }
    validate(&lib, &asset)?;
    static PRINT_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let seq = PRINT_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let dir = app_db_path()?.parent().unwrap().join("printing");
    fs::create_dir_all(&dir).map_err(err)?;
    let page = dir.join(format!("{}-{}-{}.jpg", std::process::id(), seq, sheet.id));
    let file = page.to_string_lossy().to_string();
    // 450 dots an inch at Normal, 600 at Fine.
    let (w, h) = if fine {
        ("2400", "3600")
    } else {
        ("1800", "2700")
    };
    let clamp = |v: f64, lo: f64, hi: f64| -> String {
        let safe = if v.is_finite() { v.clamp(lo, hi) } else { 0.0 };
        format!("{safe:.3}")
    };
    let x = clamp(sheet.x, 0.0, 1.0);
    let y = clamp(sheet.y, 0.0, 1.0);
    let exposure = clamp(sheet.exposure, -1.0, 1.5);
    let shadows = clamp(sheet.shadows, 0.0, 100.0);
    let highlights = clamp(sheet.highlights, -100.0, 0.0);
    let contrast = clamp(sheet.contrast, -30.0, 40.0);
    let warmth = clamp(sheet.warmth, -30.0, 30.0);
    let result = native(&[
        "print",
        &asset.path,
        &file,
        w,
        h,
        &x,
        &y,
        if sheet.whole { "whole" } else { "fill" },
        &exposure,
        &shadows,
        &highlights,
        &contrast,
        &warmth,
    ])
    .and_then(|_| {
        let copies = sheet.copies.to_string();
        let mut args = vec!["-d", printer, "-n", &copies, "-t", &asset.name];
        for s in &settings {
            args.extend(["-o", s]);
        }
        args.extend(["--", &file]);
        print_tool("lp", &args)
    });
    // lp keeps its own copy of the page.
    let _ = fs::remove_file(&page);
    let job = result?
        .split_whitespace()
        .find(|w| {
            w.starts_with(printer)
                && w.rsplit('-')
                    .next()
                    .is_some_and(|n| n.parse::<u32>().is_ok())
        })
        .map(String::from)
        .ok_or("The printer didn't confirm this photo. Check its queue before trying again.")?;
    lib.conn
        .execute(
            "INSERT INTO operation_log(asset_id,operation,outcome,created_at) VALUES(?,'print',?,?)",
            params![asset.id, format!("sent to {job}"), now_string()],
        )
        .map_err(err)?;
    Ok(job)
}
/// Jobs the printer still holds, so the tray can show which photos have come out.
#[tauri::command]
pub async fn work_print_queue() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        Ok(print_tool("lpstat", &["-o"])?
            .lines()
            .filter_map(|l| l.split_whitespace().next().map(String::from))
            .collect())
    })
    .await
    .map_err(err)?
}
#[tauri::command]
pub async fn work_print_cancel(jobs: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        for job in jobs.iter().filter(|j| !j.starts_with('-')) {
            print_tool("cancel", &[job])?;
        }
        Ok(())
    })
    .await
    .map_err(err)?
}

/// Apple Photos, read only. `ask` shows the macOS permission question; nothing else does.
#[tauri::command]
pub async fn work_photos(op: String, album: String, offset: u32) -> Result<JsonValue, String> {
    tauri::async_runtime::spawn_blocking(move || match op.as_str() {
        "state" => native(&["photos-state", "quiet"]),
        "ask" => native(&["photos-state", "ask"]),
        "albums" => native(&["photos-albums", "-"]),
        "list" => native(&["photos-list", &album, &offset.to_string()]),
        _ => Err("Unknown request".into()),
    })
    .await
    .map_err(err)?
}
#[tauri::command]
pub async fn work_photos_preview(id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use std::hash::{Hash, Hasher};
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        id.hash(&mut hasher);
        let path = cache_dir()?.join(format!("photos-{:x}.jpg", hasher.finish()));
        if !path.exists() {
            let temp = path.with_extension("tmp");
            if let Err(e) = native(&["photos-preview", &id, &temp.to_string_lossy(), "480"]) {
                let _ = fs::remove_file(&temp);
                return Err(e);
            }
            evict(CACHE_LIMIT.saturating_sub(fs::metadata(&temp).map_err(err)?.len()))?;
            fs::rename(&temp, &path).map_err(err)?;
        }
        Ok(path.to_string_lossy().into())
    })
    .await
    .map_err(err)?
}
#[tauri::command]
pub async fn work_photos_copy(folder: String, id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = canonical_dir(&folder)?;
        let done = native(&["photos-copy", &folder.to_string_lossy(), &id])?;
        Ok(done["path"].as_str().unwrap_or_default().to_string())
    })
    .await
    .map_err(err)?
}
#[tauri::command]
pub async fn work_relink(
    state: tauri::State<'_, WorkState>,
    source_id: i64,
    path: String,
) -> Result<(), String> {
    {
        let mut active = state.active.lock().map_err(err)?;
        if !active.is_empty() {
            return Err("Finish or cancel disk jobs before relinking a source".into());
        }
        active.insert(-1, Arc::new(AtomicU8::new(0)));
    }
    let result = relink_source(source_id, path).await;
    state.active.lock().map_err(err)?.remove(&-1);
    result
}
async fn relink_source(source_id: i64, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let lib = db()?;
        let root = canonical_dir(&path)?;
        let (uuid, mount, _) = volume(&root)?;
        let expected: String = lib
            .conn
            .query_row("SELECT volume FROM sources WHERE id=?", [source_id], |r| {
                r.get(0)
            })
            .map_err(err)?;
        if uuid != expected {
            return Err(
                "This is a different volume. Choose the same source folder on the original drive."
                    .into(),
            );
        }
        let mut stmt = lib
            .conn
            .prepare("SELECT f.asset_id,f.relative,f.fingerprint,a.missing FROM file_facts f JOIN assets a ON a.id=f.asset_id WHERE f.source_id=?")
            .map_err(err)?;
        let entries = stmt
            .query_map([source_id], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, bool>(3)?,
                ))
            })
            .map_err(err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(err)?;
        let mut paths = vec![];
        for (id, relative, fp, missing) in entries {
            let path = root.join(relative);
            if !missing {
            let meta = fs::symlink_metadata(&path).map_err(err)?;
            if !meta.is_file() || fingerprint(&meta) != fp {
                return Err(format!(
                    "{} does not match the catalog. Relinking stopped.",
                    path.display()
                ));
            }
            }
            paths.push((id, path));
        }
        transaction(&lib, || {
            for (id, p) in paths {
                lib.conn
                    .execute(
                        "UPDATE assets SET path=?,folder=? WHERE id=?",
                        params![
                            p.to_string_lossy(),
                            p.parent().unwrap().to_string_lossy(),
                            id
                        ],
                    )
                    .map_err(err)?;
            }
            lib.conn
                .execute(
                    "UPDATE sources SET root=?,relative=? WHERE id=?",
                    params![
                        root.to_string_lossy(),
                        root.strip_prefix(mount).map_err(err)?.to_string_lossy(),
                        source_id
                    ],
                )
                .map_err(err)?;
            Ok(())
        })
    })
    .await
    .map_err(err)?
}
#[derive(Serialize, Deserialize, Clone)]
pub struct PlanFile {
    id: i64,
    path: String,
    size: i64,
    fingerprint: String,
    decision: String,
    print: bool,
    paired: bool,
}
#[derive(Serialize, Deserialize)]
pub struct ActionPlan {
    id: i64,
    files: Vec<PlanFile>,
    bytes: i64,
    operation: String,
}
#[tauri::command]
pub async fn work_plan(ids: Vec<i64>, operation: String) -> Result<ActionPlan, String> {
    tauri::async_runtime::spawn_blocking(move||{
    if !["trash","export"].contains(&operation.as_str())||ids.is_empty(){return Err("Choose files and a valid operation".into());}
    let lib=db()?;let mut selected=ids.clone();
    if operation=="trash"{
        for id in &ids{let asset=lib.get_asset(*id)?;if asset.decision!="dispose"{return Err("Mark the selected files as Delete candidates first".into());}
            if asset.kind=="image"||asset.kind=="video"{let stem=Path::new(&asset.path).file_stem();let mut stmt=lib.conn.prepare("SELECT id,path FROM assets WHERE folder=? AND missing=0 AND kind IN ('image','video')").map_err(err)?;
                let siblings=stmt.query_map([&asset.folder],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?))).map_err(err)?.collect::<Result<Vec<_>,_>>().map_err(err)?;
                for (sid,p) in siblings{if Path::new(&p).file_stem()==stem&&!selected.contains(&sid){selected.push(sid);}}
            }
        }
    }
    selected.sort_unstable();selected.dedup();let mut files=vec![];
    for id in selected{let a=lib.get_asset(id)?;if a.missing{return Err("A selected file is unavailable".into());}let meta=validate(&lib,&a)?;let i=item(&lib,a)?;
        if operation=="export"&&(!i.print||i.asset.kind!="image"){return Err("Only images marked Print can be exported".into());}
        files.push(PlanFile{id,path:i.asset.path,size:i.asset.size,fingerprint:fingerprint(&meta),decision:i.asset.decision,print:i.print,paired:!ids.contains(&id)});
    }
    let bytes=files.iter().map(|f|f.size).sum();let mut plan=ActionPlan{id:0,files,bytes,operation};
    lib.conn.execute("INSERT INTO action_plans(payload) VALUES(?)",[serde_json::to_string(&plan).map_err(err)?]).map_err(err)?;plan.id=lib.conn.last_insert_rowid();Ok(plan)
}).await.map_err(err)?
}
#[tauri::command]
pub fn work_execute(
    app: tauri::AppHandle,
    state: tauri::State<WorkState>,
    plan_id: i64,
    destination: Option<String>,
) -> Result<i64, String> {
    let lib = db()?;
    let mut active = state.active.lock().map_err(err)?;
    if !active.is_empty() {
        return Err("Finish or cancel the current disk job first".into());
    }
    let mut plan: ActionPlan = serde_json::from_str(
        &lib.conn
            .query_row::<String, _, _>(
                "SELECT payload FROM action_plans WHERE id=? AND used=0",
                [plan_id],
                |r| r.get(0),
            )
            .map_err(err)?,
    )
    .map_err(err)?;
    plan.id = plan_id;
    let destination_volume = if plan.operation == "export" {
        Some(
            volume(&canonical_dir(
                destination.as_deref().ok_or("Choose an export folder")?,
            )?)?
            .0,
        )
    } else {
        None
    };
    let root=serde_json::json!({"plan":plan,"destination":destination,"destination_volume":destination_volume}).to_string();
    let kind = "operation".to_string();
    let id = transaction(&lib, || {
        lib.conn
            .execute(
                "UPDATE action_plans SET used=1 WHERE id=? AND used=0",
                [plan_id],
            )
            .map_err(err)?;
        lib.conn
            .execute(
                "INSERT INTO disk_jobs(kind,root,status) VALUES('operation',?,'running')",
                [&root],
            )
            .map_err(err)?;
        Ok(lib.conn.last_insert_rowid())
    })?;
    let control = Arc::new(AtomicU8::new(0));
    active.insert(id, control.clone());
    spawn_job(app, id, kind, root, control);
    Ok(id)
}
fn validate_plan_file(lib: &Library, f: &PlanFile) -> Result<(Asset, fs::Metadata), String> {
    let asset = lib.get_asset(f.id)?;
    let current = item(lib, asset.clone())?;
    if asset.path != f.path || current.print != f.print || asset.decision != f.decision {
        return Err("Review choices changed. Prepare a new review batch.".into());
    }
    let meta = validate(lib, &asset)?;
    if fingerprint(&meta) != f.fingerprint {
        return Err("File changed after confirmation".into());
    }
    Ok((asset, meta))
}
fn operation(lib: &Library, job: i64, root: &str, c: &AtomicU8) -> Result<(), String> {
    lib.conn.execute_batch("CREATE TABLE IF NOT EXISTS job_results(job_id INTEGER,asset_id INTEGER,outcome TEXT,success INTEGER,PRIMARY KEY(job_id,asset_id))").map_err(err)?;
    let data: JsonValue = serde_json::from_str(root).map_err(err)?;
    let plan: ActionPlan = serde_json::from_value(data["plan"].clone()).map_err(err)?;
    let destination = if plan.operation == "export" {
        Some(canonical_dir(
            data["destination"]
                .as_str()
                .ok_or("Choose an export folder")?,
        )?)
    } else {
        None
    };
    if let Some(ref dest) = destination {
        let (uuid, _, _) = volume(dest)?;
        if data["destination_volume"]
            .as_str()
            .is_some_and(|expected| expected != uuid)
        {
            return Err("Destination drive identity changed".into());
        }
        recover_exports(lib, job, &plan, dest)?;
        let available = volume(dest)?.2;
        let completed:i64=lib.conn.query_row("SELECT COALESCE(SUM(a.size),0) FROM job_results r JOIN assets a ON a.id=r.asset_id WHERE r.job_id=? AND r.success=1",[job],|r|r.get(0)).map_err(err)?;
        if available
            < (plan.bytes.saturating_sub(completed).max(0) as u64).saturating_add(64 * 1024 * 1024)
        {
            return Err("Not enough destination space (including a 64 MB margin)".into());
        }
    }
    if plan.operation == "trash" {
        // Preflight the whole batch before touching any companion, then recheck each file at action time.
        for f in &plan.files {
            checkpoint(lib, job, c)?;
            let complete:bool=lib.conn.query_row("SELECT EXISTS(SELECT 1 FROM job_results WHERE job_id=? AND asset_id=? AND success=1)",params![job,f.id],|r|r.get(0)).map_err(err)?;
            if complete {
                continue;
            }
            if let Err(e) = validate_plan_file(lib, f) {
                lib.conn.execute("INSERT OR REPLACE INTO job_results(job_id,asset_id,outcome,success) VALUES(?,?,?,0)",params![job,f.id,e]).map_err(err)?;
                job_error(lib, job, &e);
                return Err(format!(
                    "Trash batch stopped before moving any further files: {e}"
                ));
            }
        }
    }
    let mut count = 0;
    for f in &plan.files {
        checkpoint(lib, job, c)?;
        let complete:bool=lib.conn.query_row("SELECT EXISTS(SELECT 1 FROM job_results WHERE job_id=? AND asset_id=? AND success=1)",params![job,f.id],|r|r.get(0)).map_err(err)?;
        if complete {
            count += 1;
            continue;
        }
        let result = (|| {
            let (asset, meta) = validate_plan_file(lib, f)?;
            if plan.operation == "trash" {
                let v = native(&["trash", &f.path])?;
                lib.conn
                    .execute("UPDATE assets SET missing=1 WHERE id=?", [f.id])
                    .map_err(err)?;
                Ok(format!(
                    "Moved to {}. Space is not reclaimed until Trash is emptied.",
                    v["destination"].as_str().unwrap_or("Trash")
                ))
            } else {
                let dest = destination.as_ref().unwrap();
                let source = Path::new(&f.path);
                if data["destination_volume"]
                    .as_str()
                    .is_some_and(|expected| volume(dest).map(|v| v.0 != expected).unwrap_or(true))
                {
                    return Err("Destination drive identity changed".into());
                }
                let stage_name = format!(
                    ".shelf-{}-{}-{}.partial",
                    job,
                    f.id,
                    SystemTime::now()
                        .duration_since(SystemTime::UNIX_EPOCH)
                        .map_err(err)?
                        .as_nanos()
                );
                let (staging, mut output) = create_export(dest, &stage_name)?;
                lib.conn.execute("INSERT OR REPLACE INTO export_staging(job_id,asset_id,path,identity) VALUES(?,?,?,?)",params![job,f.id,staging.to_string_lossy(),file_identity(&output.metadata().map_err(err)?)]).map_err(err)?;
                let copied = (|| {
                    let mut input = fs::File::open(source).map_err(err)?;
                    let mut buf = vec![0; 1024 * 1024];
                    let mut bytes = 0u64;
                    loop {
                        checkpoint(lib, job, c)?;
                        let n = input.read(&mut buf).map_err(err)?;
                        if n == 0 {
                            break;
                        }
                        output.write_all(&buf[..n]).map_err(err)?;
                        bytes += n as u64;
                    }
                    output.sync_all().map_err(err)?;
                    if bytes != meta.len() {
                        return Err("Source length changed during copy".into());
                    }
                    validate(lib, &asset)?;
                    Ok(())
                })();
                drop(output);
                if let Err(e) = copied {
                    let _ = fs::remove_file(&staging);
                    return Err(e);
                }
                let target = publish_export(
                    lib,
                    job,
                    f.id,
                    dest,
                    source.file_name().unwrap().to_string_lossy().as_ref(),
                    &staging,
                )?;
                Ok(format!("Copied to {}", target.display()))
            }
        })();
        if result.as_ref().err().is_some_and(|e| e == "Cancelled") {
            return Err("Cancelled".into());
        }
        let success = result.is_ok();
        let outcome = result.unwrap_or_else(|e| e);
        transaction(lib, || {
            lib.conn.execute("INSERT OR REPLACE INTO job_results(job_id,asset_id,outcome,success) VALUES(?,?,?,?)",params![job,f.id,outcome,success]).map_err(err)?;
            lib.conn.execute("INSERT INTO operation_log(asset_id,operation,outcome,created_at) VALUES(?,?,?,?)",params![f.id,plan.operation,outcome,now_string()]).map_err(err)?;
            if success {
                lib.conn
                    .execute(
                        "DELETE FROM export_staging WHERE job_id=? AND asset_id=?",
                        params![job, f.id],
                    )
                    .map_err(err)?;
            }
            Ok(())
        })?;
        if !success {
            job_error(lib, job, &outcome);
            if plan.operation == "trash" {
                return Err(format!("Trash batch stopped: {outcome}"));
            }
        }
        count += 1;
        progress(lib, job, count, &outcome)?;
    }
    Ok(())
}
fn file_identity(m: &fs::Metadata) -> String {
    format!("{}:{}", m.dev(), m.ino())
}
fn recover_exports(lib: &Library, job: i64, plan: &ActionPlan, dest: &Path) -> Result<(), String> {
    for f in &plan.files {
        let prior: Option<(String, String, String)> = lib
            .conn
            .query_row(
                "SELECT path,identity,target FROM export_staging WHERE job_id=? AND asset_id=?",
                params![job, f.id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(err)?;
        if let Some((staging, identity, target)) = prior {
            let staging = Path::new(&staging);
            let target = Path::new(&target);
            if staging.parent() != Some(dest) {
                return Err(
                    "Export destination moved. Recovery requires the original destination folder."
                        .into(),
                );
            }
            if let Ok(meta) = fs::symlink_metadata(staging) {
                if !meta.is_file() || file_identity(&meta) != identity {
                    return Err("Temporary export file identity changed; recovery stopped.".into());
                }
                fs::remove_file(staging).map_err(err)?;
            } else if target.parent() == Some(dest) {
                if let Ok(meta) = fs::symlink_metadata(target) {
                    if meta.is_file()
                        && file_identity(&meta) == identity
                        && meta.len() == f.size as u64
                    {
                        lib.conn.execute("INSERT OR REPLACE INTO job_results(job_id,asset_id,outcome,success) VALUES(?,?,?,1)",params![job,f.id,format!("Recovered completed copy: {}",target.display())]).map_err(err)?;
                    }
                }
            }
            lib.conn
                .execute(
                    "DELETE FROM export_staging WHERE job_id=? AND asset_id=?",
                    params![job, f.id],
                )
                .map_err(err)?;
        }
    }
    Ok(())
}
fn publish_export(
    lib: &Library,
    job: i64,
    id: i64,
    dest: &Path,
    name: &str,
    staging: &Path,
) -> Result<PathBuf, String> {
    let p = Path::new(name);
    let stem = p.file_stem().unwrap_or_default().to_string_lossy();
    let ext = p
        .extension()
        .map(|s| format!(".{}", s.to_string_lossy()))
        .unwrap_or_default();
    for n in 0..10000 {
        let target = dest.join(if n == 0 {
            name.to_string()
        } else {
            format!("{stem} ({n}){ext}")
        });
        if target.exists() {
            continue;
        }
        lib.conn
            .execute(
                "UPDATE export_staging SET target=? WHERE job_id=? AND asset_id=?",
                params![target.to_string_lossy(), job, id],
            )
            .map_err(err)?;
        match native(&[
            "publish",
            &staging.to_string_lossy(),
            &target.to_string_lossy(),
        ]) {
            Ok(_) => return Ok(target),
            Err(_) if target.exists() => continue,
            Err(e) => return Err(e),
        }
    }
    Err("Too many filename collisions".into())
}
fn create_export(dest: &Path, name: &str) -> Result<(PathBuf, fs::File), String> {
    let p = Path::new(name);
    let stem = p.file_stem().unwrap_or_default().to_string_lossy();
    let ext = p
        .extension()
        .map(|s| format!(".{}", s.to_string_lossy()))
        .unwrap_or_default();
    for n in 0..10000 {
        let path = dest.join(if n == 0 {
            name.to_string()
        } else {
            format!("{stem} ({n}){ext}")
        });
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(f) => return Ok((path, f)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(err(e)),
        }
    }
    Err("Too many filename collisions".into())
}
#[tauri::command]
pub fn work_results(job_id: i64) -> Result<Vec<JsonValue>, String> {
    let lib = db()?;
    let exists = table_exists(&lib.conn, "job_results")?;
    if !exists {
        return Ok(vec![]);
    }
    let mut stmt=lib.conn.prepare("SELECT a.path,r.outcome,r.success FROM job_results r LEFT JOIN assets a ON a.id=r.asset_id WHERE r.job_id=?").map_err(err)?;
    let result=stmt.query_map([job_id],|r|Ok(serde_json::json!({"path":r.get::<_,Option<String>>(0)?,"outcome":r.get::<_,String>(1)?,"success":r.get::<_,bool>(2)?}))).map_err(err)?.collect::<Result<Vec<_>,_>>().map_err(err)?;
    Ok(result)
}
#[tauri::command]
pub async fn work_export_list(ids: Vec<i64>, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let lib = db()?;
        let mut csv = String::from("path,bytes,decision,print,tags\n");
        for id in ids {
            let a = item(&lib, lib.get_asset(id)?)?;
            csv.push_str(&format!(
                "{},{},{},{},{}\n",
                csv_escape(a.asset.path),
                a.asset.size,
                a.asset.decision,
                a.print,
                csv_escape(
                    a.asset
                        .tags
                        .iter()
                        .map(|t| t.name.clone())
                        .collect::<Vec<_>>()
                        .join("; ")
                )
            ));
        }
        // Do not overwrite an existing file, including an original accidentally selected as the destination.
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
            .map_err(err)?;
        file.write_all(csv.as_bytes()).map_err(err)
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub async fn work_playback(id: i64) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let lib = db()?;
        let a = lib.get_asset(id)?;
        validate(&lib, &a)?;
        Ok(a.path)
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;
    static TEST_LOCK: Mutex<()> = Mutex::new(());
    struct Fixture {
        root: PathBuf,
        lib: Library,
        _guard: std::sync::MutexGuard<'static, ()>,
    }
    impl Fixture {
        fn new() -> Self {
            let guard = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            let root = std::env::temp_dir().join(format!(
                "shelf-test-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(SystemTime::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir_all(root.join("catalog")).unwrap();
            fs::create_dir_all(root.join("originals")).unwrap();
            let root = fs::canonicalize(root).unwrap();
            std::env::set_var("SHELF_LOCAL_DATA_DIR", root.join("catalog"));
            let lib = Library::new().unwrap();
            install_helper().unwrap();
            Self {
                root,
                lib,
                _guard: guard,
            }
        }
        fn file(&self, name: &str, bytes: &[u8]) -> PathBuf {
            let path = self.root.join("originals").join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, bytes).unwrap();
            path
        }
        fn scan(&self) -> i64 {
            let root = self.root.join("originals");
            let id = self.job("inventory", &root);
            inventory(&self.lib, id, root.to_str().unwrap(), &AtomicU8::new(0)).unwrap();
            id
        }
        fn job(&self, kind: &str, root: &Path) -> i64 {
            self.lib
                .conn
                .execute(
                    "INSERT INTO disk_jobs(kind,root,status) VALUES(?,?,'running')",
                    params![kind, root.to_string_lossy()],
                )
                .unwrap();
            self.lib.conn.last_insert_rowid()
        }
        fn id(&self, path: &Path) -> i64 {
            self.lib
                .conn
                .query_row(
                    "SELECT id FROM assets WHERE path=?",
                    [path.to_string_lossy()],
                    |r| r.get(0),
                )
                .unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            std::env::remove_var("SHELF_LOCAL_DATA_DIR");
            let _ = fs::remove_dir_all(&self.root);
        }
    }
    fn edit(ids: Vec<i64>) -> Edit {
        Edit {
            ids,
            decision: None,
            print: None,
            screenshot: None,
            tag: None,
            category: None,
            remove: None,
        }
    }
    fn filter() -> Browse {
        Browse {
            q: String::new(),
            folder: String::new(),
            kind: "all".into(),
            decision: "all".into(),
            print: false,
            screenshot: false,
            tag: String::new(),
            camera: String::new(),
            sort: "size".into(),
            offset: 0,
        }
    }

    #[test]
    fn cameras_are_read_from_headers_and_can_be_filtered() {
        let f = Fixture::new();
        f.file("a.jpg", include_bytes!("../tests/fixtures/camera.jpg"));
        f.file("b.jpg", include_bytes!("../tests/fixtures/image.jpg"));
        f.file("broken.jpg", b"not a photo");
        f.file("notes.txt", b"hello");
        f.scan();
        let o = work_overview().unwrap();
        assert_eq!(o.unread, 0);
        let seen: Vec<_> = o
            .cameras
            .iter()
            .map(|c| (c.model.as_str(), c.count))
            .collect();
        assert_eq!(seen, [("", 2), ("iPhone 15 Pro", 1)]);
        let names = |camera: &str, q: &str| {
            let mut b = filter();
            b.camera = camera.into();
            b.q = q.into();
            b.sort = "name".into();
            let page = work_browse(b).unwrap();
            page.items
                .into_iter()
                .map(|i| i.asset.name)
                .collect::<Vec<_>>()
        };
        assert_eq!(names("iPhone 15 Pro", ""), ["a.jpg"]);
        assert_eq!(names("-", ""), ["b.jpg", "broken.jpg"]);
        assert_eq!(names("", "iphone"), ["a.jpg"]);
        // A replaced file loses the camera of the one it replaced.
        f.file("a.jpg", include_bytes!("../tests/fixtures/image.jpg"));
        f.scan();
        assert!(names("iPhone 15 Pro", "").is_empty());
    }
    #[test]
    fn prints_borderless_four_by_six_without_touching_the_original() {
        let f = Fixture::new();
        let bytes = include_bytes!("../tests/fixtures/camera.jpg");
        let photo = f.file("wide.jpg", bytes);
        f.scan();
        let tools = f.root.join("tools");
        fs::create_dir_all(&tools).unwrap();
        let tool = |name: &str, script: &str| {
            let p = tools.join(name);
            fs::write(&p, format!("#!/bin/sh\n{script}\n")).unwrap();
            fs::set_permissions(p, fs::Permissions::from_mode(0o700)).unwrap();
        };
        tool("lpstat", "case $1 in -d) echo 'system default destination: Photo_1';; -e) printf 'Photo_1\nOffice\n';; -o) echo 'Photo_1-7 me 1 now';; esac");
        tool("lpoptions", "[ $2 = Office ] && echo 'PageSize/Media Size: *A4 4x6' || printf 'PageSize/Media Size: *A4 4x6 4x6.Fullbleed\\nMediaType/MediaType: *any photographic-glossy\\ncupsPrintQuality/Quality: Draft *Normal High\\nColorModel/Color Mode: Gray *RGB\\nDuplex/2-Sided: None *DuplexNoTumble\\n'");
        let out = f.root.join("sent");
        tool("lp", &format!("echo \"$@\" > '{0}.txt'; for x; do last=$x; done; cp \"$last\" '{0}.jpg'; echo 'request id is Photo_1-7 (1 file(s))'", out.display()));
        std::env::set_var("SHELF_TEST_PRINT_TOOLS", &tools);
        let found = printers().unwrap();
        assert_eq!(
            found
                .iter()
                .map(|p| (p.name.as_str(), p.preferred, p.borderless))
                .collect::<Vec<_>>(),
            [("Photo_1", true, true), ("Office", false, false)]
        );
        let sheet = |copies| Sheet {
            id: f.id(&photo),
            x: 0.5,
            y: 0.5,
            whole: false,
            copies,
            exposure: 0.35,
            shadows: 40.0,
            highlights: -25.0,
            contrast: 8.0,
            warmth: 4.0,
        };
        assert_eq!(print_sheet(sheet(2), "Photo_1", true).unwrap(), "Photo_1-7");
        let sent = fs::read_to_string(out.with_extension("txt")).unwrap();
        for want in [
            "-d Photo_1 -n 2",
            "PageSize=4x6.Fullbleed",
            "MediaType=photographic-glossy",
            "cupsPrintQuality=High",
            "ColorModel=RGB",
            "Duplex=None",
        ] {
            assert!(sent.contains(want), "{want} missing from {sent}");
        }
        let page = read_facts(&["facts", out.with_extension("jpg").to_str().unwrap()]).unwrap();
        assert_eq!(
            (page[0]["width"].as_i64(), page[0]["height"].as_i64()),
            (Some(2400), Some(3600))
        );
        assert_eq!(fs::read(&photo).unwrap(), bytes);
        assert_eq!(
            fs::read_dir(f.root.join("catalog/printing"))
                .unwrap()
                .count(),
            0
        );
        assert!(print_sheet(sheet(1), "Office", false)
            .unwrap_err()
            .contains("borderless"));
        assert!(print_sheet(sheet(1), "Elsewhere", false).is_err());
        assert!(print_sheet(sheet(0), "Photo_1", false).is_err());
        std::env::remove_var("SHELF_TEST_PRINT_TOOLS");
    }

    #[test]
    fn migration_inventory_bulk_undo_and_no_source_writes() {
        let f = Fixture::new();
        let image = f.file("IMG_1234.jpg", b"photo bytes");
        let game = f.file("Game/archive.zip", b"game");
        let screenshot = f.file("Screenshot_2024.png", b"screen");
        let old = basic_asset(&image, &fs::metadata(&image).unwrap(), "image", "digikam");
        let id = f.lib.upsert_asset(&old).unwrap();
        f.lib.set_decision(id, "keep").unwrap();
        f.lib
            .conn
            .execute(
                "INSERT INTO tags(name,category) VALUES('Holiday','collection')",
                [],
            )
            .unwrap();
        f.lib
            .conn
            .execute(
                "INSERT INTO asset_tags(asset_id,tag_id) VALUES(?,last_insert_rowid())",
                [id],
            )
            .unwrap();
        migrate(&f.lib.conn).unwrap();
        migrate(&f.lib.conn).unwrap();
        let before = fingerprint(&fs::metadata(&image).unwrap());
        f.scan();
        assert_eq!(f.id(&image), id);
        assert_eq!(f.lib.get_asset(id).unwrap().decision, "keep");
        assert_eq!(f.lib.tags_for_asset(id).unwrap()[0].name, "Holiday");
        assert_eq!(f.lib.get_asset(f.id(&game)).unwrap().kind, "file");
        let mut e = edit(vec![id]);
        e.print = Some(true);
        work_edit(e).unwrap();
        assert!(item(&f.lib, f.lib.get_asset(id).unwrap()).unwrap().print);
        assert_eq!(f.lib.get_asset(id).unwrap().decision, "keep");
        let mut e = edit(vec![id]);
        e.decision = Some("dispose".into());
        e.tag = Some("Birthday".into());
        work_edit(e).unwrap();
        work_undo().unwrap();
        assert_eq!(f.lib.get_asset(id).unwrap().decision, "keep");
        assert_eq!(f.lib.tags_for_asset(id).unwrap().len(), 1);
        assert!(item(&f.lib, f.lib.get_asset(id).unwrap()).unwrap().print);
        let mut e = edit(vec![id, f.id(&game)]);
        e.print = Some(true);
        assert!(work_edit(e).is_err());
        assert!(
            !item(&f.lib, f.lib.get_asset(f.id(&game)).unwrap())
                .unwrap()
                .print
        );
        let mut b = filter();
        b.screenshot = true;
        assert_eq!(work_browse(b).unwrap().total, 1);
        let mut e = edit(vec![f.id(&screenshot)]);
        e.screenshot = Some(false);
        work_edit(e).unwrap();
        let mut b = filter();
        b.screenshot = true;
        assert_eq!(work_browse(b).unwrap().total, 0);
        assert_eq!(fingerprint(&fs::metadata(image).unwrap()), before);
        assert_eq!(work_browse(filter()).unwrap().total, 3);
    }
    #[test]
    fn restart_cancel_and_changed_or_replaced_sources() {
        let f = Fixture::new();
        let p = f.file("a.jpg", b"original");
        let job = f.scan();
        // Re-running a checkpointed job does not duplicate entries or counts.
        inventory(
            &f.lib,
            job,
            f.root.join("originals").to_str().unwrap(),
            &AtomicU8::new(0),
        )
        .unwrap();
        assert_eq!(
            f.lib
                .conn
                .query_row::<i64, _, _>("SELECT current FROM disk_jobs WHERE id=?", [job], |r| r
                    .get(0))
                .unwrap(),
            1
        );
        recover().unwrap();
        assert_eq!(
            f.lib
                .conn
                .query_row::<String, _, _>("SELECT status FROM disk_jobs WHERE id=?", [job], |r| r
                    .get(0))
                .unwrap(),
            "paused"
        );
        assert!(checkpoint(&f.lib, job, &AtomicU8::new(2)).is_err());
        let a = f.lib.get_asset(f.id(&p)).unwrap();
        validate(&f.lib, &a).unwrap();
        fs::write(&p, b"different bytes").unwrap();
        assert!(validate(&f.lib, &a).is_err());
        f.scan();
        let a = f.lib.get_asset(a.id).unwrap();
        validate(&f.lib, &a).unwrap();
        f.lib
            .conn
            .execute("UPDATE sources SET volume='another-drive'", [])
            .unwrap();
        assert!(validate(&f.lib, &a).unwrap_err().contains("identity"));
        fs::remove_file(&p).unwrap();
        assert!(validate(&f.lib, &a).is_err());
        assert!(!f.lib.get_asset(a.id).unwrap().missing);
    }
    #[test]
    fn exact_duplicates_compare_contents_and_invalidate_changes() {
        let f = Fixture::new();
        let a = f.file("a.bin", &vec![0; 50000]);
        f.file("b.bin", &vec![0; 50000]);
        let mut different = vec![0; 50000];
        different[14000] = 1;
        f.file("c.bin", &different);
        f.scan();
        let job = f.job("duplicates", &f.root.join("originals"));
        duplicates(
            &f.lib,
            job,
            f.root.join("originals").to_str().unwrap(),
            &AtomicU8::new(0),
        )
        .unwrap();
        let groups = work_duplicates().unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].items.len(), 2);
        assert!(!groups[0].items.iter().any(|a| a.name == "c.bin"));
        let mut changed = vec![0; 50000];
        changed[14001] = 1;
        fs::write(&a, changed).unwrap();
        f.scan();
        assert!(work_duplicates().unwrap().is_empty());
        let job = f.job("duplicates", &f.root.join("originals"));
        assert!(duplicates(
            &f.lib,
            job,
            f.root.join("originals").to_str().unwrap(),
            &AtomicU8::new(2)
        )
        .is_err());
    }
    #[test]
    fn previews_are_cached_offline_bounded_and_fail_gracefully() {
        let f = Fixture::new();
        let p = f.file("scan.png", include_bytes!("../icons/icon.png"));
        let bad = f.file("broken.raf", b"not a camera image");
        f.scan();
        let id = f.id(&p);
        let cached = preview(id, false).unwrap();
        assert!(Path::new(&cached).exists());
        let before = fingerprint(&fs::metadata(&p).unwrap());
        preview(id, true).unwrap();
        assert_eq!(fingerprint(&fs::metadata(&p).unwrap()), before);
        fs::remove_file(&p).unwrap();
        assert_eq!(preview(id, false).unwrap(), cached);
        assert!(preview(f.id(&bad), false).is_err());
        assert!(preview(f.id(&bad), false).is_err());
        evict(0).unwrap();
        assert_eq!(cache_entries().unwrap().len(), 0);
        assert_eq!(f.lib.count_assets().unwrap(), 2);
    }
    #[test]
    fn print_exports_collision_cancel_space_and_stale_review() {
        let f = Fixture::new();
        let p = f.file("photo.jpg", b"photo bytes");
        f.scan();
        let id = f.id(&p);
        let mut e = edit(vec![id]);
        e.print = Some(true);
        work_edit(e).unwrap();
        let plan = tauri::async_runtime::block_on(work_plan(vec![id], "export".into())).unwrap();
        let dest = f.root.join("exports");
        fs::create_dir(&dest).unwrap();
        fs::write(dest.join("photo.jpg"), b"existing").unwrap();
        let data = serde_json::json!({"plan":plan,"destination":dest}).to_string();
        let job = f.job("operation", &dest);
        operation(&f.lib, job, &data, &AtomicU8::new(0)).unwrap();
        assert_eq!(fs::read(dest.join("photo.jpg")).unwrap(), b"existing");
        assert_eq!(
            fs::read(dest.join("photo (1).jpg")).unwrap(),
            b"photo bytes"
        );
        operation(&f.lib, job, &data, &AtomicU8::new(0)).unwrap();
        assert!(!dest.join("photo (2).jpg").exists());
        assert_eq!(work_results(job).unwrap().len(), 1);
        let job = f.job("operation", &dest);
        assert_eq!(
            operation(&f.lib, job, &data, &AtomicU8::new(2)).unwrap_err(),
            "Cancelled"
        );
        let mut enormous: JsonValue = serde_json::from_str(&data).unwrap();
        enormous["plan"]["bytes"] = serde_json::json!(i64::MAX);
        assert!(
            operation(&f.lib, job, &enormous.to_string(), &AtomicU8::new(0))
                .unwrap_err()
                .contains("space")
        );
        let mut e = edit(vec![id]);
        e.print = Some(false);
        work_edit(e).unwrap();
        operation(&f.lib, job, &data, &AtomicU8::new(0)).unwrap();
        assert!(!work_results(job).unwrap()[0]["success"].as_bool().unwrap());
        assert_eq!(fs::read(p).unwrap(), b"photo bytes");
    }
    #[test]
    fn trash_manifest_lists_companions_and_rejects_stale_files() {
        let f = Fixture::new();
        let p = f.file("IMG_1.heic", b"image");
        let v = f.file("IMG_1.mov", b"video");
        f.scan();
        let id = f.id(&p);
        let mut e = edit(vec![id]);
        e.decision = Some("dispose".into());
        e.print = Some(true);
        work_edit(e).unwrap();
        let mut e = edit(vec![f.id(&v)]);
        e.decision = Some("keep".into());
        work_edit(e).unwrap();
        let plan = tauri::async_runtime::block_on(work_plan(vec![id], "trash".into())).unwrap();
        assert_eq!(plan.files.len(), 2);
        assert!(plan.files.iter().any(|f| f.paired && f.decision == "keep"));
        assert!(plan.files.iter().any(|f| f.print));
        // A changed file must stop the batch before a native Trash call.
        fs::write(&p, b"changed").unwrap();
        let data = serde_json::json!({"plan":plan}).to_string();
        let job = f.job("operation", &f.root);
        assert!(operation(&f.lib, job, &data, &AtomicU8::new(0))
            .unwrap_err()
            .contains("stopped"));
        assert!(p.exists() && v.exists());
        assert_eq!(work_results(job).unwrap().len(), 1);
    }
    #[test]
    fn pause_allows_tagging_and_resume_continues() {
        let f = Fixture::new();
        let p = f.file("photo.jpg", b"photo");
        let job = f.scan();
        let id = f.id(&p);
        let control = Arc::new(AtomicU8::new(1));
        let worker_control = control.clone();
        let worker = std::thread::spawn(move || {
            let lib = db().unwrap();
            checkpoint(&lib, job, &worker_control)
        });
        for _ in 0..100 {
            let status: String = f
                .lib
                .conn
                .query_row("SELECT status FROM disk_jobs WHERE id=?", [job], |r| {
                    r.get(0)
                })
                .unwrap();
            if status == "paused" {
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        let mut e = edit(vec![id]);
        e.print = Some(true);
        work_edit(e).unwrap();
        assert!(item(&f.lib, f.lib.get_asset(id).unwrap()).unwrap().print);
        control.store(0, Ordering::Relaxed);
        worker.join().unwrap().unwrap();
        assert_eq!(
            f.lib
                .conn
                .query_row::<String, _, _>("SELECT status FROM disk_jobs WHERE id=?", [job], |r| r
                    .get(0))
                .unwrap(),
            "running"
        );
    }
    #[test]
    fn explicit_relink_and_online_missing_reconciliation() {
        let f = Fixture::new();
        let p = f.file("photo.jpg", b"photo");
        f.scan();
        let id = f.id(&p);
        let source: i64 = f
            .lib
            .conn
            .query_row(
                "SELECT source_id FROM file_facts WHERE asset_id=?",
                [id],
                |r| r.get(0),
            )
            .unwrap();
        let moved = f.root.join("reconnected");
        fs::rename(f.root.join("originals"), &moved).unwrap();
        assert!(validate(&f.lib, &f.lib.get_asset(id).unwrap()).is_err());
        assert!(!f.lib.get_asset(id).unwrap().missing);
        tauri::async_runtime::block_on(relink_source(source, moved.to_string_lossy().into()))
            .unwrap();
        let a = f.lib.get_asset(id).unwrap();
        validate(&f.lib, &a).unwrap();
        assert_eq!(a.path, moved.join("photo.jpg").to_string_lossy());
        fs::remove_file(&a.path).unwrap();
        let job = f.job("inventory", &moved);
        inventory(&f.lib, job, moved.to_str().unwrap(), &AtomicU8::new(0)).unwrap();
        assert!(f.lib.get_asset(id).unwrap().missing);
    }
    #[test]
    fn interrupted_export_recovery_never_exposes_partial_final_files() {
        let f = Fixture::new();
        let p = f.file("photo.jpg", b"complete photo");
        f.scan();
        let id = f.id(&p);
        let mut e = edit(vec![id]);
        e.print = Some(true);
        work_edit(e).unwrap();
        let plan = tauri::async_runtime::block_on(work_plan(vec![id], "export".into())).unwrap();
        let dest = f.root.join("export");
        fs::create_dir(&dest).unwrap();
        let job = f.job("operation", &dest);
        let data = serde_json::json!({"plan":plan,"destination":dest}).to_string();
        assert!(operation(&f.lib, job, &data, &AtomicU8::new(2)).is_err());
        let stage = dest.join(".shelf-interrupted.partial");
        fs::write(&stage, b"partial").unwrap();
        let identity = file_identity(&fs::metadata(&stage).unwrap());
        f.lib
            .conn
            .execute(
                "INSERT INTO export_staging(job_id,asset_id,path,identity) VALUES(?,?,?,?)",
                params![job, id, stage.to_string_lossy(), identity],
            )
            .unwrap();
        operation(&f.lib, job, &data, &AtomicU8::new(0)).unwrap();
        assert!(!stage.exists());
        assert_eq!(fs::read(dest.join("photo.jpg")).unwrap(), b"complete photo");
        // Simulate a crash between publishing the final file and recording its success.
        f.lib
            .conn
            .execute("DELETE FROM job_results WHERE job_id=?", [job])
            .unwrap();
        let target = dest.join("photo.jpg");
        let identity = file_identity(&fs::metadata(&target).unwrap());
        f.lib.conn.execute("INSERT INTO export_staging(job_id,asset_id,path,identity,target) VALUES(?,?,?,?,?)",params![job,id,stage.to_string_lossy(),identity,target.to_string_lossy()]).unwrap();
        operation(&f.lib, job, &data, &AtomicU8::new(0)).unwrap();
        assert!(!dest.join("photo (1).jpg").exists());
        assert!(work_results(job).unwrap()[0]["outcome"]
            .as_str()
            .unwrap()
            .contains("Recovered"));
    }
    #[test]
    fn fixture_inventory_performance_and_supported_image_formats() {
        let f = Fixture::new();
        f.file("scan.png", include_bytes!("../icons/icon.png"));
        f.file(
            "converted.jpeg",
            include_bytes!("../tests/fixtures/image.jpg"),
        );
        f.file(
            "converted.heic",
            include_bytes!("../tests/fixtures/image.heic"),
        );
        f.file("fixture.mov", include_bytes!("../tests/fixtures/video.mov"));
        for i in 0..200 {
            f.file(&format!("documents/{i}.txt"), b"fixture document");
        }
        let start = std::time::Instant::now();
        f.scan();
        let inventory_time = start.elapsed();
        let start = std::time::Instant::now();
        let page = work_browse(filter()).unwrap();
        let page_time = start.elapsed();
        assert_eq!(page.total, 204);
        assert_eq!(page.items.len(), 72);
        for name in [
            "scan.png",
            "converted.jpeg",
            "converted.heic",
            "fixture.mov",
        ] {
            let id = f.id(&f.root.join("originals").join(name));
            assert!(Path::new(&preview(id, false).unwrap()).exists());
        }
        eprintln!(
            "Fixture: 204 files; inventory {:?}; first 72 catalog rows {:?}",
            inventory_time, page_time
        );
    }
}
