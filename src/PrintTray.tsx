// The print tray: 4 × 6 sheets you can crop by dragging, and a printer that
// takes them in as they're sent and lets them out when the queue says they're done.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Crop, Minus, Plus, Shrink, X } from "lucide-react";
import * as api from "./lib/workbench";
import { aspect, Preview } from "./parts";

type Setup = { x: number; y: number; whole: boolean; copies: number };
const SETUPS = "shelf-print-v1";
const fresh: Setup = { x: 0.5, y: 0.5, whole: false, copies: 1 };
const clamp = (n: number) => Math.max(0, Math.min(1, n));
const load = (): { sheets: Record<number, Setup>; fine: boolean } => {
  try {
    const v = JSON.parse(localStorage.getItem(SETUPS) || "{}");
    return { sheets: v.sheets ?? {}, fine: v.fine === true };
  } catch {
    return { sheets: {}, fine: false };
  }
};
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

type Sent = { item: api.Item; job: string; out: boolean };
type Run = { sending: boolean; sent: Sent[]; total: number; problem: string };

function Sheet({
  item,
  setup,
  index,
  onChange,
  onRemove,
  onOpen,
  away,
  disabled,
}: {
  item: api.Item;
  setup: Setup;
  index: number;
  onChange: (s: Partial<Setup>) => void;
  onRemove: () => void;
  onOpen: () => void;
  away: boolean;
  disabled: boolean;
}) {
  const wide = aspect(item) > 1;
  const paper = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; from: Setup; moved: boolean } | null>(null);
  const ratio = item.width && item.height ? item.width / item.height : aspect(item);
  const sheet = wide ? 1.5 : 1 / 1.5;
  const cropped = Math.abs(ratio / sheet - 1) > 0.01;
  function down(e: ReactPointerEvent) {
    if (disabled) return;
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
    // How far the photo overhangs the paper, so it follows the finger exactly.
    const overX = ratio > sheet ? box.width * (ratio / sheet - 1) : 0;
    const overY = ratio < sheet ? box.height * (sheet / ratio - 1) : 0;
    onChange({
      x: overX ? clamp(d.from.x - dx / overX) : d.from.x,
      y: overY ? clamp(d.from.y - dy / overY) : d.from.y,
    });
  }
  function up() {
    if (drag.current && !drag.current.moved) onOpen();
    drag.current = null;
  }
  const nudge = (x: number, y: number) =>
    onChange({ x: clamp(setup.x + x), y: clamp(setup.y + y) });
  return (
    <figure
      className={`pt-sheet ${wide ? "wide" : ""} ${away ? "away" : ""}`}
      data-sheet={item.id}
      style={{ "--i": index } as CSSProperties}
    >
      <div
        className={`pt-paper ${setup.whole ? "whole" : ""} ${cropped && !setup.whole ? "movable" : ""}`}
        ref={paper}
        role="button"
        tabIndex={0}
        aria-label={`${item.name}, ${setup.whole ? "whole photo with a white edge" : "fills the paper"}. ${cropped && !setup.whole ? "Arrow keys move the photo. " : ""}Enter opens it.`}
        style={
          { "--x": `${setup.x * 100}%`, "--y": `${setup.y * 100}%` } as CSSProperties
        }
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => (drag.current = null)}
        onKeyDown={(e) => {
          const by = {
            ArrowLeft: [-0.05, 0],
            ArrowRight: [0.05, 0],
            ArrowUp: [0, -0.05],
            ArrowDown: [0, 0.05],
          }[e.key];
          if (by) nudge(by[0], by[1]);
          else if (e.key === "Enter") onOpen();
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <Preview item={item} large />
      </div>
      {setup.copies > 1 && <b className="pt-count">× {setup.copies}</b>}
      <figcaption>
        <span title={item.name}>{item.name}</span>
        <span className="pt-tools">
          <button
            aria-label={`Fewer copies of ${item.name}`}
            disabled={disabled || setup.copies <= 1}
            onClick={() => onChange({ copies: setup.copies - 1 })}
          >
            <Minus size={14} />
          </button>
          <output aria-label="Copies">{setup.copies}</output>
          <button
            aria-label={`More copies of ${item.name}`}
            disabled={disabled || setup.copies >= 20}
            onClick={() => onChange({ copies: setup.copies + 1 })}
          >
            <Plus size={14} />
          </button>
          {cropped && (
            <button
              title={setup.whole ? "Fill the paper" : "Show the whole photo, with a white edge"}
              aria-label={setup.whole ? `Fill the paper with ${item.name}` : `Show all of ${item.name}, with a white edge`}
              disabled={disabled}
              onClick={() => onChange({ whole: !setup.whole })}
            >
              {setup.whole ? <Crop size={14} /> : <Shrink size={14} />}
            </button>
          )}
          <button
            title="Take out of the tray"
            aria-label={`Take ${item.name} out of the tray`}
            disabled={disabled}
            onClick={onRemove}
          >
            <X size={14} />
          </button>
        </span>
      </figcaption>
    </figure>
  );
}

/** Press and hold, so a stray click never prints. Assistive clicks go straight through. */
function HoldButton({ label, disabled, onDone }: { label: string; disabled: boolean; onDone: () => void }) {
  const [held, setHeld] = useState(false);
  const timer = useRef(0);
  const start = () => {
    if (disabled || timer.current) return;
    setHeld(true);
    timer.current = window.setTimeout(() => {
      stop();
      onDone();
    }, 800);
  };
  const stop = () => {
    window.clearTimeout(timer.current);
    timer.current = 0;
    setHeld(false);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      className={`pt-go ${held ? "held" : ""}`}
      disabled={disabled}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        start();
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onBlur={stop}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        start();
      }}
      onKeyUp={stop}
      onClick={(e) => {
        // A click with no pointer and no key behind it comes from a screen reader or voice control.
        if (e.detail === 0 && !disabled) onDone();
      }}
    >
      <i aria-hidden />
      <span>{held ? "Keep holding…" : label}</span>
    </button>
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
  const of = (id: number): Setup => ({ ...fresh, ...saved.sheets[id] });
  const change = (id: number, s: Partial<Setup>) =>
    setSaved((v) => ({ ...v, sheets: { ...v.sheets, [id]: { ...fresh, ...v.sheets[id], ...s } } }));
  useEffect(() => localStorage.setItem(SETUPS, JSON.stringify(saved)), [saved]);

  const pages = items.reduce((n, i) => n + of(i.id).copies, 0);
  const waiting = run?.sent.filter((s) => !s.out) ?? [];
  const busy = !!run && (run.sending || waiting.length > 0);

  // A sheet lifts off the table and goes into the top of the printer.
  const feed = useCallback(async (id: number) => {
    const sheet = tray.current?.querySelector<HTMLElement>(`[data-sheet="${id}"] .pt-paper`);
    const to = slot.current?.getBoundingClientRect();
    if (!sheet || !to || still()) return;
    const from = sheet.getBoundingClientRect();
    const ghost = sheet.cloneNode(true) as HTMLElement;
    ghost.className = `${sheet.className} pt-ghost`;
    Object.assign(ghost.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` });
    document.body.append(ghost);
    const turn = from.width > from.height ? 90 : 0;
    const scale = (to.width * 0.82) / Math.min(from.width, from.height);
    const x = to.left + to.width / 2 - (from.left + from.width / 2);
    const high = (Math.max(from.width, from.height) * scale) / 2;
    const y = to.top - high - (from.top + from.height / 2);
    await ghost.animate(
      [
        { transform: "none", offset: 0 },
        { transform: `translate(${x * 0.4}px, ${Math.min(y, 0) - 40}px) rotate(${turn * 0.5 - 6}deg) scale(${(1 + scale) / 2})`, offset: 0.45 },
        { transform: `translate(${x}px, ${y}px) rotate(${turn}deg) scale(${scale})`, clipPath: "inset(0 0 0 0)", offset: 0.7 },
        { transform: `translate(${x}px, ${y + high * 2}px) rotate(${turn}deg) scale(${scale})`, clipPath: turn ? "inset(0 100% 0 0)" : "inset(0 0 100% 0)", offset: 1 },
      ],
      { duration: 1150, easing: "cubic-bezier(.35,.1,.25,1)" },
    ).finished.catch(() => {});
    ghost.remove();
  }, []);

  async function print() {
    if (!printer || run?.sending) return;
    stop.current = false;
    const todo = [...items];
    setRun({ sending: true, sent: [], total: todo.length, problem: "" });
    let problem = "";
    for (const item of todo) {
      if (stop.current) break;
      try {
        const [job] = await Promise.all([
          api.print({ id: item.id, ...of(item.id) }, printer.name, saved.fine),
          feed(item.id),
        ]);
        setRun((r) => r && { ...r, sent: [...r.sent, { item, job, out: false }] });
      } catch (e) {
        problem = `${item.name}: ${String(e).replace(/^Error: /, "")}`;
        break;
      }
    }
    setRun((r) => r && { ...r, sending: false, problem });
  }

  // Sheets come out when their job leaves the print queue, not on a timer.
  useEffect(() => {
    if (!waiting.length) return;
    const look = async () => {
      const queue = await api.printQueue().catch(() => null);
      if (queue) setRun((r) => r && { ...r, sent: r.sent.map((s) => (s.out || queue.includes(s.job) ? s : { ...s, out: true })) });
    };
    const t = window.setInterval(() => void look(), 1500);
    return () => window.clearInterval(t);
  }, [waiting.length]);

  async function cancel() {
    stop.current = true;
    const jobs = waiting.map((s) => s.job);
    try {
      if (jobs.length) await api.printCancel(jobs);
      setRun(null);
      say("Printing cancelled. A sheet that has already started may still come out.");
    } catch (e) {
      say(String(e));
    }
  }
  const out = run?.sent.filter((s) => s.out) ?? [];
  const finished = !!run && !run.sending && !waiting.length;
  const status = run
    ? run.sending
      ? `Sending ${Math.min(run.sent.length + 1, run.total)} of ${run.total}`
      : waiting.length
        ? `Printing, ${waiting.length} to go`
        : run.problem
          ? "Stopped"
          : `${run.sent.length} ${run.sent.length === 1 ? "photo" : "photos"} printed`
    : printers.isPending
      ? "Looking for your printer"
      : !printer
        ? "No printer found"
        : !printer.borderless
          ? "No borderless 4 × 6 on this printer"
          : "Ready";
  const sheets = `${pages} ${pages === 1 ? "sheet" : "sheets"}`;

  return (
    <div className="pt">
      <div className="pt-table" ref={tray}>
        {items.map((i, n) => (
          <Sheet
            key={i.id}
            item={i}
            index={n}
            setup={of(i.id)}
            away={!!run?.sent.some((s) => s.item.id === i.id)}
            disabled={busy}
            onChange={(s) => change(i.id, s)}
            onRemove={() => onRemove([i.id])}
            onOpen={() => onOpen(i.id)}
          />
        ))}
      </div>

      <aside className="pt-side" aria-label="Printer">
        <div className={`pt-printer ${busy ? "busy" : ""}`}>
          <div className="pt-in" ref={slot} />
          <div className="pt-body">
            <span className="pt-light" />
            <p role="status">{status}</p>
          </div>
          <div className="pt-mouth">
            {out.slice(-4).map((s, n) => (
              <Printout key={s.item.id} sent={s} setup={of(s.item.id)} order={n} />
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
            {run.sent.length > 0 && (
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
              Keep them in the tray
            </button>
          </div>
        ) : busy ? (
          <button className="sh-ghost pt-cancel" onClick={() => void cancel()}>
            Cancel printing
          </button>
        ) : (
          <>
            <fieldset className="pt-quality">
              <legend>Quality</legend>
              {[false, true].map((fine) => (
                <label key={String(fine)}>
                  <input
                    type="radio"
                    name="quality"
                    checked={saved.fine === fine}
                    onChange={() => setSaved((v) => ({ ...v, fine }))}
                  />
                  <i className={fine ? "fine" : ""} aria-hidden />
                  <span>{fine ? "Fine" : "Normal"}</span>
                  <small>{fine ? "Slower, for framing" : "Good for most photos"}</small>
                </label>
              ))}
            </fieldset>
            <HoldButton
              label={items.length ? `Hold to print ${sheets}` : "Nothing to print"}
              disabled={!items.length || !printer?.borderless}
              onDone={() => void print()}
            />
            <p className="pt-paper-note">
              Load {sheets} of 4 × 6 inch glossy photo paper. Prints go right to
              the edge.
            </p>
            {list.length > 1 ? (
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
            ) : (
              printer && <p className="pt-which">{printer.name.replaceAll("_", " ")}</p>
            )}
          </>
        )}
      </aside>
    </div>
  );
}

/** One finished photo, sliding out of the front in small steps like a real one. */
function Printout({ sent, setup, order }: { sent: Sent; setup: Setup; order: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const wide = aspect(sent.item) > 1;
  useLayoutEffect(() => {
    if (still()) return;
    const el = ref.current!;
    const steps = 9;
    el.animate(
      Array.from({ length: steps + 1 }, (_, k) => ({ transform: `translateY(${-100 + (k / steps) * 100}%) rotate(0deg)`, easing: k % 2 ? "ease-out" : "steps(1)" })),
      { duration: 2000 },
    );
  }, []);
  return (
    <div
      ref={ref}
      className={`pt-out ${setup.whole ? "whole" : ""}`}
      style={{ "--x": `${setup.x * 100}%`, "--y": `${setup.y * 100}%`, "--lean": `${[0, 2.5, -2, 1.5][order]}deg`, zIndex: order } as CSSProperties}
    >
      <div className={wide ? "turned" : ""}>
        <Preview item={sent.item} large />
      </div>
    </div>
  );
}
