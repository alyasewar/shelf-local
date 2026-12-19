// Print Studio: 4x6 sheets with per-photo selection, non-destructive paper tone prep
// (exposure, shadow/face lift, highlight recovery, contrast, warmth), and a realistic
// matte-obsidian desktop photo printer simulation.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Check,
  Crop,
  Eye,
  Minus,
  Play,
  Plus,
  Printer,
  RotateCcw,
  Shrink,
  SlidersHorizontal,
  Sparkles,
  Sun,
  X,
} from "lucide-react";
import * as api from "./lib/workbench";
import { aspect, Preview } from "./parts";

type Setup = {
  x: number;
  y: number;
  whole: boolean;
  copies: number;
  exposure: number;
  shadows: number;
  highlights: number;
  contrast: number;
  warmth: number;
};

const SETUPS = "shelf-print-v2";
const fresh: Setup = {
  x: 0.5,
  y: 0.5,
  whole: false,
  copies: 1,
  exposure: 0,
  shadows: 0,
  highlights: 0,
  contrast: 0,
  warmth: 0,
};
const AUTO_PRINT_LIFT: Pick<Setup, "exposure" | "shadows" | "highlights" | "contrast" | "warmth"> = {
  exposure: 0.35,
  shadows: 35,
  highlights: -22,
  contrast: 8,
  warmth: 4,
};

const clamp = (n: number) => Math.max(0, Math.min(1, n));
const hasTone = (s: Setup) =>
  s.exposure !== 0 || s.shadows !== 0 || s.highlights !== 0 || s.contrast !== 0 || s.warmth !== 0;

/** CSS filter preview matching the CoreImage tone pipeline, plus optional reflective paper soft-proof. */
function toneFilter(s: Setup, paperProof: boolean): string {
  // Reflective glossy paper loses ~12% perceived brightness & slight shadow separation vs OLED.
  const proofBright = paperProof ? 0.89 : 1;
  const proofContrast = paperProof ? 0.96 : 1;
  const exp = Math.pow(2, s.exposure * 0.65);
  const shadowLift = 1 + s.shadows * 0.0028;
  const hiPull = 1 + s.highlights * 0.0012;
  const brightness = Math.max(0.4, Math.min(2.0, exp * shadowLift * hiPull * proofBright));
  const contrast = Math.max(
    0.55,
    Math.min(1.6, (1 + s.contrast * 0.008 - s.shadows * 0.0016) * proofContrast),
  );
  const saturate = Math.max(0.7, Math.min(1.4, 1 + s.contrast * 0.003 + (paperProof ? -0.04 : 0)));
  const sepia = s.warmth > 0 ? s.warmth * 0.0045 : 0;
  const hue = s.warmth < 0 ? s.warmth * 0.35 : -s.warmth * 0.12;
  const parts = [
    `brightness(${brightness.toFixed(3)})`,
    `contrast(${contrast.toFixed(3)})`,
    `saturate(${saturate.toFixed(3)})`,
  ];
  if (sepia > 0.005) parts.push(`sepia(${sepia.toFixed(3)})`);
  if (Math.abs(hue) > 0.3) parts.push(`hue-rotate(${hue.toFixed(1)}deg)`);
  return parts.join(" ");
}

const load = (): { sheets: Record<number, Setup>; fine: boolean; paperProof: boolean } => {
  try {
    const v = JSON.parse(localStorage.getItem(SETUPS) || "{}");
    return { sheets: v.sheets ?? {}, fine: v.fine === true, paperProof: v.paperProof !== false };
  } catch {
    return { sheets: {}, fine: false, paperProof: true };
  }
};
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

type Sent = { item: api.Item; job: string; out: boolean; setup: Setup };
type Run = { sending: boolean; simulated: boolean; sent: Sent[]; total: number; problem: string };

function Sheet({
  item,
  setup,
  index,
  focused,
  checked,
  paperProof,
  onFocus,
  onCheck,
  onChange,
  onPrintOne,
  onRemove,
  onOpen,
  away,
  disabled,
  canPrint,
}: {
  item: api.Item;
  setup: Setup;
  index: number;
  focused: boolean;
  checked: boolean;
  paperProof: boolean;
  onFocus: () => void;
  onCheck: (next: boolean) => void;
  onChange: (s: Partial<Setup>) => void;
  onPrintOne: () => void;
  onRemove: () => void;
  onOpen: () => void;
  away: boolean;
  disabled: boolean;
  canPrint: boolean;
}) {
  const wide = aspect(item) > 1;
  const paper = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; from: Setup; moved: boolean } | null>(null);
  const ratio = item.width && item.height ? item.width / item.height : aspect(item);
  const sheet = wide ? 1.5 : 1 / 1.5;
  const cropped = Math.abs(ratio / sheet - 1) > 0.01;
  const tuned = hasTone(setup);

  function down(e: ReactPointerEvent) {
    if (disabled || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, from: setup, moved: false };
  }
  function move(e: ReactPointerEvent) {
    const d = drag.current;
    const box = paper.current?.getBoundingClientRect();
    if (!d || !box) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (Math.hypot(dx, dy) > 4) d.moved = true;
    if (!d.moved || setup.whole) return;
    const overX = ratio > sheet ? box.width * (ratio / sheet - 1) : 0;
    const overY = ratio < sheet ? box.height * (sheet / ratio - 1) : 0;
    onChange({
      x: overX ? clamp(d.from.x - dx / overX) : d.from.x,
      y: overY ? clamp(d.from.y - dy / overY) : d.from.y,
    });
  }
  function up() {
    if (drag.current && !drag.current.moved) onFocus();
    drag.current = null;
  }
  const nudge = (x: number, y: number) =>
    onChange({ x: clamp(setup.x + x), y: clamp(setup.y + y) });

  return (
    <figure
      className={`pt-sheet ${wide ? "wide" : ""} ${away ? "away" : ""} ${focused ? "focused" : ""} ${checked ? "checked" : ""}`}
      data-sheet={item.id}
      style={{ "--i": index } as CSSProperties}
    >
      <div
        className={`pt-paper ${setup.whole ? "whole" : ""} ${cropped && !setup.whole ? "movable" : ""}`}
        ref={paper}
        role="button"
        tabIndex={0}
        aria-label={`${item.name}, click to tune exposure and highlights.`}
        style={
          {
            "--x": `${setup.x * 100}%`,
            "--y": `${setup.y * 100}%`,
            "--tone": toneFilter(setup, paperProof),
          } as CSSProperties
        }
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onDoubleClick={onOpen}
        onPointerCancel={() => (drag.current = null)}
        onKeyDown={(e) => {
          const by = ({
            ArrowLeft: [-0.05, 0],
            ArrowRight: [0.05, 0],
            ArrowUp: [0, -0.05],
            ArrowDown: [0, 0.05],
          } as Record<string, [number, number]>)[e.key];
          if (by) nudge(by[0], by[1]);
          else if (e.key === "Enter") onFocus();
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <Preview item={item} large />
        {tuned && (
          <span className="pt-tuned" title="Print tone adjustments active">
            <Sun size={11} /> Tuned
          </span>
        )}
      </div>
      <label className="pt-pick">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          aria-label={`Select ${item.name} to print`}
          onChange={(e) => onCheck(e.target.checked)}
        />
        <Check size={12} strokeWidth={2.8} />
      </label>
      {setup.copies > 1 && <b className="pt-count">×{setup.copies}</b>}
      <figcaption>
        <span className="pt-name" title={item.name}>
          {item.name}
        </span>
        <span className="pt-tools">
          <button
            aria-label={`Fewer copies of ${item.name}`}
            disabled={disabled || setup.copies <= 1}
            onClick={() => onChange({ copies: setup.copies - 1 })}
          >
            <Minus size={13} />
          </button>
          <output aria-label="Copies">{setup.copies}</output>
          <button
            aria-label={`More copies of ${item.name}`}
            disabled={disabled || setup.copies >= 20}
            onClick={() => onChange({ copies: setup.copies + 1 })}
          >
            <Plus size={13} />
          </button>
          <button
            className="pt-one"
            title={`Print only ${item.name}`}
            disabled={disabled || !canPrint}
            onClick={onPrintOne}
          >
            <Printer size={12} /> Print
          </button>
          {cropped && (
            <button
              title={setup.whole ? "Fill the 4×6 paper" : "Fit whole photo with white margin"}
              disabled={disabled}
              onClick={() => onChange({ whole: !setup.whole })}
            >
              {setup.whole ? <Crop size={13} /> : <Shrink size={13} />}
            </button>
          )}
          <button
            title="Remove from print tray"
            disabled={disabled}
            onClick={onRemove}
          >
            <X size={13} />
          </button>
        </span>
      </figcaption>
    </figure>
  );
}

export function PrintTray({
  items,
  onOpen,
  onRemove,
  say,
}: {
  items: api.Item[];
  onOpen: (id: number) => void;
  onRemove: (ids: number[]) => void;
  say: (text: string) => void;
}) {
  const [saved, setSaved] = useState(load);
  const [chosen, setChosen] = useState("");
  const [focusedId, setFocusedId] = useState<number | null>(() => items[0]?.id ?? null);
  const [picked, setPicked] = useState<number[]>([]);
  const [run, setRun] = useState<Run | null>(null);
  const stop = useRef(false);
  const slot = useRef<HTMLDivElement>(null);
  const tray = useRef<HTMLDivElement>(null);
  const printers = useQuery({ queryKey: ["printers"], queryFn: api.printers });
  const list = printers.data ?? [];
  const printer =
    list.find((p) => p.name === chosen) ??
    list.find((p) => p.preferred && p.borderless) ??
    list.find((p) => p.borderless) ??
    list.find((p) => p.preferred) ??
    list[0];

  const activeItem = useMemo(
    () => items.find((i) => i.id === focusedId) ?? items[0] ?? null,
    [items, focusedId],
  );
  const selectedIds = useMemo(
    () => picked.filter((id) => items.some((i) => i.id === id)),
    [picked, items],
  );
  const batch = useMemo(
    () => (selectedIds.length ? items.filter((i) => selectedIds.includes(i.id)) : items),
    [items, selectedIds],
  );

  const of = (id: number): Setup => ({ ...fresh, ...saved.sheets[id] });
  const change = (id: number, s: Partial<Setup>) =>
    setSaved((v) => ({
      ...v,
      sheets: { ...v.sheets, [id]: { ...fresh, ...v.sheets[id], ...s } },
    }));
  const applyToneAll = (tone: Pick<Setup, "exposure" | "shadows" | "highlights" | "contrast" | "warmth">) => {
    setSaved((v) => {
      const next = { ...v.sheets };
      for (const item of items) next[item.id] = { ...fresh, ...next[item.id], ...tone };
      return { ...v, sheets: next };
    });
    say("Applied print tone settings to all photos in tray.");
  };
  useEffect(() => {
    try {
      localStorage.setItem(SETUPS, JSON.stringify(saved));
    } catch {
      /* ignore quota / private-mode storage errors */
    }
  }, [saved]);
  useEffect(() => () => {
    stop.current = true;
    document.querySelectorAll(".pt-ghost").forEach((el) => el.remove());
  }, []);

  const batchPages = batch.reduce((n, i) => n + of(i.id).copies, 0);
  const waiting = run?.sent.filter((s) => !s.out) ?? [];
  const busy = !!run && (run.sending || waiting.length > 0);
  const activeSetup = activeItem ? of(activeItem.id) : fresh;

  const feed = useCallback(async (id: number) => {
    const sheet = tray.current?.querySelector<HTMLElement>(`[data-sheet="${id}"] .pt-paper`);
    const to = slot.current?.getBoundingClientRect();
    if (!sheet || !to || still()) return;
    const from = sheet.getBoundingClientRect();
    const ghost = sheet.cloneNode(true) as HTMLElement;
    ghost.className = `${sheet.className} pt-ghost`;
    Object.assign(ghost.style, {
      left: `${from.left}px`,
      top: `${from.top}px`,
      width: `${from.width}px`,
      height: `${from.height}px`,
    });
    document.body.append(ghost);
    const turn = from.width > from.height ? 90 : 0;
    const scale = (to.width * 0.78) / Math.min(from.width, from.height);
    const x = to.left + to.width / 2 - (from.left + from.width / 2);
    const high = (Math.max(from.width, from.height) * scale) / 2;
    const y = to.top - high - (from.top + from.height / 2);
    await ghost
      .animate(
        [
          { transform: "none", offset: 0 },
          {
            transform: `translate(${x * 0.42}px, ${Math.min(y, 0) - 36}px) rotate(${turn * 0.5 - 4}deg) scale(${(1 + scale) / 2})`,
            offset: 0.42,
          },
          {
            transform: `translate(${x}px, ${y}px) rotate(${turn}deg) scale(${scale})`,
            clipPath: "inset(0 0 0 0)",
            offset: 0.68,
          },
          {
            transform: `translate(${x}px, ${y + high * 2}px) rotate(${turn}deg) scale(${scale})`,
            clipPath: turn ? "inset(0 100% 0 0)" : "inset(0 0 100% 0)",
            offset: 1,
          },
        ],
        { duration: 1050, easing: "cubic-bezier(.32,.08,.22,1)" },
      )
      .finished.catch(() => {});
    ghost.remove();
  }, []);

  async function runPrint(todo: api.Item[], simulate = false) {
    if ((!simulate && !printer) || run?.sending || !todo.length) return;
    stop.current = false;
    setRun({ sending: true, simulated: simulate, sent: [], total: todo.length, problem: "" });
    let problem = "";
    for (const item of todo) {
      if (stop.current) break;
      const s = of(item.id);
      try {
        if (simulate) {
          await feed(item.id);
          if (stop.current) break;
          const job = `sim-${item.id}-${Date.now()}`;
          setRun((r) => r && { ...r, sent: [...r.sent, { item, job, out: false, setup: s }] });
          await new Promise((res) => window.setTimeout(res, 650));
          if (stop.current) break;
          setRun((r) => r && { ...r, sent: r.sent.map((x) => (x.job === job ? { ...x, out: true } : x)) });
          await new Promise((res) => window.setTimeout(res, 450));
        } else {
          const [job] = await Promise.all([
            api.print({ id: item.id, ...s }, printer!.name, saved.fine),
            feed(item.id),
          ]);
          if (stop.current) {
            void api.printCancel([job]).catch(() => {});
            break;
          }
          setRun((r) => r && { ...r, sent: [...r.sent, { item, job, out: false, setup: s }] });
        }
      } catch (e) {
        problem = `${item.name}: ${String(e).replace(/^Error: /, "")}`;
        break;
      }
    }
    setRun((r) => r && { ...r, sending: false, problem });
  }

  useEffect(() => {
    if (!waiting.length || run?.simulated) return;
    const look = async () => {
      const queue = await api.printQueue().catch(() => null);
      if (queue) {
        setRun((r) =>
          r && {
            ...r,
            sent: r.sent.map((s) => (s.out || queue.includes(s.job) ? s : { ...s, out: true })),
          },
        );
      }
    };
    const t = window.setInterval(() => void look(), 1500);
    return () => window.clearInterval(t);
  }, [waiting.length, run?.simulated]);

  async function cancel() {
    stop.current = true;
    const jobs = run?.simulated ? [] : waiting.map((s) => s.job);
    try {
      if (jobs.length) await api.printCancel(jobs);
      setRun(null);
      say(run?.simulated ? "Simulation stopped." : "Printing cancelled.");
    } catch (e) {
      say(String(e));
    }
  }

  const out = run?.sent.filter((s) => s.out) ?? [];
  const finished = !!run && !run.sending && !waiting.length;
  const shortPrinter = (name: string) => {
    const clean = name.replaceAll("_", "-").replace(/^(Brother|Canon|Epson|HP)-/i, "").toUpperCase();
    return clean.slice(0, 14);
  };
  const screenLine = run
    ? run.sending
      ? `${run.simulated ? "SIM" : "SEND"} ${Math.min(run.sent.length + 1, run.total)}/${run.total} · 4×6 ${saved.fine ? "FINE" : "NORM"}`
      : waiting.length
        ? `PRINTING · ${waiting.length} IN QUEUE`
        : run.problem
          ? "PRINT STOPPED"
          : `${run.simulated ? "SIM DONE" : "DONE"} · ${run.sent.length} PRINTED`
    : printers.isPending
      ? "SEARCHING PRINTER…"
      : !printer
        ? "NO PRINTER FOUND"
        : `${shortPrinter(printer.name)} · 4×6 ${saved.fine ? "FINE" : "NORM"}`;

  const canPrint = !!printer?.borderless;
  const batchLabel = selectedIds.length
    ? `Print ${selectedIds.length} selected (${batchPages} ${batchPages === 1 ? "sheet" : "sheets"})`
    : `Print all (${batchPages} ${batchPages === 1 ? "sheet" : "sheets"})`;

  return (
    <div className="pt">
      <div className="pt-left">
        <div className="pt-bar">
          <div className="pt-bar-left">
            <button
              className="pt-pill"
              disabled={items.length === 0}
              onClick={() =>
                setPicked(items.length > 0 && selectedIds.length === items.length ? [] : items.map((i) => i.id))
              }
            >
              {items.length > 0 && selectedIds.length === items.length ? "Deselect all" : "Select all"}
            </button>
            {selectedIds.length > 0 && (
              <span className="pt-sel-count">{selectedIds.length} selected</span>
            )}
          </div>
          <label className="pt-proof-toggle" title="Simulates darker reflective 4×6 glossy paper vs a backlit screen">
            <input
              type="checkbox"
              checked={saved.paperProof}
              onChange={(e) => setSaved((v) => ({ ...v, paperProof: e.target.checked }))}
            />
            <Eye size={14} />
            <span>Paper soft-proof</span>
          </label>
        </div>

        <div className="pt-table" ref={tray}>
          {items.map((i, n) => (
            <Sheet
              key={i.id}
              item={i}
              index={n}
              setup={of(i.id)}
              focused={activeItem?.id === i.id}
              checked={selectedIds.includes(i.id)}
              paperProof={saved.paperProof}
              away={!!run?.sent.some((s) => s.item.id === i.id)}
              disabled={busy}
              canPrint={canPrint}
              onFocus={() => setFocusedId(i.id)}
              onCheck={(next) =>
                setPicked((p) => (next ? [...new Set([...p, i.id])] : p.filter((x) => x !== i.id)))
              }
              onChange={(s) => change(i.id, s)}
              onPrintOne={() => void runPrint([i], false)}
              onRemove={() => onRemove([i.id])}
              onOpen={() => onOpen(i.id)}
            />
          ))}
        </div>
      </div>

      <aside className="pt-side" aria-label="Photo printer station">
        <div className="pt-side-card">
          <div className={`pt-hw ${busy ? "busy" : ""}`}>
            <div className="pt-cassette" ref={slot}>
              <span className="pt-guide l" aria-hidden />
              <span className="pt-guide r" aria-hidden />
              <span className="pt-stack s2" aria-hidden />
              <span className="pt-stack s1" aria-hidden />
              <span className="pt-stack s0" aria-hidden>
                <em>4×6 GLOSSY</em>
                <b>{batchPages}</b>
              </span>
            </div>

            <div className="pt-chassis">
              <div className="pt-top-bevel" />
              <div className="pt-faceplate">
                <div className="pt-oled" role="status">
                  <span className="pt-led" />
                  <span className="pt-oled-txt">{screenLine}</span>
                </div>
                <div className="pt-vents" aria-hidden>
                  <i /><i /><i /><i /><i />
                </div>
              </div>
              <div className="pt-chute">
                <span className="pt-head-glow" aria-hidden />
              </div>
              <div className="pt-lip" aria-hidden />
            </div>

            <div className="pt-tray-out">
              {out.slice(-4).map((s, n) => (
                <Printout
                  key={s.job}
                  sent={s}
                  paperProof={saved.paperProof}
                  order={n}
                />
              ))}
            </div>
          </div>

          {run?.problem && (
            <p role="alert" className="pt-problem">
              {run.problem}
            </p>
          )}

          {finished ? (
            <div className="pt-after">
              {!run.simulated && run.sent.length > 0 && (
                <button
                  className="sh-solid"
                  onClick={() => {
                    onRemove(run.sent.map((s) => s.item.id));
                    setRun(null);
                  }}
                >
                  Clear printed photos
                </button>
              )}
              <button className="sh-ghost" onClick={() => setRun(null)}>
                {run.simulated ? "Reset printer view" : "Keep them in the tray"}
              </button>
            </div>
          ) : busy ? (
            <button className="sh-danger pt-cancel" onClick={() => void cancel()}>
              {run?.simulated ? "Stop simulation" : "Cancel printing"}
            </button>
          ) : (
            <div className="pt-controls">
              <div className="pt-seg" role="radiogroup" aria-label="Print quality">
                <button
                  role="radio"
                  aria-checked={!saved.fine}
                  onClick={() => setSaved((v) => ({ ...v, fine: false }))}
                >
                  <strong>Normal</strong>
                  <span>450 DPI · Faster</span>
                </button>
                <button
                  role="radio"
                  aria-checked={saved.fine}
                  onClick={() => setSaved((v) => ({ ...v, fine: true }))}
                >
                  <strong>Fine</strong>
                  <span>600 DPI · Framing</span>
                </button>
              </div>

              <button
                className="pt-print-btn"
                disabled={!batch.length || !canPrint}
                onClick={() => void runPrint(batch, false)}
              >
                <Printer size={16} />
                <span>{batch.length ? batchLabel : "Nothing in tray"}</span>
              </button>

              <button
                className="pt-sim-btn"
                disabled={!batch.length}
                onClick={() => void runPrint(batch.slice(0, Math.min(3, batch.length)), true)}
              >
                <Play size={13} />
                <span>Preview print simulation</span>
              </button>

              <p className="pt-paper-note">
                Load <b>{batchPages}</b> {batchPages === 1 ? "sheet" : "sheets"} of 4×6 glossy paper. Borderless edge-to-edge.
              </p>
              {list.length > 1 && (
                <label className="pt-which">
                  Printer
                  <select value={printer?.name} onChange={(e) => setChosen(e.target.value)}>
                    {list.map((p) => (
                      <option key={p.name} value={p.name}>
                        {p.name.replaceAll("_", " ")}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}
        </div>

        {activeItem && (
          <section className="pt-lab" aria-label="Paper tone prep">
            <header className="pt-lab-head">
              <h3>
                <SlidersHorizontal size={14} /> Print Tone Lab
                <em>{activeItem.name}</em>
              </h3>
              <p>
                Lifts dark faces against sunny backgrounds and protects highlights on paper. Originals stay untouched.
              </p>
              <div className="pt-lab-actions">
                <button
                  className="pt-lift-btn"
                  disabled={busy}
                  onClick={() => change(activeItem.id, AUTO_PRINT_LIFT)}
                >
                  <Sparkles size={13} /> Auto Print Lift
                </button>
                <button
                  className="sh-ghost"
                  disabled={busy || !hasTone(activeSetup)}
                  onClick={() =>
                    applyToneAll({
                      exposure: activeSetup.exposure,
                      shadows: activeSetup.shadows,
                      highlights: activeSetup.highlights,
                      contrast: activeSetup.contrast,
                      warmth: activeSetup.warmth,
                    })
                  }
                >
                  Apply all
                </button>
                <button
                  className="sh-ghost"
                  disabled={busy || !hasTone(activeSetup)}
                  onClick={() =>
                    change(activeItem.id, {
                      exposure: 0,
                      shadows: 0,
                      highlights: 0,
                      contrast: 0,
                      warmth: 0,
                    })
                  }
                >
                  <RotateCcw size={12} /> Reset
                </button>
              </div>
            </header>

            <div className="pt-sliders">
              <label>
                <span>
                  Exposure
                  <b>{activeSetup.exposure > 0 ? `+${activeSetup.exposure.toFixed(2)}` : activeSetup.exposure.toFixed(2)} EV</b>
                </span>
                <input
                  type="range"
                  min={-1}
                  max={1.5}
                  step={0.05}
                  disabled={busy}
                  value={activeSetup.exposure}
                  onChange={(e) => change(activeItem.id, { exposure: Number(e.target.value) })}
                />
              </label>
              <label>
                <span>
                  Shadows / Faces
                  <b>+{activeSetup.shadows}%</b>
                </span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  disabled={busy}
                  value={activeSetup.shadows}
                  onChange={(e) => change(activeItem.id, { shadows: Number(e.target.value) })}
                />
              </label>
              <label>
                <span>
                  Highlight recovery
                  <b>{Math.min(0, activeSetup.highlights)}%</b>
                </span>
                <input
                  type="range"
                  min={-100}
                  max={0}
                  step={2}
                  disabled={busy}
                  value={Math.min(0, activeSetup.highlights)}
                  onChange={(e) => change(activeItem.id, { highlights: Number(e.target.value) })}
                />
              </label>
              <label>
                <span>
                  Contrast
                  <b>{activeSetup.contrast > 0 ? `+${activeSetup.contrast}` : activeSetup.contrast}%</b>
                </span>
                <input
                  type="range"
                  min={-30}
                  max={40}
                  step={1}
                  disabled={busy}
                  value={activeSetup.contrast}
                  onChange={(e) => change(activeItem.id, { contrast: Number(e.target.value) })}
                />
              </label>
              <label>
                <span>
                  Warmth
                  <b>{activeSetup.warmth > 0 ? `+${activeSetup.warmth}` : activeSetup.warmth}</b>
                </span>
                <input
                  type="range"
                  min={-30}
                  max={30}
                  step={1}
                  disabled={busy}
                  value={activeSetup.warmth}
                  onChange={(e) => change(activeItem.id, { warmth: Number(e.target.value) })}
                />
              </label>
            </div>
          </section>
        )}
      </aside>
    </div>
  );
}

/** Realistic glossy 4x6 photo emerging pass-by-pass from the printer chute with tone adjustments applied. */
function Printout({
  sent,
  paperProof,
  order,
}: {
  sent: Sent;
  paperProof: boolean;
  order: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const wide = aspect(sent.item) > 1;
  useLayoutEffect(() => {
    if (still()) return;
    const el = ref.current!;
    const steps = 10;
    el.animate(
      Array.from({ length: steps + 1 }, (_, k) => ({
        transform: `translateY(${-100 + (k / steps) * 100}%) rotate(0deg)`,
        easing: k % 2 ? "cubic-bezier(0.2, 0.9, 0.3, 1)" : "steps(1)",
      })),
      { duration: 1900 },
    );
  }, []);
  return (
    <div
      ref={ref}
      className={`pt-out ${sent.setup.whole ? "whole" : ""}`}
      style={
        {
          "--x": `${sent.setup.x * 100}%`,
          "--y": `${sent.setup.y * 100}%`,
          "--tone": toneFilter(sent.setup, paperProof),
          "--lean": `${[0, 2, -1.8, 1.2][order % 4]}deg`,
          zIndex: order,
        } as CSSProperties
      }
    >
      <div className={wide ? "turned" : ""}>
        <Preview item={sent.item} large />
      </div>
    </div>
  );
}
