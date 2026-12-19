import { useEffect, useRef, useState } from "react";
import { Image as ImageIcon, Play } from "lucide-react";
import * as api from "./lib/workbench";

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
export const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
export function when(d: string | null) {
  if (!d) return "Date unknown";
  const [y, m, day] = d.slice(0, 10).split("-").map(Number);
  if (!y) return "Date unknown";
  return `${day} ${MONTHS[m - 1]} ${y}`;
}
/** "Apple" + "iPhone 15 Pro" reads better as "iPhone 15 Pro"; "NIKON CORPORATION" + "NIKON D750" as "Nikon D750". */
export function cameraName(make: string | null, model: string | null) {
  const brand = (make ?? "").trim().split(/[\s,]+/)[0];
  const name = (model ?? "").trim();
  if (!name) return brand;
  const nice = brand.length > 3 && brand === brand.toUpperCase() ? brand[0] + brand.slice(1).toLowerCase() : brand;
  if (!brand || brand === "Apple") return name;
  if (name.toLowerCase().startsWith(brand.toLowerCase())) return nice + name.slice(brand.length);
  return `${nice} ${name}`;
}
export const isPhone = (make: string | null, model: string | null) =>
  /iphone|ipad|pixel|galaxy|^sm-|phone|huawei|xiaomi|oneplus|oppo|redmi|honor/i.test(`${make} ${model}`) ||
  /^(samsung|google)$/i.test((make ?? "").trim());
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
export const DECISION_LABEL: Record<string, string> = {
  "": "Unreviewed",
  keep: "Keep",
  maybe: "Maybe",
  dispose: "Delete candidate",
};
export function aspect(i: Pick<api.Item, "width" | "height" | "kind" | "screenshot">) {
  if (i.width && i.height)
    return Math.max(0.62, Math.min(2, i.width / i.height));
  if (i.screenshot) return 0.62;
  if (i.kind === "file") return 1.25;
  return 1.33;
}

export type PreviewItem = Pick<
  api.Item,
  "id" | "kind" | "name" | "mtime" | "size" | "ext"
>;
export function Preview({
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
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && rect.bottom >= -240 && rect.top <= window.innerHeight + 240) {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "240px" },
    );
    observer.observe(el);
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
