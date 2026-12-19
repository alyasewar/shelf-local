import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open, save } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Check,
  CircleHelp,
  Copy,
  File,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Heart,
  Image as ImageIcon,
  Layers,
  LibraryBig,
  ListChecks,
  Pause,
  Play,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Settings2,
  SkipForward,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { AdvancedTools } from "./AdvancedTools";
import {
  getStats,
  openAsset,
  revealAsset,
  type Decision,
  type LibraryStats,
} from "./lib/api";
import * as api from "./lib/workbench";
import "./styles/workbench.css";

type View = "library" | "triage" | "space" | "print";
const VIEWS: View[] = ["library", "triage", "space", "print"];
const STORE = "shelf-workbench-v2";
const PAGE = 72;
const empty: api.Browse = {
  q: "",
  folder: "",
  kind: "all",
  decision: "all",
  print: false,
  screenshot: false,
  tag: "",
  sort: "date",
  offset: 0,
};
function remembered(): { view: View; filter: api.Browse } {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) || "{}");
    return {
      view: VIEWS.includes(v.view) ? v.view : "library",
      filter: { ...empty, ...v.filter, offset: 0 },
    };
  } catch {
    return { view: "library", filter: empty };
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
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
function when(d: string | null) {
  if (!d) return "Date unknown";
  const [y, m, day] = d.slice(0, 10).split("-").map(Number);
  if (!y) return "Date unknown";
  return `${day} ${MONTHS[m - 1]} ${y}`;
}
const TAG_COLORS = [
  "#ff5a1f",
  "#2f6df6",
  "#16a36a",
  "#e0a100",
  "#9b5cf5",
  "#e2468f",
  "#0ea5a4",
  "#6b7280",
];
export function tagColor(name: string) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return TAG_COLORS[h % TAG_COLORS.length];
}
const DECISION_LABEL: Record<string, string> = {
  "": "Unreviewed",
  keep: "Keep",
  maybe: "Maybe",
  dispose: "Delete candidate",
};
function aspect(i: Pick<api.Item, "width" | "height" | "kind" | "screenshot">) {
  if (i.width && i.height)
    return Math.max(0.62, Math.min(2, i.width / i.height));
  if (i.screenshot) return 0.62;
  if (i.kind === "file") return 1.25;
  return 1.33;
}

type PreviewItem = Pick<
  api.Item,
  "id" | "kind" | "name" | "mtime" | "size" | "ext"
>;
function Preview({
  item,
  large = false,
  ratio,
}: {
  item: PreviewItem;
  large?: boolean;
  ratio?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([e]) =>
      setVisible(e.isIntersecting),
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
    <div
      className={`sh-preview ${large ? "large" : ""} ${src ? "ready" : ""}`}
      ref={ref}
      style={ratio ? { aspectRatio: String(ratio) } : undefined}
    >
      {src ? (
        <img src={src} alt={item.name} draggable={false} />
      ) : (
        <div className="sh-placeholder">
          {item.kind === "file" ? (
            <b>{(item.ext || "file").slice(0, 4).toUpperCase()}</b>
          ) : item.kind === "video" ? (
            <Play size={20} />
          ) : (
            <ImageIcon size={20} />
          )}
          <span>
            {error
              ? "No preview"
              : item.kind === "file"
                ? "Document"
                : visible
                  ? "Preparing…"
                  : ""}
          </span>
          {large && error && <small>{error}</small>}
        </div>
      )}
      {item.kind === "video" && (
        <span className="sh-video">
          <Play size={10} fill="currentColor" /> Video
        </span>
      )}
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
  const label =
    job.kind === "inventory"
      ? "Folder inventory"
      : job.kind === "duplicates"
        ? "Exact duplicates"
        : "File operation";
  return (
    <div className={`sh-job ${job.status}`}>
      <span className="sh-job-dot" />
      <div>
        <strong>{label}</strong>
        <span>
          {job.status} · {job.current.toLocaleString()} processed
          {job.errors > 0 ? ` · ${job.errors} errors` : ""}
        </span>
        {job.detail && <small title={job.detail}>{job.detail}</small>}
      </div>
      <div className="sh-job-buttons">
        {job.status === "running" && (
          <button
            aria-label="Pause job"
            onClick={() => onAction(job.id, "pause")}
          >
            <Pause size={13} />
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
            <X size={13} />
          </button>
        )}
        {job.kind === "operation" && (
          <button onClick={() => onResults(job.id)}>Details</button>
        )}
      </div>
    </div>
  );
}

function Card({
  item,
  focused,
  selected,
  onOpen,
  onSelect,
}: {
  item: api.Item;
  focused: boolean;
  selected: boolean;
  onOpen: () => void;
  onSelect: (on: boolean, range: boolean) => void;
}) {
  return (
    <article
      className={`sh-card ${focused ? "focused" : ""} ${selected ? "selected" : ""} d-${item.decision || "none"}`}
    >
      <button
        className="sh-card-main"
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey)
            onSelect(!selected, e.shiftKey);
          else onOpen();
        }}
      >
        <Preview item={item} ratio={aspect(item)} />
      </button>
      <label className="sh-tick" aria-label={`Select ${item.name}`}>
        <input
          type="checkbox"
          checked={selected}
          onChange={(e) => onSelect(e.target.checked, false)}
        />
        <Check size={12} strokeWidth={3} />
      </label>
      <div className="sh-flags">
        {item.print && (
          <span className="print" title="In print tray">
            <Printer size={11} />
          </span>
        )}
        {item.decision && (
          <span className={item.decision}>{DECISION_LABEL[item.decision]}</span>
        )}
      </div>
      <div className="sh-caption">
        <strong title={item.name}>{item.name}</strong>
        <span>
          {item.tags.slice(0, 2).map((t) => (
            <i key={t.name} style={{ background: tagColor(t.name) }} />
          ))}
          {bytes(item.size)} · {when(item.date_taken)}
        </span>
      </div>
    </article>
  );
}

function Masonry({
  items,
  focus,
  selected,
  onOpen,
  onSelect,
}: {
  items: api.Item[];
  focus: number | null;
  selected: number[];
  onOpen: (id: number) => void;
  onSelect: (id: number, on: boolean, range: boolean) => void;
}) {
  return (
    <div className="sh-masonry">
      {items.map((i) => (
        <Card
          key={i.id}
          item={i}
          focused={focus === i.id}
          selected={selected.includes(i.id)}
          onOpen={() => onOpen(i.id)}
          onSelect={(on, range) => onSelect(i.id, on, range)}
        />
      ))}
    </div>
  );
}

type Swipe = "keep" | "dispose" | "maybe";
const SWIPE_DECISION: Record<Swipe, Decision> = {
  keep: "keep",
  dispose: "dispose",
  maybe: "maybe",
};

function Triage({
  queue,
  total,
  loading,
  trail,
  busy,
  onDecide,
  onPrint,
  onSkip,
  onUndo,
  onOpen,
  onAddFolder,
}: {
  queue: api.Item[];
  total: number;
  loading: boolean;
  trail: { id: number; decision: Decision }[];
  busy: boolean;
  onDecide: (item: api.Item, d: Decision) => void;
  onPrint: (item: api.Item) => void;
  onSkip: (item: api.Item) => void;
  onUndo: () => void;
  onOpen: (item: api.Item) => void;
  onAddFolder: () => void;
}) {
  const [drag, setDrag] = useState({ x: 0, y: 0, on: false });
  const [leaving, setLeaving] = useState<{ id: number; dir: Swipe } | null>(
    null,
  );
  const origin = useRef({ x: 0, y: 0 });
  const top = queue.find((i) => i.id !== leaving?.id);
  const current = queue[0];
  function fling(dir: Swipe) {
    if (!current || leaving) return;
    setLeaving({ id: current.id, dir });
    const item = current;
    window.setTimeout(() => {
      onDecide(item, SWIPE_DECISION[dir]);
      setLeaving(null);
      setDrag({ x: 0, y: 0, on: false });
    }, 230);
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        busy ||
        (e.target instanceof HTMLElement &&
          ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) ||
        document.querySelector(".sh-overlay")
      )
        return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        onUndo();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || !current) return;
      const k = e.key.toLowerCase();
      if (k === "arrowright" || k === "k") fling("keep");
      else if (k === "arrowleft" || k === "d") fling("dispose");
      else if (k === "arrowup" || k === "m") fling("maybe");
      else if (k === "arrowdown" || k === "s" || k === " ") onSkip(current);
      else if (k === "p") onPrint(current);
      else if (k === "enter") onOpen(current);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const counts = {
    keep: trail.filter((t) => t.decision === "keep").length,
    maybe: trail.filter((t) => t.decision === "maybe").length,
    dispose: trail.filter((t) => t.decision === "dispose").length,
  };
  function down(e: ReactPointerEvent) {
    if (leaving || (e.target as HTMLElement).closest("button")) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    origin.current = { x: e.clientX, y: e.clientY };
    setDrag({ x: 0, y: 0, on: true });
  }
  function move(e: ReactPointerEvent) {
    if (!drag.on) return;
    setDrag({
      x: e.clientX - origin.current.x,
      y: e.clientY - origin.current.y,
      on: true,
    });
  }
  function up() {
    if (!drag.on) return;
    const { x, y } = drag;
    if (x > 120) fling("keep");
    else if (x < -120) fling("dispose");
    else if (y < -110 && Math.abs(x) < 120) fling("maybe");
    else setDrag({ x: 0, y: 0, on: false });
  }
  const lean =
    drag.x > 40 ? "keep" : drag.x < -40 ? "dispose" : drag.y < -40 ? "maybe" : "";
  const strength = Math.min(
    1,
    Math.max(Math.abs(drag.x), drag.y < 0 ? -drag.y : 0) / 120,
  );
  const done = trail.length;
  const left = Math.max(0, total);
  if (!loading && !queue.length)
    return (
      <div className="sh-triage-done">
        <div className="sh-done-mark">
          <Check size={30} strokeWidth={2.4} />
        </div>
        <h2>{done ? "That's the pile." : "Nothing waiting for a decision."}</h2>
        <p>
          {done
            ? `${counts.keep} kept · ${counts.maybe} maybe · ${counts.dispose} marked to delete. Nothing has left your disk.`
            : "Every file in this view already has a decision. Add a folder, or widen the filter in the rail."}
        </p>
        <div className="sh-row">
          {done > 0 && (
            <button className="sh-ghost" onClick={onUndo}>
              <Undo2 size={15} /> Undo last
            </button>
          )}
          <button className="sh-solid" onClick={onAddFolder}>
            <FolderPlus size={15} /> Add a folder
          </button>
        </div>
      </div>
    );
  return (
    <div className="sh-triage">
      <div className="sh-triage-top">
        <div className="sh-progress">
          <strong>{left.toLocaleString()}</strong> left to look at
          <span>
            <i className="keep" /> {counts.keep}
            <i className="maybe" /> {counts.maybe}
            <i className="dispose" /> {counts.dispose}
          </span>
        </div>
        <p>Decisions only mark the catalog. Nothing moves until you review a Trash batch.</p>
      </div>
      <div className="sh-stage">
        <div className="sh-hint left">
          <Trash2 size={16} /> Delete later
        </div>
        <div className="sh-deck">
          {queue
            .slice(0, 3)
            .reverse()
            .map((i) => {
              const depth = queue.indexOf(i);
              const isTop = depth === 0;
              const out = leaving?.id === i.id ? leaving.dir : null;
              const lift = leaving && !isTop ? 1 : 0;
              const d = Math.max(0, depth - lift);
              const style: CSSProperties = isTop
                ? out
                  ? {}
                  : {
                      transform: `translate(${drag.x}px, ${drag.y}px) rotate(${drag.x / 18}deg)`,
                      transition: drag.on ? "none" : undefined,
                    }
                : {
                    transform: `translateY(${d * 14}px) scale(${1 - d * 0.045})`,
                    opacity: d > 1 ? 0.55 : 1,
                  };
              return (
                <div
                  key={i.id}
                  className={`sh-swipe ${isTop ? "top" : ""} ${out ? `out-${out}` : ""}`}
                  style={style}
                  onPointerDown={isTop ? down : undefined}
                  onPointerMove={isTop ? move : undefined}
                  onPointerUp={isTop ? up : undefined}
                  onPointerCancel={isTop ? up : undefined}
                >
                  <Preview item={i} large={isTop} />
                  {isTop && (
                    <>
                      <div
                        className={`sh-stamp ${lean}`}
                        style={{ opacity: lean ? strength : 0 }}
                      >
                        {lean === "keep"
                          ? "Keep"
                          : lean === "dispose"
                            ? "Delete"
                            : lean === "maybe"
                              ? "Maybe"
                              : ""}
                      </div>
                      <div className="sh-swipe-meta">
                        <div>
                          <strong>{i.name}</strong>
                          <span>
                            {when(i.date_taken)} · {bytes(i.size)} ·{" "}
                            {i.folder.split("/").pop()}
                          </span>
                        </div>
                        <div className="sh-row">
                          {i.print && (
                            <span className="sh-pill print">
                              <Printer size={11} /> Print
                            </span>
                          )}
                          {i.screenshot && (
                            <span className="sh-pill">Screenshot?</span>
                          )}
                          <button
                            className="sh-icon light"
                            aria-label="Closer look"
                            onClick={() => onOpen(i)}
                          >
                            <Layers size={15} />
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          {!top && loading && <div className="sh-swipe ghost" />}
        </div>
        <div className="sh-hint right">
          Keep <Heart size={16} />
        </div>
      </div>
      <div className="sh-controls">
        <button className="sh-round small" title="Undo (⌘Z)" onClick={onUndo} disabled={!done}>
          <RotateCcw size={17} />
        </button>
        <button
          className="sh-round dispose"
          title="Delete later (← or D)"
          onClick={() => fling("dispose")}
        >
          <X size={26} strokeWidth={2.4} />
        </button>
        <button
          className="sh-round maybe"
          title="Maybe (↑ or M)"
          onClick={() => fling("maybe")}
        >
          <CircleHelp size={21} />
        </button>
        <button
          className="sh-round keep"
          title="Keep (→ or K)"
          onClick={() => fling("keep")}
        >
          <Heart size={24} strokeWidth={2.4} />
        </button>
        <button
          className={`sh-round small ${current?.print ? "on" : ""}`}
          title="Print (P)"
          onClick={() => current && onPrint(current)}
        >
          <Printer size={17} />
        </button>
        <button
          className="sh-round small"
          title="Skip (S or ↓)"
          onClick={() => current && onSkip(current)}
        >
          <SkipForward size={17} />
        </button>
      </div>
      <div className="sh-keys">
        <kbd>←</kbd> delete later <kbd>↑</kbd> maybe <kbd>→</kbd> keep{" "}
        <kbd>P</kbd> print <kbd>S</kbd> skip <kbd>⌘Z</kbd> undo
      </div>
      <div className="sh-strip" aria-label="Up next">
        {queue.slice(1, 13).map((i) => (
          <div key={i.id} className="sh-strip-item">
            <Preview item={i} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function Workbench() {
  const initial = useMemo(remembered, []);
  const [view, setView] = useState<View>(initial.view);
  const [filter, setFilter] = useState(initial.filter);
  const [focus, setFocus] = useState<number | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [tag, setTag] = useState("");
  const [tagOpen, setTagOpen] = useState(false);
  const [manifest, setManifest] = useState<api.ActionPlan | null>(null);
  const [destination, setDestination] = useState("");
  const [playback, setPlayback] = useState("");
  const [drives, setDrives] = useState(false);
  const [operationResults, setOperationResults] = useState<Awaited<
    ReturnType<typeof api.results>
  > | null>(null);
  const [gone, setGone] = useState<number[]>([]);
  const [trail, setTrail] = useState<{ id: number; decision: Decision }[]>(
    [],
  );
  const client = useQueryClient();
  const stats = useQuery({
    queryKey: ["work-overview"],
    queryFn: api.overview,
    refetchInterval: (q) =>
      q.state.data?.jobs.some((j) => ["running", "pausing"].includes(j.status))
        ? 1500
        : false,
  });
  const library = useQuery<LibraryStats | null>({
    queryKey: ["work-stats"],
    queryFn: () => getStats().catch(() => null),
  });
  const effective: api.Browse =
    view === "print"
      ? { ...empty, print: true, kind: "image", offset: filter.offset }
      : view === "triage"
        ? { ...filter, decision: "", print: false, offset: 0 }
        : view === "space"
          ? { ...filter, sort: "size", print: false }
          : { ...filter, print: false };
  const page = useQuery({
    queryKey: ["work-page", effective],
    queryFn: () => api.browse(effective),
  });
  const marked = useQuery({
    queryKey: ["work-page", "marked"],
    queryFn: () =>
      api.browse({ ...empty, decision: "dispose", sort: "size" }),
    enabled: view === "space",
  });
  const groups = useQuery({
    queryKey: ["work-duplicates"],
    queryFn: api.duplicates,
    enabled: view === "space",
  });
  const items = page.data?.items ?? [];
  const total = page.data?.total ?? 0;
  const queue = items.filter((i) => !gone.includes(i.id));
  const active =
    items.find((i) => i.id === focus) ??
    marked.data?.items.find((i) => i.id === focus);
  const targets = selected.length ? selected : active ? [active.id] : [];
  const o = stats.data;
  const runningJobs =
    o?.jobs.filter((j) =>
      ["running", "paused", "pausing"].includes(j.status),
    ) ?? [];

  function refresh() {
    void client.invalidateQueries({ queryKey: ["work-overview"] });
    void client.invalidateQueries({ queryKey: ["work-stats"] });
    void client.invalidateQueries({ queryKey: ["work-page"] });
    void client.invalidateQueries({ queryKey: ["work-duplicates"] });
  }
  function say(message: string) {
    setNotice(message);
  }
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(""), 4200);
    return () => window.clearTimeout(t);
  }, [notice]);
  async function task<T>(
    action: () => Promise<T>,
    message?: string,
  ): Promise<T | undefined> {
    setBusy(true);
    try {
      const value = await action();
      if (message) say(message);
      refresh();
      return value;
    } catch (e) {
      say(String(e));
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
    setGone([]);
  }
  function navigate(next: View) {
    setView(next);
    setSelected([]);
    setFocus(null);
    setPlayback("");
    setGone([]);
    setFilter((f) => ({
      ...f,
      offset: 0,
      decision: next === "library" ? f.decision : "all",
    }));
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
        "Inventory started. Browse and decide while it runs.",
      );
      changeFilter({ folder: path });
    }
  }
  async function apply(patch: Omit<api.Edit, "ids">, ids = targets) {
    if (!ids.length) return;
    const index = items.findIndex((i) => i.id === focus);
    const result = await task(async () => {
      await api.editItems({ ids, ...patch });
      return true;
    }, "Saved to the catalog. Originals unchanged.");
    if (result) {
      if (selected.length === 0 && patch.decision !== undefined && focus)
        setFocus(items[index + 1]?.id ?? null);
      setSelected([]);
    }
  }
  async function prepare(operation: string, ids = targets) {
    if (!ids.length) return;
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
    const p = await task(() => api.plan(ids, operation));
    if (p) {
      setManifest(p);
      setDestination(dest);
    }
  }
  async function list(ids = targets) {
    const path = await save({
      title: "Export selected file list (new filename)",
      defaultPath: "shelf-selection.csv",
      filters: [{ name: "CSV", extensions: ["csv"] }],
    });
    if (path) await task(() => api.exportList(ids, path), "File list exported.");
  }
  function select(id: number, on: boolean, range: boolean) {
    if (range && anchor !== null) {
      const a = items.findIndex((i) => i.id === anchor);
      const b = items.findIndex((i) => i.id === id);
      if (a >= 0 && b >= 0) {
        const span = items
          .slice(Math.min(a, b), Math.max(a, b) + 1)
          .map((i) => i.id);
        setSelected((s) => [...new Set([...s, ...span])]);
        return;
      }
    }
    setAnchor(id);
    setSelected((s) => (on ? [...s, id] : s.filter((x) => x !== id)));
  }
  // Triage: hide the card immediately, write the decision quietly.
  async function decide(item: api.Item, decision: Decision) {
    setGone((g) => [...g, item.id]);
    setTrail((t) => [...t, { id: item.id, decision }]);
    try {
      await api.editItems({ ids: [item.id], decision });
      void client.invalidateQueries({ queryKey: ["work-page"] });
      void client.invalidateQueries({ queryKey: ["work-overview"] });
      void client.invalidateQueries({ queryKey: ["work-stats"] });
    } catch (e) {
      setGone((g) => g.filter((x) => x !== item.id));
      setTrail((t) => t.filter((x) => x.id !== item.id));
      say(String(e));
    }
  }
  async function undoLast() {
    const ok = await task(async () => {
      await api.undo();
      return true;
    }, "Last change undone.");
    if (ok) {
      const last = trail.at(-1);
      if (last) {
        setTrail((t) => t.slice(0, -1));
        setGone((g) => g.filter((x) => x !== last.id));
      }
    }
  }

  useEffect(() => {
    localStorage.setItem(STORE, JSON.stringify({ view, filter }));
  }, [view, filter]);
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
  const jobStamp = o?.jobs
    .map((j) => `${j.id}:${j.status}:${Math.floor(j.current / 100)}`)
    .join("|");
  useEffect(() => {
    void client.invalidateQueries({ queryKey: ["work-page"] });
    void client.invalidateQueries({ queryKey: ["work-duplicates"] });
    void client.invalidateQueries({ queryKey: ["work-stats"] });
  }, [jobStamp, client]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        view === "triage" ||
        advanced ||
        manifest ||
        operationResults ||
        drives ||
        busy ||
        (e.target instanceof HTMLElement &&
          ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName))
      )
        return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        void task(api.undo, "Last change undone.");
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSelected(items.map((i) => i.id));
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      if (e.key === "Escape") {
        if (focus) setFocus(null);
        else setSelected([]);
        return;
      }
      if (e.key === "/") {
        e.preventDefault();
        document.querySelector<HTMLInputElement>(".sh-search input")?.focus();
        return;
      }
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
      const k = e.key.toLowerCase();
      if (k === "k") void apply({ decision: "keep" });
      if (k === "m") void apply({ decision: "maybe" });
      if (k === "d") {
        e.preventDefault();
        void apply({ decision: "dispose" });
      }
      if (k === "p") void apply({ print: !active?.print });
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  const blocked = runningJobs.length > 0;
  if (advanced)
    return (
      <AdvancedTools
        onBack={() => {
          setAdvanced(false);
          refresh();
        }}
        blocked={blocked}
      />
    );

  const tags = library.data?.tags.filter((t) => t.count > 0) ?? [];
  const unreviewed = library.data?.unreviewed;
  const nav: [View, typeof LibraryBig, string, string | number | undefined][] =
    [
      ["library", LibraryBig, "Library", o?.total.toLocaleString()],
      ["triage", Layers, "Triage", unreviewed?.toLocaleString()],
      [
        "space",
        HardDrive,
        "Free up space",
        o?.candidate_bytes ? bytes(o.candidate_bytes) : undefined,
      ],
      ["print", Printer, "Print tray", o?.prints || undefined],
    ];
  const kinds: [string, string][] = [
    ["all", "Everything"],
    ["image", "Photos"],
    ["video", "Videos"],
    ["file", "Files"],
  ];
  const decisions: [string, string][] = [
    ["all", "Any"],
    ["", "Unreviewed"],
    ["keep", "Keep"],
    ["maybe", "Maybe"],
    ["dispose", "Delete"],
  ];
  const folderName = (p: string) => p.split("/").filter(Boolean).pop() || p;
  const maxFolder = Math.max(1, ...(o?.folders.map((f) => f.bytes) ?? [1]));
  const largest = Math.max(1, ...items.map((i) => i.size));
  const pageNav = (
    <div className="sh-pages">
      <button
        className="sh-ghost"
        disabled={filter.offset === 0}
        onClick={() =>
          changeFilter({ offset: Math.max(0, filter.offset - PAGE) })
        }
      >
        Previous
      </button>
      <span>
        {total
          ? `${filter.offset + 1}–${Math.min(filter.offset + PAGE, total)} of ${total.toLocaleString()}`
          : "0 files"}
      </span>
      <button
        className="sh-ghost"
        disabled={filter.offset + PAGE >= total}
        onClick={() => changeFilter({ offset: filter.offset + PAGE })}
      >
        Next
      </button>
    </div>
  );
  const scope = (
    <div className="sh-chips">
      {kinds.map(([k, label]) => (
        <button
          key={k}
          className={filter.kind === k && !filter.screenshot ? "on" : ""}
          onClick={() => changeFilter({ kind: k, screenshot: false })}
        >
          {label}
        </button>
      ))}
      <button
        className={filter.screenshot ? "on" : ""}
        onClick={() =>
          changeFilter({ screenshot: !filter.screenshot, kind: "all" })
        }
      >
        Screenshots
      </button>
      {filter.tag && (
        <button className="on tag" onClick={() => changeFilter({ tag: "" })}>
          <i style={{ background: tagColor(filter.tag) }} />
          {filter.tag} <X size={12} />
        </button>
      )}
      {filter.folder && (
        <button className="on tag" onClick={() => changeFilter({ folder: "" })}>
          <FolderOpen size={12} />
          {folderName(filter.folder)} <X size={12} />
        </button>
      )}
    </div>
  );

  return (
    <div className={`sh-app view-${view}`}>
      <aside className="sh-rail">
        <div className="sh-brand">
          <span className="sh-logo" aria-hidden>
            <i />
            <i />
            <i />
          </span>
          shelf
          <small>local</small>
        </div>
        <nav className="sh-nav">
          {nav.map(([id, Icon, label, count]) => (
            <button
              key={id}
              className={view === id ? "on" : ""}
              onClick={() => navigate(id)}
            >
              <Icon size={16} />
              <span>{label}</span>
              {count !== undefined && <b>{count}</b>}
            </button>
          ))}
        </nav>
        <div className="sh-rail-block">
          <div className="sh-rail-label">
            Folders
            <button
              className="sh-icon"
              aria-label="Add folder"
              title="Add folder"
              onClick={() => void chooseFolder()}
            >
              <Plus size={14} />
            </button>
          </div>
          <button
            className={`sh-folder ${!filter.folder ? "on" : ""}`}
            onClick={() => changeFilter({ folder: "" })}
          >
            <FolderOpen size={14} />
            <span>All folders</span>
          </button>
          {o?.folders.map((f) => (
            <button
              key={f.path}
              title={f.path}
              className={`sh-folder ${filter.folder === f.path ? "on" : ""}`}
              onClick={() => changeFilter({ folder: f.path })}
            >
              <FolderOpen size={14} />
              <span>{folderName(f.path)}</span>
              <small>{f.count.toLocaleString()}</small>
            </button>
          ))}
        </div>
        {tags.length > 0 && (
          <div className="sh-rail-block">
            <div className="sh-rail-label">Tags</div>
            <div className="sh-tagcloud">
              {tags.slice(0, 24).map((t) => (
                <button
                  key={t.name}
                  className={filter.tag === t.name ? "on" : ""}
                  onClick={() => {
                    if (view === "print" || view === "space")
                      setView("library");
                    changeFilter({ tag: filter.tag === t.name ? "" : t.name });
                  }}
                >
                  <i style={{ background: tagColor(t.name) }} />
                  {t.name}
                  <small>{t.count}</small>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="sh-rail-foot">
          {runningJobs.map((j) => (
            <button
              key={j.id}
              className="sh-running"
              onClick={() => setDrives(true)}
            >
              <span className="sh-spinner" />
              <span>
                {j.kind === "inventory"
                  ? "Inventory"
                  : j.kind === "duplicates"
                    ? "Duplicate scan"
                    : "File operation"}{" "}
                · {j.status}
                <small>{j.current.toLocaleString()} processed</small>
              </span>
            </button>
          ))}
          <button className="sh-foot-link" onClick={() => setDrives(true)}>
            <HardDrive size={14} /> Drives & jobs
          </button>
          <button className="sh-foot-link" onClick={() => setAdvanced(true)}>
            <Settings2 size={14} /> Advanced tools
          </button>
          <p>
            <span className="sh-ok" /> Originals stay where they are.
          </p>
        </div>
      </aside>

      <main className="sh-main">
        {(stats.error || page.error) && (
          <div role="alert" className="sh-error">
            {String(stats.error || page.error)}
          </div>
        )}

        {view === "library" && (
          <>
            <header className="sh-hero">
              <label className="sh-search">
                <Search size={22} />
                <input
                  aria-label="Search filenames and paths"
                  placeholder="Search my shelf…"
                  value={filter.q}
                  onChange={(e) => changeFilter({ q: e.target.value })}
                />
                <kbd>/</kbd>
              </label>
              <div className="sh-hero-meta">
                <span>
                  {total.toLocaleString()} things
                  {o && !filter.q && !filter.folder && !filter.tag
                    ? ` · ${bytes(o.bytes)}`
                    : ""}
                </span>
                <button
                  className="sh-solid"
                  disabled={busy}
                  onClick={() => void chooseFolder()}
                >
                  <FolderPlus size={15} /> Add a folder
                </button>
              </div>
            </header>
            <div className="sh-toolbar">
              {scope}
              <div className="sh-toolbar-end">
                <div className="sh-seg" aria-label="Review decision">
                  {decisions.map(([d, label]) => (
                    <button
                      key={d || "none"}
                      className={filter.decision === d ? "on" : ""}
                      onClick={() => changeFilter({ decision: d })}
                    >
                      {d && d !== "all" && <i className={d} />}
                      {label}
                    </button>
                  ))}
                </div>
                <select
                  aria-label="Sort files"
                  value={filter.sort}
                  onChange={(e) => changeFilter({ sort: e.target.value })}
                >
                  <option value="date">Newest first</option>
                  <option value="size">Largest first</option>
                  <option value="name">By name</option>
                </select>
              </div>
            </div>
            {page.isPending ? (
              <div className="sh-empty">Opening your catalog…</div>
            ) : items.length === 0 ? (
              <div className="sh-empty big">
                <div className="sh-empty-art">
                  <i />
                  <i />
                  <i />
                </div>
                <h2>
                  {o?.total ? "Nothing matches that." : "Your shelf is empty."}
                </h2>
                <p>
                  {o?.total
                    ? "Try another word, or clear a filter."
                    : "Add a folder. Shelf reads its file list and makes small previews. Your originals are never moved or rewritten."}
                </p>
                {!o?.total && (
                  <button className="sh-solid" onClick={() => void chooseFolder()}>
                    <FolderPlus size={15} /> Add a folder
                  </button>
                )}
              </div>
            ) : (
              <>
                <Masonry
                  items={items}
                  focus={focus}
                  selected={selected}
                  onOpen={(id) => setFocus(id)}
                  onSelect={select}
                />
                {total > PAGE && pageNav}
              </>
            )}
          </>
        )}

        {view === "triage" && (
          <>
            <header className="sh-head compact">
              <div>
                <h1>
                  Triage <em>one at a time</em>
                </h1>
              </div>
              {scope}
            </header>
            <Triage
              queue={queue}
              total={Math.max(
                0,
                total - gone.filter((id) => items.some((i) => i.id === id)).length,
              )}
              loading={page.isPending || page.isFetching}
              trail={trail}
              busy={busy}
              onDecide={(i, d) => void decide(i, d)}
              onPrint={(i) =>
                void task(() =>
                  api.editItems({ ids: [i.id], print: !i.print }),
                ).then(() => say(i.print ? "Removed from print tray." : "Added to print tray."))
              }
              onSkip={(i) => setGone((g) => [...g, i.id])}
              onUndo={() => void undoLast()}
              onOpen={(i) => setFocus(i.id)}
              onAddFolder={() => void chooseFolder()}
            />
          </>
        )}

        {view === "space" && (
          <>
            <header className="sh-head">
              <div>
                <h1>
                  Free up space <em>without losing anything</em>
                </h1>
                <p>
                  Find what takes room, mark it, then review one Trash batch.
                  Files go to the system Trash, which you empty yourself.
                </p>
              </div>
            </header>
            <section className="sh-stats">
              <div>
                <span>In your catalog</span>
                <strong>{bytes(o?.bytes ?? 0)}</strong>
                <small>{(o?.total ?? 0).toLocaleString()} files</small>
              </div>
              <div className="accent">
                <span>Marked to delete</span>
                <strong>{bytes(o?.candidate_bytes ?? 0)}</strong>
                <small>{o?.candidates ?? 0} files · nothing deleted yet</small>
              </div>
              <div>
                <span>Waiting for a look</span>
                <strong>{(unreviewed ?? 0).toLocaleString()}</strong>
                <small>
                  <button className="sh-link" onClick={() => navigate("triage")}>
                    Start triage →
                  </button>
                </small>
              </div>
              <div>
                <span>Preview cache</span>
                <strong>{bytes(o?.cache_bytes ?? 0)}</strong>
                <small>capped at 1 GB</small>
              </div>
            </section>
            <div className="sh-space-grid">
              <section className="sh-panel">
                <div className="sh-panel-head">
                  <h2>Largest folders</h2>
                </div>
                {(o?.folders ?? []).length === 0 && (
                  <p className="sh-muted">No folders yet.</p>
                )}
                {o?.folders
                  .slice()
                  .sort((a, b) => b.bytes - a.bytes)
                  .slice(0, 8)
                  .map((f) => (
                    <button
                      key={f.path}
                      className={`sh-bar ${filter.folder === f.path ? "on" : ""}`}
                      title={f.path}
                      onClick={() =>
                        changeFilter({
                          folder: filter.folder === f.path ? "" : f.path,
                        })
                      }
                    >
                      <span>
                        {folderName(f.path)}
                        <small>{f.count.toLocaleString()} files</small>
                      </span>
                      <b>{bytes(f.bytes)}</b>
                      <i style={{ width: `${(f.bytes / maxFolder) * 100}%` }} />
                    </button>
                  ))}
              </section>
              <section className="sh-panel marked">
                <div className="sh-panel-head">
                  <h2>Marked to delete</h2>
                  <button
                    className="sh-danger"
                    disabled={busy || !marked.data?.items.length}
                    onClick={() =>
                      void prepare(
                        "trash",
                        marked.data!.items.map((i) => i.id),
                      )
                    }
                  >
                    <Trash2 size={14} /> Review Trash batch
                  </button>
                </div>
                {!marked.data?.items.length ? (
                  <p className="sh-muted">
                    Nothing marked yet. Use triage, or select files below and
                    choose Delete.
                  </p>
                ) : (
                  <div className="sh-mini-grid">
                    {marked.data.items.slice(0, 12).map((i) => (
                      <button key={i.id} onClick={() => setFocus(i.id)}>
                        <Preview item={i} />
                        <small>{bytes(i.size)}</small>
                      </button>
                    ))}
                    {marked.data.total > 12 && (
                      <span className="sh-more">+{marked.data.total - 12}</span>
                    )}
                  </div>
                )}
              </section>
            </div>
            <section className="sh-panel">
              <div className="sh-panel-head">
                <h2>
                  Biggest files
                  {filter.folder && <em> in {folderName(filter.folder)}</em>}
                </h2>
                {scope}
              </div>
              <div className="sh-sizes">
                {items.map((i) => (
                  <div
                    key={i.id}
                    className={`sh-size-row ${selected.includes(i.id) ? "selected" : ""} ${focus === i.id ? "focused" : ""}`}
                  >
                    <input
                      type="checkbox"
                      aria-label={`Select ${i.name}`}
                      checked={selected.includes(i.id)}
                      onChange={(e) =>
                        select(i.id, e.target.checked, false)
                      }
                    />
                    <button onClick={() => setFocus(i.id)}>
                      <Preview item={i} />
                      <span>
                        <strong>{i.name}</strong>
                        <small>
                          {folderName(i.folder)} · {when(i.date_taken)}
                        </small>
                      </span>
                    </button>
                    <span className={`sh-dec ${i.decision || "none"}`}>
                      {DECISION_LABEL[i.decision]}
                    </span>
                    <span className="sh-size">
                      <b>{bytes(i.size)}</b>
                      <i style={{ width: `${(i.size / largest) * 100}%` }} />
                    </span>
                  </div>
                ))}
              </div>
              {total > PAGE && pageNav}
            </section>
            <section className="sh-panel">
              <div className="sh-panel-head">
                <h2>Exact copies</h2>
                <button
                  className="sh-ghost"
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
                  <Copy size={14} /> Scan a folder
                </button>
              </div>
              <p className="sh-muted">
                Same bytes, maybe different names. You choose which copy to
                keep. Results are from the last completed scan.
              </p>
              {groups.error && <p role="alert">{String(groups.error)}</p>}
              <div className="sh-dupes">
                {groups.data?.map((g) => (
                  <article className="sh-dupe" key={g.id}>
                    <header>
                      <strong>{g.label}</strong>
                      <span>
                        {g.items.length} copies · {bytes(g.size_bytes ?? 0)}{" "}
                        each
                      </span>
                    </header>
                    {g.items.map((a) => (
                      <div key={a.id} className={`d-${a.decision || "none"}`}>
                        <Preview item={a} />
                        <span title={a.path}>
                          {a.path}
                          <small>{DECISION_LABEL[a.decision]}</small>
                        </span>
                        <button
                          className="sh-ghost"
                          onClick={() => void task(() => openAsset(a.id))}
                        >
                          Open
                        </button>
                        <button
                          className="sh-ghost keep"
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
                          className="sh-ghost dispose"
                          disabled={busy}
                          onClick={() =>
                            void task(() =>
                              api.editItems({
                                ids: [a.id],
                                decision: "dispose",
                              }),
                            )
                          }
                        >
                          Delete
                        </button>
                      </div>
                    ))}
                  </article>
                ))}
                {!groups.data?.length && (
                  <p className="sh-muted">
                    No duplicate groups yet. Inventory a folder, then scan it.
                  </p>
                )}
              </div>
            </section>
          </>
        )}

        {view === "print" && (
          <>
            <header className="sh-head">
              <div>
                <h1>
                  Print tray <em>off the drive, into your hands</em>
                </h1>
                <p>
                  Copies of the originals go to a folder you choose, ready for
                  a print shop. Nothing is overwritten.
                </p>
              </div>
              <div className="sh-row">
                <button
                  className="sh-ghost"
                  disabled={!items.length || busy}
                  onClick={() =>
                    void list(selected.length ? selected : items.map((i) => i.id))
                  }
                >
                  <ListChecks size={15} /> Export list
                </button>
                <button
                  className="sh-solid"
                  disabled={!items.length || busy}
                  onClick={() =>
                    void prepare(
                      "export",
                      selected.length ? selected : items.map((i) => i.id),
                    )
                  }
                >
                  <Printer size={15} /> Copy{" "}
                  {selected.length ? selected.length : items.length} originals
                </button>
              </div>
            </header>
            {items.length === 0 && !page.isPending ? (
              <div className="sh-empty big">
                <div className="sh-empty-art print">
                  <i />
                  <i />
                  <i />
                </div>
                <h2>The tray is empty.</h2>
                <p>Press P on any photo, in the library or in triage.</p>
              </div>
            ) : (
              <div className="sh-tray">
                {items.map((i, n) => (
                  <figure
                    key={i.id}
                    className={`sh-print ${selected.includes(i.id) ? "selected" : ""}`}
                    style={{ "--tilt": `${((n * 37) % 7) - 3}deg` } as CSSProperties}
                  >
                    <button onClick={() => setFocus(i.id)}>
                      <Preview item={i} ratio={aspect(i)} />
                    </button>
                    <figcaption>
                      <input
                        type="checkbox"
                        aria-label={`Select ${i.name}`}
                        checked={selected.includes(i.id)}
                        onChange={(e) => select(i.id, e.target.checked, false)}
                      />
                      <span>{i.name}</span>
                      <small>{when(i.date_taken)}</small>
                    </figcaption>
                  </figure>
                ))}
              </div>
            )}
            {total > PAGE && pageNav}
          </>
        )}
      </main>

      {active && (
        <>
          <div className="sh-scrim" onClick={() => setFocus(null)} />
          <aside className="sh-inspector" aria-label="Closer look">
            <div className="sh-insp-head">
              <span>Closer look</span>
              <button
                className="sh-icon"
                aria-label="Close inspection"
                onClick={() => setFocus(null)}
              >
                <X size={17} />
              </button>
            </div>
            <div className="sh-insp-media">
              {playback ? (
                <video src={playback} controls autoPlay />
              ) : (
                <Preview
                  item={active}
                  large
                  ratio={Math.max(0.75, Math.min(1.6, aspect(active)))}
                />
              )}
              {active.kind === "video" && !playback && (
                <button
                  className="sh-play"
                  onClick={() =>
                    void task(() => api.originalForPlayback(active.id)).then(
                      (s) => {
                        if (s) setPlayback(s);
                      },
                    )
                  }
                >
                  <Play size={14} fill="currentColor" /> Play original
                </button>
              )}
            </div>
            <h3>{active.name}</h3>
            <p className="sh-path">{active.path}</p>
            <div className="sh-decide">
              {(["keep", "maybe", "dispose", ""] as Decision[]).map((d) => (
                <button
                  key={d || "clear"}
                  className={`${d || "clear"} ${active.decision === d ? "on" : ""}`}
                  disabled={busy}
                  onClick={() => void apply({ decision: d }, [active.id])}
                >
                  {d === "keep"
                    ? "Keep"
                    : d === "maybe"
                      ? "Maybe"
                      : d === "dispose"
                        ? "Delete"
                        : "Clear"}
                </button>
              ))}
            </div>
            <dl>
              <dt>Size</dt>
              <dd>{bytes(active.size)}</dd>
              <dt>Taken</dt>
              <dd>{when(active.date_taken)}</dd>
              {active.width && active.height && (
                <>
                  <dt>Pixels</dt>
                  <dd>
                    {active.width} × {active.height}
                  </dd>
                </>
              )}
              {(active.device_make || active.device_model) && (
                <>
                  <dt>Camera</dt>
                  <dd>
                    {[active.device_make, active.device_model]
                      .filter(Boolean)
                      .join(" ")}
                  </dd>
                </>
              )}
              <dt>Status</dt>
              <dd>{DECISION_LABEL[active.decision]}</dd>
            </dl>
            {active.kind === "image" && (
              <div className="sh-toggles">
                <label className="sh-switch">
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
                  <span />
                  In print tray
                </label>
                <label className="sh-switch">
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
                  <span />
                  Screenshot
                </label>
              </div>
            )}
            <div className="sh-insp-tags">
              {active.tags.map((t) => (
                <span key={t.name} className="sh-tag">
                  <i style={{ background: tagColor(t.name) }} />
                  {t.category === "collection" ? "◆ " : ""}
                  {t.name}
                  <button
                    aria-label={`Remove tag ${t.name}`}
                    onClick={() =>
                      void apply({ tag: t.name, remove: true }, [active.id])
                    }
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
              <form
                className="sh-tag-add"
                onSubmit={(e) => {
                  e.preventDefault();
                  const value = new FormData(e.currentTarget).get("tag");
                  if (typeof value === "string" && value.trim()) {
                    void apply({ tag: value.trim(), category: "tag" }, [
                      active.id,
                    ]);
                    e.currentTarget.reset();
                  }
                }}
              >
                <input name="tag" placeholder="+ tag" aria-label="Add tag" />
              </form>
            </div>
            <div className="sh-insp-actions">
              <button
                className="sh-ghost"
                onClick={() => void task(() => openAsset(active.id))}
              >
                Open original
              </button>
              <button
                className="sh-ghost"
                onClick={() => void task(() => revealAsset(active.id))}
              >
                Show in Finder
              </button>
            </div>
            <p className="sh-keys small">
              <kbd>←</kbd>
              <kbd>→</kbd> next · <kbd>K</kbd> keep · <kbd>M</kbd> maybe ·{" "}
              <kbd>D</kbd> delete · <kbd>P</kbd> print
            </p>
          </aside>
        </>
      )}

      {selected.length > 0 && view !== "triage" && !active && (
        <div className="sh-bulk" role="toolbar" aria-label="Selection actions">
          <span className="sh-bulk-count">
            {selected.length} selected
            <button aria-label="Clear selection" onClick={() => setSelected([])}>
              <X size={13} />
            </button>
          </span>
          <button disabled={busy} onClick={() => void apply({ decision: "keep" })}>
            <i className="keep" /> Keep
          </button>
          <button disabled={busy} onClick={() => void apply({ decision: "maybe" })}>
            <i className="maybe" /> Maybe
          </button>
          <button
            disabled={busy}
            onClick={() => void apply({ decision: "dispose" })}
          >
            <i className="dispose" /> Delete
          </button>
          <button
            disabled={busy}
            onClick={() => void apply({ print: view !== "print" })}
          >
            <Printer size={14} /> {view === "print" ? "Remove" : "Print"}
          </button>
          {tagOpen ? (
            <form
              className="sh-bulk-tag"
              onSubmit={(e) => {
                e.preventDefault();
                if (!tag.trim()) return;
                void apply({ tag: tag.trim(), category: "tag" });
                setTag("");
                setTagOpen(false);
              }}
            >
              <input
                autoFocus
                placeholder="Tag name"
                aria-label="Tag name"
                value={tag}
                onChange={(e) => setTag(e.target.value)}
                onBlur={() => !tag && setTagOpen(false)}
              />
            </form>
          ) : (
            <button onClick={() => setTagOpen(true)}>
              <Plus size={14} /> Tag
            </button>
          )}
          <span className="sh-bulk-sep" />
          <button disabled={busy} onClick={() => void list()}>
            <ListChecks size={14} /> List
          </button>
          {view === "print" ? (
            <button
              className="hot"
              disabled={busy}
              onClick={() => void prepare("export")}
            >
              Copy originals
            </button>
          ) : (
            <button
              className="hot"
              disabled={busy}
              onClick={() => void prepare("trash")}
            >
              <Trash2 size={14} /> Review Trash
            </button>
          )}
          <button
            disabled={busy}
            title="Undo (⌘Z)"
            onClick={() => void task(api.undo, "Last change undone.")}
          >
            <Undo2 size={14} />
          </button>
        </div>
      )}

      <div className={`sh-toast ${notice ? "show" : ""}`} role="status">
        {busy && <span className="sh-spinner" />}
        {notice}
      </div>

      {drives && (
        <div className="sh-overlay" onClick={() => setDrives(false)}>
          <section
            role="dialog"
            aria-modal="true"
            aria-label="Drives and jobs"
            className="sh-dialog"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sh-panel-head">
              <h2>Drives & jobs</h2>
              <button
                className="sh-icon"
                aria-label="Close"
                onClick={() => setDrives(false)}
              >
                <X size={17} />
              </button>
            </div>
            <h4>Jobs</h4>
            {!o?.jobs.length && <p className="sh-muted">No disk jobs yet.</p>}
            <div className="sh-joblist">
              {o?.jobs.map((j) => (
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
            <h4>Sources</h4>
            {!o?.sources.length && (
              <p className="sh-muted">No sources inventoried yet.</p>
            )}
            {o?.sources.map((s) => (
              <div className="sh-source" key={s.id}>
                <span title={s.volume}>
                  {s.root}
                  <small>{s.volume}</small>
                </span>
                <button
                  className="sh-ghost"
                  onClick={() =>
                    void task(
                      () => api.start("inventory", s.root),
                      "Refreshing inventory.",
                    )
                  }
                >
                  Refresh
                </button>
                <button
                  className="sh-ghost"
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
                  Relink
                </button>
              </div>
            ))}
            <p className="sh-muted">
              Unplugging a drive does not remove its catalog entries. Relink
              checks the drive identity and existing files. Preview cache:{" "}
              {bytes(o?.cache_bytes ?? 0)} of 1 GB.
            </p>
          </section>
        </div>
      )}

      {manifest && (
        <div className="sh-overlay">
          <section
            role="dialog"
            aria-modal="true"
            aria-label="Review file operation"
            className="sh-dialog"
          >
            <div className="sh-panel-head">
              <h2>
                {manifest.operation === "trash"
                  ? "Review before moving to Trash"
                  : "Review print export"}
              </h2>
              <button
                className="sh-icon"
                aria-label="Close review"
                onClick={() => setManifest(null)}
              >
                <X size={17} />
              </button>
            </div>
            <p className="sh-manifest-total">
              <strong>{manifest.files.length} files</strong>
              <span>{bytes(manifest.bytes)}</span>
            </p>
            {manifest.operation === "trash" ? (
              <>
                <p>
                  These files will move to the macOS Trash. Space comes back
                  only when you empty the Trash. This app never empties it.
                </p>
                {manifest.files.some(
                  (f) => f.print || f.decision === "keep",
                ) && (
                  <p className="sh-error">
                    This batch includes files marked Keep or Print. Check those
                    carefully.
                  </p>
                )}
                {manifest.files.some((f) => f.paired) && (
                  <p>
                    Same-name media companions are included and labelled below.
                    Cancel and change the selection to keep a companion.
                  </p>
                )}
              </>
            ) : (
              <p>
                Copies go to {destination}. Existing files are never
                overwritten. Free space is checked before copying.
              </p>
            )}
            <ul className="sh-manifest">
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
            <div className="sh-dialog-actions">
              <button className="sh-ghost" onClick={() => setManifest(null)}>
                Cancel
              </button>
              <button
                className={
                  manifest.operation === "trash" ? "sh-danger" : "sh-solid"
                }
                disabled={busy}
                onClick={async () => {
                  const id = await task(
                    () => api.execute(manifest.id, destination || undefined),
                    "File operation started. Drives & jobs shows each outcome.",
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
        <div className="sh-overlay">
          <section
            role="dialog"
            aria-modal="true"
            aria-label="Operation results"
            className="sh-dialog"
          >
            <div className="sh-panel-head">
              <h2>Individual outcomes</h2>
              <button
                className="sh-icon"
                aria-label="Close results"
                onClick={() => setOperationResults(null)}
              >
                <X size={17} />
              </button>
            </div>
            {operationResults.length === 0 ? (
              <p>No completed file operations yet.</p>
            ) : (
              <ul className="sh-manifest">
                {operationResults.map((r, i) => (
                  <li key={i}>
                    <span>{r.path}</span>
                    <small className={r.success ? "" : "sh-error-text"}>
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
