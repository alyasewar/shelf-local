// The ways of looking at a drive: its folders, a wall, a list and a board.

import { useEffect, useMemo, useRef, useState } from "react";
import type {
  CSSProperties,
  MouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Check,
  ChevronRight,
  FolderPlus,
  HardDrive,
  Printer,
} from "lucide-react";
import type { Decision } from "./lib/api";
import * as api from "./lib/workbench";
import {
  aspect,
  bytes,
  DECISION_LABEL,
  MONTHS,
  Preview,
  tagColor,
  when,
} from "./parts";

export type Layout = "wall" | "list" | "board";

type Folder = api.Overview["folders"][number];
const ORDER: Decision[] = ["", "keep", "maybe", "dispose"];
// Vibrant, dimensional macOS / Spacedrive folder palette
const HUES = [
  "#3b82f6",
  "#10b981",
  "#8b5cf6",
  "#ec4899",
  "#06b6d4",
  "#eab308",
  "#6366f1",
  "#64748b",
];
const leaf = (p: string) => p.split("/").filter(Boolean).pop() || p;
const parent = (p: string) => p.slice(0, p.lastIndexOf("/"));
const under = (p: string, root: string) => p === root || p.startsWith(`${root}/`);
const plural = (n: number, one: string) =>
  `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;

/** Each place files live: one per source, or the topmost folder when a catalog predates sources. */
function drives(o: api.Overview | undefined) {
  if (!o) return [];
  const roots = o.sources.map((s) => ({ root: s.root, name: s.volume || leaf(s.root) }));
  for (const f of o.folders)
    if (
      !roots.some((r) => under(f.path, r.root)) &&
      !o.folders.some((g) => g.path !== f.path && under(f.path, g.path))
    )
      roots.push({ root: f.path, name: leaf(f.path) });
  return roots
    .filter((r) => !roots.some((x) => x.root !== r.root && under(r.root, x.root)))
    .map((r) => ({
      ...r,
      total: o.folders.find((f) => f.path === r.root),
      folders: children(o, r.root),
    }));
}
function children(o: api.Overview | undefined, root: string): Folder[] {
  return (o?.folders ?? [])
    .filter((f) => parent(f.path) === root)
    .sort((a, b) => b.bytes - a.bytes);
}
/** A folder keeps its colour everywhere: in its drive's bar, as a tile and in the sidebar. */
function hue(o: api.Overview | undefined, path: string) {
  for (const d of drives(o)) {
    const n = d.folders.findIndex((f) => under(path, f.path));
    if (n >= 0) return HUES[Math.min(n, HUES.length - 1)];
  }
  return HUES[0];
}

// ---------------------------------------------------------------- backdrop

/** The window takes its colour from a photo in the folder you're in. */
export function Backdrop({ item }: { item?: api.Item }) {
  const [src, setSrc] = useState("");
  const id = item?.id;
  useEffect(() => {
    if (!id) return;
    const c = new AbortController();
    api.preview(id, false, c.signal).then(setSrc, () => {});
    return () => c.abort();
  }, [id]);
  return (
    <div className="sv-backdrop" aria-hidden>
      {src && <img key={src} src={src} alt="" />}
    </div>
  );
}

// ---------------------------------------------------------------- folders

function FolderTile({
  folder,
  color,
  onOpen,
}: {
  folder: Folder;
  color: string;
  onOpen: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && rect.bottom >= -200 && rect.top <= window.innerHeight + 200) {
      setSeen(true);
      return;
    }
    const ob = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          setSeen(true);
          ob.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    ob.observe(el);
    return () => ob.disconnect();
  }, []);
  const base: api.Browse = {
    q: "",
    folder: folder.path,
    kind: "all",
    decision: "all",
    print: false,
    screenshot: false,
    tag: "",
    camera: "",
    sort: "date",
    offset: 0,
  };
  const inside = useQuery({
    queryKey: ["work-page", "peek", folder.path],
    queryFn: () => api.browse(base),
    enabled: seen,
  });
  const waiting = useQuery({
    queryKey: ["work-page", "waiting", folder.path],
    queryFn: () => api.browse({ ...base, decision: "" }),
    enabled: seen,
  });
  const peek = useMemo(() => {
    const all = inside.data?.items ?? [];
    const photos = all.filter((i) => i.kind !== "file" && !i.screenshot);
    return [...photos, ...all.filter((i) => !photos.includes(i))].slice(0, 3);
  }, [inside.data]);
  const left = waiting.data?.total;
  return (
    <button
      ref={ref}
      className="sv-folder"
      style={{ "--c": color } as CSSProperties}
      title={folder.path}
      onClick={onOpen}
    >
      <span className="sv-folder-art" aria-hidden>
        <i className="back" />
        {peek.map((i, n) => (
          <span key={i.id} className={`peek p${n}`}>
            <Preview item={i} ratio={1} />
          </span>
        ))}
        <i className="front" />
      </span>
      <strong>{leaf(folder.path)}</strong>
      <span className="sv-quiet">
        {plural(folder.count, "file")}, {bytes(folder.bytes)}
      </span>
      {left !== undefined && (
        <span className={left ? "sv-left" : "sv-left done"}>
          {left ? `${left.toLocaleString()} to review` : "All reviewed"}
        </span>
      )}
    </button>
  );
}

/** Sculpted macOS-style folder icon for the sidebar rail. */
function SidebarFolderIcon({ color }: { color: string }) {
  return (
    <svg className="sv-folder-ico" viewBox="0 0 20 17" width="18" height="15" aria-hidden>
      <path
        d="M1.5 3.2C1.5 2.1 2.4 1.2 3.5 1.2h4.1c.6 0 1.2.3 1.5.8l.9 1.2h6.5c1.1 0 2 .9 2 2v1.3H1.5V3.2Z"
        fill={color}
        opacity="0.78"
      />
      <rect x="1.5" y="4.5" width="17" height="11.3" rx="2.4" fill={color} />
      <path d="M2.2 5.4h15.6" stroke="#fff" strokeOpacity="0.45" strokeWidth="0.9" strokeLinecap="round" />
    </svg>
  );
}

/** Folders as a sidebar list, or as tiles for the ones directly inside a folder. */
export function Folders({
  overview,
  current,
  inside,
  tiles,
  onOpen,
}: {
  overview?: api.Overview;
  current: string;
  inside?: string;
  tiles?: boolean;
  onOpen: (path: string) => void;
}) {
  if (tiles) {
    const list = inside ? children(overview, inside) : [];
    if (!list.length) return null;
    return (
      <div className="sv-folders">
        {list.map((f) => (
          <FolderTile
            key={f.path}
            folder={f}
            color={hue(overview, f.path)}
            onOpen={() => onOpen(f.path)}
          />
        ))}
      </div>
    );
  }
  const row = (f: Folder, depth: number) => {
    const c = hue(overview, f.path);
    return (
      <button
        key={f.path}
        title={f.path}
        className={`sh-folder ${current === f.path ? "on" : ""}`}
        style={{ paddingLeft: 10 + depth * 14, "--c": c } as CSSProperties}
        onClick={() => onOpen(f.path)}
      >
        <SidebarFolderIcon color={c} />
        <span>{leaf(f.path)}</span>
        <small>{f.count.toLocaleString()}</small>
      </button>
    );
  };
  const branch = (f: Folder, depth: number): React.ReactNode => [
    row(f, depth),
    under(current, f.path) && depth < 4
      ? children(overview, f.path).map((g) => branch(g, depth + 1))
      : null,
  ];
  return (
    <>
      {drives(overview).map((d) => (
        <div key={d.root}>
          <button
            className={`sh-folder sv-drive-row ${current === d.root ? "on" : ""}`}
            title={d.root}
            onClick={() => onOpen(d.root)}
          >
            <HardDrive size={15} />
            <span>{d.name}</span>
          </button>
          {d.folders.map((f) => branch(f, 0))}
        </div>
      ))}
    </>
  );
}

export function Crumbs({
  overview,
  folder,
  label,
  onHome,
  onOpen,
}: {
  overview?: api.Overview;
  folder: string;
  label: string;
  onHome: () => void;
  onOpen: (path: string) => void;
}) {
  const drive = drives(overview).find((d) => under(folder, d.root));
  const steps: { name: string; path: string }[] = [];
  if (folder && drive) {
    steps.push({ name: drive.name, path: drive.root });
    let at = drive.root;
    for (const bit of folder.slice(drive.root.length).split("/").filter(Boolean)) {
      at += `/${bit}`;
      steps.push({ name: bit, path: at });
    }
  } else if (folder) steps.push({ name: leaf(folder), path: folder });
  return (
    <nav className="sv-crumbs" aria-label="Location">
      {folder && <button onClick={onHome}>Drives</button>}
      {steps.map((s, n) => (
        <span key={s.path}>
          <ChevronRight size={15} aria-hidden />
          {n === steps.length - 1 ? (
            <h1>{s.name}</h1>
          ) : (
            <button onClick={() => onOpen(s.path)}>{s.name}</button>
          )}
        </span>
      ))}
      {!folder && <h1>{label}</h1>}
    </nav>
  );
}

// ---------------------------------------------------------------- drives

export function Home({
  overview: o,
  recent,
  unreviewed,
  onOpenFolder,
  onOpenItem,
  onTriage,
  onSpace,
  onAdd,
}: {
  overview?: api.Overview;
  recent: api.Item[];
  unreviewed?: number;
  onOpenFolder: (path: string) => void;
  onOpenItem: (id: number) => void;
  onTriage: () => void;
  onSpace: () => void;
  onAdd: () => void;
}) {
  if (!o) return <div className="sh-empty">Opening your catalog…</div>;
  if (!o.total)
    return (
      <div className="sh-empty big">
        <h2>No drives here yet.</h2>
        <p>
          Plug one in and add a folder from it. Shelf reads the file list and
          makes small previews. Your originals are never moved or rewritten.
        </p>
        <button className="sh-solid" onClick={onAdd}>
          <FolderPlus size={15} /> Add a folder
        </button>
      </div>
    );
  return (
    <div className="sv-home">
      <section className="sv-recent" aria-label="Newest files">
        {recent.map((i) => (
          <button
            key={i.id}
            aria-label={i.name}
            title={i.name}
            style={{ aspectRatio: String(aspect(i)) }}
            className={i.kind === "file" ? "sv-paper" : ""}
            onClick={() => onOpenItem(i.id)}
          >
            {i.kind === "file" ? <Paper item={i} /> : <Preview item={i} ratio={aspect(i)} />}
          </button>
        ))}
      </section>
      {drives(o).map((d) => {
        const total = d.total?.bytes || d.folders.reduce((a, f) => a + f.bytes, 0) || 1;
        return (
          <section key={d.root} className="sv-drive">
            <header>
              <div>
                <h2>{d.name}</h2>
                <p className="sv-quiet">{d.root}</p>
              </div>
              <p className="sv-size">
                {bytes(total)}
                <span>{plural(d.total?.count ?? 0, "file")}</span>
              </p>
            </header>
            <div className="sv-bar">
              {d.folders.map((f) => (
                <button
                  key={f.path}
                  aria-label={`${leaf(f.path)}, ${bytes(f.bytes)}`}
                  title={`${leaf(f.path)}, ${bytes(f.bytes)}`}
                  style={{ flexGrow: f.bytes / total, background: hue(o, f.path) }}
                  onClick={() => onOpenFolder(f.path)}
                >
                  {f.bytes / total > 0.12 && leaf(f.path)}
                </button>
              ))}
            </div>
            <div className="sv-folders">
              {(d.folders.length || !d.total ? d.folders : [d.total]).map((f) => (
                <FolderTile
                  key={f.path}
                  folder={f}
                  color={hue(o, f.path)}
                  onOpen={() => onOpenFolder(f.path)}
                />
              ))}
            </div>
          </section>
        );
      })}
      <p className="sv-next">
        {!!unreviewed && (
          <button onClick={onTriage}>
            Go through the {plural(unreviewed, "file")} waiting for a decision
          </button>
        )}
        {o.candidates > 0 && (
          <button onClick={onSpace}>
            Free {bytes(o.candidate_bytes)} by reviewing {plural(o.candidates, "delete candidate")}
          </button>
        )}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- files

type Files = {
  items: api.Item[];
  focus: number | null;
  selected: number[];
  onOpen: (id: number) => void;
  onSelect: (id: number, on: boolean, range: boolean) => void;
};

/** The order things appear on screen, so the arrow keys and shift-click follow what you see. */
export function inOrder(items: api.Item[], layout: Layout) {
  return layout === "wall"
    ? items
    : ORDER.flatMap((d) => items.filter((i) => i.decision === d));
}

function Paper({ item }: { item: api.Item }) {
  return (
    <span className="paper">
      <b>{item.ext.slice(0, 4).toUpperCase() || "FILE"}</b>
      <span>{item.name.replace(/\.[^.]+$/, "")}</span>
      <small>{bytes(item.size)}</small>
    </span>
  );
}

function Tick({ item, on, onSelect }: { item: api.Item; on: boolean; onSelect: Files["onSelect"] }) {
  return (
    <label className="sv-tick">
      <input
        type="checkbox"
        aria-label={`Select ${item.name}`}
        checked={on}
        onChange={(e) => onSelect(item.id, e.target.checked, false)}
      />
      <Check size={12} strokeWidth={3} aria-hidden />
    </label>
  );
}
const Status = ({ d }: { d: Decision }) => (
  <span className={`sv-status s-${d || "none"}`}>{d === "dispose" ? "Delete" : DECISION_LABEL[d]}</span>
);

function press(e: MouseEvent, id: number, on: boolean, f: Files) {
  if (e.metaKey || e.ctrlKey || e.shiftKey) f.onSelect(id, !on, e.shiftKey);
  else f.onOpen(id);
}

export function Wall(f: Files & { sort: string }) {
  const groups = useMemo(() => {
    if (f.sort !== "date") return [{ name: "", items: f.items }];
    const out: { name: string; items: api.Item[] }[] = [];
    for (const i of f.items) {
      const [y, m] = (i.date_taken ?? "").split("-").map(Number);
      const name = y && m ? `${MONTHS[m - 1]} ${y}` : "No date";
      if (out.at(-1)?.name !== name) out.push({ name, items: [] });
      out.at(-1)!.items.push(i);
    }
    return out;
  }, [f.items, f.sort]);
  return (
    <div className="sv-wall">
      {groups.map((g, n) => (
        <section key={`${g.name}${n}`} style={{ "--n": g.items.length } as CSSProperties}>
          {g.name && <h2>{g.name}</h2>}
          <div>
            {g.items.map((i) => {
              const on = f.selected.includes(i.id);
              const r = i.kind === "file" ? 0.85 : aspect(i);
              return (
                <article
                  key={i.id}
                  className={`sv-tile d-${i.decision || "none"} ${on ? "selected" : ""} ${f.focus === i.id ? "focused" : ""}`}
                  style={{ "--r": r } as CSSProperties}
                >
                  <button
                    className={i.kind === "file" ? "sv-paper" : ""}
                    aria-label={`${i.name}, ${DECISION_LABEL[i.decision]}`}
                    onClick={(e) => press(e, i.id, on, f)}
                  >
                    {i.kind === "file" ? <Paper item={i} /> : <Preview item={i} ratio={r} />}
                    <span className="name">{i.name}</span>
                  </button>
                  <Tick item={i} on={on} onSelect={f.onSelect} />
                  <span className="marks" aria-hidden>
                    {i.print && <Printer size={13} />}
                    {i.decision && <Status d={i.decision} />}
                  </span>
                </article>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

export function Rows(f: Files & { partial: boolean }) {
  return (
    <table className="sv-rows">
      <thead>
        <tr>
          <th aria-label="Select" />
          <th>Name</th>
          <th>Decision</th>
          <th className="tags">Tags</th>
          <th className="where">Folder</th>
          <th className="num">Size</th>
          <th className="num">Date</th>
        </tr>
      </thead>
      {ORDER.map((d) => {
        const list = f.items.filter((i) => i.decision === d);
        if (!list.length) return null;
        return (
          <tbody key={d || "none"}>
            <tr className="group">
              <th colSpan={7} scope="rowgroup">
                {DECISION_LABEL[d]} <span>{list.length}{f.partial ? " on this page" : ""}</span>
              </th>
            </tr>
            {list.map((i) => {
              const on = f.selected.includes(i.id);
              return (
                <tr
                  key={i.id}
                  className={`${on ? "selected" : ""} ${f.focus === i.id ? "focused" : ""}`}
                  onClick={(e) => {
                    if (!(e.target as HTMLElement).closest("label, button")) press(e, i.id, on, f);
                  }}
                >
                  <td><Tick item={i} on={on} onSelect={f.onSelect} /></td>
                  <td>
                    <button onClick={(e) => press(e, i.id, on, f)}>
                      <Preview item={i} ratio={1} />
                      <span>{i.name}</span>
                      {i.print && <Printer size={13} aria-label="In print tray" />}
                    </button>
                  </td>
                  <td><Status d={i.decision} /></td>
                  <td className="tags">
                    {i.tags.map((t) => (
                      <span key={t.name}><i style={{ background: tagColor(t.name) }} />{t.name}</span>
                    ))}
                  </td>
                  <td className="where" title={i.folder}>{leaf(i.folder)}</td>
                  <td className="num">{bytes(i.size)}</td>
                  <td className="num">{i.date_taken ? when(i.date_taken) : "No date"}</td>
                </tr>
              );
            })}
          </tbody>
        );
      })}
    </table>
  );
}

type Drag = { ids: number[]; x: number; y: number; dx: number; dy: number; moved: boolean; over: string | null };

/** Four columns, one per decision. Dragging a card changes its decision and nothing else. */
export function Board(
  f: Files & { busy: boolean; partial: boolean; onDecide: (ids: number[], d: Decision) => void },
) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const skipClick = useRef(false);
  const down = (e: ReactPointerEvent, id: number) => {
    skipClick.current = false;
    if (e.button !== 0 || e.pointerType === "touch" || f.busy || (e.target as HTMLElement).closest("label")) return;
    const ids = f.selected.includes(id) ? f.selected : [id];
    setDrag({ ids, x: e.clientX, y: e.clientY, dx: 0, dy: 0, moved: false, over: null });
  };
  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 6) return;
      const col = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-decision]");
      setDrag({ ...drag, dx, dy, moved: true, over: col ? col.dataset.decision! : null });
    };
    const up = () => {
      if (drag.moved) {
        skipClick.current = true;
        const to = drag.over as Decision | null;
        const ids = drag.ids.filter((id) => f.items.find((i) => i.id === id)?.decision !== to);
        if (to !== null && ids.length) f.onDecide(ids, to);
      }
      setDrag(null);
    };
    const stop = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      skipClick.current = true;
      setDrag(null);
    };
    const cancel = () => setDrag(null);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", stop, true);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", stop, true);
    };
  });
  return (
    <>
      <p className="sv-quiet sv-board-note">
        Drag between columns to decide. This only marks the catalog; no file moves.
      </p>
      <div className={`sv-board ${drag?.moved ? "dragging" : ""}`}>
        {ORDER.map((d) => {
          const list = f.items.filter((i) => i.decision === d);
          return (
            <section key={d || "none"} data-decision={d} className={`c-${d || "none"} ${drag?.moved && drag.over === d ? "over" : ""}`}>
              <h2>
                {DECISION_LABEL[d]} <span>{list.length}{f.partial ? " on this page" : ""}</span>
              </h2>
              <div>
                {list.map((i) => {
                  const on = f.selected.includes(i.id);
                  const held = drag?.moved && drag.ids.includes(i.id);
                  return (
                    <article
                      key={i.id}
                      className={`${on ? "selected" : ""} ${f.focus === i.id ? "focused" : ""} ${held ? "held" : ""}`}
                      style={held ? { transform: `translate(${drag.dx}px, ${drag.dy}px) rotate(-2deg)` } : undefined}
                      onPointerDown={(e) => down(e, i.id)}
                    >
                      <button
                        onClick={(e) => {
                          if (skipClick.current) { skipClick.current = false; return; }
                          press(e, i.id, on, f);
                        }}
                      >
                        <Preview item={i} ratio={Math.max(0.9, aspect(i))} />
                        <span>{i.name}</span>
                        <small>{bytes(i.size)}</small>
                      </button>
                      <Tick item={i} on={on} onSelect={f.onSelect} />
                    </article>
                  );
                })}
                {!list.length && <p className="sv-quiet">Nothing here.</p>}
              </div>
            </section>
          );
        })}
      </div>
    </>
  );
}
