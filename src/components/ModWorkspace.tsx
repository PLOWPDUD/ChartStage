import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Download,
  Music2,
  Play,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Trophy,
  Upload,
  X,
} from 'lucide-react';
import {
  CharacterRecord,
  DialogueCharacterRecord,
  DialogueConfig,
  ModImageRecord,
  ModRecord,
  ModVideoRecord,
  ScriptRecord,
  SongRecord,
  StageRecord,
} from '../types/fnf';
import {
  buildTimingMap,
  countChartNotes,
  createBlankChart,
  detectChartGfPart,
  exportFnfChartJson,
  formatBytes,
  formatTimeMs,
  makeId,
  parseFnfChartJson,
} from '../lib/fnfParser';
import { exportModToZip, triggerDownload } from '../lib/modArchive';
import { getModStorageUsage, getPersonalBest, saveAsset } from '../lib/storage';
import { CharacterStudio } from './CharacterStudio';
import { StageStudio } from './StageStudio';
import { ScriptsPanel } from './ScriptsPanel';
import { ImagesPanel } from './ImagesPanel';
import { VideosPanel } from './VideosPanel';
import { SpritesheetGenerator } from './SpritesheetGenerator';
import { DialogueStudio } from './DialogueStudio';
import { ModFilesPanel } from './ModFilesPanel';
import { buildChartRefScripts, slugifySimple } from '../lib/scriptParser';

type WorkspaceTab = 'songs' | 'characters' | 'stages' | 'scripts' | 'images' | 'videos' | 'spritesheet' | 'dialogue' | 'folders';

interface ModWorkspaceProps {
  mod: ModRecord;
  initialTab?: WorkspaceTab;
  onBack: () => void;
  onUpdateMod: (updated: ModRecord) => void;
  onDeleteMod: (modId: string) => void;
  onPlaySong: (song: SongRecord) => void;
  onEditSong: (song: SongRecord) => void;
  onToast: (message: string, tone?: 'ok' | 'error') => void;
}

export const ModWorkspace: React.FC<ModWorkspaceProps> = ({
  mod,
  initialTab = 'songs',
  onBack,
  onUpdateMod,
  onDeleteMod,
  onPlaySong,
  onEditSong,
  onToast,
}) => {
  const [tab, setTab] = useState<WorkspaceTab>(initialTab);
  const [storageBytes, setStorageBytes] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [skinPanelOpen, setSkinPanelOpen] = useState(false);
  const [spritesheetTargetCharId, setSpritesheetTargetCharId] = useState<string | null>(null);
  const [focusedCharId, setFocusedCharId] = useState<string | null>(null);

  const chartInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const pendingAudioTarget = useRef<{ songId: string; kind: 'inst' | 'voices' } | null>(null);
  const skinInputRef = useRef<HTMLInputElement | null>(null);
  const pendingSkinTarget = useRef<'noteSkinPng' | 'noteSkinXml' | 'splashPng' | 'splashXml' | null>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    getModStorageUsage(mod.id)
      .then(setStorageBytes)
      .catch(() => setStorageBytes(0));
  }, [mod.id, mod.updatedAt]);

  const detectGfId = (
    gfVersion?: string,
    oppId?: string,
    plyId?: string,
    forceDetect?: boolean
  ): string | undefined => {
    const raw = (gfVersion || '').trim();
    const lower = raw.toLowerCase();
    if (!forceDetect && (lower === 'none' || lower === 'nogf' || lower === 'no-gf' || lower === 'no_gf')) {
      return undefined;
    }
    if (raw && !['none', 'nogf', 'no-gf', 'no_gf'].includes(lower)) {
      const hit =
        mod.characters.find((c) => c.name.toLowerCase() === lower) ||
        mod.characters.find((c) => c.name.toLowerCase().includes(lower));
      if (hit) return hit.id;
    }
    return mod.characters.find(
      (c) =>
        c.id !== oppId &&
        c.id !== plyId &&
        /(^|[^a-z])(gf|girlfriend)([^a-z]|$)/i.test(c.name)
    )?.id;
  };

  const addBlankSong = () => {
    const num = mod.songs.length + 1;
    const title = `Track ${num}`;
    const chart = createBlankChart(title, 120, 2.2);
    const playerId = mod.characters[0]?.id;
    const opponentId = mod.characters[1]?.id || mod.characters[0]?.id;
    const newSong: SongRecord = {
      id: makeId('song'),
      title,
      difficulty: 'Normal',
      bpm: 120,
      speed: 2.2,
      durationMs: 60000,
      needsVoices: true,
      playerId,
      opponentId,
      gfId: detectGfId(chart.gfVersion, opponentId, playerId),
      stageId: mod.stages[0]?.id,
      chart,
      updatedAt: Date.now(),
    };
    onUpdateMod({
      ...mod,
      songs: [...mod.songs, newSong],
      updatedAt: Date.now(),
    });
    onToast(`Created ${title}`);
  };

  const handleImportChartJson = async (file?: File) => {
    if (!file) return;
    try {
      const text = await file.text();
      const { chart, estimatedDurationMs } = parseFnfChartJson(text);
      const findByName = (name?: string) => {
        if (!name) return undefined;
        const lower = name.toLowerCase();
        return (
          mod.characters.find((c) => c.name.toLowerCase() === lower) ||
          mod.characters.find((c) => c.name.toLowerCase().includes(lower))
        );
      };
      const playerId = findByName(chart.player1)?.id || mod.characters[0]?.id;
      const opponentId =
        findByName(chart.player2)?.id || mod.characters[1]?.id || mod.characters[0]?.id;
      const gfInfo = detectChartGfPart(chart);
      const newSong: SongRecord = {
        id: makeId('song'),
        title: chart.song,
        difficulty: 'Normal',
        bpm: chart.bpm,
        speed: chart.speed,
        durationMs: estimatedDurationMs,
        needsVoices: chart.needsVoices,
        playerId,
        opponentId,
        gfId: detectGfId(chart.gfVersion, opponentId, playerId, gfInfo.hasGfPart),
        stageId: mod.stages[0]?.id,
        chart,
        updatedAt: Date.now(),
      };
      const existingScripts = mod.scripts || [];
      const detectedRefs =
        chart.scriptRefs && chart.scriptRefs.length > 0
          ? buildChartRefScripts(chart.song, chart.scriptRefs, existingScripts)
          : [];
      onUpdateMod({
        ...mod,
        songs: [...mod.songs, newSong],
        scripts: detectedRefs.length > 0 ? [...existingScripts, ...detectedRefs] : existingScripts,
        updatedAt: Date.now(),
      });
      const refMsg = detectedRefs.length > 0 ? ` (${detectedRefs.length} script ref(s) detected)` : '';
      onToast(`Imported FNF chart: ${chart.song}${refMsg}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Invalid FNF chart JSON.', 'error');
    }
  };

  const triggerAttachAudio = (songId: string, kind: 'inst' | 'voices') => {
    pendingAudioTarget.current = { songId, kind };
    audioInputRef.current?.click();
  };

  const handleAttachAudio = async (file?: File) => {
    const target = pendingAudioTarget.current;
    pendingAudioTarget.current = null;
    if (!file || !target) return;
    try {
      const saved = await saveAsset(mod.id, file, file.name, file.type || 'audio/mpeg');
      const nextSongs = mod.songs.map((s) => {
        if (s.id !== target.songId) return s;
        return target.kind === 'inst'
          ? { ...s, instAssetId: saved.id, instFileName: file.name, updatedAt: Date.now() }
          : { ...s, voicesAssetId: saved.id, voicesFileName: file.name, updatedAt: Date.now() };
      });
      onUpdateMod({ ...mod, songs: nextSongs, updatedAt: Date.now() });
      onToast(`Attached ${target.kind === 'inst' ? 'Inst' : 'Voices'}: ${file.name}`);
    } catch {
      onToast('Could not store audio file.', 'error');
    }
  };

  const triggerAttachSkin = (kind: 'noteSkinPng' | 'noteSkinXml' | 'splashPng' | 'splashXml') => {
    pendingSkinTarget.current = kind;
    if (skinInputRef.current) {
      skinInputRef.current.accept = kind.endsWith('Xml') ? '.xml,text/xml' : 'image/png,image/*';
      skinInputRef.current.click();
    }
  };

  const handleAttachSkin = async (file?: File) => {
    const kind = pendingSkinTarget.current;
    pendingSkinTarget.current = null;
    if (!file || !kind) return;
    try {
      const mime = kind.endsWith('Xml') ? 'text/xml' : file.type || 'image/png';
      const saved = await saveAsset(mod.id, file, file.name, mime);
      const patch: Partial<ModRecord> =
        kind === 'noteSkinPng'
          ? { noteSkinAssetId: saved.id, noteSkinFileName: file.name }
          : kind === 'noteSkinXml'
            ? { noteSkinXmlAssetId: saved.id, noteSkinXmlFileName: file.name }
            : kind === 'splashPng'
              ? { noteSplashAssetId: saved.id, noteSplashFileName: file.name }
              : { noteSplashXmlAssetId: saved.id, noteSplashXmlFileName: file.name };
      onUpdateMod({ ...mod, ...patch, updatedAt: Date.now() });
      onToast(`Attached ${file.name}`);
    } catch {
      onToast('Could not store skin asset.', 'error');
    }
  };

  const clearSkinAssets = (group: 'noteSkin' | 'splash') => {
    const patch: Partial<ModRecord> =
      group === 'noteSkin'
        ? {
            noteSkinAssetId: undefined,
            noteSkinFileName: undefined,
            noteSkinXmlAssetId: undefined,
            noteSkinXmlFileName: undefined,
          }
        : {
            noteSplashAssetId: undefined,
            noteSplashFileName: undefined,
            noteSplashXmlAssetId: undefined,
            noteSplashXmlFileName: undefined,
          };
    onUpdateMod({ ...mod, ...patch, updatedAt: Date.now() });
    onToast(group === 'noteSkin' ? 'Cleared custom note skin.' : 'Cleared custom note splashes.');
  };

  const updateSongField = (songId: string, patch: Partial<SongRecord>) => {
    onUpdateMod({
      ...mod,
      songs: mod.songs.map((s) => (s.id === songId ? { ...s, ...patch, updatedAt: Date.now() } : s)),
      updatedAt: Date.now(),
    });
  };

  const deleteSong = (songId: string) => {
    onUpdateMod({
      ...mod,
      songs: mod.songs.filter((s) => s.id !== songId),
      updatedAt: Date.now(),
    });
    onToast('Song removed.');
  };

  const handleExportZip = async () => {
    setExporting(true);
    try {
      const blob = await exportModToZip(mod);
      const safe = mod.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'fnf-mod';
      triggerDownload(blob, `${safe}.zip`);
      onToast(`Exported ${mod.name}.zip`);
    } catch {
      onToast('Failed to build mod ZIP archive.', 'error');
    } finally {
      setExporting(false);
    }
  };

  const handleSaveCharacters = (characters: CharacterRecord[]) => {
    onUpdateMod({ ...mod, characters, updatedAt: Date.now() });
  };

  const handleSaveStagesAndScripts = (stages: StageRecord[], scripts: ScriptRecord[]) => {
    const firstStageId = stages[0]?.id;
    const validIds = new Set(stages.map((st) => st.id));
    const nextSongs = mod.songs.map((s) => {
      if (s.stageId === '__none__') return s;
      if (s.stageId && validIds.has(s.stageId)) return s;
      return { ...s, stageId: firstStageId, updatedAt: Date.now() };
    });
    onUpdateMod({ ...mod, stages, scripts, songs: nextSongs, updatedAt: Date.now() });
  };

  const handleSaveStages = (stages: StageRecord[]) => {
    handleSaveStagesAndScripts(stages, mod.scripts || []);
  };

  const handleApplyStageToAllSongs = (stageId: string) => {
    const nextSongs = mod.songs.map((s) => ({ ...s, stageId, updatedAt: Date.now() }));
    onUpdateMod({ ...mod, songs: nextSongs, updatedAt: Date.now() });
    const stageName = mod.stages.find((st) => st.id === stageId)?.name || 'stage';
    onToast(`Applied "${stageName}" to all ${mod.songs.length} songs.`);
  };

  const handleSaveScripts = (scripts: ScriptRecord[]) => {
    onUpdateMod({ ...mod, scripts, updatedAt: Date.now() });
  };

  const handleSaveImages = (images: ModImageRecord[]) => {
    onUpdateMod({ ...mod, images, updatedAt: Date.now() });
  };

  const handleSaveVideos = (videos: ModVideoRecord[]) => {
    onUpdateMod({ ...mod, videos, updatedAt: Date.now() });
  };

  const handleSaveDialogues = (dialogues: DialogueConfig[]) => {
    onUpdateMod({ ...mod, dialogues, updatedAt: Date.now() });
  };

  const handleSaveDialogueCharacters = (dialogueCharacters: DialogueCharacterRecord[]) => {
    onUpdateMod({ ...mod, dialogueCharacters, updatedAt: Date.now() });
  };

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6 pb-24 md:pb-12">
      {/* Hidden inputs */}
      <input
        ref={chartInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => {
          handleImportChartJson(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <input
        ref={audioInputRef}
        type="file"
        accept="audio/*,.ogg,.mp3,.wav,.m4a"
        className="hidden"
        onChange={(e) => {
          handleAttachAudio(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <input
        ref={skinInputRef}
        type="file"
        className="hidden"
        onChange={(e) => {
          handleAttachSkin(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-[#272b36]">
        <div className="space-y-2 min-w-0">
          <button
            onClick={onBack}
            className="text-xs font-medium text-[#939aab] hover:text-[#f2f4f8] inline-flex items-center gap-1.5 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            All Mods
          </button>
          <input
            type="text"
            value={mod.name}
            onChange={(e) => onUpdateMod({ ...mod, name: e.target.value, updatedAt: Date.now() })}
            aria-label="Mod name"
            className="block w-full bg-transparent font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#f2f4f8] border-b border-transparent focus:border-[#ff4655] focus:outline-none pb-0.5"
          />
          <p className="text-xs text-[#939aab] tabular-nums">
            {mod.songs.length} {mod.songs.length === 1 ? 'song' : 'songs'} · {mod.characters.length}{' '}
            {mod.characters.length === 1 ? 'character' : 'characters'} · {mod.stages.length}{' '}
            {mod.stages.length === 1 ? 'stage' : 'stages'} · {mod.scripts?.length || 0}{' '}
            {(mod.scripts?.length || 0) === 1 ? 'script' : 'scripts'} · {formatBytes(storageBytes)}{' '}
            local
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={handleExportZip}
            disabled={exporting}
            className="min-h-[44px] px-4 py-2 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-medium flex items-center gap-2 whitespace-nowrap disabled:opacity-60"
          >
            <Download className="w-4 h-4" />
            {exporting ? 'Packing...' : 'Export .zip'}
          </button>

          {confirmDelete ? (
            <button
              onClick={() => onDeleteMod(mod.id)}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-[#f43f5e] text-white text-xs font-semibold whitespace-nowrap"
            >
              Confirm Delete
            </button>
          ) : (
            <button
              onClick={() => setConfirmDelete(true)}
              onBlur={() => setTimeout(() => setConfirmDelete(false), 200)}
              aria-label="Delete mod"
              className="min-h-[44px] min-w-[44px] rounded-lg bg-[#15171e] hover:bg-[#1c1f29] border border-[#272b36] text-[#939aab] hover:text-[#f43f5e] flex items-center justify-center"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Segmented Workspace Tabs */}
      <div className="flex md:inline-flex overflow-x-auto md:flex-wrap max-w-full items-center gap-1 p-1 rounded-xl bg-[#15171e] border border-[#272b36]">
        {(
          [
            { id: 'songs', label: `Songs (${mod.songs.length})` },
            { id: 'characters', label: `Characters (${mod.characters.length})` },
            { id: 'stages', label: `Stages (${mod.stages.length})` },
            { id: 'scripts', label: `Scripts (${mod.scripts?.length || 0})` },
            { id: 'images', label: `Images (${mod.images?.length || 0})` },
            { id: 'videos', label: `Videos (${mod.videos?.length || 0})` },
            { id: 'dialogue', label: `Dialogue (${mod.dialogues?.length || 0})` },
            { id: 'folders', label: 'Folders' },
            { id: 'spritesheet', label: 'Spritesheet Maker' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            onClick={() => setTab(item.id)}
            className={`min-h-[44px] px-3.5 sm:px-4 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              tab === item.id
                ? 'bg-[#1c1f29] text-[#f2f4f8]'
                : 'text-[#939aab] hover:text-[#f2f4f8]'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Tab Body */}
      {tab === 'songs' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-xl font-bold tracking-tight">Songs &amp; Charts</h2>
              <p className="text-sm text-[#939aab] mt-0.5">
                Create a blank song to chart from scratch or import any FNF / Psych Engine chart JSON.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => chartInputRef.current?.click()}
                className="min-h-[44px] px-4 py-2 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-sm font-medium flex items-center gap-2 whitespace-nowrap"
              >
                <Upload className="w-4 h-4" />
                Import FNF JSON
              </button>
              <button
                onClick={addBlankSong}
                className="min-h-[44px] px-4 py-2 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-sm font-semibold flex items-center gap-2 whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                New Song
              </button>
            </div>
          </div>

          {mod.songs.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#373c4b] bg-[#15171e]/60 px-6 py-14 text-center">
              <p className="font-display text-lg font-semibold">No songs in this mod yet</p>
              <p className="text-sm text-[#939aab] mt-1 max-w-md mx-auto">
                Add a blank song to open the chart editor, or drop in an existing FNF `.json` chart.
              </p>
              <div className="mt-5 flex flex-wrap justify-center gap-2.5">
                <button
                  onClick={addBlankSong}
                  className="min-h-[44px] px-4 py-2 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-sm font-semibold inline-flex items-center gap-2"
                >
                  <Plus className="w-4 h-4" />
                  Create Blank Song
                </button>
                <button
                  onClick={() => chartInputRef.current?.click()}
                  className="min-h-[44px] px-4 py-2 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-sm font-medium inline-flex items-center gap-2"
                >
                  <Upload className="w-4 h-4" />
                  Import Chart JSON
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {mod.songs.map((song) => {
                const counts = countChartNotes(song.chart);
                const gfPart = detectChartGfPart(song.chart);
                const eventCount = song.chart.events?.length || 0;
                const songSlug = slugifySimple(song.title);
                const compactSongSlug = song.title.toLowerCase().replace(/[^a-z0-9]/g, '');
                const matchedFileScripts = (mod.scripts || []).filter(
                  (sc) =>
                    sc.source !== 'chart' &&
                    sc.scope === 'song' &&
                    (sc.songSlug === songSlug ||
                      (Boolean(compactSongSlug) &&
                        (sc.songSlug || '').toLowerCase().replace(/[^a-z0-9]/g, '') ===
                          compactSongSlug))
                ).length;
                const scriptRefCount = Math.max(
                  song.chart.scriptRefs?.length || 0,
                  matchedFileScripts
                );
                const bpmShifts = Math.max(
                  0,
                  buildTimingMap(song.bpm, song.chart.notes, song.chart.events).length - 1
                );
                const pb = getPersonalBest(mod.id, song.id, song.difficulty);
                return (
                  <div
                    key={song.id}
                    className="rounded-2xl border border-[#272b36] bg-[#15171e] p-5 space-y-4"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="min-w-0">
                        <h3 className="font-display text-lg font-bold truncate">{song.title}</h3>
                        <p className="text-xs text-[#939aab] font-mono tabular-nums mt-0.5">
                          {song.difficulty} · {song.bpm} BPM
                          {bpmShifts > 0 ? ` (${bpmShifts} shifts)` : ''} · {song.speed.toFixed(1)}x ·{' '}
                          {counts.total} notes
                          {counts.hurt > 0 ? ` · ${counts.hurt} hurt` : ''}
                          {gfPart.hasGfPart ? ` · GF sings (${gfPart.gfNotes})` : ''}
                          {eventCount > 0 ? ` · ${eventCount} events` : ''}
                          {scriptRefCount > 0 ? (
                            <>
                              {' · '}
                              <button
                                type="button"
                                onClick={() => setTab('scripts')}
                                className="underline decoration-[#373c4b] hover:text-[#f2f4f8] transition-colors"
                              >
                                {matchedFileScripts > 0
                                  ? `${matchedFileScripts} song script${matchedFileScripts === 1 ? '' : 's'}`
                                  : `${scriptRefCount} script ref${scriptRefCount === 1 ? '' : 's'}`}
                              </button>
                            </>
                          ) : null}{' '}
                          · {formatTimeMs(song.durationMs)}
                        </p>
                        {pb && (
                          <p className="text-[11px] font-mono tabular-nums text-[#22c55e] mt-1 inline-flex items-center gap-1.5">
                            <Trophy className="w-3 h-3 shrink-0" />
                            <span>
                              Best: {pb.rating} · {pb.score.toLocaleString()} · {pb.accuracy.toFixed(1)}%
                              {pb.misses === 0 ? ' · FC' : ` · ${pb.misses}m`}
                            </span>
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          onClick={() => onPlaySong(song)}
                          className="min-h-[44px] px-4 py-2 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          Play
                        </button>
                        <button
                          onClick={() => onEditSong(song)}
                          className="min-h-[44px] px-4 py-2 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <SlidersHorizontal className="w-3.5 h-3.5" />
                          Edit Chart
                        </button>
                        <button
                          onClick={() => {
                            const json = exportFnfChartJson(song.chart);
                            const safe =
                              song.title.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'chart';
                            triggerDownload(
                              new Blob([json], { type: 'application/json' }),
                              `${safe}.json`
                            );
                            onToast(`Exported ${safe}.json`);
                          }}
                          aria-label={`Export ${song.title} JSON`}
                          className="min-h-[44px] min-w-[44px] rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] flex items-center justify-center text-[#939aab] hover:text-[#f2f4f8]"
                        >
                          <Download className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => deleteSong(song.id)}
                          aria-label={`Delete ${song.title}`}
                          className="min-h-[44px] min-w-[44px] rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] flex items-center justify-center text-[#939aab] hover:text-[#f43f5e]"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {/* Quick Asset & Cast Assignments */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 pt-4 border-t border-[#272b36]">
                      <button
                        onClick={() => triggerAttachAudio(song.id, 'inst')}
                        className="min-h-[42px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] flex items-center gap-2 text-xs text-left min-w-0"
                      >
                        <Music2 className="w-3.5 h-3.5 text-[#ff4655] shrink-0" />
                        <span className="truncate">
                          {song.instFileName ? `Inst: ${song.instFileName}` : 'Add Inst Audio'}
                        </span>
                      </button>
                      <button
                        onClick={() => triggerAttachAudio(song.id, 'voices')}
                        className="min-h-[42px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] flex items-center gap-2 text-xs text-left min-w-0"
                      >
                        <Music2 className="w-3.5 h-3.5 text-[#06b6d4] shrink-0" />
                        <span className="truncate">
                          {song.voicesFileName ? `Vocals: ${song.voicesFileName}` : 'Add Voices Audio'}
                        </span>
                      </button>

                      <select
                        value={song.opponentId || ''}
                        onChange={(e) =>
                          updateSongField(song.id, { opponentId: e.target.value || undefined })
                        }
                        aria-label="Opponent character"
                        className="min-h-[42px] px-2.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs text-[#f2f4f8]"
                      >
                        <option value="">Opp: Silhouette</option>
                        {mod.characters.map((c) => (
                          <option key={c.id} value={c.id}>
                            Opp: {c.name}
                          </option>
                        ))}
                      </select>

                      <select
                        value={song.playerId || ''}
                        onChange={(e) =>
                          updateSongField(song.id, { playerId: e.target.value || undefined })
                        }
                        aria-label="Player character"
                        className="min-h-[42px] px-2.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs text-[#f2f4f8]"
                      >
                        <option value="">Player: Silhouette</option>
                        {mod.characters.map((c) => (
                          <option key={c.id} value={c.id}>
                            Player: {c.name}
                          </option>
                        ))}
                      </select>

                      <select
                        value={song.gfId === '__none__' ? '' : song.gfId || ''}
                        onChange={(e) =>
                          updateSongField(song.id, {
                            gfId: e.target.value ? e.target.value : '__none__',
                          })
                        }
                        aria-label="Girlfriend character"
                        className="min-h-[42px] px-2.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs text-[#f2f4f8]"
                      >
                        <option value="">GF: None</option>
                        {mod.characters.map((c) => (
                          <option key={c.id} value={c.id}>
                            GF: {c.name}
                          </option>
                        ))}
                      </select>

                      <select
                        value={song.stageId || (mod.stages[0]?.id ?? '__none__')}
                        onChange={(e) =>
                          updateSongField(song.id, { stageId: e.target.value })
                        }
                        aria-label="Stage"
                        className="min-h-[42px] px-2.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs text-[#f2f4f8]"
                      >
                        <option value="__none__">Stage: Default Grid</option>
                        {mod.stages.map((st) => (
                          <option key={st.id} value={st.id}>
                            Stage: {st.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Collapsible Custom Note Skin & Note Splashes Card */}
          <div className="rounded-2xl border border-[#272b36] bg-[#15171e] overflow-hidden">
            <button
              type="button"
              onClick={() => setSkinPanelOpen((v) => !v)}
              className="w-full px-5 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-[#1c1f29]/60 transition-colors"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Sparkles className="w-4 h-4 text-[#ff4655] shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#f2f4f8]">
                    Custom Note Skin &amp; Splashes
                  </div>
                  <div className="text-[11px] text-[#939aab] truncate">
                    {mod.noteSkinAssetId && mod.noteSkinXmlAssetId
                      ? `Skin: ${mod.noteSkinFileName || 'NOTE_assets.png'}`
                      : 'Default vector arrows'}
                    {' · '}
                    {mod.noteSplashAssetId && mod.noteSplashXmlAssetId
                      ? `Splashes: ${mod.noteSplashFileName || 'noteSplashes.png'}`
                      : 'Procedural hit bursts'}
                  </div>
                </div>
              </div>
              {skinPanelOpen ? (
                <ChevronUp className="w-4 h-4 text-[#939aab] shrink-0" />
              ) : (
                <ChevronDown className="w-4 h-4 text-[#939aab] shrink-0" />
              )}
            </button>

            {skinPanelOpen && (
              <div className="px-5 pb-5 pt-2 border-t border-[#272b36] grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-[#f2f4f8]">
                      Note Skin (NOTE_assets)
                    </span>
                    {(mod.noteSkinAssetId || mod.noteSkinXmlAssetId) && (
                      <button
                        type="button"
                        onClick={() => clearSkinAssets('noteSkin')}
                        className="text-[11px] text-[#939aab] hover:text-[#f43f5e] inline-flex items-center gap-1"
                      >
                        <X className="w-3 h-3" /> Clear
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => triggerAttachSkin('noteSkinPng')}
                      className="min-h-[40px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs flex items-center gap-2 truncate"
                    >
                      <Upload className="w-3.5 h-3.5 text-[#06b6d4] shrink-0" />
                      <span className="truncate">{mod.noteSkinFileName || 'Upload PNG'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => triggerAttachSkin('noteSkinXml')}
                      className="min-h-[40px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs flex items-center gap-2 truncate"
                    >
                      <Upload className="w-3.5 h-3.5 text-[#d946ef] shrink-0" />
                      <span className="truncate">{mod.noteSkinXmlFileName || 'Upload XML'}</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-[#f2f4f8]">
                      Note Splashes (noteSplashes)
                    </span>
                    {(mod.noteSplashAssetId || mod.noteSplashXmlAssetId) && (
                      <button
                        type="button"
                        onClick={() => clearSkinAssets('splash')}
                        className="text-[11px] text-[#939aab] hover:text-[#f43f5e] inline-flex items-center gap-1"
                      >
                        <X className="w-3 h-3" /> Clear
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => triggerAttachSkin('splashPng')}
                      className="min-h-[40px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs flex items-center gap-2 truncate"
                    >
                      <Upload className="w-3.5 h-3.5 text-[#22c55e] shrink-0" />
                      <span className="truncate">{mod.noteSplashFileName || 'Upload PNG'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => triggerAttachSkin('splashXml')}
                      className="min-h-[40px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs flex items-center gap-2 truncate"
                    >
                      <Upload className="w-3.5 h-3.5 text-[#f59e0b] shrink-0" />
                      <span className="truncate">{mod.noteSplashXmlFileName || 'Upload XML'}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'characters' && (
        <CharacterStudio
          modId={mod.id}
          characters={mod.characters}
          selectedCharacterId={focusedCharId}
          onOpenSpritesheetGenerator={(charId) => {
            setSpritesheetTargetCharId(charId || null);
            setTab('spritesheet');
          }}
          onSaveCharacters={handleSaveCharacters}
          onToast={onToast}
        />
      )}

      {tab === 'stages' && (
        <StageStudio
          modId={mod.id}
          stages={mod.stages}
          scripts={mod.scripts || []}
          songCount={mod.songs.length}
          onSaveStages={handleSaveStages}
          onSaveStagesAndScripts={handleSaveStagesAndScripts}
          onApplyToAllSongs={handleApplyStageToAllSongs}
          onToast={onToast}
        />
      )}

      {tab === 'scripts' && (
        <ScriptsPanel
          modId={mod.id}
          scripts={mod.scripts || []}
          onSaveScripts={handleSaveScripts}
          onToast={onToast}
        />
      )}

      {tab === 'images' && (
        <ImagesPanel
          modId={mod.id}
          images={mod.images || []}
          onSaveImages={handleSaveImages}
          onToast={onToast}
        />
      )}

      {tab === 'videos' && (
        <VideosPanel
          modId={mod.id}
          videos={mod.videos || []}
          onSaveVideos={handleSaveVideos}
          onToast={onToast}
        />
      )}

      {tab === 'spritesheet' && (
        <SpritesheetGenerator
          modId={mod.id}
          characters={mod.characters}
          defaultTargetCharacterId={spritesheetTargetCharId}
          onApplyCharacter={(nextCharacters, selectedCharId) => {
            handleSaveCharacters(nextCharacters);
            setFocusedCharId(selectedCharId);
            setTab('characters');
          }}
          onToast={onToast}
        />
      )}

      {tab === 'dialogue' && (
        <DialogueStudio
          modId={mod.id}
          songs={mod.songs}
          stages={mod.stages}
          images={mod.images || []}
          dialogues={mod.dialogues || []}
          dialogueCharacters={mod.dialogueCharacters || []}
          onSaveDialogues={handleSaveDialogues}
          onSaveDialogueCharacters={handleSaveDialogueCharacters}
          onToast={onToast}
        />
      )}

      {tab === 'folders' && (
        <ModFilesPanel
          mod={mod}
          onUpdateMod={onUpdateMod}
          onJump={(target) => {
            if ('editSong' in target) {
              onEditSong(target.editSong);
            } else {
              setTab(target.tab);
            }
          }}
          onToast={onToast}
        />
      )}
    </div>
  );
};
