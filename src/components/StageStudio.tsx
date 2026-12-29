import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Code2,
  Download,
  Image as ImageIcon,
  Lock,
  Move,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  Unlock,
} from 'lucide-react';
import { ScriptRecord, StageRecord } from '../types/fnf';
import { makeId } from '../lib/fnfParser';
import { parseScriptFile } from '../lib/scriptParser';
import { getAsset, getAssetObjectUrl, saveAsset } from '../lib/storage';
import { triggerDownload } from '../lib/modArchive';
import {
  buildStageTemplateJson,
  computeStageBgRect,
  computeStageLayoutFromImage,
  ImageDimensions,
  measureImageBlob,
  slugifyStageName,
  syncStageSettingsToLua,
} from '../lib/stageTemplate';

interface StageStudioProps {
  modId: string;
  stages: StageRecord[];
  scripts: ScriptRecord[];
  songCount?: number;
  onSaveStages: (next: StageRecord[]) => void;
  onSaveStagesAndScripts: (nextStages: StageRecord[], nextScripts: ScriptRecord[]) => void;
  onApplyToAllSongs?: (stageId: string) => void;
  onToast: (message: string, tone?: 'ok' | 'error') => void;
}

type PreviewTool = 'chars' | 'stage';
type CameraShot = 'overview' | 'opponent' | 'player' | 'gf';

export const StageStudio: React.FC<StageStudioProps> = ({
  modId,
  stages,
  scripts,
  songCount = 0,
  onSaveStages,
  onSaveStagesAndScripts,
  onApplyToAllSongs,
  onToast,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(stages[0]?.id || null);
  const [bgUrl, setBgUrl] = useState<string | null>(null);
  const [bgDims, setBgDims] = useState<ImageDimensions | null>(null);
  const [previewTool, setPreviewTool] = useState<PreviewTool>('chars');
  const [cameraShot, setCameraShot] = useState<CameraShot>('overview');
  const [lockAspect, setLockAspect] = useState(true);
  const [showLuaPanel, setShowLuaPanel] = useState(false);
  const [luaText, setLuaText] = useState('');
  const [luaDirty, setLuaDirty] = useState(false);
  const [luaSyncState, setLuaSyncState] = useState<'idle' | 'saving' | 'synced'>('idle');

  const fileRef = useRef<HTMLInputElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const dragActionRef = useRef<
    | { kind: 'opponent' | 'player' | 'gf' }
    | { kind: 'bg-move'; startX: number; startY: number; origOffX: number; origOffY: number }
    | { kind: 'bg-resize'; startX: number; startY: number; origSX: number; origSY: number }
    | null
  >(null);

  const stagesRef = useRef(stages);
  stagesRef.current = stages;
  const scriptsRef = useRef(scripts);
  scriptsRef.current = scripts;
  const bgDimsRef = useRef(bgDims);
  bgDimsRef.current = bgDims;
  const luaSyncTimerRef = useRef<number | null>(null);

  const active = stages.find((s) => s.id === selectedId) || stages[0] || null;
  const gfX = active?.gfXRatio ?? 0.5;
  const gfY = active?.gfYRatio ?? 0.78;

  const findLinkedScript = useCallback(
    (st: StageRecord, scriptList: ScriptRecord[]): ScriptRecord | undefined => {
      const slug = slugifyStageName(st.name);
      return (
        (st.luaScriptId ? scriptList.find((sc) => sc.id === st.luaScriptId) : undefined) ||
        scriptList.find(
          (sc) =>
            sc.scope === 'stage' &&
            sc.kind === 'lua' &&
            (sc.name.toLowerCase() === st.name.toLowerCase() ||
              slugifyStageName(sc.name) === slug ||
              (st.luaFileName && sc.fileName.toLowerCase() === st.luaFileName.toLowerCase()))
        )
      );
    },
    []
  );

  const persistStageLua = useCallback(
    async (stageToSync: StageRecord, dimsToUse: ImageDimensions | null) => {
      setLuaSyncState('saving');
      try {
        const curScripts = scriptsRef.current;
        const linked = findLinkedScript(stageToSync, curScripts);
        let existingCode: string | undefined;
        if (linked?.assetId) {
          const asset = await getAsset(linked.assetId);
          if (asset) {
            existingCode = await asset.blob.text();
          }
        }
        const syncedCode = syncStageSettingsToLua(existingCode, stageToSync, dimsToUse);
        const slug = slugifyStageName(stageToSync.name);
        const fileName = linked?.fileName || stageToSync.luaFileName || `${slug}.lua`;
        const path = linked?.path && !linked.path.startsWith('/') ? linked.path : `stages/${fileName}`;

        const saved = await saveAsset(
          modId,
          new Blob([syncedCode], { type: 'text/plain' }),
          fileName,
          'text/plain'
        );
        const parsed = parseScriptFile(path, syncedCode, saved.id);
        const nextScript: ScriptRecord = linked
          ? {
              ...parsed,
              id: linked.id,
              disabled: linked.disabled,
            }
          : parsed;

        const nextScripts = linked
          ? curScripts.map((sc) => (sc.id === linked.id ? nextScript : sc))
          : [...curScripts, nextScript];

        const latestStages = stagesRef.current.map((s) =>
          s.id === stageToSync.id
            ? {
                ...s,
                luaFileName: s.luaFileName || fileName,
                jsonFileName: s.jsonFileName || `${slug}.json`,
                luaScriptId: nextScript.id,
              }
            : s
        );

        onSaveStagesAndScripts(latestStages, nextScripts);
        setLuaText(syncedCode);
        setLuaDirty(false);
        setLuaSyncState('synced');
      } catch {
        setLuaSyncState('idle');
      }
    },
    [findLinkedScript, modId, onSaveStagesAndScripts]
  );

  const scheduleLuaSync = useCallback(
    (nextStage: StageRecord, dimsToUse: ImageDimensions | null, immediate = false) => {
      if (luaSyncTimerRef.current !== null) {
        window.clearTimeout(luaSyncTimerRef.current);
        luaSyncTimerRef.current = null;
      }
      if (immediate) {
        void persistStageLua(nextStage, dimsToUse);
        return;
      }
      setLuaSyncState('saving');
      luaSyncTimerRef.current = window.setTimeout(() => {
        luaSyncTimerRef.current = null;
        void persistStageLua(nextStage, dimsToUse);
      }, 220);
    },
    [persistStageLua]
  );

  useEffect(() => {
    return () => {
      if (luaSyncTimerRef.current !== null) {
        window.clearTimeout(luaSyncTimerRef.current);
      }
    };
  }, []);

  // Load stage image + dimensions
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

  // Load linked stage Lua preview whenever selected stage changes
  useEffect(() => {
    let cancelled = false;
    if (!active) {
      setLuaText('');
      setLuaDirty(false);
      setLuaSyncState('idle');
      return;
    }
    const linked = findLinkedScript(active, scripts);
    if (linked?.assetId) {
      getAsset(linked.assetId)
        .then((asset) => asset?.blob.text())
        .then((txt) => {
          if (!cancelled) {
            setLuaText(txt ?? syncStageSettingsToLua(undefined, active, bgDimsRef.current));
            setLuaDirty(false);
            setLuaSyncState('synced');
          }
        })
        .catch(() => {
          if (!cancelled) {
            setLuaText(syncStageSettingsToLua(undefined, active, bgDimsRef.current));
            setLuaDirty(false);
          }
        });
    } else {
      setLuaText(syncStageSettingsToLua(undefined, active, bgDimsRef.current));
      setLuaDirty(false);
      setLuaSyncState('idle');
    }
    return () => {
      cancelled = true;
    };
  }, [active?.id]);

  const updateActive = (
    patch: Partial<StageRecord>,
    options?: { syncLua?: boolean; immediateLua?: boolean; dimsOverride?: ImageDimensions | null }
  ) => {
    if (!active) return;
    const updatedStage: StageRecord = { ...active, ...patch, updatedAt: Date.now() };
    const nextStages = stages.map((s) => (s.id === active.id ? updatedStage : s));
    onSaveStages(nextStages);
    if (options?.syncLua !== false) {
      scheduleLuaSync(
        updatedStage,
        options?.dimsOverride !== undefined ? options.dimsOverride : bgDims,
        Boolean(options?.immediateLua)
      );
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const action = dragActionRef.current;
    const box = previewRef.current;
    if (!action || !box || !active) return;
    const rect = box.getBoundingClientRect();

    if (action.kind === 'opponent' || action.kind === 'player' || action.kind === 'gf') {
      const rx = Math.max(0.05, Math.min(0.95, (e.clientX - rect.left) / rect.width));
      const ry = Math.max(0.2, Math.min(0.98, (e.clientY - rect.top) / rect.height));
      if (action.kind === 'opponent') {
        updateActive(
          { opponentXRatio: Number(rx.toFixed(3)), opponentYRatio: Number(ry.toFixed(3)) },
          { syncLua: false }
        );
      } else if (action.kind === 'gf') {
        updateActive(
          { gfXRatio: Number(rx.toFixed(3)), gfYRatio: Number(ry.toFixed(3)) },
          { syncLua: false }
        );
      } else {
        updateActive(
          { playerXRatio: Number(rx.toFixed(3)), playerYRatio: Number(ry.toFixed(3)) },
          { syncLua: false }
        );
      }
      return;
    }

    if (action.kind === 'bg-move') {
      const dxVirtual = ((e.clientX - action.startX) / Math.max(1, rect.width)) * 1280;
      const dyVirtual = ((e.clientY - action.startY) / Math.max(1, rect.height)) * 720;
      const nextX = Math.max(-640, Math.min(640, Math.round(action.origOffX + dxVirtual)));
      const nextY = Math.max(-420, Math.min(420, Math.round(action.origOffY + dyVirtual)));
      updateActive({ bgOffsetX: nextX, bgOffsetY: nextY });
      return;
    }

    if (action.kind === 'bg-resize') {
      const dxVirtual = ((e.clientX - action.startX) / Math.max(1, rect.width)) * 1280;
      const dyVirtual = ((e.clientY - action.startY) / Math.max(1, rect.height)) * 720;
      const scaleDeltaX = dxVirtual / 640;
      const scaleDeltaY = dyVirtual / 360;
      const nextSX = Number(Math.max(0.25, Math.min(3, action.origSX + scaleDeltaX)).toFixed(2));
      const nextSY = lockAspect
        ? nextSX
        : Number(Math.max(0.25, Math.min(3, action.origSY + scaleDeltaY)).toFixed(2));
      updateActive({ bgScaleX: nextSX, bgScaleY: nextSY });
    }
  };

  const createStage = () => {
    const stage: StageRecord = {
      id: makeId('stage'),
      name: `Stage ${stages.length + 1}`,
      cameraZoom: 1,
      cameraX: 0,
      cameraY: 0,
      cameraSpeed: 1,
      cameraPlayer: [0, 0],
      cameraOpponent: [0, 0],
      cameraGf: [0, 0],
      bgScaleX: 1,
      bgScaleY: 1,
      bgOffsetX: 0,
      bgOffsetY: 0,
      bgFitMode: 'cover',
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
          ? `Imported ${file.name} (${dims.width}×${dims.height}) & synced Lua stage script`
          : `Imported ${file.name} & synced Lua stage script`
      );
    } else {
      onToast(`Imported background: ${file.name} (Lua updated)`);
    }
    updateActive(patch, { syncLua: true, immediateLua: true, dimsOverride: dims });
  };

  const handleSaveManualLua = async () => {
    if (!active) return;
    const linked = findLinkedScript(active, scripts);
    const slug = slugifyStageName(active.name);
    const fileName = linked?.fileName || active.luaFileName || `${slug}.lua`;
    const path = linked?.path && !linked.path.startsWith('/') ? linked.path : `stages/${fileName}`;
    const saved = await saveAsset(
      modId,
      new Blob([luaText], { type: 'text/plain' }),
      fileName,
      'text/plain'
    );
    const parsed = parseScriptFile(path, luaText, saved.id);
    const nextScript: ScriptRecord = linked ? { ...parsed, id: linked.id, disabled: linked.disabled } : parsed;
    const nextScripts = linked
      ? scripts.map((sc) => (sc.id === linked.id ? nextScript : sc))
      : [...scripts, nextScript];

    // Also pull defaultCamZoom back into StageRecord if changed in manual Lua
    const patch: Partial<StageRecord> = {
      luaFileName: active.luaFileName || fileName,
      luaScriptId: nextScript.id,
    };
    const zoomMatch = luaText.match(/setProperty\(\s*['"]defaultCamZoom['"]\s*,\s*([-+\d.]+)\s*\)/i);
    if (zoomMatch) {
      const z = parseFloat(zoomMatch[1]);
      if (Number.isFinite(z)) patch.cameraZoom = Math.max(0.45, Math.min(2, z));
    }
    const spdMatch = luaText.match(/setProperty\(\s*['"]cameraSpeed['"]\s*,\s*([-+\d.]+)\s*\)/i);
    if (spdMatch) {
      const spd = parseFloat(spdMatch[1]);
      if (Number.isFinite(spd)) patch.cameraSpeed = Math.max(0.2, Math.min(4, spd));
    }

    const nextStages = stages.map((s) =>
      s.id === active.id ? { ...s, ...patch, updatedAt: Date.now() } : s
    );
    onSaveStagesAndScripts(nextStages, nextScripts);
    setLuaDirty(false);
    setLuaSyncState('synced');
    onToast(`Saved ${fileName}`);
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
    const code = luaText || syncStageSettingsToLua(undefined, active, bgDims);
    triggerDownload(new Blob([code], { type: 'text/plain' }), active.luaFileName || `${slug}.lua`);
    onToast(`Downloaded ${active.luaFileName || `${slug}.lua`}`);
  };

  const removeStage = (id: string) => {
    const next = stages.filter((s) => s.id !== id);
    onSaveStages(next);
    setSelectedId(next[0]?.id || null);
    onToast('Stage deleted.');
  };

  // Virtual 1280x720 preview geometry matching GameCanvas + Lua stageBg
  const bgScaleX = active?.bgScaleX ?? 1;
  const bgScaleY = active?.bgScaleY ?? 1;
  const bgOffsetX = active?.bgOffsetX ?? 0;
  const bgOffsetY = active?.bgOffsetY ?? 0;
  const bgFitMode = active?.bgFitMode || 'cover';
  const cameraX = active?.cameraX ?? 0;
  const cameraY = active?.cameraY ?? 0;
  const cameraSpeed = active?.cameraSpeed ?? 1;
  const bgRectVirtual = active ? computeStageBgRect(bgDims, 1280, 720, active) : null;

  // Compute camera pan & zoom transform for the preview shot selector
  const shotOffset: [number, number] = !active
    ? [0, 0]
    : cameraShot === 'opponent'
      ? [cameraX - 85 + (active.cameraOpponent?.[0] ?? 0), cameraY + 8 + (active.cameraOpponent?.[1] ?? 0)]
      : cameraShot === 'player'
        ? [cameraX + 85 + (active.cameraPlayer?.[0] ?? 0), cameraY + 8 + (active.cameraPlayer?.[1] ?? 0)]
        : cameraShot === 'gf'
          ? [cameraX + (active.cameraGf?.[0] ?? 0), cameraY - 10 + (active.cameraGf?.[1] ?? 0)]
          : [cameraX, cameraY];

  const previewCamZoom = active ? (cameraShot === 'overview' ? active.cameraZoom : active.cameraZoom) : 1;
  const camTranslateXPercent = (-shotOffset[0] / 1280) * 100;
  const camTranslateYPercent = (-shotOffset[1] / 720) * 100;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold tracking-tight">Stages &amp; Camera</h2>
          <p className="text-sm text-[#939aab] mt-0.5">
            Resize stage art, place performers, and tune camera framing — automatically synced to stage Lua.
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
            <div className="lg:col-span-9 space-y-4">
              {/* Preview Toolbar: Tool Mode & Camera Shot Framing */}
              <div className="flex flex-wrap items-center justify-between gap-2 bg-[#15171e] border border-[#272b36] rounded-xl px-3.5 py-2.5">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPreviewTool('chars')}
                    className={`min-h-[34px] px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                      previewTool === 'chars'
                        ? 'bg-[#ff4655] text-white'
                        : 'bg-[#0d0e12] text-[#939aab] hover:text-white border border-[#272b36]'
                    }`}
                  >
                    <Move className="w-3.5 h-3.5" />
                    Move Characters
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewTool('stage')}
                    className={`min-h-[34px] px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                      previewTool === 'stage'
                        ? 'bg-[#06b6d4] text-[#081016]'
                        : 'bg-[#0d0e12] text-[#939aab] hover:text-white border border-[#272b36]'
                    }`}
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    Resize &amp; Pan Stage
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-[#939aab] inline-flex items-center gap-1 mr-1">
                    <Camera className="w-3.5 h-3.5" />
                    Cam View:
                  </span>
                  {(
                    [
                      ['overview', 'Overview'],
                      ['opponent', 'Opponent'],
                      ['player', 'Player'],
                      ['gf', 'GF'],
                    ] as const
                  ).map(([shotKey, shotLabel]) => (
                    <button
                      key={shotKey}
                      type="button"
                      onClick={() => setCameraShot(shotKey)}
                      className={`min-h-[38px] px-3 rounded-lg text-[11px] font-medium whitespace-nowrap transition-colors ${
                        cameraShot === shotKey
                          ? 'bg-[#252936] text-white border border-[#4c5368]'
                          : 'bg-[#0d0e12] text-[#939aab] hover:text-white border border-[#272b36]'
                      }`}
                    >
                      {shotLabel}
                    </button>
                  ))}
                </div>
              </div>

              {/* Unified Camera + Stage + Character Viewport Preview */}
              <div
                ref={previewRef}
                onPointerMove={handlePointerMove}
                onPointerUp={() => {
                  dragActionRef.current = null;
                }}
                onPointerCancel={() => {
                  dragActionRef.current = null;
                }}
                className="relative aspect-video rounded-2xl border border-[#272b36] overflow-hidden bg-[#090a0e] touch-canvas select-none"
                style={{ backgroundColor: active.bgTint }}
              >
                {/* Transformed Camera World (matches GameCanvas camFollow + beatZoom) */}
                <div
                  className="absolute inset-0 transition-transform duration-100 ease-out origin-center"
                  style={{
                    transform: `translate(${camTranslateXPercent}%, ${camTranslateYPercent}%) scale(${previewCamZoom})`,
                  }}
                >
                  {bgUrl && bgRectVirtual ? (
                    <div
                      onPointerDown={(e) => {
                        if (previewTool !== 'stage') return;
                        e.preventDefault();
                        e.stopPropagation();
                        dragActionRef.current = {
                          kind: 'bg-move',
                          startX: e.clientX,
                          startY: e.clientY,
                          origOffX: bgOffsetX,
                          origOffY: bgOffsetY,
                        };
                        previewRef.current?.setPointerCapture?.(e.pointerId);
                      }}
                      className={`absolute ${
                        previewTool === 'stage'
                          ? 'cursor-move ring-2 ring-[#06b6d4]/80 ring-dashed'
                          : 'pointer-events-none'
                      }`}
                      style={{
                        left: `${(bgRectVirtual.drawX / 1280) * 100}%`,
                        top: `${(bgRectVirtual.drawY / 720) * 100}%`,
                        width: `${(bgRectVirtual.drawW / 1280) * 100}%`,
                        height: `${(bgRectVirtual.drawH / 720) * 100}%`,
                      }}
                    >
                      <img
                        src={bgUrl}
                        alt={active.name}
                        referrerPolicy="no-referrer"
                        draggable={false}
                        className="w-full h-full object-fill pointer-events-none"
                      />
                      {previewTool === 'stage' && (
                        <button
                          type="button"
                          aria-label="Drag corner to resize stage"
                          onPointerDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            dragActionRef.current = {
                              kind: 'bg-resize',
                              startX: e.clientX,
                              startY: e.clientY,
                              origSX: bgScaleX,
                              origSY: bgScaleY,
                            };
                            previewRef.current?.setPointerCapture?.(e.pointerId);
                          }}
                          className="absolute -right-4 -bottom-4 w-10 h-10 flex items-center justify-center touch-canvas cursor-nwse-resize"
                        >
                          <span className="w-5 h-5 rounded-md bg-[#06b6d4] border-2 border-[#081016] shadow block" />
                        </button>
                      )}
                    </div>
                  ) : (
                    <div
                      className="w-full h-full flex items-center justify-center text-sm text-[#687082] pointer-events-none"
                      style={{ backgroundColor: active.bgTint }}
                    >
                      No background image imported
                    </div>
                  )}

                  <div
                    className="absolute -inset-full pointer-events-none"
                    style={{ backgroundColor: `rgba(10,12,16,${active.scrimOpacity})` }}
                  />

                  {/* Draggable GF marker */}
                  <button
                    type="button"
                    onPointerDown={(e) => {
                      if (previewTool === 'stage') return;
                      e.preventDefault();
                      e.stopPropagation();
                      dragActionRef.current = { kind: 'gf' };
                      previewRef.current?.setPointerCapture?.(e.pointerId);
                    }}
                    aria-label="Drag girlfriend position"
                    className={`absolute -translate-x-1/2 -translate-y-full text-center ${
                      previewTool === 'stage'
                        ? 'pointer-events-none opacity-65'
                        : 'cursor-grab active:cursor-grabbing'
                    }`}
                    style={{ left: `${gfX * 100}%`, top: `${gfY * 100}%` }}
                  >
                    <div className="w-10 h-20 rounded-xl border-2 border-[#ec4899] bg-[#ec4899]/25 hover:bg-[#ec4899]/35 mx-auto transition-colors" />
                    <span className="text-[10px] font-mono text-white/95 drop-shadow">
                      GF ({Math.round(gfX * 100)}%, {Math.round(gfY * 100)}%)
                    </span>
                  </button>

                  {/* Draggable Opponent marker */}
                  <button
                    type="button"
                    onPointerDown={(e) => {
                      if (previewTool === 'stage') return;
                      e.preventDefault();
                      e.stopPropagation();
                      dragActionRef.current = { kind: 'opponent' };
                      previewRef.current?.setPointerCapture?.(e.pointerId);
                    }}
                    aria-label="Drag opponent position"
                    className={`absolute -translate-x-1/2 -translate-y-full text-center ${
                      previewTool === 'stage'
                        ? 'pointer-events-none opacity-65'
                        : 'cursor-grab active:cursor-grabbing'
                    }`}
                    style={{ left: `${active.opponentXRatio * 100}%`, top: `${active.opponentYRatio * 100}%` }}
                  >
                    <div className="w-12 h-24 rounded-xl border-2 border-[#a855f7] bg-[#a855f7]/25 hover:bg-[#a855f7]/35 mx-auto transition-colors" />
                    <span className="text-[10px] font-mono text-white/95 drop-shadow">
                      Opp ({Math.round(active.opponentXRatio * 100)}%, {Math.round(active.opponentYRatio * 100)}%)
                    </span>
                  </button>

                  {/* Draggable Player marker */}
                  <button
                    type="button"
                    onPointerDown={(e) => {
                      if (previewTool === 'stage') return;
                      e.preventDefault();
                      e.stopPropagation();
                      dragActionRef.current = { kind: 'player' };
                      previewRef.current?.setPointerCapture?.(e.pointerId);
                    }}
                    aria-label="Drag player position"
                    className={`absolute -translate-x-1/2 -translate-y-full text-center ${
                      previewTool === 'stage'
                        ? 'pointer-events-none opacity-65'
                        : 'cursor-grab active:cursor-grabbing'
                    }`}
                    style={{ left: `${active.playerXRatio * 100}%`, top: `${active.playerYRatio * 100}%` }}
                  >
                    <div className="w-12 h-24 rounded-xl border-2 border-[#06b6d4] bg-[#06b6d4]/25 hover:bg-[#06b6d4]/35 mx-auto transition-colors" />
                    <span className="text-[10px] font-mono text-white/95 drop-shadow">
                      Player ({Math.round(active.playerXRatio * 100)}%, {Math.round(active.playerYRatio * 100)}%)
                    </span>
                  </button>
                </div>

                {/* Camera frame overlay indicator */}
                <div className="absolute inset-2 rounded-xl border border-white/10 pointer-events-none flex items-start justify-between p-2">
                  <span className="px-2 py-0.5 rounded bg-black/60 text-[10px] font-mono text-white/85">
                    Cam: {previewCamZoom.toFixed(2)}x · Shot: {cameraShot.toUpperCase()}
                  </span>
                  {previewTool === 'stage' && (
                    <span className="px-2 py-0.5 rounded bg-[#06b6d4]/90 text-[10px] font-semibold text-[#081016]">
                      Drag stage to move · Drag corner to resize
                    </span>
                  )}
                </div>
              </div>

              {/* Stage Identity & Image Import */}
              <div className="rounded-2xl border border-[#272b36] bg-[#15171e] p-5 space-y-5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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
                </div>

                {/* Stage Resize & Offset Section */}
                <div className="pt-4 border-t border-[#272b36] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[#06b6d4]">
                      Stage Background Size &amp; Position
                    </h3>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(['cover', 'contain', 'stretch'] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => updateActive({ bgFitMode: mode }, { immediateLua: true })}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-medium capitalize transition-colors ${
                            bgFitMode === mode
                              ? 'bg-[#06b6d4] text-[#081016]'
                              : 'bg-[#0d0e12] text-[#939aab] hover:text-white border border-[#272b36]'
                          }`}
                        >
                          {mode}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => setLockAspect((v) => !v)}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-medium inline-flex items-center gap-1 border ${
                          lockAspect
                            ? 'bg-[#1c1f29] text-[#f2f4f8] border-[#373c4b]'
                            : 'bg-[#0d0e12] text-[#939aab] border-[#272b36]'
                        }`}
                        title="Lock Width/Height Aspect Ratio"
                      >
                        {lockAspect ? <Lock className="w-3 h-3 text-[#06b6d4]" /> : <Unlock className="w-3 h-3" />}
                        {lockAspect ? 'Locked' : 'Free'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          updateActive(
                            { bgScaleX: 1, bgScaleY: 1, bgOffsetX: 0, bgOffsetY: 0, bgFitMode: 'cover' },
                            { immediateLua: true }
                          )
                        }
                        className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-[#0d0e12] hover:bg-[#1c1f29] text-[#939aab] hover:text-white border border-[#272b36] inline-flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Reset Fit
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <label className="block">
                      <span className="text-xs text-[#939aab] flex justify-between">
                        <span>Stage Width Scale</span>
                        <span className="font-mono tabular-nums">{bgScaleX.toFixed(2)}x</span>
                      </span>
                      <input
                        type="range"
                        min={0.25}
                        max={3}
                        step={0.02}
                        value={bgScaleX}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          updateActive(lockAspect ? { bgScaleX: v, bgScaleY: v } : { bgScaleX: v });
                        }}
                        className="mt-2 w-full accent-[#06b6d4]"
                      />
                    </label>

                    <label className="block">
                      <span className="text-xs text-[#939aab] flex justify-between">
                        <span>Stage Height Scale</span>
                        <span className="font-mono tabular-nums">{bgScaleY.toFixed(2)}x</span>
                      </span>
                      <input
                        type="range"
                        min={0.25}
                        max={3}
                        step={0.02}
                        value={bgScaleY}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          updateActive(lockAspect ? { bgScaleX: v, bgScaleY: v } : { bgScaleY: v });
                        }}
                        className="mt-2 w-full accent-[#06b6d4]"
                      />
                    </label>

                    <label className="block">
                      <span className="text-xs text-[#939aab] flex justify-between">
                        <span>Stage Offset X (px)</span>
                        <span className="font-mono tabular-nums">{Math.round(bgOffsetX)}px</span>
                      </span>
                      <input
                        type="range"
                        min={-500}
                        max={500}
                        step={5}
                        value={bgOffsetX}
                        onChange={(e) => updateActive({ bgOffsetX: Number(e.target.value) })}
                        className="mt-2 w-full accent-[#06b6d4]"
                      />
                    </label>

                    <label className="block">
                      <span className="text-xs text-[#939aab] flex justify-between">
                        <span>Stage Offset Y (px)</span>
                        <span className="font-mono tabular-nums">{Math.round(bgOffsetY)}px</span>
                      </span>
                      <input
                        type="range"
                        min={-350}
                        max={350}
                        step={5}
                        value={bgOffsetY}
                        onChange={(e) => updateActive({ bgOffsetY: Number(e.target.value) })}
                        className="mt-2 w-full accent-[#06b6d4]"
                      />
                    </label>
                  </div>
                </div>

                {/* Camera Controls Section */}
                <div className="pt-4 border-t border-[#272b36] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[#ff4655]">
                      Camera Framing &amp; Focus Offsets
                    </h3>
                    <button
                      type="button"
                      onClick={() =>
                        updateActive(
                          {
                            cameraZoom: 1,
                            cameraX: 0,
                            cameraY: 0,
                            cameraSpeed: 1,
                            cameraOpponent: [0, 0],
                            cameraPlayer: [0, 0],
                            cameraGf: [0, 0],
                          },
                          { immediateLua: true }
                        )
                      }
                      className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-[#0d0e12] hover:bg-[#1c1f29] text-[#939aab] hover:text-white border border-[#272b36] inline-flex items-center gap-1"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Reset Camera
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <label className="block">
                      <span className="text-xs text-[#939aab] flex justify-between">
                        <span>Default Camera Zoom</span>
                        <span className="font-mono tabular-nums">{active.cameraZoom.toFixed(2)}x</span>
                      </span>
                      <input
                        type="range"
                        min={0.45}
                        max={2.0}
                        step={0.05}
                        value={active.cameraZoom}
                        onChange={(e) => updateActive({ cameraZoom: Number(e.target.value) })}
                        className="mt-2 w-full accent-[#ff4655]"
                      />
                    </label>

                    <label className="block">
                      <span className="text-xs text-[#939aab] flex justify-between">
                        <span>Camera Follow Speed</span>
                        <span className="font-mono tabular-nums">{cameraSpeed.toFixed(2)}x</span>
                      </span>
                      <input
                        type="range"
                        min={0.2}
                        max={3.0}
                        step={0.05}
                        value={cameraSpeed}
                        onChange={(e) => updateActive({ cameraSpeed: Number(e.target.value) })}
                        className="mt-2 w-full accent-[#ff4655]"
                      />
                    </label>

                    <label className="block">
                      <span className="text-xs text-[#939aab] flex justify-between">
                        <span>Base Camera Pan X</span>
                        <span className="font-mono tabular-nums">{Math.round(cameraX)}px</span>
                      </span>
                      <input
                        type="range"
                        min={-400}
                        max={400}
                        step={5}
                        value={cameraX}
                        onChange={(e) => updateActive({ cameraX: Number(e.target.value) })}
                        className="mt-2 w-full accent-[#ff4655]"
                      />
                    </label>

                    <label className="block">
                      <span className="text-xs text-[#939aab] flex justify-between">
                        <span>Base Camera Pan Y</span>
                        <span className="font-mono tabular-nums">{Math.round(cameraY)}px</span>
                      </span>
                      <input
                        type="range"
                        min={-280}
                        max={280}
                        step={5}
                        value={cameraY}
                        onChange={(e) => updateActive({ cameraY: Number(e.target.value) })}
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
                        onChange={(e) => updateActive({ scrimOpacity: Number(e.target.value) }, { syncLua: false })}
                        className="mt-2 w-full accent-[#ff4655]"
                      />
                    </label>

                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <span className="text-[11px] text-[#a855f7] block">Opp Cam X / Y</span>
                        <div className="flex gap-1 mt-1">
                          <input
                            type="number"
                            value={active.cameraOpponent?.[0] ?? 0}
                            onChange={(e) =>
                              updateActive({
                                cameraOpponent: [Number(e.target.value) || 0, active.cameraOpponent?.[1] ?? 0],
                              })
                            }
                            aria-label="Opponent camera X offset"
                            className="w-full px-2 py-1 rounded bg-[#0d0e12] border border-[#272b36] text-xs font-mono"
                          />
                          <input
                            type="number"
                            value={active.cameraOpponent?.[1] ?? 0}
                            onChange={(e) =>
                              updateActive({
                                cameraOpponent: [active.cameraOpponent?.[0] ?? 0, Number(e.target.value) || 0],
                              })
                            }
                            aria-label="Opponent camera Y offset"
                            className="w-full px-2 py-1 rounded bg-[#0d0e12] border border-[#272b36] text-xs font-mono"
                          />
                        </div>
                      </div>
                      <div>
                        <span className="text-[11px] text-[#06b6d4] block">Player Cam X / Y</span>
                        <div className="flex gap-1 mt-1">
                          <input
                            type="number"
                            value={active.cameraPlayer?.[0] ?? 0}
                            onChange={(e) =>
                              updateActive({
                                cameraPlayer: [Number(e.target.value) || 0, active.cameraPlayer?.[1] ?? 0],
                              })
                            }
                            aria-label="Player camera X offset"
                            className="w-full px-2 py-1 rounded bg-[#0d0e12] border border-[#272b36] text-xs font-mono"
                          />
                          <input
                            type="number"
                            value={active.cameraPlayer?.[1] ?? 0}
                            onChange={(e) =>
                              updateActive({
                                cameraPlayer: [active.cameraPlayer?.[0] ?? 0, Number(e.target.value) || 0],
                              })
                            }
                            aria-label="Player camera Y offset"
                            className="w-full px-2 py-1 rounded bg-[#0d0e12] border border-[#272b36] text-xs font-mono"
                          />
                        </div>
                      </div>
                      <div>
                        <span className="text-[11px] text-[#ec4899] block">GF Cam X / Y</span>
                        <div className="flex gap-1 mt-1">
                          <input
                            type="number"
                            value={active.cameraGf?.[0] ?? 0}
                            onChange={(e) =>
                              updateActive({
                                cameraGf: [Number(e.target.value) || 0, active.cameraGf?.[1] ?? 0],
                              })
                            }
                            aria-label="GF camera X offset"
                            className="w-full px-2 py-1 rounded bg-[#0d0e12] border border-[#272b36] text-xs font-mono"
                          />
                          <input
                            type="number"
                            value={active.cameraGf?.[1] ?? 0}
                            onChange={(e) =>
                              updateActive({
                                cameraGf: [active.cameraGf?.[0] ?? 0, Number(e.target.value) || 0],
                              })
                            }
                            aria-label="GF camera Y offset"
                            className="w-full px-2 py-1 rounded bg-[#0d0e12] border border-[#272b36] text-xs font-mono"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Performer Positions */}
                <div className="pt-4 border-t border-[#272b36] space-y-3">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[#939aab]">
                    Performer Positions
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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
                        onChange={(e) =>
                          updateActive({ opponentXRatio: Number(e.target.value) }, { syncLua: false })
                        }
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
                        onChange={(e) =>
                          updateActive({ opponentYRatio: Number(e.target.value) }, { syncLua: false })
                        }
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
                        onChange={(e) =>
                          updateActive({ playerXRatio: Number(e.target.value) }, { syncLua: false })
                        }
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
                        onChange={(e) =>
                          updateActive({ playerYRatio: Number(e.target.value) }, { syncLua: false })
                        }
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
                        onChange={(e) => updateActive({ gfXRatio: Number(e.target.value) }, { syncLua: false })}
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
                        onChange={(e) => updateActive({ gfYRatio: Number(e.target.value) }, { syncLua: false })}
                        className="mt-2 w-full accent-[#ec4899]"
                      />
                    </label>
                  </div>
                </div>

                {/* Stage Lua Auto-Sync Footer + Live Code Inspector */}
                <div className="pt-4 border-t border-[#272b36] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs text-[#939aab] font-mono tabular-nums flex flex-wrap items-center gap-2">
                      <span>{bgDims ? `${bgDims.width}×${bgDims.height}` : '1280×720'}</span>
                      <span>
                        · {active.luaFileName || `${slugifyStageName(active.name)}.lua`}
                      </span>
                      <span
                        className={
                          luaSyncState === 'saving'
                            ? 'text-[#f59e0b]'
                            : luaSyncState === 'synced'
                              ? 'text-[#22c55e]'
                              : 'text-[#939aab]'
                        }
                      >
                        {luaSyncState === 'saving'
                          ? '(syncing Lua...)'
                          : luaSyncState === 'synced'
                            ? '(Lua synced)'
                            : ''}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setShowLuaPanel((v) => !v)}
                        className="min-h-[38px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Code2 className="w-3.5 h-3.5 text-[#22c55e]" />
                        {showLuaPanel ? 'Hide Stage Lua' : 'View / Edit Lua'}
                      </button>
                      <button
                        type="button"
                        onClick={downloadStageJson}
                        className="min-h-[38px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5 text-[#06b6d4]" />
                        JSON
                      </button>
                      <button
                        type="button"
                        onClick={downloadStageLua}
                        className="min-h-[38px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5 text-[#d946ef]" />
                        Lua
                      </button>
                    </div>
                  </div>

                  {showLuaPanel && (
                    <div className="rounded-xl border border-[#272b36] bg-[#0d0e12] p-3 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-mono text-[#939aab]">
                          stages/{active.luaFileName || `${slugifyStageName(active.name)}.lua`}
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void persistStageLua(active, bgDims)}
                            className="px-2.5 py-1 rounded-md bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-[11px] font-medium text-[#f2f4f8]"
                          >
                            Re-sync from Stage
                          </button>
                          {luaDirty && (
                            <button
                              type="button"
                              onClick={() => void handleSaveManualLua()}
                              className="px-3 py-1 rounded-md bg-[#22c55e] hover:bg-[#16a34a] text-[#06120b] text-[11px] font-semibold inline-flex items-center gap-1"
                            >
                              <Save className="w-3 h-3" />
                              Apply Lua Edits
                            </button>
                          )}
                        </div>
                      </div>
                      <textarea
                        value={luaText}
                        onChange={(e) => {
                          setLuaText(e.target.value);
                          setLuaDirty(true);
                        }}
                        spellCheck={false}
                        rows={11}
                        className="w-full rounded-lg bg-[#090a0e] border border-[#272b36] p-3 font-mono text-xs text-[#e2e8f0] focus:outline-none focus:border-[#06b6d4]"
                      />
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
