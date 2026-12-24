import React, { useEffect, useRef, useState } from 'react';
import { Download, Plus, Trash2, Image as ImageIcon } from 'lucide-react';
import { StageRecord } from '../types/fnf';
import { makeId } from '../lib/fnfParser';
import { getAsset, getAssetObjectUrl, saveAsset } from '../lib/storage';
import { triggerDownload } from '../lib/modArchive';
import {
  buildStageTemplateJson,
  buildStageTemplateLua,
  computeStageLayoutFromImage,
  ImageDimensions,
  measureImageBlob,
  slugifyStageName,
} from '../lib/stageTemplate';

interface StageStudioProps {
  modId: string;
  stages: StageRecord[];
  songCount?: number;
  onSaveStages: (next: StageRecord[]) => void;
  onApplyToAllSongs?: (stageId: string) => void;
  onToast: (message: string, tone?: 'ok' | 'error') => void;
}

export const StageStudio: React.FC<StageStudioProps> = ({
  modId,
  stages,
  songCount = 0,
  onSaveStages,
  onApplyToAllSongs,
  onToast,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(stages[0]?.id || null);
  const [bgUrl, setBgUrl] = useState<string | null>(null);
  const [bgDims, setBgDims] = useState<ImageDimensions | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const dragWhoRef = useRef<'opponent' | 'player' | 'gf' | null>(null);

  const active = stages.find((s) => s.id === selectedId) || stages[0] || null;
  const gfX = active?.gfXRatio ?? 0.5;
  const gfY = active?.gfYRatio ?? 0.78;

  const updateMarkerFromPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const who = dragWhoRef.current;
    const box = previewRef.current;
    if (!who || !box || !active) return;
    const rect = box.getBoundingClientRect();
    const rx = Math.max(0.05, Math.min(0.95, (e.clientX - rect.left) / rect.width));
    const ry = Math.max(0.2, Math.min(0.98, (e.clientY - rect.top) / rect.height));
    if (who === 'opponent') {
      updateActive({
        opponentXRatio: Number(rx.toFixed(3)),
        opponentYRatio: Number(ry.toFixed(3)),
      });
    } else if (who === 'gf') {
      updateActive({
        gfXRatio: Number(rx.toFixed(3)),
        gfYRatio: Number(ry.toFixed(3)),
      });
    } else {
      updateActive({
        playerXRatio: Number(rx.toFixed(3)),
        playerYRatio: Number(ry.toFixed(3)),
      });
    }
  };

  useEffect(() => {
    let cancelled = false;
    setBgDims(null);
    getAssetObjectUrl(active?.bgAssetId).then((url) => {
      if (!cancelled) setBgUrl(url);
    });
    if (active?.bgAssetId) {
      getAsset(active.bgAssetId)
        .then((asset) => (asset ? measureImageBlob(asset.blob) : null))
        .then((dims) => {
          if (!cancelled) setBgDims(dims);
        })
        .catch(() => {
          if (!cancelled) setBgDims(null);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [active?.bgAssetId]);

  const createStage = () => {
    const stage: StageRecord = {
      id: makeId('stage'),
      name: `Stage ${stages.length + 1}`,
      cameraZoom: 1,
      bgTint: '#0d0e12',
      scrimOpacity: 0.3,
      floorYRatio: 0.82,
      playerXRatio: 0.74,
      playerYRatio: 0.84,
      opponentXRatio: 0.26,
      opponentYRatio: 0.84,
      gfXRatio: 0.5,
      gfYRatio: 0.78,
      updatedAt: Date.now(),
    };
    const next = [...stages, stage];
    onSaveStages(next);
    setSelectedId(stage.id);
    onToast(`Created ${stage.name}`);
  };

  const updateActive = (patch: Partial<StageRecord>) => {
    if (!active) return;
    onSaveStages(
      stages.map((s) => (s.id === active.id ? { ...s, ...patch, updatedAt: Date.now() } : s))
    );
  };

  const handleUploadBg = async (file?: File) => {
    if (!file || !active) return;
    const saved = await saveAsset(modId, file, file.name, file.type || 'image/png');
    const dims = await measureImageBlob(file);
    setBgDims(dims);

    const hasExistingDefs = Boolean(active.jsonFileName || active.luaFileName);
    const stageSlug = slugifyStageName(active.name || file.name.replace(/\.(png|jpg|jpeg|webp)$/i, ''));
    const patch: Partial<StageRecord> = {
      bgAssetId: saved.id,
      bgFileName: file.name,
    };

    if (!hasExistingDefs) {
      Object.assign(patch, computeStageLayoutFromImage(dims));
      patch.jsonFileName = `${stageSlug}.json`;
      patch.luaFileName = `${stageSlug}.lua`;
      onToast(
        dims
          ? `Imported ${file.name} (${dims.width}×${dims.height}) & generated template JSON/Lua`
          : `Imported ${file.name} & generated template JSON/Lua`
      );
    } else {
      onToast(`Imported background: ${file.name}`);
    }
    updateActive(patch);
  };

  const downloadStageJson = () => {
    if (!active) return;
    const slug = slugifyStageName(active.name);
    const json = buildStageTemplateJson(active, bgDims);
    triggerDownload(new Blob([json], { type: 'application/json' }), active.jsonFileName || `${slug}.json`);
    onToast(`Downloaded ${active.jsonFileName || `${slug}.json`}`);
  };

  const downloadStageLua = () => {
    if (!active) return;
    const slug = slugifyStageName(active.name);
    const lua = buildStageTemplateLua(active, bgDims);
    triggerDownload(new Blob([lua], { type: 'text/plain' }), active.luaFileName || `${slug}.lua`);
    onToast(`Downloaded ${active.luaFileName || `${slug}.lua`}`);
  };

  const removeStage = (id: string) => {
    const next = stages.filter((s) => s.id !== id);
    onSaveStages(next);
    setSelectedId(next[0]?.id || null);
    onToast('Stage deleted.');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold tracking-tight">Stages &amp; Backgrounds</h2>
          <p className="text-sm text-[#939aab] mt-0.5">
            Upload custom stage art and adjust performer framing and camera zoom.
          </p>
        </div>
        <button
          onClick={createStage}
          className="min-h-[44px] px-4 py-2 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-sm font-semibold flex items-center gap-2 whitespace-nowrap"
        >
          <Plus className="w-4 h-4" />
          New Stage
        </button>
      </div>

      {stages.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#373c4b] bg-[#15171e]/60 px-6 py-14 text-center">
          <p className="font-display text-lg font-semibold">No custom stages yet</p>
          <p className="text-sm text-[#939aab] mt-1 max-w-md mx-auto">
            By default songs use the clean dark studio stage grid. Add a stage to import your own background art.
          </p>
          <button
            onClick={createStage}
            className="mt-5 min-h-[44px] px-4 py-2 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-sm font-medium inline-flex items-center gap-2"
          >
            <Plus className="w-4 h-4" />
            Create First Stage
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-3 space-y-2">
            {stages.map((st) => (
              <div
                key={st.id}
                onClick={() => setSelectedId(st.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') setSelectedId(st.id);
                }}
                className={`p-3.5 rounded-xl border cursor-pointer flex items-center justify-between gap-2 ${
                  active?.id === st.id
                    ? 'bg-[#1c1f29] border-[#ff4655]'
                    : 'bg-[#15171e] border-[#272b36] hover:border-[#373c4b]'
                }`}
              >
                <div className="min-w-0">
                  <div className="text-sm font-semibold truncate">{st.name}</div>
                  <div className="text-xs text-[#939aab] mt-0.5 truncate">
                    {st.bgFileName || 'Default grid'}
                    {(st.jsonFileName || st.luaFileName) && (
                      <span className="font-mono text-[#06b6d4]">
                        {' '}
                        · {[st.jsonFileName ? 'JSON' : '', st.luaFileName ? 'LUA' : ''].filter(Boolean).join('+')}
                      </span>
                    )}
                  </div>
                </div>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    removeStage(st.id);
                  }}
                  aria-label={`Delete ${st.name}`}
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-[#939aab] hover:text-[#f43f5e]"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>

          {active && (
            <div className="lg:col-span-9 space-y-5">
              {/* Visual Preview (drag Opp or Player markers to place X & Y) */}
              <div
                ref={previewRef}
                onPointerMove={updateMarkerFromPointer}
                onPointerUp={() => {
                  dragWhoRef.current = null;
                }}
                onPointerCancel={() => {
                  dragWhoRef.current = null;
                }}
                className="relative aspect-video rounded-2xl border border-[#272b36] overflow-hidden bg-[#0d0e12] touch-canvas"
              >
                {bgUrl ? (
                  <img
                    src={bgUrl}
                    alt={active.name}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover pointer-events-none"
                    style={{ transform: `scale(${active.cameraZoom})` }}
                  />
                ) : (
                  <div
                    className="w-full h-full flex items-center justify-center text-sm text-[#687082] pointer-events-none"
                    style={{ backgroundColor: active.bgTint }}
                  >
                    No background image imported
                  </div>
                )}
                <div
                  className="absolute inset-0 pointer-events-none"
                  style={{ backgroundColor: `rgba(10,12,16,${active.scrimOpacity})` }}
                />

                {/* Draggable GF marker (behind Opponent & Player) */}
                <button
                  type="button"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    dragWhoRef.current = 'gf';
                    previewRef.current?.setPointerCapture?.(e.pointerId);
                  }}
                  aria-label="Drag girlfriend position"
                  className="absolute -translate-x-1/2 -translate-y-full text-center cursor-grab active:cursor-grabbing"
                  style={{ left: `${gfX * 100}%`, top: `${gfY * 100}%` }}
                >
                  <div className="w-10 h-20 rounded-xl border-2 border-[#ec4899] bg-[#ec4899]/25 hover:bg-[#ec4899]/35 mx-auto transition-colors" />
                  <span className="text-[10px] font-mono text-white/95">
                    GF ({Math.round(gfX * 100)}%, {Math.round(gfY * 100)}%)
                  </span>
                </button>

                {/* Draggable Opponent marker */}
                <button
                  type="button"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    dragWhoRef.current = 'opponent';
                    previewRef.current?.setPointerCapture?.(e.pointerId);
                  }}
                  aria-label="Drag opponent position"
                  className="absolute -translate-x-1/2 -translate-y-full text-center cursor-grab active:cursor-grabbing"
                  style={{ left: `${active.opponentXRatio * 100}%`, top: `${active.opponentYRatio * 100}%` }}
                >
                  <div className="w-12 h-24 rounded-xl border-2 border-[#a855f7] bg-[#a855f7]/25 hover:bg-[#a855f7]/35 mx-auto transition-colors" />
                  <span className="text-[10px] font-mono text-white/95">
                    Opp ({Math.round(active.opponentXRatio * 100)}%, {Math.round(active.opponentYRatio * 100)}%)
                  </span>
                </button>

                {/* Draggable Player marker */}
                <button
                  type="button"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    dragWhoRef.current = 'player';
                    previewRef.current?.setPointerCapture?.(e.pointerId);
                  }}
                  aria-label="Drag player position"
                  className="absolute -translate-x-1/2 -translate-y-full text-center cursor-grab active:cursor-grabbing"
                  style={{ left: `${active.playerXRatio * 100}%`, top: `${active.playerYRatio * 100}%` }}
                >
                  <div className="w-12 h-24 rounded-xl border-2 border-[#06b6d4] bg-[#06b6d4]/25 hover:bg-[#06b6d4]/35 mx-auto transition-colors" />
                  <span className="text-[10px] font-mono text-white/95">
                    Player ({Math.round(active.playerXRatio * 100)}%, {Math.round(active.playerYRatio * 100)}%)
                  </span>
                </button>
              </div>

              <div className="rounded-2xl border border-[#272b36] bg-[#15171e] p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="block">
                  <span className="text-xs text-[#939aab]">Stage Name</span>
                  <input
                    type="text"
                    value={active.name}
                    onChange={(e) => updateActive({ name: e.target.value })}
                    className="mt-1 w-full px-3 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm"
                  />
                </label>

                <div className="flex items-end gap-2">
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      handleUploadBg(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                  <button
                    onClick={() => fileRef.current?.click()}
                    className="flex-1 min-h-[44px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium flex items-center justify-center gap-2 min-w-0"
                  >
                    <ImageIcon className="w-4 h-4 text-[#ff4655] shrink-0" />
                    <span className="truncate">{active.bgFileName || 'Import Background Image'}</span>
                  </button>
                  {onApplyToAllSongs && songCount > 0 && (
                    <button
                      onClick={() => onApplyToAllSongs(active.id)}
                      className="min-h-[44px] px-3 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-medium whitespace-nowrap shrink-0"
                    >
                      Use on All Songs
                    </button>
                  )}
                </div>

                <label className="block">
                  <span className="text-xs text-[#939aab] flex justify-between">
                    <span>Camera Zoom</span>
                    <span className="font-mono tabular-nums">{active.cameraZoom.toFixed(2)}x</span>
                  </span>
                  <input
                    type="range"
                    min={0.8}
                    max={1.8}
                    step={0.05}
                    value={active.cameraZoom}
                    onChange={(e) => updateActive({ cameraZoom: Number(e.target.value) })}
                    className="mt-2 w-full accent-[#ff4655]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs text-[#939aab] flex justify-between">
                    <span>Darken Overlay</span>
                    <span className="font-mono tabular-nums">{Math.round(active.scrimOpacity * 100)}%</span>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={0.75}
                    step={0.05}
                    value={active.scrimOpacity}
                    onChange={(e) => updateActive({ scrimOpacity: Number(e.target.value) })}
                    className="mt-2 w-full accent-[#ff4655]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs text-[#939aab] flex justify-between">
                    <span>Opponent X</span>
                    <span className="font-mono tabular-nums">{Math.round(active.opponentXRatio * 100)}%</span>
                  </span>
                  <input
                    type="range"
                    min={0.05}
                    max={0.95}
                    step={0.01}
                    value={active.opponentXRatio}
                    onChange={(e) => updateActive({ opponentXRatio: Number(e.target.value) })}
                    className="mt-2 w-full accent-[#a855f7]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs text-[#939aab] flex justify-between">
                    <span>Opponent Y</span>
                    <span className="font-mono tabular-nums">{Math.round(active.opponentYRatio * 100)}%</span>
                  </span>
                  <input
                    type="range"
                    min={0.2}
                    max={0.98}
                    step={0.01}
                    value={active.opponentYRatio}
                    onChange={(e) => updateActive({ opponentYRatio: Number(e.target.value) })}
                    className="mt-2 w-full accent-[#a855f7]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs text-[#939aab] flex justify-between">
                    <span>Player X</span>
                    <span className="font-mono tabular-nums">{Math.round(active.playerXRatio * 100)}%</span>
                  </span>
                  <input
                    type="range"
                    min={0.05}
                    max={0.95}
                    step={0.01}
                    value={active.playerXRatio}
                    onChange={(e) => updateActive({ playerXRatio: Number(e.target.value) })}
                    className="mt-2 w-full accent-[#06b6d4]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs text-[#939aab] flex justify-between">
                    <span>Player Y</span>
                    <span className="font-mono tabular-nums">{Math.round(active.playerYRatio * 100)}%</span>
                  </span>
                  <input
                    type="range"
                    min={0.2}
                    max={0.98}
                    step={0.01}
                    value={active.playerYRatio}
                    onChange={(e) => updateActive({ playerYRatio: Number(e.target.value) })}
                    className="mt-2 w-full accent-[#06b6d4]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs text-[#939aab] flex justify-between">
                    <span>GF X</span>
                    <span className="font-mono tabular-nums">{Math.round(gfX * 100)}%</span>
                  </span>
                  <input
                    type="range"
                    min={0.05}
                    max={0.95}
                    step={0.01}
                    value={gfX}
                    onChange={(e) => updateActive({ gfXRatio: Number(e.target.value) })}
                    className="mt-2 w-full accent-[#ec4899]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs text-[#939aab] flex justify-between">
                    <span>GF Y</span>
                    <span className="font-mono tabular-nums">{Math.round(gfY * 100)}%</span>
                  </span>
                  <input
                    type="range"
                    min={0.2}
                    max={0.98}
                    step={0.01}
                    value={gfY}
                    onChange={(e) => updateActive({ gfYRatio: Number(e.target.value) })}
                    className="mt-2 w-full accent-[#ec4899]"
                  />
                </label>

                <div className="sm:col-span-2 pt-3 border-t border-[#272b36] flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-[#939aab] font-mono tabular-nums">
                    {bgDims ? `Image: ${bgDims.width}×${bgDims.height}` : 'Default 1280×720 template'}
                    {(active.jsonFileName || active.luaFileName) &&
                      ` · ${active.jsonFileName || `${slugifyStageName(active.name)}.json`} + ${active.luaFileName || `${slugifyStageName(active.name)}.lua`}`}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={downloadStageJson}
                      className="min-h-[38px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5 text-[#06b6d4]" />
                      Template JSON
                    </button>
                    <button
                      type="button"
                      onClick={downloadStageLua}
                      className="min-h-[38px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5 text-[#d946ef]" />
                      Template Lua
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
