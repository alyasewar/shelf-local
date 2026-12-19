// Development-only UI fixtures (npm run dev, then open /?demo).
// Never imported by a production build. No originals are opened: previews
// are generated on a canvas from the fixture's name.
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { Browse, Edit, Item } from "./lib/workbench";

type Art =
  | "sea"
  | "mountain"
  | "portrait"
  | "food"
  | "city"
  | "forest"
  | "shot"
  | "receipt"
  | "garden"
  | "night"
  | "cake";
type Seed = [
  name: string,
  folder: string,
  art: Art,
  date: string,
  mb: number,
  w: number,
  h: number,
  tags?: string[],
  decision?: Item["decision"],
  print?: boolean,
];
const R = "/Volumes/Memories";
const seeds: Seed[] = [
  ["IMG_4102.HEIC", "Trips/Lisbon 2025", "sea", "2025-09-14T18:40", 3.1, 4032, 3024, ["Lisbon"], "keep", true],
  ["IMG_4103.HEIC", "Trips/Lisbon 2025", "sea", "2025-09-14T18:41", 3.0, 4032, 3024, ["Lisbon"]],
  ["IMG_4104.HEIC", "Trips/Lisbon 2025", "city", "2025-09-14T21:02", 2.6, 3024, 4032, ["Lisbon"]],
  ["IMG_4120.HEIC", "Trips/Lisbon 2025", "food", "2025-09-15T13:10", 2.2, 3024, 3024, ["Lisbon"]],
  ["IMG_4131.MOV", "Trips/Lisbon 2025", "sea", "2025-09-15T17:55", 412, 1920, 1080, ["Lisbon"]],
  ["DSCF8102.RAF", "Camera roll", "mountain", "2025-10-02T07:12", 48.3, 6240, 4160, [], "maybe"],
  ["DSCF8102.JPG", "Camera roll", "mountain", "2025-10-02T07:12", 11.4, 6240, 4160, ["To frame"], "keep", true],
  ["DSCF8117.JPG", "Camera roll", "forest", "2025-10-02T08:30", 10.9, 4160, 6240],
  ["DSCF8120.JPG", "Camera roll", "forest", "2025-10-02T08:31", 10.7, 4160, 6240],
  ["DSCF8121.JPG", "Camera roll", "forest", "2025-10-02T08:31", 10.8, 4160, 6240, [], "dispose"],
  ["IMG_2041.HEIC", "Family", "portrait", "2025-11-23T15:20", 2.9, 3024, 4032, ["Grandma"], "keep", true],
  ["IMG_2042.HEIC", "Family", "portrait", "2025-11-23T15:20", 2.8, 3024, 4032, ["Grandma"]],
  ["IMG_2043.HEIC", "Family", "portrait", "2025-11-23T15:21", 2.8, 3024, 4032, ["Grandma"]],
  ["IMG_2050.HEIC", "Family", "cake", "2025-11-23T17:45", 2.4, 4032, 3024, ["Birthday"]],
  ["Birthday candles.MOV", "Family", "cake", "2025-11-23T17:46", 1380, 3840, 2160, ["Birthday"]],
  ["IMG_2061.HEIC", "Family", "night", "2025-12-24T22:10", 3.4, 4032, 3024],
  ["IMG_2062.HEIC", "Family", "night", "2025-12-24T22:10", 3.3, 4032, 3024, [], "dispose"],
  ["Screenshot 2026-01-08 at 09.14.png", "Camera roll", "shot", "2026-01-08T09:14", 1.4, 1179, 2556],
  ["Screenshot 2026-01-08 at 09.15.png", "Camera roll", "shot", "2026-01-08T09:15", 1.3, 1179, 2556],
  ["Screenshot 2026-01-19 at 22.40.png", "Camera roll", "shot", "2026-01-19T22:40", 1.6, 1179, 2556],
  ["Scan_0004.jpg", "Scans", "receipt", "2026-01-21T11:00", 0.8, 1700, 2800, ["Receipts"]],
  ["Scan_0005.jpg", "Scans", "receipt", "2026-01-21T11:01", 0.7, 1700, 2600, ["Receipts"]],
  ["Warranty card.jpg", "Scans", "receipt", "2026-01-21T11:03", 0.9, 1800, 2400, ["Receipts"], "keep"],
  ["IMG_5530.HEIC", "Garden", "garden", "2026-03-30T10:12", 2.7, 4032, 3024, ["Garden"]],
  ["IMG_5531.HEIC", "Garden", "garden", "2026-03-30T10:12", 2.7, 3024, 4032, ["Garden"]],
  ["IMG_5547.HEIC", "Garden", "garden", "2026-04-11T09:30", 2.5, 4032, 3024, ["Garden", "To frame"], "keep", true],
  ["IMG_5602.HEIC", "Garden", "forest", "2026-04-19T16:05", 2.9, 3024, 4032],
  ["DSCF9001.JPG", "Camera roll", "mountain", "2026-05-03T06:40", 12.1, 6240, 4160],
  ["DSCF9002.JPG", "Camera roll", "mountain", "2026-05-03T06:41", 12.0, 6240, 4160],
  ["DSCF9010.RAF", "Camera roll", "sea", "2026-05-03T19:20", 51.2, 6240, 4160],
  ["IMG_6011.HEIC", "Family", "food", "2026-06-07T12:30", 2.3, 3024, 3024],
  ["IMG_6012.HEIC", "Family", "portrait", "2026-06-07T12:44", 2.6, 3024, 4032, ["Grandma"]],
  ["Screenshot 2026-06-20 at 14.02.png", "Downloads", "shot", "2026-06-20T14:02", 1.2, 1179, 2556],
  ["IMG_6140.HEIC", "Trips/Lisbon 2025", "city", "2026-07-11T20:50", 3.0, 4032, 3024],
  ["IMG_6141.HEIC", "Family", "sea", "2026-07-12T09:05", 2.8, 4032, 3024],
  ["IMG_6150.MOV", "Family", "sea", "2026-07-12T09:10", 220, 1920, 1080],
  ["IMG_7002.HEIC", "Family", "night", "2026-08-15T21:30", 3.2, 3024, 4032],
  ["IMG_7010.HEIC", "Garden", "garden", "2026-09-02T08:15", 2.6, 3024, 3024, ["Garden"]],
  ["DSCF9300.JPG", "Camera roll", "forest", "2026-10-18T15:44", 11.6, 4160, 6240],
  ["DSCF9301.JPG", "Camera roll", "forest", "2026-10-18T15:45", 11.5, 6240, 4160],
  ["IMG_8020.HEIC", "Family", "cake", "2026-11-23T18:00", 2.5, 4032, 3024, ["Birthday"]],
  ["IMG_8021.HEIC", "Family", "portrait", "2026-11-23T18:02", 2.7, 3024, 4032, ["Birthday", "Grandma"]],
  ["IMG_8090.HEIC", "Family", "city", "2026-12-12T17:20", 2.9, 3024, 4032],
  ["Screenshot 2026-12-14 at 08.01.png", "Downloads", "shot", "2026-12-14T08:01", 1.5, 1179, 2556],
  ["Old phone backup.zip", "Downloads", "receipt", "", 2100, 0, 0],
  ["Lease 2024.pdf", "Downloads", "receipt", "", 0.4, 0, 0, ["Receipts"]],
  ["IMG_2041 copy.HEIC", "Downloads", "portrait", "2025-11-23T15:20", 2.9, 3024, 4032],
  ["DSCF8102 (1).JPG", "Downloads", "mountain", "2025-10-02T07:12", 11.4, 6240, 4160],
];
const art = new Map<number, Art>();
let items: Item[] = seeds.map(
  ([name, folder, kindArt, date, mb, w, h, tags = [], decision = "", print = false], index) => {
    const ext = name.split(".").pop()!.toLowerCase();
    const id = index + 1;
    art.set(id, kindArt);
    return {
      id,
      path: `${R}/${folder}/${name}`,
      folder: `${R}/${folder}`,
      name,
      ext,
      kind: ext === "mov" ? "video" : ["zip", "pdf"].includes(ext) ? "file" : "image",
      size: Math.round(mb * 1_000_000),
      mtime: 1234,
      date_taken: date || null,
      year: date ? Number(date.slice(0, 4)) : null,
      folder_year: null,
      device_make: ext === "raf" || name.startsWith("DSCF") ? "FUJIFILM" : ext === "heic" ? "Apple" : null,
      device_model: name.startsWith("DSCF") ? "X-T5" : ext === "heic" ? (index % 3 ? "iPhone 15 Pro" : "iPhone 12") : null,
      width: w || null,
      height: h || null,
      source: "fixture",
      decision,
      rating: null,
      missing: false,
      tags: tags.map((t) => ({ name: t, category: t === "To frame" ? "collection" : "tag" })),
      print,
      screenshot: name.startsWith("Screenshot"),
    };
  },
);

// ---------- generated previews ----------
function rng(seed: number) {
  let s = seed * 2654435761;
  return () => {
    s = (s ^ (s >>> 15)) * 2246822519;
    s = (s ^ (s >>> 13)) * 3266489917;
    s ^= s >>> 16;
    return ((s >>> 0) % 100000) / 100000;
  };
}
function paint(item: Item, large: boolean): Promise<string> {
  const ratio = item.width && item.height ? item.width / item.height : 1.33;
  const W = large ? 900 : 420;
  const H = Math.round(W / ratio);
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d")!;
  const r = rng(item.id * 7 + 3);
  const kind = art.get(item.id) ?? "sea";
  const sky = (a: string, b: string, stop = 1) => {
    const gr = g.createLinearGradient(0, 0, 0, H * stop);
    gr.addColorStop(0, a);
    gr.addColorStop(1, b);
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
  };
  const ridge = (y: number, amp: number, color: string, rough = 6) => {
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(0, H);
    let yy = y;
    for (let x = 0; x <= W; x += W / (rough * 4)) {
      yy = y + Math.sin(x / (W / rough) + r() * 2) * amp * (0.6 + r() * 0.5);
      g.lineTo(x, yy);
    }
    g.lineTo(W, H);
    g.fill();
  };
  const sun = (x: number, y: number, rad: number, color: string) => {
    const gr = g.createRadialGradient(x, y, 0, x, y, rad * 3);
    gr.addColorStop(0, color);
    gr.addColorStop(0.3, color + "88");
    gr.addColorStop(1, color + "00");
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
    g.fillStyle = color;
    g.beginPath();
    g.arc(x, y, rad, 0, 7);
    g.fill();
  };
  if (kind === "sea") {
    const warm = r() > 0.4;
    sky(warm ? "#f7b38a" : "#9cc7ea", warm ? "#ffe4c2" : "#e8f3fb", 0.58);
    sun(W * (0.3 + r() * 0.4), H * 0.46, W * 0.05, warm ? "#fff1d6" : "#ffffff");
    const sea = g.createLinearGradient(0, H * 0.55, 0, H);
    sea.addColorStop(0, warm ? "#5c8db0" : "#3d86b8");
    sea.addColorStop(1, warm ? "#1f4361" : "#174d74");
    g.fillStyle = sea;
    g.fillRect(0, H * 0.55, W, H);
    g.strokeStyle = "rgba(255,255,255,.35)";
    for (let i = 0; i < 40; i++) {
      const y = H * 0.58 + r() * H * 0.4;
      const x = r() * W;
      g.lineWidth = 1 + (y / H) * 2;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + 20 + r() * 60, y);
      g.stroke();
    }
    g.fillStyle = "#e8d3a8";
    g.beginPath();
    g.moveTo(0, H);
    g.quadraticCurveTo(W * 0.4, H * 0.82, W, H * 0.9);
    g.lineTo(W, H);
    g.fill();
  } else if (kind === "mountain") {
    sky("#c9d9ea", "#f4efe6");
    sun(W * 0.7, H * 0.28, W * 0.035, "#fff8e8");
    ridge(H * 0.45, H * 0.12, "#9aa9bf", 3);
    ridge(H * 0.56, H * 0.1, "#6f8098", 4);
    ridge(H * 0.68, H * 0.08, "#465469", 5);
    ridge(H * 0.8, H * 0.05, "#2b3443", 7);
  } else if (kind === "forest") {
    sky("#d8e6d0", "#f2efe3");
    for (let layer = 0; layer < 4; layer++) {
      const shade = ["#a7bf9e", "#6f9466", "#3f6a45", "#1f3d2a"][layer];
      g.fillStyle = shade;
      const base = H * (0.5 + layer * 0.14);
      for (let i = 0; i < 14; i++) {
        const x = r() * W;
        const th = H * (0.18 + r() * 0.2);
        const tw = th * 0.38;
        g.beginPath();
        g.moveTo(x, base - th);
        g.lineTo(x - tw, base + 10);
        g.lineTo(x + tw, base + 10);
        g.fill();
      }
      g.fillRect(0, base, W, H);
    }
  } else if (kind === "portrait" || kind === "cake") {
    const hue = Math.floor(r() * 360);
    sky(`hsl(${hue} 45% 82%)`, `hsl(${(hue + 40) % 360} 50% 70%)`);
    for (let i = 0; i < 6; i++) {
      g.fillStyle = `hsla(${(hue + i * 30) % 360} 70% 92% / .35)`;
      g.beginPath();
      g.arc(r() * W, r() * H * 0.6, W * (0.05 + r() * 0.1), 0, 7);
      g.fill();
    }
    if (kind === "portrait") {
      const skin = ["#f1c7a5", "#d9a07a", "#a8714f", "#6e4a33"][Math.floor(r() * 4)];
      const hair = ["#2d2019", "#5a3b26", "#9c7a54", "#d8d3cc"][Math.floor(r() * 4)];
      const cx = W * (0.4 + r() * 0.2);
      g.fillStyle = `hsl(${(hue + 180) % 360} 35% 40%)`;
      g.beginPath();
      g.ellipse(cx, H * 1.02, W * 0.34, H * 0.34, 0, 0, 7);
      g.fill();
      g.fillStyle = skin;
      g.fillRect(cx - W * 0.05, H * 0.55, W * 0.1, H * 0.14);
      g.fillStyle = hair;
      g.beginPath();
      g.ellipse(cx, H * 0.43, W * 0.17, H * 0.16, 0, 0, 7);
      g.fill();
      g.fillStyle = skin;
      g.beginPath();
      g.ellipse(cx, H * 0.47, W * 0.13, H * 0.13, 0, 0, 7);
      g.fill();
    } else {
      g.fillStyle = "#3a2a22";
      g.fillRect(0, H * 0.7, W, H);
      g.fillStyle = "#fff4ea";
      g.beginPath();
      g.ellipse(W / 2, H * 0.72, W * 0.3, H * 0.06, 0, 0, 7);
      g.fill();
      g.fillStyle = "#f7d7e4";
      g.fillRect(W * 0.26, H * 0.48, W * 0.48, H * 0.24);
      g.fillStyle = "#e88fb2";
      g.fillRect(W * 0.26, H * 0.48, W * 0.48, H * 0.04);
      for (let i = 0; i < 5; i++) {
        const x = W * (0.32 + i * 0.09);
        g.fillStyle = "#fff";
        g.fillRect(x, H * 0.38, W * 0.014, H * 0.1);
        sun(x + W * 0.007, H * 0.36, W * 0.01, "#ffd27a");
      }
    }
  } else if (kind === "food") {
    sky("#c79b6d", "#8c6440");
    g.fillStyle = "#f6f1e8";
    g.beginPath();
    g.arc(W * 0.5, H * 0.52, Math.min(W, H) * 0.36, 0, 7);
    g.fill();
    const cols = ["#d2452f", "#4f9a3a", "#f0c23b", "#7b3f2a", "#f08a4b"];
    for (let i = 0; i < 26; i++) {
      const a = r() * 7;
      const d = r() * Math.min(W, H) * 0.24;
      g.fillStyle = cols[Math.floor(r() * cols.length)];
      g.beginPath();
      g.arc(W / 2 + Math.cos(a) * d, H * 0.52 + Math.sin(a) * d, Math.min(W, H) * (0.02 + r() * 0.04), 0, 7);
      g.fill();
    }
  } else if (kind === "city" || kind === "night") {
    sky(kind === "night" ? "#0d1430" : "#29386b", kind === "night" ? "#2b2550" : "#f08e6a");
    for (let i = 0; i < 80; i++) {
      g.fillStyle = `rgba(255,255,255,${r() * 0.8})`;
      g.fillRect(r() * W, r() * H * 0.5, 1.5, 1.5);
    }
    if (kind === "night") sun(W * 0.72, H * 0.22, W * 0.04, "#fdf6dc");
    let x = 0;
    while (x < W) {
      const bw = W * (0.06 + r() * 0.1);
      const bh = H * (0.2 + r() * (kind === "city" ? 0.5 : 0.3));
      g.fillStyle = kind === "night" ? "#10101e" : "#1c2038";
      g.fillRect(x, H - bh, bw, bh);
      g.fillStyle = "#ffd78a";
      for (let wy = H - bh + 8; wy < H - 6; wy += 12)
        for (let wx = x + 5; wx < x + bw - 6; wx += 9)
          if (r() > 0.55) g.fillRect(wx, wy, 4, 6);
      x += bw + 2;
    }
  } else if (kind === "garden") {
    sky("#bfe0f5", "#e8f5e3", 0.4);
    g.fillStyle = "#5c9b4a";
    g.fillRect(0, H * 0.38, W, H);
    for (let i = 0; i < 160; i++) {
      const x = r() * W;
      const y = H * 0.4 + r() * H * 0.6;
      g.strokeStyle = "#3e7c34";
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + (r() - 0.5) * 6, y - 14 - (y / H) * 16);
      g.stroke();
      if (r() > 0.6) {
        g.fillStyle = ["#ffd23f", "#ff7aa2", "#ffffff", "#b388ff", "#ff8c42"][Math.floor(r() * 5)];
        g.beginPath();
        g.arc(x, y - 16 - (y / H) * 16, 3 + (y / H) * 6, 0, 7);
        g.fill();
      }
    }
  } else if (kind === "shot") {
    g.fillStyle = r() > 0.5 ? "#ffffff" : "#111114";
    const dark = g.fillStyle === "#111114";
    g.fillRect(0, 0, W, H);
    g.fillStyle = dark ? "#2a2a30" : "#f1f1f4";
    g.fillRect(0, 0, W, H * 0.09);
    g.fillStyle = dark ? "#fff" : "#000";
    g.font = `600 ${W * 0.045}px system-ui`;
    g.fillText("9:41", W * 0.07, H * 0.035);
    g.font = `700 ${W * 0.06}px system-ui`;
    g.fillText(["Messages", "Notes", "Tickets", "Maps"][Math.floor(r() * 4)], W * 0.07, H * 0.075);
    let y = H * 0.12;
    while (y < H * 0.92) {
      const mine = r() > 0.5;
      const bw = W * (0.35 + r() * 0.4);
      const bh = H * (0.035 + r() * 0.05);
      g.fillStyle = mine ? "#2f7df6" : dark ? "#2a2a30" : "#e9e9ee";
      const x = mine ? W * 0.93 - bw : W * 0.07;
      g.beginPath();
      g.roundRect(x, y, bw, bh, 18);
      g.fill();
      y += bh + H * 0.018;
    }
  } else {
    sky("#d9d4c9", "#cdc6b8");
    g.save();
    g.translate(W / 2, H / 2);
    g.rotate((r() - 0.5) * 0.06);
    g.fillStyle = "#fffdf7";
    g.fillRect(-W * 0.38, -H * 0.44, W * 0.76, H * 0.88);
    g.fillStyle = "#3c3a36";
    g.font = `700 ${W * 0.05}px ui-monospace, monospace`;
    g.fillText(["CORNER CAFÉ", "HARDWARE CO", "WARRANTY"][Math.floor(r() * 3)], -W * 0.3, -H * 0.36);
    for (let y = -H * 0.3; y < H * 0.38; y += H * 0.04) {
      g.fillStyle = "#77736b";
      g.fillRect(-W * 0.3, y, W * (0.2 + r() * 0.3), H * 0.012);
      g.fillRect(W * 0.18, y, W * 0.1, H * 0.012);
    }
    g.restore();
  }
  // a soft grain so it reads as a photo
  const img = g.getImageData(0, 0, W, H);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (r() - 0.5) * 14;
    img.data[i] += n;
    img.data[i + 1] += n;
    img.data[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  return new Promise((res) =>
    c.toBlob((b) => res(URL.createObjectURL(b!)), "image/jpeg", 0.86),
  );
}
const painted = new Map<string, Promise<string>>();

let printed = 0;
let appleAsked = false;
const queue = new Map<string, number>();
const history: Item[][] = [];
const folders = () => {
  const map = new Map<string, { bytes: number; count: number }>();
  for (const i of items) {
    // Every ancestor up to the source root, as the Rust side reports them.
    const bits = i.folder.split("/");
    for (let n = R.split("/").length; n <= bits.length; n++) {
      const path = bits.slice(0, n).join("/");
      const f = map.get(path) ?? { bytes: 0, count: 0 };
      f.bytes += i.size;
      f.count += 1;
      map.set(path, f);
    }
  }
  return [...map].map(([path, v]) => ({ path, ...v }));
};
mockWindows("main");
mockIPC(
  async (command, args) => {
    const p = args as Record<string, any>;
    switch (command) {
      case "work_visible":
        return;
      case "plugin:window|is_minimized":
        return false;
      case "work_preview": {
        const item = items.find((i) => i.id === p.id);
        if (!item || item.kind === "file")
          throw new Error("Fixture mode: no originals are opened.");
        const key = `${p.id}:${p.large}`;
        if (!painted.has(key)) painted.set(key, paint(item, p.large));
        return painted.get(key);
      }
      case "work_overview":
        return {
          total: items.length,
          bytes: items.reduce((s, i) => s + i.size, 0),
          candidates: items.filter((i) => i.decision === "dispose").length,
          candidate_bytes: items
            .filter((i) => i.decision === "dispose")
            .reduce((s, i) => s + i.size, 0),
          cameras: [...new Map(items.filter((i) => i.kind !== "file").map((i) => [i.device_model, i])).values()]
            .map((i) => ({ make: i.device_make ?? "", model: i.device_model ?? "", count: items.filter((x) => x.kind !== "file" && x.device_model === i.device_model).length }))
            .sort((a, b) => b.count - a.count),
          unread: 0,
          prints: items.filter((i) => i.print).length,
          cache_bytes: 38_400_000,
          sources: [{ id: 1, root: R, volume: "Memories (external SSD)" }],
          jobs: [
            {
              id: 1,
              kind: "inventory",
              root: R,
              status: "completed",
              current: items.length,
              errors: 0,
              detail: R,
            },
          ],
          folders: folders(),
        };
      case "get_stats": {
        const count = (d: string) => items.filter((i) => i.decision === d).length;
        const tags = new Map<string, { category: string; count: number }>();
        for (const i of items)
          for (const t of i.tags) {
            const v = tags.get(t.name) ?? { category: t.category, count: 0 };
            v.count++;
            tags.set(t.name, v);
          }
        return {
          total: items.length,
          unreviewed: count(""),
          keep: count("keep"),
          maybe: count("maybe"),
          dispose: count("dispose"),
          mismatches: 0,
          missing: 0,
          db_path: "fixture",
          years: [],
          devices: [],
          tags: [...tags]
            .map(([name, v]) => ({ name, ...v }))
            .sort((a, b) => b.count - a.count),
        };
      }
      case "work_browse": {
        const f = p.filter as Browse;
        const rows = items.filter(
          (i) =>
            (!f.print || i.print) &&
            (!f.screenshot || i.screenshot) &&
            (!f.folder || i.folder.startsWith(f.folder)) &&
            (f.kind === "all" || i.kind === f.kind) &&
            (f.decision === "all" || i.decision === f.decision) &&
            (!f.camera ||
              (f.camera === "-"
                ? i.kind !== "file" && !i.device_model
                : i.device_model === f.camera)) &&
            (!f.tag || i.tags.some((t) => t.name === f.tag)) &&
            `${i.path} ${i.device_make} ${i.device_model}`.toLowerCase().includes(f.q.toLowerCase()),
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
                    : i.tags.some((t) => t.name === e.tag)
                      ? i.tags
                      : [
                          ...i.tags,
                          { name: e.tag, category: e.category || "tag" },
                        ]
                  : i.tags,
              },
        );
        return;
      }
      case "work_printers":
        return [{ name: "Brother_DCP_T530DW", preferred: true, borderless: true }];
      case "work_print": {
        await new Promise((r) => setTimeout(r, 500));
        const job = `Brother_DCP_T530DW-${++printed}`;
        const after = Math.max(Date.now(), ...queue.values()) + 2600;
        queue.set(job, after);
        return job;
      }
      case "work_print_queue":
        return [...queue].filter(([, t]) => t > Date.now()).map(([j]) => j);
      case "work_print_cancel":
        return queue.clear();
      case "work_photos": {
        if (p.op === "state") return { state: appleAsked ? "allowed" : "unasked" };
        if (p.op === "ask") {
          appleAsked = true;
          return { state: "allowed" };
        }
        const shots = items.filter((i) => i.kind !== "file" && !i.screenshot);
        const groups: [string, string, Item[]][] = [
          ["", "All photos", shots],
          ["f", "Favourites", shots.filter((i) => i.decision === "keep")],
          ["l", "Lisbon", shots.filter((i) => i.folder.includes("Lisbon"))],
          ["g", "Garden", shots.filter((i) => i.folder.includes("Garden"))],
        ];
        if (p.op === "albums") return { albums: groups.map(([id, name, g]) => ({ id, name, count: g.length })) };
        const g = groups.find(([id]) => id === p.album)![2];
        return { total: g.length, items: g.slice(p.offset, p.offset + 60).map((i) => ({ id: String(i.id), width: i.width, height: i.height, video: i.kind === "video", date: i.date_taken ?? "" })) };
      }
      case "work_photos_preview":
        return paint(items.find((i) => i.id === Number(p.id))!, false);
      case "work_undo":
        if (!history.length) throw new Error("Nothing to undo");
        items = history.pop()!;
        return;
      case "work_duplicates": {
        const pair = (a: string, b: string, id: number) => {
          const rows = items.filter((i) => i.name === a || i.name === b);
          return {
            id,
            mode: "exact",
            label: a,
            size_bytes: rows[0]?.size ?? 0,
            created_at: "2026-12-01",
            items: rows,
          };
        };
        return [
          pair("IMG_2041.HEIC", "IMG_2041 copy.HEIC", 1),
          pair("DSCF8102.JPG", "DSCF8102 (1).JPG", 2),
        ];
      }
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
// Generated previews are blob: URLs; pass them through untouched.
(
  window as unknown as {
    __TAURI_INTERNALS__: { convertFileSrc: (p: string) => string };
  }
).__TAURI_INTERNALS__.convertFileSrc = (path: string) => path;
