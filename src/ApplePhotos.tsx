// Apple Photos, read only: look through your albums and copy what you want into a folder.

import { useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { open } from "@tauri-apps/plugin-dialog";
import { Check, Images, Play } from "lucide-react";
import * as api from "./lib/workbench";

function Thumb({ photo }: { photo: api.ApplePhoto }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState("");
  useEffect(() => {
    const c = new AbortController();
    const seen = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      seen.disconnect();
      api.applePreview(photo.id, c.signal).then(setSrc, () => {});
    });
    seen.observe(ref.current!);
    return () => {
      seen.disconnect();
      c.abort();
    };
  }, [photo.id]);
  return <span ref={ref} className="ap-thumb">{src && <img src={src} alt="" draggable={false} />}</span>;
}

export function ApplePhotos({ onCopied, say }: { onCopied: (folder: string) => void; say: (t: string) => void }) {
  const client = useQueryClient();
  const state = useQuery({ queryKey: ["apple-state"], queryFn: () => api.appleState(false) });
  const allowed = state.data === "allowed" || state.data === "limited";
  const albums = useQuery({ queryKey: ["apple-albums"], queryFn: api.appleAlbums, enabled: allowed });
  const [album, setAlbum] = useState("");
  const photos = useInfiniteQuery({
    queryKey: ["apple-photos", album],
    queryFn: ({ pageParam }) => api.applePhotos(album, pageParam),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const n = pages.reduce((s, p) => s + p.items.length, 0);
      return n < last.total && last.items.length ? n : undefined;
    },
    enabled: allowed,
  });
  const [picked, setPicked] = useState<string[]>([]);
  const [copying, setCopying] = useState<{ done: number; total: number } | null>(null);
  const stop = useRef(false);
  const items = photos.data?.pages.flatMap((p) => p.items) ?? [];

  async function ask() {
    const answer = await api.appleState(true).catch((e) => say(String(e)));
    if (answer) client.setQueryData(["apple-state"], answer);
  }
  async function copy() {
    const folder = await open({ directory: true, multiple: false, title: "Choose a folder for the copies" });
    if (typeof folder !== "string") return;
    stop.current = false;
    let done = 0;
    let problem = "";
    for (const id of picked) {
      if (stop.current) break;
      setCopying({ done, total: picked.length });
      try {
        await api.appleCopy(folder, id);
        done++;
      } catch (e) {
        problem = String(e);
      }
    }
    setCopying(null);
    say(problem ? `${done} of ${picked.length} copied. ${problem}` : `${done} copied. Reading the folder now.`);
    if (done) {
      setPicked([]);
      onCopied(folder);
    }
  }

  if (state.isPending) return <div className="sh-empty">Checking Apple Photos…</div>;
  if (!allowed)
    return (
      <div className="ap-ask">
        <Images size={44} strokeWidth={1.4} />
        <h2>{state.data === "denied" ? "Shelf can't see Apple Photos" : "Look through Apple Photos"}</h2>
        <p>
          {state.data === "denied"
            ? "To allow it, open System Settings, then Privacy & Security, then Photos, and turn on Shelf Local."
            : "Browse your albums here and copy the ones you want into a folder, where you can sort, tag and print them. Shelf never changes your Photos library."}
        </p>
        {state.error && <p role="alert">{String(state.error)}</p>}
        <button className="sh-solid" onClick={() => void (state.data === "denied" ? state.refetch() : ask())}>
          {state.data === "denied" ? "Check again" : "Ask for permission"}
        </button>
      </div>
    );
  return (
    <div className="ap">
      <nav aria-label="Albums">
        {albums.data?.map((a) => (
          <button
            key={a.id}
            aria-current={a.id === album ? "true" : undefined}
            onClick={() => {
              setAlbum(a.id);
              setPicked([]);
            }}
          >
            <span>{a.name}</span>
            <small>{a.count.toLocaleString()}</small>
          </button>
        ))}
      </nav>
      <div>
        {(albums.error || photos.error) && <p role="alert" className="sh-error">{String(albums.error || photos.error)}</p>}
        <div className="ap-grid">
          {items.map((p) => (
            <button
              key={p.id}
              aria-pressed={picked.includes(p.id)}
              aria-label={`${p.video ? "Video" : "Photo"}${p.date ? `, ${new Date(p.date).toLocaleDateString()}` : ""}`}
              disabled={!!copying}
              onClick={() => setPicked((v) => (v.includes(p.id) ? v.filter((x) => x !== p.id) : [...v, p.id]))}
            >
              <Thumb photo={p} />
              {p.video && <Play size={14} fill="currentColor" className="ap-video" />}
              <i><Check size={15} strokeWidth={3} /></i>
            </button>
          ))}
        </div>
        {photos.hasNextPage && <button className="sh-ghost" disabled={photos.isFetchingNextPage} onClick={() => void photos.fetchNextPage()}>Show more</button>}
        {!photos.isPending && !items.length && <p className="sh-muted">This album is empty.</p>}
      </div>
      {(picked.length > 0 || copying) && (
        <div className="ap-bar" role="toolbar" aria-label="Chosen photos">
          <span>{copying ? `Copying ${copying.done + 1} of ${copying.total}` : `${picked.length} chosen`}</span>
          {copying ? (
            <button className="sh-ghost" onClick={() => (stop.current = true)}>Stop</button>
          ) : (
            <>
              <button className="sh-ghost" onClick={() => setPicked([])}>Clear</button>
              <button className="sh-solid" onClick={() => void copy()}>Copy to a folder</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
