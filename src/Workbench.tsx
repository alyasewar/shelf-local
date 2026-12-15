import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open, save } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Archive,
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  File,
  FolderOpen,
  HardDrive,
  Image as ImageIcon,
  Pause,
  Play,
  Printer,
  Search,
  Settings2,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { AdvancedTools } from "./AdvancedTools";
import { openAsset, revealAsset, type Decision } from "./lib/api";
import * as api from "./lib/workbench";
import "./styles/workbench.css";

type View = "space" | "review" | "print";
const empty: api.Browse = {
  q: "",
  folder: "",
  kind: "all",
  decision: "all",
  print: false,
  screenshot: false,
  tag: "",
  sort: "size",
  offset: 0,
};
function remembered(): {
  view: View;
  filter: api.Browse;
  focus: number | null;
} {
  try {
    const v = JSON.parse(localStorage.getItem("shelf-workbench-v1") || "{}");
    return {
      view: ["space", "review", "print"].includes(v.view) ? v.view : "space",
      filter: { ...empty, ...v.filter },
      focus: typeof v.focus === "number" ? v.focus : null,
    };
  } catch {
    return { view: "space", filter: empty, focus: null };
  }
}
export function bytes(n: number) {
  if (n < 1000) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do {
    n /= 1000;
    i++;
  } while (n >= 1000 && i < 3);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`;
}
function Preview({
  item,
  large = false,
}: {
  item: Pick<api.Item, "id" | "kind" | "name" | "mtime" | "size">;
  large?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([e]) => setVisible(e.isIntersecting),
      { rootMargin: "0px" },
    );
    if (ref.current) observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    setSrc("");
    setError("");
    if (!visible || item.kind === "file") return;
    const c = new AbortController();
    api
      .preview(item.id, large, c.signal)
      .then(setSrc, (e) => setError(String(e)));
    return () => c.abort();
  }, [item.id, item.mtime, item.size, item.kind, large, visible]);
  return (
    <div className={`wb-preview ${large ? "large" : ""}`} ref={ref}>
      {src ? (
        <img src={src} alt={item.name} />
      ) : (
        <div className="wb-placeholder">
          {item.kind === "video" ? (
            <Play />
          ) : item.kind === "image" ? (
            <ImageIcon />
          ) : (
            <File />
          )}
          <span>
            {error
              ? "Preview unavailable"
              : item.kind === "file"
                ? "Open to inspect"
                : visible
                  ? "Preparing preview…"
                  : "Preview"}
          </span>
          {large && error && <small>{error}</small>}
        </div>
      )}
      {item.kind === "video" && src && <span className="wb-video">Video</span>}
    </div>
  );
}
function JobRow({
  job,
  onAction,
  onResults,
}: {
  job: api.Job;
  onAction: (id: number, action: string) => void;
  onResults: (id: number) => void;
}) {
  return (
    <div className="wb-job">
      <div>
        <strong>
          {job.kind === "inventory"
            ? "Folder inventory"
            : job.kind === "duplicates"
              ? "Exact duplicates"
              : "File operation"}
        </strong>
        <span>
          {job.status} · {job.current.toLocaleString()} processed
          {job.errors > 0 ? ` · ${job.errors} errors` : ""}
        </span>
        <small title={job.detail}>{job.detail}</small>
      </div>
      <div className="wb-job-buttons">
        {job.status === "running" && (
          <button
            aria-label="Pause job"
            onClick={() => onAction(job.id, "pause")}
          >
            <Pause size={15} />
          </button>
        )}
        {["paused", "failed"].includes(job.status) && (
          <button onClick={() => onAction(job.id, "resume")}>Resume</button>
        )}
        {["running", "paused", "failed"].includes(job.status) && (
          <button
            aria-label="Cancel job"
            onClick={() => onAction(job.id, "cancel")}
          >
            <X size={15} />
          </button>
        )}
        {job.kind === "operation" && (
          <button onClick={() => onResults(job.id)}>Details</button>
        )}
      </div>
    </div>
  );
}
export function Workbench() {
  const initial = useMemo(remembered, []);
  const [view, setView] = useState<View>(initial.view);
  const [filter, setFilter] = useState(initial.filter);
  const [focus, setFocus] = useState<number | null>(initial.focus);
  const [selected, setSelected] = useState<number[]>([]);
  const [advanced, setAdvanced] = useState(false);
  const [notice, setNotice] = useState(
    "Originals stay where they are. Start with one folder.",
  );
  const [busy, setBusy] = useState(false);
  const [tag, setTag] = useState("");
  const [collection, setCollection] = useState(false);
  const [manifest, setManifest] = useState<api.ActionPlan | null>(null);
  const [destination, setDestination] = useState("");
  const [playback, setPlayback] = useState("");
  const [showDuplicates, setShowDuplicates] = useState(false);
  const [operationResults, setOperationResults] = useState<Awaited<
    ReturnType<typeof api.results>
  > | null>(null);
  const client = useQueryClient();
  const stats = useQuery({
    queryKey: ["work-overview"],
    queryFn: api.overview,
    refetchInterval: (q) =>
      q.state.data?.jobs.some((j) => ["running", "pausing"].includes(j.status))
        ? 1500
        : false,
  });
  const effective = {
    ...filter,
    print: view === "print",
    kind: view === "print" ? "image" : filter.kind,
  };
  const page = useQuery({
    queryKey: ["work-page", effective],
    queryFn: () => api.browse(effective),
  });
  const groups = useQuery({
    queryKey: ["work-duplicates"],
    queryFn: api.duplicates,
    enabled: showDuplicates,
  });
  const items = page.data?.items ?? [];
  const active = items.find((i) => i.id === focus);
  const targets = selected.length ? selected : active ? [active.id] : [];
  const total = page.data?.total ?? 0;
  function refresh() {
    void client.invalidateQueries({ queryKey: ["work-overview"] });
    void client.invalidateQueries({ queryKey: ["work-page"] });
    void client.invalidateQueries({ queryKey: ["work-duplicates"] });
  }
  async function task<T>(
    action: () => Promise<T>,
    message?: string,
  ): Promise<T | undefined> {
    setBusy(true);
    try {
      const value = await action();
      if (message) setNotice(message);
      refresh();
      return value;
    } catch (e) {
      setNotice(String(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  function changeFilter(patch: Partial<api.Browse>) {
    setFilter((f) => ({ ...f, ...patch, offset: patch.offset ?? 0 }));
    setSelected([]);
    setFocus(null);
    setPlayback("");
  }
  function navigate(next: View) {
    setView(next);
    changeFilter({
      ...(next === "print" ? { folder: "", q: "" } : {}),
      sort: next === "space" ? "size" : "date",
      decision: "all",
      kind: "all",
      tag: "",
      screenshot: false,
    });
    setShowDuplicates(false);
  }
  async function chooseFolder() {
    const path = await open({
      directory: true,
      multiple: false,
      title: "Choose a folder to inventory",
    });
    if (typeof path === "string") {
      await task(
        () => api.start("inventory", path),
        "Inventory started. You can browse and tag while it runs.",
      );
      changeFilter({ folder: path });
    }
  }
  async function apply(patch: Omit<api.Edit, "ids">) {
    if (!targets.length) return;
    const index = items.findIndex((i) => i.id === focus);
    const result = await task(async () => {
      await api.editItems({ ids: targets, ...patch });
      return true;
    }, "Saved in the catalog. Originals unchanged.");
    if (result) {
      if (selected.length === 0 && patch.decision !== undefined)
        setFocus(items[index + 1]?.id ?? null);
      setSelected([]);
    }
  }
  async function prepare(operation: string) {
    if (!targets.length) return;
    let dest = "";
    if (operation === "export") {
      const p = await open({
        directory: true,
        multiple: false,
        title: "Choose where to copy print originals",
      });
      if (typeof p !== "string") return;
      dest = p;
    }
    const p = await task(() => api.plan(targets, operation));
    if (p) {
      setManifest(p);
      setDestination(dest);
    }
  }
  async function list() {
    const path = await save({
      title: "Export selected file list (new filename)",
      defaultPath: "shelf-selection.csv",
      filters: [{ name: "CSV", extensions: ["csv"] }],
    });
    if (path)
      await task(() => api.exportList(targets, path), "File list exported.");
  }
  useEffect(() => {
    localStorage.setItem(
      "shelf-workbench-v1",
      JSON.stringify({ view, filter, focus }),
    );
  }, [view, filter, focus]);
  useEffect(() => {
    setPlayback("");
  }, [focus]);
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let live = true;
    const update = async () => {
      const minimized = await getCurrentWindow()
        .isMinimized()
        .catch(() => false);
      if (live) api.setPreviewVisible(!document.hidden && !minimized);
    };
    document.addEventListener("visibilitychange", update);
    getCurrentWindow()
      .onResized(update)
      .then((f) => {
        if (live) unlisten = f;
        else f();
      })
      .catch(() => {});
    void update();
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", update);
      unlisten?.();
    };
  }, []);
  const jobStamp = stats.data?.jobs
    .map((j) => `${j.id}:${j.status}:${Math.floor(j.current / 100)}`)
    .join("|");
  useEffect(() => {
    void client.invalidateQueries({ queryKey: ["work-page"] });
    void client.invalidateQueries({ queryKey: ["work-duplicates"] });
  }, [jobStamp, client]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        advanced ||
        manifest ||
        operationResults ||
        busy ||
        (e.target instanceof HTMLElement &&
          ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName))
      )
        return;
      if ((e.metaKey || e.ctrlKey) && e.key === "z") {
        e.preventDefault();
        void task(api.undo, "Last review change undone.");
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        const index = items.findIndex((i) => i.id === focus);
        setFocus(
          items[
            Math.max(
              0,
              Math.min(
                items.length - 1,
                index + (e.key === "ArrowRight" ? 1 : -1),
              ),
            )
          ]?.id ?? null,
        );
        setSelected([]);
      }
      if (e.key.toLowerCase() === "k") void apply({ decision: "keep" });
      if (e.key.toLowerCase() === "m") void apply({ decision: "maybe" });
      if (e.key.toLowerCase() === "d") {
        e.preventDefault();
        void apply({ decision: "dispose" });
      }
      if (e.key.toLowerCase() === "p") void apply({ print: !active?.print });
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  if (advanced)
    return (
      <AdvancedTools
        onBack={() => {
          setAdvanced(false);
          refresh();
        }}
        blocked={
          stats.data?.jobs.some((j) =>
            ["running", "paused", "pausing"].includes(j.status),
          ) ?? false
        }
      />
    );
  const titles = {
    space: [
      "A little more room.",
      "Find the files taking up space. Every decision stays yours.",
    ],
    review: [
      "Make room for the memories.",
      "Browse, compare, and keep what matters.",
    ],
    print: [
      "Off the drive. Into your hands.",
      "Your print selections, ready to revisit and export.",
    ],
  };
  return (
    <div className="wb-app">
      <aside className="wb-rail">
        <div className="wb-brand">
          <Archive size={25} />
          <div>
            Shelf<span>LOCAL · PRIVATE · YOURS</span>
          </div>
        </div>
        <nav>
          {(
            [
              ["space", HardDrive, "Free up space"],
              ["review", ImageIcon, "Review memories"],
              ["print", Printer, "Print collection"],
            ] as const
          ).map(([id, Icon, label]) => (
            <button
              key={id}
              className={view === id ? "active" : ""}
              onClick={() => navigate(id)}
            >
              <Icon size={19} />
              {label}
              {id === "print" && <b>{stats.data?.prints ?? 0}</b>}
            </button>
          ))}
        </nav>
        <div className="wb-rail-section">
          <div className="wb-label">
            YOUR FOLDERS
            <button
              title="Add folder"
              aria-label="Add folder"
              onClick={() => void chooseFolder()}
            >
              +
            </button>
          </div>
          <button
            className={!filter.folder ? "wb-folder active" : "wb-folder"}
            onClick={() => changeFilter({ folder: "" })}
          >
            <FolderOpen size={16} />
            All cataloged files
          </button>
          <div className="wb-folders">
            {stats.data?.folders.map((f) => (
              <button
                title={f.path}
                className={
                  filter.folder === f.path ? "wb-folder active" : "wb-folder"
                }
                key={f.path}
                onClick={() => changeFilter({ folder: f.path })}
              >
                <FolderOpen size={15} />
                <span>
                  {f.path.split("/").pop() || f.path}
                  <small>
                    {bytes(f.bytes)} · {f.count.toLocaleString()} files
                  </small>
                </span>
              </button>
            ))}
          </div>
        </div>
        <div className="wb-rail-bottom">
          <p>
            <span className="wb-dot" />
            Small catalog. Original files stay put.
          </p>
          <small>
            Preview cache: {bytes(stats.data?.cache_bytes ?? 0)} / 1 GB
          </small>
          <button onClick={() => setAdvanced(true)}>
            <Settings2 size={15} />
            Advanced tools
          </button>
        </div>
      </aside>
      <main className="wb-main">
        <header className="wb-header">
          <div>
            <div className="wb-eyebrow">YOUR COLLECTION, AT YOUR PACE</div>
            <h1>{titles[view][0]}</h1>
            <p>{titles[view][1]}</p>
          </div>
          <button
            className="wb-primary"
            disabled={busy}
            onClick={() => void chooseFolder()}
          >
            <FolderOpen size={16} />
            Add a folder
          </button>
        </header>
        <div className="wb-notice" role="status">
          {busy ? "Working… " : ""}
          {notice}
        </div>
        {(stats.error || page.error) && (
          <div role="alert" className="wb-error">
            {String(stats.error || page.error)}
          </div>
        )}
        {view === "space" && (
          <section className="wb-metrics">
            <div>
              <span>Cataloged files</span>
              <strong>{(stats.data?.total ?? 0).toLocaleString()}</strong>
              <small>{bytes(stats.data?.bytes ?? 0)} in your catalog</small>
            </div>
            <div>
              <span>Delete candidates</span>
              <strong>{bytes(stats.data?.candidate_bytes ?? 0)}</strong>
              <small>
                {stats.data?.candidates ?? 0} marked · nothing deleted
              </small>
            </div>
            <div>
              <span>Find identical copies</span>
              <button onClick={() => setShowDuplicates((v) => !v)}>
                Review exact duplicates <ChevronRight size={16} />
              </button>
              <small>A separate scan, only when you start it</small>
            </div>
          </section>
        )}
        <details
          className="wb-jobs"
          open={stats.data?.jobs.some(
            (j) => j.status === "running" || j.status === "paused",
          )}
        >
          <summary>
            Disk jobs & sources{" "}
            {stats.data?.jobs.some((j) => j.status === "running")
              ? "· running"
              : ""}
          </summary>
          <div className="wb-job-list">
            {stats.data?.jobs.map((j) => (
              <JobRow
                key={j.id}
                job={j}
                onAction={(id, action) =>
                  void task(() => api.control(id, action))
                }
                onResults={(id) =>
                  void task(() => api.results(id)).then((r) => {
                    if (r) setOperationResults(r);
                  })
                }
              />
            ))}
          </div>
          {stats.data?.sources.map((s) => (
            <div className="wb-source" key={s.id}>
              <span title={s.volume}>{s.root}</span>
              <button
                onClick={() =>
                  void task(
                    () => api.start("inventory", s.root),
                    "Refreshing inventory.",
                  )
                }
              >
                Refresh inventory
              </button>
              <button
                onClick={async () => {
                  const path = await open({
                    directory: true,
                    title:
                      "Relink this source to its original folder on the same drive",
                  });
                  if (typeof path === "string")
                    await task(
                      () => api.relink(s.id, path),
                      "Source relinked.",
                    );
                }}
              >
                Relink source
              </button>
            </div>
          ))}
          <p>
            Disconnection does not delete catalog entries. Relink checks the
            drive identity and existing files.
          </p>
        </details>
        {showDuplicates ? (
          <section className="wb-duplicates">
            <div className="wb-section-heading">
              <h2>Exact copies</h2>
              <button
                disabled={busy}
                onClick={async () => {
                  const path = await open({
                    directory: true,
                    title:
                      "Choose an inventoried folder for exact duplicate checking",
                  });
                  if (typeof path === "string")
                    await task(
                      () => api.start("duplicates", path),
                      "Duplicate scan started. Candidates are compared byte for byte.",
                    );
                }}
              >
                Scan an inventoried folder
              </button>
            </div>
            <p>
              Same content, potentially different names. Choose each copy
              yourself. Results reflect the last completed scan; refresh after
              files change.
            </p>
            {groups.error && <p role="alert">{String(groups.error)}</p>}
            {!groups.data?.length && (
              <div className="wb-empty">
                <Archive />
                <h2>No duplicate groups yet</h2>
                <p>Inventory a folder, then start a duplicate scan here.</p>
              </div>
            )}
            {groups.data?.map((g) => (
              <article className="wb-dupe-group" key={g.id}>
                <h3>
                  {g.label} · {bytes(g.size_bytes ?? 0)} each
                </h3>
                {g.items.map((a) => (
                  <div key={a.id}>
                    <span title={a.path}>
                      {a.path}
                      <small>
                        {a.decision === "dispose"
                          ? "Delete candidate"
                          : a.decision || "Unreviewed"}
                      </small>
                    </span>
                    <button onClick={() => void task(() => openAsset(a.id))}>
                      Open
                    </button>
                    <button
                      disabled={busy}
                      onClick={() =>
                        void task(() =>
                          api.editItems({ ids: [a.id], decision: "keep" }),
                        )
                      }
                    >
                      Keep
                    </button>
                    <button
                      disabled={busy}
                      onClick={() =>
                        void task(() =>
                          api.editItems({ ids: [a.id], decision: "dispose" }),
                        )
                      }
                    >
                      Mark delete
                    </button>
                  </div>
                ))}
              </article>
            ))}
          </section>
        ) : (
          <>
            <section className="wb-filters">
              <label className="wb-search">
                <Search size={17} />
                <input
                  aria-label="Search filenames and paths"
                  placeholder="Search filenames and paths…"
                  value={filter.q}
                  onChange={(e) => changeFilter({ q: e.target.value })}
                />
              </label>
              <select
                aria-label="Media type"
                value={view === "print" ? "image" : filter.kind}
                disabled={view === "print"}
                onChange={(e) => changeFilter({ kind: e.target.value })}
              >
                <option value="all">All file types</option>
                <option value="image">Images</option>
                <option value="video">Videos</option>
                <option value="file">Documents & other files</option>
              </select>
              <select
                aria-label="Review decision"
                value={filter.decision}
                onChange={(e) => changeFilter({ decision: e.target.value })}
              >
                <option value="all">All decisions</option>
                <option value="">Unreviewed</option>
                <option value="keep">Keep</option>
                <option value="maybe">Maybe</option>
                <option value="dispose">Delete candidates</option>
              </select>
              <select
                aria-label="Sort files"
                value={filter.sort}
                onChange={(e) => changeFilter({ sort: e.target.value })}
              >
                <option value="size">Largest first</option>
                <option value="date">Capture timeline</option>
                <option value="name">Folder & filename</option>
              </select>
              <label className="wb-check">
                <input
                  type="checkbox"
                  checked={filter.screenshot}
                  onChange={(e) =>
                    changeFilter({ screenshot: e.target.checked })
                  }
                />
                Possible screenshots
              </label>
              <input
                className="wb-tag-filter"
                aria-label="Filter by exact tag or collection"
                placeholder="Tag or collection…"
                value={filter.tag}
                onChange={(e) => changeFilter({ tag: e.target.value })}
              />
            </section>
            <div className="wb-selection">
              <label className="wb-check">
                <input
                  type="checkbox"
                  checked={items.length > 0 && selected.length === items.length}
                  onChange={(e) =>
                    setSelected(e.target.checked ? items.map((i) => i.id) : [])
                  }
                />
                Select this page
              </label>
              <span>
                {selected.length
                  ? `${selected.length} selected`
                  : `${total.toLocaleString()} files`}
              </span>
              <button
                disabled={busy}
                onClick={() =>
                  void task(api.undo, "Last review change undone.")
                }
              >
                <Undo2 size={14} />
                Undo
              </button>
              <span className="wb-shortcuts">
                ← → browse · K keep · M maybe · D mark delete · P print
              </span>
            </div>
            <div className="wb-review">
              <div className="wb-grid-wrap">
                {page.isPending ? (
                  <div className="wb-empty">Loading your catalog…</div>
                ) : items.length === 0 ? (
                  <div className="wb-empty">
                    <ImageIcon />
                    <h2>
                      {view === "print"
                        ? "Your print collection starts here"
                        : "A fresh starting point"}
                    </h2>
                    <p>
                      {view === "print"
                        ? "Mark images Print while reviewing your memories."
                        : "Add a folder, or change your filters to see more files."}
                    </p>
                  </div>
                ) : (
                  <div className="wb-grid">
                    {items.map((i, index) => (
                      <Fragment key={i.id}>
                        {filter.sort === "date" &&
                          (index === 0 ||
                            i.date_taken?.slice(0, 7) !==
                              items[index - 1].date_taken?.slice(0, 7)) && (
                            <div className="wb-date-label">
                              {i.date_taken?.slice(0, 7) ||
                                "Capture date unknown"}
                            </div>
                          )}
                        <div className="wb-grid-entry">
                          <article
                            className={`wb-card ${focus === i.id ? "focused" : ""} ${selected.includes(i.id) ? "selected" : ""}`}
                          >
                            <button
                              className="wb-card-main"
                              onClick={() => {
                                setFocus(i.id);
                                setPlayback("");
                              }}
                            >
                              <Preview item={i} />
                              <div className="wb-card-copy">
                                <strong title={i.name}>{i.name}</strong>
                                <span>
                                  {bytes(i.size)} ·{" "}
                                  {i.ext.toUpperCase() || "FILE"}
                                </span>
                              </div>
                            </button>
                            <input
                              className="wb-select-file"
                              type="checkbox"
                              aria-label={`Select ${i.name}`}
                              checked={selected.includes(i.id)}
                              onChange={(e) =>
                                setSelected((s) =>
                                  e.target.checked
                                    ? [...s, i.id]
                                    : s.filter((id) => id !== i.id),
                                )
                              }
                            />
                            <div className="wb-badges">
                              {i.print && (
                                <span>
                                  <Printer size={11} />
                                  Print
                                </span>
                              )}
                              {i.decision && (
                                <span className={i.decision}>
                                  {i.decision === "dispose"
                                    ? "Delete candidate"
                                    : i.decision}
                                </span>
                              )}
                            </div>
                          </article>
                        </div>
                      </Fragment>
                    ))}
                  </div>
                )}
                <div className="wb-pagination">
                  <button
                    disabled={filter.offset === 0}
                    onClick={() =>
                      changeFilter({ offset: Math.max(0, filter.offset - 72) })
                    }
                  >
                    <ChevronLeft size={16} />
                    Previous
                  </button>
                  <span>
                    {total
                      ? `${filter.offset + 1}–${Math.min(filter.offset + 72, total)} of ${total}`
                      : "0 files"}
                  </span>
                  <button
                    disabled={filter.offset + 72 >= total}
                    onClick={() => changeFilter({ offset: filter.offset + 72 })}
                  >
                    Next
                    <ChevronRight size={16} />
                  </button>
                </div>
              </div>
              <aside className="wb-inspector">
                {active ? (
                  <>
                    <div className="wb-section-heading">
                      <h2>Closer look</h2>
                      <button
                        aria-label="Close inspection"
                        onClick={() => setFocus(null)}
                      >
                        <X size={17} />
                      </button>
                    </div>
                    {playback ? (
                      <video src={playback} controls autoPlay />
                    ) : (
                      <Preview item={active} large />
                    )}
                    {active.kind === "video" && !playback && (
                      <button
                        onClick={() =>
                          void task(() =>
                            api.originalForPlayback(active.id),
                          ).then((s) => {
                            if (s) setPlayback(s);
                          })
                        }
                      >
                        <Play size={14} />
                        Play original
                      </button>
                    )}
                    <h3>{active.name}</h3>
                    <p className="wb-path">{active.path}</p>
                    <dl>
                      <dt>Size</dt>
                      <dd>{bytes(active.size)}</dd>
                      <dt>Capture date</dt>
                      <dd>{active.date_taken || "Unknown"}</dd>
                      <dt>Decision</dt>
                      <dd>
                        {active.decision === "dispose"
                          ? "Delete candidate"
                          : active.decision || "Unreviewed"}
                      </dd>
                    </dl>
                    <div className="wb-inspector-actions">
                      <button
                        onClick={() => void task(() => openAsset(active.id))}
                      >
                        Open original
                      </button>
                      <button
                        onClick={() => void task(() => revealAsset(active.id))}
                      >
                        Show in Finder
                      </button>
                    </div>
                    {active.kind === "image" && (
                      <>
                        <label className="wb-check">
                          <input
                            type="checkbox"
                            checked={active.print}
                            disabled={busy}
                            onChange={(e) =>
                              void task(() =>
                                api.editItems({
                                  ids: [active.id],
                                  print: e.target.checked,
                                }),
                              )
                            }
                          />
                          Include in Print collection
                        </label>
                        <label className="wb-check">
                          <input
                            type="checkbox"
                            checked={active.screenshot}
                            disabled={busy}
                            onChange={(e) =>
                              void task(() =>
                                api.editItems({
                                  ids: [active.id],
                                  screenshot: e.target.checked,
                                }),
                              )
                            }
                          />
                          Possible screenshot
                        </label>
                      </>
                    )}
                    <div className="wb-tags">
                      {active.tags.map((t) => (
                        <span key={t.name}>
                          {t.category === "collection" ? "Collection: " : ""}
                          {t.name}
                        </span>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="wb-inspector-empty">
                    <ImageIcon />
                    <h3>A closer look</h3>
                    <p>
                      Select a file to inspect it. Marking a decision never
                      changes the original.
                    </p>
                  </div>
                )}
              </aside>
            </div>
            <footer className="wb-actions">
              <div>
                <button
                  disabled={!targets.length || busy}
                  onClick={() => void apply({ decision: "keep" })}
                >
                  <Check size={16} />
                  Keep
                </button>
                <button
                  disabled={!targets.length || busy}
                  onClick={() => void apply({ decision: "maybe" })}
                >
                  Maybe
                </button>
                <button
                  disabled={!targets.length || busy}
                  onClick={() => void apply({ decision: "dispose" })}
                >
                  <Trash2 size={15} />
                  Mark delete
                </button>
                <button
                  disabled={!targets.length || busy}
                  onClick={() => void apply({ decision: "" })}
                >
                  Clear decision
                </button>
                <button
                  disabled={!targets.length || busy}
                  onClick={() => void apply({ print: view !== "print" })}
                >
                  <Printer size={15} />
                  {view === "print" ? "Remove Print" : "Print"}
                </button>
              </div>
              <div>
                <input
                  aria-label="Tag or collection name"
                  placeholder={collection ? "Collection name" : "Add a tag"}
                  value={tag}
                  onChange={(e) => setTag(e.target.value)}
                />
                <label className="wb-check">
                  <input
                    type="checkbox"
                    checked={collection}
                    onChange={(e) => setCollection(e.target.checked)}
                  />
                  Collection
                </label>
                <button
                  disabled={!targets.length || !tag.trim() || busy}
                  onClick={() =>
                    void apply({
                      tag,
                      category: collection ? "collection" : "tag",
                    })
                  }
                >
                  Add
                </button>
                <button
                  disabled={!targets.length || !tag.trim() || busy}
                  onClick={() => void apply({ tag, remove: true })}
                >
                  Remove
                </button>
              </div>
              <div>
                <button
                  disabled={!targets.length || busy}
                  onClick={() => void list()}
                >
                  Export list
                </button>
                {view === "print" ? (
                  <button
                    className="wb-primary"
                    disabled={!targets.length || busy}
                    onClick={() => void prepare("export")}
                  >
                    Copy selected originals
                  </button>
                ) : (
                  <button
                    className="wb-danger"
                    disabled={!targets.length || busy}
                    onClick={() => void prepare("trash")}
                  >
                    Review Trash batch
                  </button>
                )}
              </div>
            </footer>
          </>
        )}
      </main>
      {manifest && (
        <div className="wb-overlay">
          <section
            role="dialog"
            aria-modal="true"
            aria-label="Review file operation"
            className="wb-dialog"
          >
            <div className="wb-section-heading">
              <h2>
                {manifest.operation === "trash"
                  ? "Review before moving to Trash"
                  : "Review print export"}
              </h2>
              <button
                aria-label="Close review"
                onClick={() => setManifest(null)}
              >
                <X />
              </button>
            </div>
            <p>
              <strong>
                {manifest.files.length} files · {bytes(manifest.bytes)}
              </strong>
            </p>
            {manifest.operation === "trash" ? (
              <>
                <p>
                  Files below will move to macOS Trash. Space is reclaimed only
                  when Trash is emptied. This app does not empty Trash.
                </p>
                {manifest.files.some(
                  (f) => f.print || f.decision === "keep",
                ) && (
                  <p className="wb-error">
                    This batch includes files marked Keep or Print. Check those
                    choices carefully.
                  </p>
                )}
                {manifest.files.some((f) => f.paired) && (
                  <p>
                    Same-stem media companions are included and labeled below.
                    Cancel and adjust the selection if you want to keep a
                    companion.
                  </p>
                )}
              </>
            ) : (
              <p>
                Copies go to {destination}. Existing files will not be
                overwritten. Available space is checked before copying.
              </p>
            )}
            <ul>
              {manifest.files.map((f) => (
                <li key={f.id}>
                  <span>{f.path}</span>
                  <small>
                    {bytes(f.size)}
                    {f.paired ? " · MEDIA COMPANION" : ""}
                    {f.print ? " · PRINT" : ""}
                    {f.decision === "keep" ? " · KEEP" : ""}
                  </small>
                </li>
              ))}
            </ul>
            <div className="wb-dialog-actions">
              <button onClick={() => setManifest(null)}>Cancel</button>
              <button
                className={
                  manifest.operation === "trash" ? "wb-danger" : "wb-primary"
                }
                disabled={busy}
                onClick={async () => {
                  const id = await task(
                    () => api.execute(manifest.id, destination || undefined),
                    "File operation started. See Disk jobs for individual outcomes.",
                  );
                  if (id !== undefined) setManifest(null);
                }}
              >
                {manifest.operation === "trash"
                  ? "Move these files to Trash"
                  : "Copy these files"}
              </button>
            </div>
          </section>
        </div>
      )}
      {operationResults && (
        <div className="wb-overlay">
          <section
            role="dialog"
            aria-modal="true"
            aria-label="Operation results"
            className="wb-dialog"
          >
            <div className="wb-section-heading">
              <h2>Individual outcomes</h2>
              <button
                aria-label="Close results"
                onClick={() => setOperationResults(null)}
              >
                <X />
              </button>
            </div>
            {operationResults.length === 0 ? (
              <p>No completed file operations yet.</p>
            ) : (
              <ul>
                {operationResults.map((r, i) => (
                  <li key={i}>
                    <span>{r.path}</span>
                    <small className={r.success ? "" : "wb-error"}>
                      {r.outcome}
                    </small>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
