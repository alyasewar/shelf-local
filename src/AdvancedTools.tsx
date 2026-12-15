import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { ArrowLeft } from "lucide-react";
import {
  bulkCropAssets,
  importDigikam,
  runCzkawka,
  type SearchFilters,
} from "./lib/api";
export function AdvancedTools({
  onBack,
  blocked,
}: {
  onBack: () => void;
  blocked: boolean;
}) {
  const [database, setDatabase] = useState("");
  const [root, setRoot] = useState("");
  const [folder, setFolder] = useState("");
  const [output, setOutput] = useState("");
  const [mode, setMode] = useState("image");
  const [crop, setCrop] = useState({
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    limit: 100,
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(
    "Specialist tools run only when requested. They may read many originals.",
  );
  async function choose(set: (p: string) => void, directory = true) {
    const p = await open({ directory, multiple: false });
    if (typeof p === "string") set(p);
  }
  async function run(f: () => Promise<unknown>) {
    setBusy(true);
    try {
      const value = await f();
      setMessage(JSON.stringify(value, null, 2));
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  }
  const disabled = busy || blocked;
  const filters: SearchFilters = {
    q: "",
    decision: "all",
    kind: "image",
    year: "",
    start_date: "",
    end_date: "",
    device: "",
    folder,
    tag: "",
    year_mismatch: false,
    show_missing: false,
    limit: crop.limit,
    offset: 0,
  };
  return (
    <main className="wb-advanced">
      <button disabled={busy} onClick={onBack}>
        <ArrowLeft size={16} />
        Back to memories
      </button>
      <h1>Advanced tools</h1>
      <p>
        These existing tools are separate from the lightweight review workflow.
      </p>
      {blocked && (
        <p className="wb-error">
          Finish or cancel the active disk job before using these tools.
        </p>
      )}
      <section>
        <h2>Import digiKam catalog</h2>
        <p>
          Bring existing tags and metadata into Shelf Local. Originals remain in
          place.
        </p>
        <button onClick={() => void choose(setDatabase, false)}>
          Choose database
        </button>
        <span>{database || "No database selected"}</span>
        <button onClick={() => void choose(setRoot)}>
          Choose media root override
        </button>
        <span>{root || "Use paths from the database"}</span>
        <button
          disabled={disabled || !database}
          onClick={() => void run(() => importDigikam(database, root))}
        >
          Import catalog
        </button>
      </section>
      <section>
        <h2>Czkawka comparison</h2>
        <p>
          Legacy similarity tools require Czkawka CLI. Prefer the main
          exact-duplicate workflow for routine cleanup.
        </p>
        <button onClick={() => void choose(setFolder)}>Choose folder</button>
        <span>{folder || "No folder selected"}</span>
        <select
          aria-label="Legacy comparison type"
          value={mode}
          onChange={(e) => setMode(e.target.value)}
        >
          <option value="image">Similar images</option>
          <option value="video">Similar videos</option>
          <option value="dup">Duplicate files</option>
        </select>
        <button
          disabled={disabled || !folder}
          onClick={() => void run(() => runCzkawka(mode, folder, "High"))}
        >
          Run legacy comparison
        </button>
      </section>
      <section>
        <h2>Crop copies</h2>
        <p>
          Creates cropped copies of cataloged images in the chosen folder.
          Originals are preserved. Use a separate output folder.
        </p>
        <button onClick={() => void choose(setFolder)}>
          Choose cataloged source folder
        </button>
        <span>{folder || "No source selected"}</span>
        <button onClick={() => void choose(setOutput)}>
          Choose output folder
        </button>
        <span>{output || "No output selected"}</span>
        <div className="wb-crop-fields">
          {(["top", "bottom", "left", "right"] as const).map((k) => (
            <label key={k}>
              {k} %
              <input
                type="number"
                min={0}
                max={45}
                value={crop[k]}
                onChange={(e) =>
                  setCrop((c) => ({
                    ...c,
                    [k]: Math.max(0, Math.min(45, Number(e.target.value))),
                  }))
                }
              />
            </label>
          ))}
          <label>
            Maximum images
            <input
              type="number"
              min={1}
              max={500}
              value={crop.limit}
              onChange={(e) =>
                setCrop((c) => ({
                  ...c,
                  limit: Math.max(1, Math.min(500, Number(e.target.value))),
                }))
              }
            />
          </label>
        </div>
        <button
          disabled={disabled || !folder || !output || folder === output}
          onClick={() => void run(() => bulkCropAssets(filters, output, crop))}
        >
          Create cropped copies
        </button>
      </section>
      <pre role="status">{busy ? "Working…" : message}</pre>
    </main>
  );
}
