import { type CSSProperties, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  Archive,
  AlertTriangle,
  Camera,
  Check,
  ChevronRight,
  Crop,
  Database,
  ExternalLink,
  Eye,
  FileSearch,
  FolderOpen,
  HardDrive,
  Image as ImageIcon,
  Info,
  ListChecks,
  MoreHorizontal,
  RefreshCw,
  Search,
  Sparkles,
  Tags,
  Trash2,
  Video,
} from "lucide-react";
import {
  type Asset,
  type AssetTag,
  type Decision,
  type DuplicateGroup,
  type SearchFilters,
  type SearchResult,
  bulkCropAssets,
  exportReviewList,
  getStats,
  importDigikam,
  listDuplicateGroups,
  markMissing,
  mediaSrc,
  openAsset,
  revealAsset,
  resetLibrary,
  runCzkawka,
  scanFolder,
  searchAssets,
  setDecision,
  setTags,
} from "./lib/api";

const defaultFilters: SearchFilters = {
  q: "",
  decision: "all",
  kind: "all",
  year: "",
  start_date: "",
  end_date: "",
  device: "",
  folder: "",
  tag: "",
  year_mismatch: false,
  show_missing: false,
  limit: 72,
  offset: 0,
};

type ScanProgress = {
  phase: "counting" | "indexing" | "metadata" | "done";
  current: number;
  total: number | null;
  inserted: number;
  updated: number;
  skipped: number;
  metadata_queued: number;
  current_path: string | null;
};

type CropProgress = {
  current: number;
  total: number;
  processed: number;
  skipped: number;
  current_path: string | null;
};

export function ShelfApp() {
  const queryClient = useQueryClient();
  const [filters, setFilters] = useState<SearchFilters>(defaultFilters);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [scanPath, setScanPath] = useState("");
  const [digikamDb, setDigikamDb] = useState("");
  const [digikamRoot, setDigikamRoot] = useState("");
  const [czkawkaPath, setCzkawkaPath] = useState("");
  const [cropOutput, setCropOutput] = useState("");
  const [cropTop, setCropTop] = useState(18);
  const [cropBottom, setCropBottom] = useState(12);
  const [cropLeft, setCropLeft] = useState(8);
  const [cropRight, setCropRight] = useState(8);
  const [cropLimit, setCropLimit] = useState(1000);
  const [czkawkaMode, setCzkawkaMode] = useState("dup");
  const [czkawkaSimilarity, setCzkawkaSimilarity] = useState("High");
  const [tileSize, setTileSize] = useState(260);
  const [previewWidth, setPreviewWidth] = useState(440);
  const [activeView, setActiveView] = useState<"library" | "duplicates">("library");
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);
  const [cropProgress, setCropProgress] = useState<CropProgress | null>(null);
  const [notice, setNotice] = useState("Ready to index an external drive.");
  const [recentDecision, setRecentDecision] = useState<{
    id: number;
    name: string;
    decision: Decision;
    nonce: number;
  } | null>(null);

  const assetsQuery = useQuery({
    queryKey: ["assets", filters],
    queryFn: () => searchAssets(filters),
  });

  const statsQuery = useQuery({
    queryKey: ["stats"],
    queryFn: getStats,
  });

  const duplicateGroupsQuery = useQuery({
    queryKey: ["duplicate-groups"],
    queryFn: () => listDuplicateGroups(80, 0),
  });

  const assets = assetsQuery.data?.assets ?? [];
  const selectedAsset = assets.find((asset) => asset.id === selectedId) ?? assets[0] ?? null;

  const scanMutation = useMutation({
    mutationFn: () => {
      setScanProgress(null);
      return scanFolder(scanPath, true);
    },
    onSuccess: (result) => {
      setNotice(`Indexed ${result.inserted} new, updated ${result.updated}; metadata read for ${result.metadata_updated}.`);
      setCzkawkaPath(result.root);
      queryClient.invalidateQueries({ queryKey: ["assets"] });
      queryClient.invalidateQueries({ queryKey: ["stats"] });
      window.setTimeout(() => setScanProgress(null), 1400);
    },
    onError: (error) => {
      setNotice(errorMessage(error));
      setScanProgress(null);
    },
  });

  const digikamMutation = useMutation({
    mutationFn: () => importDigikam(digikamDb, digikamRoot),
    onSuccess: (result) => {
      setNotice(digikamImportMessage(result));
      queryClient.invalidateQueries({ queryKey: ["assets"] });
      queryClient.invalidateQueries({ queryKey: ["stats"] });
    },
    onError: (error) => setNotice(errorMessage(error)),
  });

  const czkawkaMutation = useMutation({
    mutationFn: () => runCzkawka(czkawkaMode, czkawkaPath || scanPath, czkawkaSimilarity),
    onSuccess: (result) => {
      setNotice(
        result.result_file
          ? `Czkawka found ${formatCount(result.groups)} review groups. Open the Duplicates view to compare them.`
          : result.output,
      );
      setActiveView("duplicates");
      queryClient.invalidateQueries({ queryKey: ["duplicate-groups"] });
    },
    onError: (error) => setNotice(errorMessage(error)),
  });

  const decisionMutation = useMutation({
    mutationFn: ({ assetId, decision }: { assetId: number; decision: Decision }) => setDecision(assetId, decision),
    onSuccess: (asset) => {
      queryClient.setQueryData<SearchResult>(["assets", filters], (current) => {
        if (!current) return current;
        return {
          ...current,
          assets: current.assets.map((item) => (item.id === asset.id ? asset : item)),
        };
      });
      setRecentDecision({
        id: asset.id,
        name: asset.name,
        decision: asset.decision,
        nonce: Date.now(),
      });
      setNotice(`${decisionCopy(asset.decision)} ${asset.name}`);
      window.setTimeout(() => {
        setRecentDecision((current) => (current?.id === asset.id ? null : current));
      }, 1600);
      setSelectedId(nextAssetId(assets, asset.id));
      queryClient.invalidateQueries({ queryKey: ["assets"] });
      queryClient.invalidateQueries({ queryKey: ["stats"] });
      queryClient.invalidateQueries({ queryKey: ["duplicate-groups"] });
    },
  });

  const missingMutation = useMutation({
    mutationFn: markMissing,
    onSuccess: (missing) => {
      setNotice(`${missing} indexed files are currently missing from disk.`);
      queryClient.invalidateQueries({ queryKey: ["assets"] });
      queryClient.invalidateQueries({ queryKey: ["stats"] });
    },
  });

  const exportMutation = useMutation({
    mutationFn: async () => {
      const outputPath = await save({
        title: "Save dispose review CSV",
        defaultPath: `dispose-${new Date().toISOString().slice(0, 10)}.csv`,
        filters: [{ name: "CSV", extensions: ["csv"] }],
      });
      if (!outputPath) return null;
      return exportReviewList("dispose", outputPath);
    },
    onSuccess: (path) => {
      if (!path) {
        setNotice("Export cancelled. Nothing was deleted.");
        return;
      }
      setNotice(`Exported a safe dispose review CSV. Nothing was deleted. ${path}`);
    },
    onError: (error) => setNotice(errorMessage(error)),
  });

  const resetMutation = useMutation({
    mutationFn: resetLibrary,
    onSuccess: () => {
      setSelectedId(null);
      setActiveView("library");
      setNotice("Shelf index was reset. Original files were not touched.");
      queryClient.invalidateQueries({ queryKey: ["assets"] });
      queryClient.invalidateQueries({ queryKey: ["stats"] });
      queryClient.invalidateQueries({ queryKey: ["duplicate-groups"] });
    },
    onError: (error) => setNotice(errorMessage(error)),
  });

  const cropMutation = useMutation({
    mutationFn: () => {
      setCropProgress(null);
      return bulkCropAssets(filters, cropOutput, {
        top: cropTop,
        right: cropRight,
        bottom: cropBottom,
        left: cropLeft,
        limit: cropLimit,
      });
    },
    onSuccess: (result) => {
      setNotice(`Cropped ${formatCount(result.processed)} images into ${result.output_dir}. Skipped ${formatCount(result.skipped)}.`);
      window.setTimeout(() => setCropProgress(null), 1400);
    },
    onError: (error) => {
      setNotice(errorMessage(error));
      setCropProgress(null);
    },
  });

  const stats = statsQuery.data;
  const activeTags = useMemo(() => stats?.tags.slice(0, 14) ?? [], [stats]);
  const activeYears = useMemo(() => stats?.years.slice(0, 12) ?? [], [stats]);
  const workbenchStyle = {
    "--tile-size": `${tileSize}px`,
    "--preview-width": `${previewWidth}px`,
  } as CSSProperties;

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    void listen<ScanProgress>("scan-progress", (event) => {
      setScanProgress(event.payload);
    }).then((cleanup) => {
      unlisten = cleanup;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    void listen<CropProgress>("crop-progress", (event) => {
      setCropProgress(event.payload);
    }).then((cleanup) => {
      unlisten = cleanup;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  const activeOperation = useMemo(() => {
    if (scanMutation.isPending) {
      const detail = scanProgress ? scanProgressDetail(scanProgress) : "Preparing to index the selected folder.";
      return {
        title: scanProgressTitle(scanProgress),
        detail,
        progress: scanProgressPercent(scanProgress),
      };
    }
    if (digikamMutation.isPending) {
      return {
        title: "Importing digiKam",
        detail: "Reading albums, dates, ratings, and paths from the digiKam database.",
      };
    }
    if (czkawkaMutation.isPending) {
      return {
        title: "Running Czkawka review scan",
        detail: "Finding duplicates or similar media. This is review-only and will not delete files.",
      };
    }
    if (missingMutation.isPending) {
      return {
        title: "Checking missing files",
        detail: "Verifying indexed paths against the mounted drive.",
      };
    }
    if (exportMutation.isPending) {
      return {
        title: "Exporting dispose CSV",
        detail: "Creating a review list. No files are deleted.",
      };
    }
    if (resetMutation.isPending) {
      return {
        title: "Resetting Shelf index",
        detail: "Clearing the local database only. Original files are not touched.",
      };
    }
    if (cropMutation.isPending) {
      return {
        title: "Cropping images",
        detail: cropProgress ? cropProgressDetail(cropProgress) : "Preparing bulk crop output.",
        progress: cropProgressPercent(cropProgress),
      };
    }
    return null;
  }, [
    scanMutation.isPending,
    digikamMutation.isPending,
    czkawkaMutation.isPending,
    missingMutation.isPending,
    exportMutation.isPending,
    resetMutation.isPending,
    scanProgress,
    cropMutation.isPending,
    cropProgress,
  ]);

  function updateFilter<Key extends keyof SearchFilters>(key: Key, value: SearchFilters[Key]) {
    setFilters((current) => ({ ...current, [key]: value, offset: 0 }));
  }

  function chooseYear(year: number) {
    setActiveView("library");
    setFilters((current) => ({
      ...current,
      year: String(year),
      start_date: `${year}-01-01`,
      end_date: `${year}-12-31`,
      offset: 0,
    }));
  }

  function clearDates() {
    setFilters((current) => ({ ...current, year: "", start_date: "", end_date: "", offset: 0 }));
  }

  async function chooseFolder(target: "scan" | "czkawka" | "digikamRoot") {
    const selected = await open({ directory: true, multiple: false });
    if (typeof selected !== "string") return;
    if (target === "scan") {
      setScanPath(selected);
      setCzkawkaPath(selected);
    }
    if (target === "czkawka") setCzkawkaPath(selected);
    if (target === "digikamRoot") setDigikamRoot(selected);
  }

  async function chooseCropOutput() {
    const selected = await open({ directory: true, multiple: false });
    if (typeof selected === "string") setCropOutput(selected);
  }

  async function chooseDigikamDb() {
    const selected = await open({
      directory: false,
      multiple: false,
      filters: [{ name: "SQLite database", extensions: ["db", "sqlite", "sqlite3"] }],
    });
    if (typeof selected === "string") setDigikamDb(selected);
  }

  function mark(decision: Decision) {
    if (!selectedAsset) return;
    decisionMutation.mutate({ assetId: selectedAsset.id, decision });
  }

  function moveSelection(delta: number) {
    if (!assets.length) return;
    const currentIndex = selectedAsset ? assets.findIndex((asset) => asset.id === selectedAsset.id) : -1;
    const nextIndex = Math.min(Math.max(currentIndex + delta, 0), assets.length - 1);
    setSelectedId(assets[nextIndex]?.id ?? null);
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select")) return;
      if (activeView !== "library") return;
      if (event.key === "ArrowRight") {
        event.preventDefault();
        moveSelection(1);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        moveSelection(-1);
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        moveSelection(3);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        moveSelection(-3);
      } else if (event.key.toLowerCase() === "k") {
        event.preventDefault();
        mark("keep");
      } else if (event.key.toLowerCase() === "m") {
        event.preventDefault();
        mark("maybe");
      } else if (event.key.toLowerCase() === "d" || event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        mark("dispose");
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeView, assets, selectedAsset?.id]);

  return (
    <main className="app">
      <aside className="rail">
        <div className="brand">
          <div className="brand-mark"><Archive size={19} /></div>
          <div>
            <h1>Shelf</h1>
            <p>Local photo sorting</p>
          </div>
        </div>

        <section className="tool-panel">
          <div className="panel-title"><HardDrive size={15} /> Library</div>
          <PathPicker
            value={scanPath}
            placeholder="/Volumes/Photos"
            onChange={setScanPath}
            onPick={() => chooseFolder("scan")}
          />
          <button className="primary-action" disabled={!scanPath || scanMutation.isPending} onClick={() => scanMutation.mutate()}>
            <RefreshCw size={15} /> {scanMutation.isPending ? "Indexing" : "Index Folder"}
          </button>
          <InlineProgress active={scanMutation.isPending} label="Indexing selected folder" />
          <button className="subtle-action" onClick={() => missingMutation.mutate()} disabled={missingMutation.isPending}>
            <FileSearch size={15} /> Check Missing
          </button>
          <button
            className="danger-action"
            disabled={resetMutation.isPending}
            onClick={() => {
              if (window.confirm("Reset Shelf's local index? Original photos and videos will not be deleted.")) {
                resetMutation.mutate();
              }
            }}
          >
            <Trash2 size={15} /> Reset Index
          </button>
        </section>

        <section className="tool-panel">
          <div className="panel-title"><Database size={15} /> digiKam Import</div>
          <PathPicker value={digikamDb} placeholder="digikam4.db" onChange={setDigikamDb} onPick={chooseDigikamDb} />
          <PathPicker
            value={digikamRoot}
            placeholder="Mounted photo root for missing files"
            onChange={setDigikamRoot}
            onPick={() => chooseFolder("digikamRoot")}
          />
          <p className="field-help">
            If digiKam imports everything as missing, choose the external drive folder here and import again.
          </p>
          <button className="subtle-action" disabled={!digikamDb || digikamMutation.isPending} onClick={() => digikamMutation.mutate()}>
            <Sparkles size={15} /> {digikamMutation.isPending ? "Importing" : "Import / Refresh"}
          </button>
          <InlineProgress active={digikamMutation.isPending} label="Reading digiKam database" />
        </section>

        <section className="tool-panel">
          <div className="panel-title"><ListChecks size={15} /> Czkawka Review</div>
          <PathPicker
            value={czkawkaPath}
            placeholder="Folder to review"
            onChange={setCzkawkaPath}
            onPick={() => chooseFolder("czkawka")}
          />
          <div className="segmented">
            {[
              ["dup", "Duplicate"],
              ["image", "Similar"],
              ["video", "Video"],
            ].map(([mode, label]) => (
              <button
                key={mode}
                className={czkawkaMode === mode ? "active" : ""}
                onClick={() => setCzkawkaMode(mode)}
              >
                {label}
              </button>
            ))}
          </div>
          <select value={czkawkaSimilarity} onChange={(event) => setCzkawkaSimilarity(event.target.value)}>
            <option>High</option>
            <option>VeryHigh</option>
            <option>Medium</option>
            <option>Small</option>
          </select>
          <button className="subtle-action" disabled={!(czkawkaPath || scanPath) || czkawkaMutation.isPending} onClick={() => czkawkaMutation.mutate()}>
            <Eye size={15} /> {czkawkaMutation.isPending ? "Scanning" : "Run Review Scan"}
          </button>
          <InlineProgress active={czkawkaMutation.isPending} label="Review scan running" />
        </section>

        <section className="tool-panel">
          <div className="panel-title"><Crop size={15} /> Bulk Crop</div>
          <PathPicker
            value={cropOutput}
            placeholder="Output folder for cropped copies"
            onChange={setCropOutput}
            onPick={chooseCropOutput}
          />
          <div className="crop-grid">
            <label>
              <span>Top</span>
              <input type="number" min="0" max="90" value={cropTop} onChange={(event) => setCropTop(Number(event.target.value))} />
            </label>
            <label>
              <span>Bottom</span>
              <input type="number" min="0" max="90" value={cropBottom} onChange={(event) => setCropBottom(Number(event.target.value))} />
            </label>
            <label>
              <span>Left</span>
              <input type="number" min="0" max="90" value={cropLeft} onChange={(event) => setCropLeft(Number(event.target.value))} />
            </label>
            <label>
              <span>Right</span>
              <input type="number" min="0" max="90" value={cropRight} onChange={(event) => setCropRight(Number(event.target.value))} />
            </label>
          </div>
          <label className="single-field">
            <span>Limit</span>
            <input type="number" min="1" max="5000" value={cropLimit} onChange={(event) => setCropLimit(Number(event.target.value))} />
          </label>
          <p className="field-help">Crops current filtered photos into copies. Values are percent trimmed from each edge.</p>
          <button className="subtle-action" disabled={!cropOutput || cropMutation.isPending} onClick={() => cropMutation.mutate()}>
            <Crop size={15} /> {cropMutation.isPending ? "Cropping" : "Crop Filtered"}
          </button>
          <InlineProgress active={cropMutation.isPending} label="Cropping filtered images" />
        </section>

        <div className="notice">{notice}</div>
      </aside>

      <section className="main-stage">
        {activeOperation ? <OperationBanner operation={activeOperation} /> : null}
        {recentDecision ? <DecisionToast event={recentDecision} /> : null}
        <header className="command-bar">
          <div className="search-box">
            <Search size={17} />
            <input
              value={filters.q}
              placeholder="Search filenames, folders, devices, people, events"
              onChange={(event) => updateFilter("q", event.target.value)}
            />
          </div>
          <button className="subtle-action compact" onClick={() => exportMutation.mutate()} disabled={exportMutation.isPending}>
            <Trash2 size={15} /> Export Dispose CSV
          </button>
        </header>

        <section className="metrics">
          <Metric label="Total" value={stats?.total ?? 0} />
          <Metric label="Unreviewed" value={stats?.unreviewed ?? 0} />
          <Metric label="Keep" value={stats?.keep ?? 0} tone="keep" />
          <Metric label="Maybe" value={stats?.maybe ?? 0} tone="maybe" />
          <Metric label="Dispose" value={stats?.dispose ?? 0} tone="dispose" />
          <Metric label="Year mismatch" value={stats?.mismatches ?? 0} />
        </section>

        <section className="filters">
          <select value={filters.decision} onChange={(event) => updateFilter("decision", event.target.value as SearchFilters["decision"])}>
            <option value="all">All decisions</option>
            <option value="">Unreviewed</option>
            <option value="keep">Keep</option>
            <option value="maybe">Maybe</option>
            <option value="dispose">Dispose</option>
          </select>
          <select value={filters.kind} onChange={(event) => updateFilter("kind", event.target.value as SearchFilters["kind"])}>
            <option value="all">Photos + videos</option>
            <option value="image">Photos</option>
            <option value="video">Videos</option>
          </select>
          <input
            type="date"
            value={filters.start_date}
            aria-label="Start date"
            onChange={(event) => {
              updateFilter("start_date", event.target.value);
              updateFilter("year", "");
            }}
          />
          <input
            type="date"
            value={filters.end_date}
            aria-label="End date"
            onChange={(event) => {
              updateFilter("end_date", event.target.value);
              updateFilter("year", "");
            }}
          />
          <input value={filters.device} placeholder="Device" onChange={(event) => updateFilter("device", event.target.value)} />
          <input value={filters.folder} placeholder="Folder contains" onChange={(event) => updateFilter("folder", event.target.value)} />
          <label className="check-filter">
            <input
              type="checkbox"
              checked={filters.year_mismatch}
              onChange={(event) => updateFilter("year_mismatch", event.target.checked)}
            />
            <span>Messy years</span>
          </label>
          <label className="check-filter">
            <input
              type="checkbox"
              checked={filters.show_missing}
              onChange={(event) => updateFilter("show_missing", event.target.checked)}
            />
            <span>Show missing</span>
          </label>
        </section>

        <div className="date-strip">
          <button className={!filters.start_date && !filters.end_date ? "active" : ""} onClick={clearDates}>
            All dates
          </button>
          {activeYears.map((row) =>
            row.year ? (
              <button key={row.year} className={filters.year === String(row.year) ? "active" : ""} onClick={() => chooseYear(row.year!)}>
                {row.year}
                <span>{formatCount(row.count)}</span>
              </button>
            ) : null,
          )}
        </div>

        <div className="tag-strip">
          <button className={filters.tag === "" ? "active" : ""} onClick={() => updateFilter("tag", "")}>
            All tags
          </button>
          {activeTags.map((tag) => (
            <button
              key={`${tag.category}:${tag.name}`}
              className={filters.tag === tag.name ? "active" : ""}
              onClick={() => updateFilter("tag", tag.name)}
            >
              {tag.name} <span>{tag.count}</span>
            </button>
          ))}
        </div>

        <div className="view-tabs">
          <button className={activeView === "library" ? "active" : ""} onClick={() => setActiveView("library")}>
            Library
          </button>
          <button className={activeView === "duplicates" ? "active" : ""} onClick={() => setActiveView("duplicates")}>
            Duplicates <span>{formatCount(duplicateGroupsQuery.data?.length ?? 0)}</span>
          </button>
        </div>

        {activeView === "library" ? (
          <section className="workbench" style={workbenchStyle}>
            <div className="gallery-wrap">
              <div className="gallery-head">
                <div>
                  <strong>{formatCount(assetsQuery.data?.total ?? 0)} files</strong>
                <span>
                  {assetsQuery.isFetching
                    ? "Refreshing"
                    : "Arrow keys move. K keeps, M marks maybe, D/Delete marks dispose. Nothing is deleted."}
                </span>
                </div>
                <ViewControls
                  tileSize={tileSize}
                  previewWidth={previewWidth}
                  onTileSize={setTileSize}
                  onPreviewWidth={setPreviewWidth}
                />
                <div className="review-buttons">
                  <button className="decision keep" onClick={() => mark("keep")} disabled={!selectedAsset}>
                    <Check size={15} /> Keep
                  </button>
                  <button className="decision maybe" onClick={() => mark("maybe")} disabled={!selectedAsset}>
                    <MoreHorizontal size={15} /> Maybe
                  </button>
                  <button className="decision dispose" onClick={() => mark("dispose")} disabled={!selectedAsset}>
                    <Trash2 size={15} /> Dispose
                  </button>
                </div>
              </div>
              <Gallery
                assets={assets}
                selectedId={selectedAsset?.id ?? null}
                recentDecisionId={recentDecision?.id ?? null}
                onSelect={setSelectedId}
              />
            </div>
            <Inspector asset={selectedAsset} onMark={mark} />
          </section>
        ) : (
          <DuplicateReview
            groups={duplicateGroupsQuery.data ?? []}
            loading={duplicateGroupsQuery.isLoading || duplicateGroupsQuery.isFetching}
            onMark={(assetId, decision) => decisionMutation.mutate({ assetId, decision })}
          />
        )}
      </section>
    </main>
  );
}

function PathPicker({
  value,
  placeholder,
  onChange,
  onPick,
}: {
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  onPick: () => void;
}) {
  return (
    <div className="path-picker">
      <input value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
      <button onClick={onPick} aria-label="Choose path"><FolderOpen size={15} /></button>
    </div>
  );
}

function InlineProgress({ active, label }: { active: boolean; label: string }) {
  if (!active) return null;
  return (
    <div className="inline-progress">
      <ProgressTrack />
      <p>{label}</p>
    </div>
  );
}

function ProgressTrack({ progress }: { progress?: number | null }) {
  const determinate = typeof progress === "number";
  return (
    <div className={`progress-track ${determinate ? "determinate" : ""}`}>
      <span style={determinate ? { width: `${Math.max(0, Math.min(100, progress))}%` } : undefined} />
    </div>
  );
}

function OperationBanner({
  operation,
}: {
  operation: {
    title: string;
    detail: string;
    progress?: number | null;
  };
}) {
  return (
    <div className="operation-banner">
      <div className="operation-icon"><RefreshCw size={17} /></div>
      <div>
        <strong>{operation.title}</strong>
        <p>{operation.detail}</p>
      </div>
      <ProgressTrack progress={operation.progress} />
    </div>
  );
}

function ViewControls({
  tileSize,
  previewWidth,
  onTileSize,
  onPreviewWidth,
}: {
  tileSize: number;
  previewWidth: number;
  onTileSize: (value: number) => void;
  onPreviewWidth: (value: number) => void;
}) {
  return (
    <div className="view-controls" aria-label="View sizing controls">
      <label>
        <span>Tiles</span>
        <input
          type="range"
          min="220"
          max="380"
          step="20"
          value={tileSize}
          onChange={(event) => onTileSize(Number(event.target.value))}
        />
      </label>
      <label>
        <span>Preview</span>
        <input
          type="range"
          min="320"
          max="680"
          step="20"
          value={previewWidth}
          onChange={(event) => onPreviewWidth(Number(event.target.value))}
        />
      </label>
    </div>
  );
}

function Metric({ label, value, tone }: { label: string; value: number; tone?: Decision }) {
  return (
    <div className={`metric ${tone ?? ""}`}>
      <span>{label}</span>
      <strong>{formatCount(value)}</strong>
    </div>
  );
}

function DuplicateReview({
  groups,
  loading,
  onMark,
}: {
  groups: DuplicateGroup[];
  loading: boolean;
  onMark: (assetId: number, decision: Decision) => void;
}) {
  if (loading) {
    return (
      <section className="duplicate-review empty-state">
        <RefreshCw size={30} />
        <h2>Loading duplicate groups</h2>
        <p>Reading the latest Czkawka report and matching it to indexed media.</p>
      </section>
    );
  }

  if (!groups.length) {
    return (
      <section className="duplicate-review empty-state">
        <ListChecks size={32} />
        <h2>No duplicate groups yet</h2>
        <p>Run a Czkawka duplicate or similar scan, then compare files here.</p>
      </section>
    );
  }

  return (
    <section className="duplicate-review">
      <div className="duplicate-head">
        <div>
          <strong>{formatCount(groups.length)} review groups</strong>
          <span>Compare first, then mark the copy you do not want as Dispose. Nothing is deleted here.</span>
        </div>
      </div>
      <div className="duplicate-list">
        {groups.map((group) => (
          <article key={group.id} className="duplicate-group">
            <header>
              <div>
                <strong>{group.label}</strong>
                <span>
                  {group.items.length} files
                  {group.size_bytes ? ` · ${formatBytes(group.size_bytes)}` : ""}
                </span>
              </div>
            </header>
            <div className="duplicate-items">
              {group.items.map((asset) => (
                <DuplicateItem key={asset.id} asset={asset} onMark={onMark} />
              ))}
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

function DuplicateItem({
  asset,
  onMark,
}: {
  asset: Asset;
  onMark: (assetId: number, decision: Decision) => void;
}) {
  return (
    <div className="duplicate-item" data-decision={asset.decision}>
      <div className="duplicate-preview">
        <MediaPreview asset={asset} alt={asset.name} />
        {asset.missing ? <span className="missing-badge">Missing</span> : null}
      </div>
      <div className="duplicate-copy">
        <strong>{asset.name}</strong>
        <span>{asset.folder}</span>
        <div className="duplicate-facts">
          <span>{formatDate(asset.date_taken)}</span>
          <span>{formatBytes(asset.size)}</span>
          <span>{asset.width && asset.height ? `${asset.width} x ${asset.height}` : asset.ext.toUpperCase()}</span>
        </div>
      </div>
      <div className="duplicate-actions">
        <button className="decision keep" onClick={() => onMark(asset.id, "keep")}>
          <Check size={14} /> Keep
        </button>
        <button className="decision dispose" onClick={() => onMark(asset.id, "dispose")}>
          <Trash2 size={14} /> Dispose
        </button>
      </div>
    </div>
  );
}

function Gallery({
  assets,
  selectedId,
  recentDecisionId,
  onSelect,
}: {
  assets: Asset[];
  selectedId: number | null;
  recentDecisionId: number | null;
  onSelect: (id: number) => void;
}) {
  if (!assets.length) {
    return (
      <div className="empty-state">
        <ImageIcon size={32} />
        <h2>No files in this view</h2>
        <p>Index a folder, clear filters, or import your digiKam library.</p>
      </div>
    );
  }

  return (
    <div className="gallery-grid">
      {assets.map((asset) => (
        <AssetCard
          key={asset.id}
          asset={asset}
          selected={selectedId === asset.id}
          justMarked={recentDecisionId === asset.id}
          onSelect={() => onSelect(asset.id)}
        />
      ))}
    </div>
  );
}

function AssetCard({
  asset,
  selected,
  justMarked,
  onSelect,
}: {
  asset: Asset;
  selected: boolean;
  justMarked: boolean;
  onSelect: () => void;
}) {
  const [failedPreview, setFailedPreview] = useState(false);
  const decisionLabel = asset.decision ? decisionLabelFor(asset.decision) : "";

  return (
    <button
      className={`asset-card ${selected ? "selected" : ""} ${justMarked ? "just-marked" : ""}`}
      data-decision={asset.decision}
      data-decision-label={decisionLabel}
      onClick={onSelect}
    >
      <div className="thumb">
        {asset.missing ? (
          <div className="thumb-fallback missing-fallback">
            <AlertTriangle size={26} />
            <span>missing</span>
          </div>
        ) : failedPreview ? (
          <div className="thumb-fallback">
            {asset.kind === "video" ? <Video size={26} /> : <ImageIcon size={26} />}
            <span>{asset.ext || asset.kind}</span>
          </div>
        ) : asset.kind === "video" ? (
          <>
            <div className="thumb-fallback video-fallback">
              <Video size={28} />
              <span>{asset.ext || "video"}</span>
            </div>
            <span className="media-badge">
              <Video size={13} /> Video
            </span>
          </>
        ) : (
          <img src={mediaSrc(asset)} alt="" loading="lazy" decoding="async" onError={() => setFailedPreview(true)} />
        )}
        {asset.decision ? <span className="decision-sticker">{decisionLabel}</span> : null}
      </div>
      <div className="asset-caption">
        <strong>{asset.name}</strong>
        <span>{formatDate(asset.date_taken)}</span>
      </div>
    </button>
  );
}

function MediaPreview({ asset, alt = "" }: { asset: Asset; alt?: string }) {
  const [failedPreview, setFailedPreview] = useState(false);
  useEffect(() => {
    setFailedPreview(false);
  }, [asset.id]);
  if (asset.missing) {
    return (
      <div className="thumb-fallback missing-fallback">
        <AlertTriangle size={28} />
        <span>missing</span>
      </div>
    );
  }
  if (failedPreview) {
    return (
      <div className="thumb-fallback">
        {asset.kind === "video" ? <Video size={28} /> : <ImageIcon size={28} />}
        <span>{asset.ext || asset.kind}</span>
      </div>
    );
  }
  if (asset.kind === "video") {
    return <video src={mediaSrc(asset)} controls onError={() => setFailedPreview(true)} />;
  }
  return <img src={mediaSrc(asset)} alt={alt} loading="lazy" decoding="async" onError={() => setFailedPreview(true)} />;
}

function DecisionToast({
  event,
}: {
  event: {
    id: number;
    name: string;
    decision: Decision;
    nonce: number;
  };
}) {
  return (
    <div key={event.nonce} className={`decision-toast ${event.decision}`}>
      <span>{decisionIcon(event.decision)}</span>
      <div>
        <strong>{decisionCopy(event.decision)}</strong>
        <p>{event.name}</p>
      </div>
    </div>
  );
}

function Inspector({ asset, onMark }: { asset: Asset | null; onMark: (decision: Decision) => void }) {
  const queryClient = useQueryClient();
  const [tagDraft, setTagDraft] = useState("");

  useEffect(() => {
    setTagDraft(asset?.tags.map(formatTag).join(", ") ?? "");
  }, [asset?.id]);

  const tagMutation = useMutation({
    mutationFn: () => (asset ? setTags(asset.id, parseTags(tagDraft)) : Promise.resolve(null)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["assets"] });
      queryClient.invalidateQueries({ queryKey: ["stats"] });
    },
  });

  if (!asset) {
    return (
      <aside className="inspector empty-inspector">
        <Info size={26} />
        <h2>Select a file</h2>
        <p>The inspector will show review controls, tags, metadata, and Finder actions.</p>
      </aside>
    );
  }

  return (
    <aside className="inspector">
      <div className="large-preview">
        <MediaPreview asset={asset} alt={asset.name} />
      </div>

      <div className="inspector-title">
        <div>
          <h2>{asset.name}</h2>
          <p>{asset.folder}</p>
        </div>
        <span className={`status-pill ${asset.decision || "unreviewed"}`}>{asset.decision || "unreviewed"}</span>
      </div>

      <div className="safety-note">
        <AlertTriangle size={15} />
        <span>
          {asset.missing
            ? "This indexed file is missing from disk. Choose the correct mounted root or re-index the drive."
            : "Dispose marks this file for review/export only. It does not delete the original."}
        </span>
      </div>

      <div className="inspector-actions">
        <button className="decision keep" onClick={() => onMark("keep")}><Check size={15} /> Keep</button>
        <button className="decision maybe" onClick={() => onMark("maybe")}><MoreHorizontal size={15} /> Maybe</button>
        <button className="decision dispose" onClick={() => onMark("dispose")}><Trash2 size={15} /> Dispose</button>
      </div>

      <div className="metadata-grid">
        <Fact label="Date" value={formatDate(asset.date_taken)} />
        <Fact label="Device" value={[asset.device_make, asset.device_model].filter(Boolean).join(" ") || "Unknown"} />
        <Fact label="Size" value={formatBytes(asset.size)} />
        <Fact label="Dimensions" value={asset.width && asset.height ? `${asset.width} x ${asset.height}` : "Unknown"} />
        <Fact label="Folder year" value={asset.folder_year?.toString() ?? "None"} />
        <Fact label="Source" value={asset.source} />
      </div>

      <section className="tag-editor">
        <div className="panel-title"><Tags size={15} /> Tags</div>
        <input value={tagDraft} onChange={(event) => setTagDraft(event.target.value)} placeholder="people:Mom, event:Eid, scanned" />
        <button className="subtle-action" onClick={() => tagMutation.mutate()} disabled={tagMutation.isPending}>
          Save Tags
        </button>
      </section>

      <div className="file-actions">
        <button onClick={() => revealAsset(asset.id)}><FolderOpen size={15} /> Reveal</button>
        <button onClick={() => openAsset(asset.id)}><ExternalLink size={15} /> Open</button>
      </div>
    </aside>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function parseTags(value: string): AssetTag[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const split = item.indexOf(":");
      if (split > 0) {
        return {
          category: item.slice(0, split).trim().toLowerCase(),
          name: item.slice(split + 1).trim(),
        };
      }
      return { category: "tag", name: item };
    })
    .filter((tag) => tag.name);
}

function formatTag(tag: AssetTag) {
  return tag.category && tag.category !== "tag" ? `${tag.category}:${tag.name}` : tag.name;
}

function nextAssetId(assets: Asset[], currentId: number) {
  const index = assets.findIndex((asset) => asset.id === currentId);
  return assets[Math.min(index + 1, assets.length - 1)]?.id ?? currentId;
}

function decisionLabelFor(decision: Decision) {
  if (decision === "keep") return "Keep";
  if (decision === "maybe") return "Maybe";
  if (decision === "dispose") return "Dispose";
  return "";
}

function decisionCopy(decision: Decision) {
  if (decision === "keep") return "Kept";
  if (decision === "maybe") return "Marked maybe";
  if (decision === "dispose") return "Marked dispose";
  return "Cleared";
}

function decisionIcon(decision: Decision) {
  if (decision === "keep") return "OK";
  if (decision === "maybe") return "?";
  if (decision === "dispose") return "X";
  return "-";
}

function digikamImportMessage(result: { imported: number; tagged: number; missing: number }) {
  if (result.imported > 0 && result.missing === result.imported) {
    return `Imported ${formatCount(result.imported)} digiKam rows, but all are missing. Choose the external drive folder in "Mounted photo root" and import again so paths line up.`;
  }
  if (result.missing > 0) {
    return `Imported ${formatCount(result.imported)} digiKam rows with ${formatCount(result.tagged)} tags. ${formatCount(result.missing)} files are missing; use Mounted photo root if paths moved.`;
  }
  return `Imported ${formatCount(result.imported)} digiKam rows with ${formatCount(result.tagged)} tags.`;
}

function formatCount(value: number) {
  return new Intl.NumberFormat("en-US-u-nu-latn").format(value);
}

function scanProgressTitle(progress: ScanProgress | null) {
  if (!progress) return "Indexing folder";
  if (progress.phase === "counting") return "Counting media files";
  if (progress.phase === "metadata") return "Reading EXIF metadata";
  if (progress.phase === "done") return "Index complete";
  return "Indexing media files";
}

function scanProgressDetail(progress: ScanProgress) {
  const current = formatCount(progress.current);
  const total = progress.total ? formatCount(progress.total) : null;
  const count = total ? `${current} / ${total}` : `${current} found`;
  const stats = `${formatCount(progress.inserted)} new, ${formatCount(progress.updated)} updated, ${formatCount(progress.skipped)} skipped`;
  if (progress.phase === "counting") {
    return `${count}. Finding photos and videos before indexing.`;
  }
  if (progress.phase === "metadata") {
    return `${count} metadata reads. ${formatCount(progress.metadata_queued)} files queued for EXIF repair.`;
  }
  return `${count}. ${stats}.`;
}

function scanProgressPercent(progress: ScanProgress | null) {
  if (!progress?.total || progress.total <= 0) return null;
  return (progress.current / progress.total) * 100;
}

function cropProgressDetail(progress: CropProgress) {
  return `${formatCount(progress.current)} / ${formatCount(progress.total)} checked. ${formatCount(progress.processed)} cropped, ${formatCount(progress.skipped)} skipped.`;
}

function cropProgressPercent(progress: CropProgress | null) {
  if (!progress?.total || progress.total <= 0) return null;
  return (progress.current / progress.total) * 100;
}

function formatDate(value: string | null) {
  if (!value) return "No date";
  const normalized = normalizeDigits(value);
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return normalized.slice(0, 16);
  return new Intl.DateTimeFormat("en-US-u-nu-latn", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function normalizeDigits(value: string) {
  const digits: Record<string, string> = {
    "٠": "0",
    "۰": "0",
    "١": "1",
    "۱": "1",
    "٢": "2",
    "۲": "2",
    "٣": "3",
    "۳": "3",
    "٤": "4",
    "۴": "4",
    "٥": "5",
    "۵": "5",
    "٦": "6",
    "۶": "6",
    "٧": "7",
    "۷": "7",
    "٨": "8",
    "۸": "8",
    "٩": "9",
    "۹": "9",
  };
  return value.replace(/[٠-٩۰-۹]/g, (digit) => digits[digit] ?? digit);
}

function formatBytes(value: number) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let unit = 0;
  while (size > 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(unit ? 1 : 0)} ${units[unit]}`;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
