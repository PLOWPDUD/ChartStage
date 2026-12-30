import React, { useEffect, useRef, useState } from 'react';
import {
  FolderOpen,
  Plus,
  Settings,
  SlidersHorizontal,
  Upload,
  Users,
  Play,
  Download,
} from 'lucide-react';
import { AppView, ModRecord, PlayerSettings, SongRecord } from './types/fnf';
import { createBlankChart, makeId, parseFnfChartJson } from './lib/fnfParser';
import { buildChartRefScripts } from './lib/scriptParser';
import {
  deleteMod,
  getAllMods,
  loadSettings,
  saveMod,
  saveSettings,
} from './lib/storage';
import {
  exportModToZip,
  importModFromFolder,
  importModFromZip,
  triggerDownload,
} from './lib/modArchive';
import { ModWorkspace } from './components/ModWorkspace';
import { ChartEditor } from './components/ChartEditor';
import { GameCanvas } from './components/GameCanvas';
import { SettingsView } from './components/SettingsView';

interface ToastMessage {
  id: number;
  text: string;
  tone: 'ok' | 'error';
}

export default function App() {
  const [mods, setMods] = useState<ModRecord[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [view, setView] = useState<AppView>('library');
  const [activeModId, setActiveModId] = useState<string | null>(null);
  const [activeSongId, setActiveSongId] = useState<string | null>(null);
  const [modTab, setModTab] = useState<'songs' | 'characters' | 'stages'>('songs');
  const [playStartMs, setPlayStartMs] = useState(0);
  const [settings, setSettings] = useState<PlayerSettings>(() => loadSettings());
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [isImporting, setIsImporting] = useState(false);

  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const quickChartInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number>(0);

  const showToast = (text: string, tone: 'ok' | 'error' = 'ok') => {
    window.clearTimeout(toastTimerRef.current);
    setToast({ id: Date.now(), text, tone });
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  };

  useEffect(() => {
    getAllMods()
      .then((loaded) => {
        setMods(loaded);
        if (loaded.length > 0) setActiveModId(loaded[0].id);
      })
      .catch(() => {
        showToast('Local storage unavailable.', 'error');
      })
      .finally(() => setHydrated(true));
  }, []);

  const activeMod = mods.find((m) => m.id === activeModId) || null;
  const activeSong = activeMod?.songs.find((s) => s.id === activeSongId) || activeMod?.songs[0] || null;

  const handleUpdateSettings = (patch: Partial<PlayerSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSettings(next);
      return next;
    });
  };

  const handlePersistMod = async (updated: ModRecord) => {
    setMods((prev) => {
      const exists = prev.some((m) => m.id === updated.id);
      const next = exists
        ? prev.map((m) => (m.id === updated.id ? updated : m))
        : [updated, ...prev];
      return next.sort((a, b) => b.updatedAt - a.updatedAt);
    });
    await saveMod(updated);
  };

  const handleCreateMod = async () => {
    const num = mods.length + 1;
    const blank: ModRecord = {
      id: makeId('mod'),
      name: `Untitled Mod ${num}`,
      author: '',
      description: '',
      version: '1.0.0',
      accentColor: '#ff4655',
      songs: [],
      characters: [],
      stages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await handlePersistMod(blank);
    setActiveModId(blank.id);
    setActiveSongId(null);
    setModTab('songs');
    setView('mod');
    showToast(`Created ${blank.name}`);
  };

  const handleDeleteMod = async (modId: string) => {
    await deleteMod(modId);
    const remaining = mods.filter((m) => m.id !== modId);
    setMods(remaining);
    setActiveModId(remaining[0]?.id || null);
    setActiveSongId(null);
    setView('library');
    showToast('Mod deleted.');
  };

  const handleImportZip = async (file?: File) => {
    if (!file) return;
    setIsImporting(true);
    try {
      const imported = await importModFromZip(file);
      setMods((prev) => [imported, ...prev]);
      setActiveModId(imported.id);
      setActiveSongId(imported.songs[0]?.id || null);
      setModTab('songs');
      setView('mod');
      const scCount = imported.scripts?.length || 0;
      showToast(
        `Imported "${imported.name}" (${imported.songs.length} songs, ${imported.characters.length} chars${scCount > 0 ? `, ${scCount} scripts` : ''})`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to import mod ZIP.', 'error');
    } finally {
      setIsImporting(false);
    }
  };

  const handleImportFolder = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setIsImporting(true);
    try {
      const imported = await importModFromFolder(files);
      setMods((prev) => [imported, ...prev]);
      setActiveModId(imported.id);
      setActiveSongId(imported.songs[0]?.id || null);
      setModTab('songs');
      setView('mod');
      const scCount = imported.scripts?.length || 0;
      showToast(
        `Imported "${imported.name}" (${imported.songs.length} songs, ${imported.characters.length} chars${scCount > 0 ? `, ${scCount} scripts` : ''})`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to import mod folder.', 'error');
    } finally {
      setIsImporting(false);
    }
  };

  const handleQuickImportChart = async (file?: File) => {
    if (!file) return;
    try {
      const text = await file.text();
      const { chart, estimatedDurationMs } = parseFnfChartJson(text);
      const song: SongRecord = {
        id: makeId('song'),
        title: chart.song,
        difficulty: 'Normal',
        bpm: chart.bpm,
        speed: chart.speed,
        durationMs: estimatedDurationMs,
        needsVoices: chart.needsVoices,
        chart,
        updatedAt: Date.now(),
      };

      let targetMod = activeMod;
      const chartScripts =
        chart.scriptRefs && chart.scriptRefs.length > 0
          ? buildChartRefScripts(chart.song, chart.scriptRefs, targetMod?.scripts || [])
          : [];
      if (!targetMod) {
        targetMod = {
          id: makeId('mod'),
          name: `${chart.song} Mod`,
          author: '',
          description: '',
          version: '1.0.0',
          accentColor: '#ff4655',
          songs: [song],
          characters: [],
          stages: [],
          scripts: chartScripts,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
      } else {
        targetMod = {
          ...targetMod,
          songs: [...targetMod.songs, song],
          scripts:
            chartScripts.length > 0
              ? [...(targetMod.scripts || []), ...chartScripts]
              : targetMod.scripts || [],
          updatedAt: Date.now(),
        };
      }

      await handlePersistMod(targetMod);
      setActiveModId(targetMod.id);
      setActiveSongId(song.id);
      setView('editor');
      showToast(`Imported FNF chart: ${chart.song}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Invalid FNF chart JSON.', 'error');
    }
  };

  const handleOpenChartEditorShortcut = async () => {
    if (activeMod && activeSong) {
      setView('editor');
      return;
    }
    if (activeMod && activeMod.songs.length === 0) {
      const newSong: SongRecord = {
        id: makeId('song'),
        title: 'Track 1',
        difficulty: 'Normal',
        bpm: 120,
        speed: 2.2,
        durationMs: 60000,
        needsVoices: true,
        chart: createBlankChart('Track 1', 120, 2.2),
        updatedAt: Date.now(),
      };
      const updated = { ...activeMod, songs: [newSong], updatedAt: Date.now() };
      await handlePersistMod(updated);
      setActiveSongId(newSong.id);
      setView('editor');
      return;
    }
    // No mods at all — create a blank mod + song straight into the chart editor
    const song: SongRecord = {
      id: makeId('song'),
      title: 'Track 1',
      difficulty: 'Normal',
      bpm: 120,
      speed: 2.2,
      durationMs: 60000,
      needsVoices: true,
      chart: createBlankChart('Track 1', 120, 2.2),
      updatedAt: Date.now(),
    };
    const mod: ModRecord = {
      id: makeId('mod'),
      name: 'Untitled Mod 1',
      author: '',
      description: '',
      version: '1.0.0',
      accentColor: '#ff4655',
      songs: [song],
      characters: [],
      stages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await handlePersistMod(mod);
    setActiveModId(mod.id);
    setActiveSongId(song.id);
    setView('editor');
    showToast('Created blank song ready to chart.');
  };

  const handleOpenCharactersShortcut = async () => {
    if (activeMod) {
      setModTab('characters');
      setView('mod');
      return;
    }
    const mod: ModRecord = {
      id: makeId('mod'),
      name: 'Untitled Mod 1',
      author: '',
      description: '',
      version: '1.0.0',
      accentColor: '#ff4655',
      songs: [],
      characters: [],
      stages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await handlePersistMod(mod);
    setActiveModId(mod.id);
    setModTab('characters');
    setView('mod');
  };

  const handleUpdateSongInMod = async (updatedSong: SongRecord) => {
    if (!activeMod) return;
    const nextMod: ModRecord = {
      ...activeMod,
      songs: activeMod.songs.map((s) => (s.id === updatedSong.id ? updatedSong : s)),
      updatedAt: Date.now(),
    };
    await handlePersistMod(nextMod);
  };

  const startPlay = (song: SongRecord, fromMs = 0) => {
    setActiveSongId(song.id);
    setPlayStartMs(fromMs);
    setView('play');
  };

  const playerChar = activeMod?.characters.find((c) => c.id === activeSong?.playerId);
  const opponentChar = activeMod?.characters.find((c) => c.id === activeSong?.opponentId);
  const gfChar =
    activeSong?.gfId && activeSong.gfId !== '__none__'
      ? activeMod?.characters.find((c) => c.id === activeSong.gfId)
      : undefined;
  const activeStage =
    activeSong?.stageId === '__none__'
      ? undefined
      : activeMod?.stages.find((st) => st.id === activeSong?.stageId) || activeMod?.stages[0];

  return (
    <div
      className={`${
        view === 'editor' ? 'h-dvh overflow-hidden' : 'min-h-screen overflow-x-hidden'
      } bg-[#0d0e12] text-[#f2f4f8] flex flex-col`}
    >
      {/* Hidden Global Import Inputs */}
      <input
        ref={zipInputRef}
        type="file"
        accept=".zip,application/zip"
        className="hidden"
        onChange={(e) => {
          handleImportZip(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        className="hidden"
        {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
        onChange={(e) => {
          handleImportFolder(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={quickChartInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => {
          handleQuickImportChart(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {/* Fullscreen 60fps Rhythm Gameplay */}
      {view === 'play' && activeSong && (
        <GameCanvas
          modId={activeMod?.id}
          song={activeSong}
          playerChar={playerChar}
          opponentChar={opponentChar}
          gfChar={gfChar}
          modCharacters={activeMod?.characters}
          modStages={activeMod?.stages}
          modImages={activeMod?.images}
          modVideos={activeMod?.videos}
          modScripts={activeMod?.scripts}
          modDialogues={activeMod?.dialogues}
          modDialogueCharacters={activeMod?.dialogueCharacters}
          stage={activeStage}
          noteSkinAssetId={activeMod?.noteSkinAssetId}
          noteSkinXmlAssetId={activeMod?.noteSkinXmlAssetId}
          noteSplashAssetId={activeMod?.noteSplashAssetId}
          noteSplashXmlAssetId={activeMod?.noteSplashXmlAssetId}
          settings={settings}
          startTimeMs={playStartMs}
          onExit={() => setView(playStartMs > 0 ? 'editor' : 'mod')}
          onEditChart={() => setView('editor')}
        />
      )}

      {/* Standard Studio Top Bar (3-zone contract) */}
      {view !== 'play' && (
        <header className="sticky top-0 z-30 h-12 sm:h-16 pt-safe bg-[#0d0e12]/95 border-b border-[#272b36] shrink-0">
          <div className="h-full max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 flex items-center justify-between gap-4 sm:gap-8">
            <button
              onClick={() => setView('library')}
              className="font-display text-base sm:text-lg font-bold tracking-tight text-[#f2f4f8] whitespace-nowrap shrink-0"
            >
              ChartStage
            </button>

            <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#939aab]">
              <button
                onClick={() => setView('library')}
                className={`whitespace-nowrap shrink-0 hover:text-[#f2f4f8] transition-colors ${
                  view === 'library' || view === 'mod' ? 'text-[#f2f4f8]' : ''
                }`}
              >
                Mods
              </button>
              <button
                onClick={handleOpenChartEditorShortcut}
                className={`whitespace-nowrap shrink-0 hover:text-[#f2f4f8] transition-colors ${
                  view === 'editor' ? 'text-[#f2f4f8]' : ''
                }`}
              >
                Chart Editor
              </button>
              <button
                onClick={handleOpenCharactersShortcut}
                className={`whitespace-nowrap shrink-0 hover:text-[#f2f4f8] transition-colors ${
                  view === 'mod' && modTab === 'characters' ? 'text-[#f2f4f8]' : ''
                }`}
              >
                Characters
              </button>
              <button
                onClick={() => setView('settings')}
                className={`whitespace-nowrap shrink-0 hover:text-[#f2f4f8] transition-colors ${
                  view === 'settings' ? 'text-[#f2f4f8]' : ''
                }`}
              >
                Settings
              </button>
            </nav>

            <div className="flex items-center shrink-0">
              <button
                onClick={handleCreateMod}
                className="min-h-[38px] sm:min-h-[40px] px-3 sm:px-4 py-1.5 sm:py-2 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs sm:text-sm font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>New Mod</span>
              </button>
            </div>
          </div>
        </header>
      )}

      {/* Main Content */}
      {view !== 'play' && (
        <main className="flex-1 min-h-0 flex flex-col">
          {view === 'library' && (
            <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 space-y-12 pb-24 md:pb-14">
              {!hydrated ? (
                <div className="py-24 text-center text-sm text-[#939aab]">Loading workspace...</div>
              ) : mods.length === 0 ? (
                <>
                  {/* Purposefully Empty Mod Stage Hero */}
                  <section className="rounded-3xl border border-[#272b36] bg-[#15171e] overflow-hidden">
                    <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch">
                      <div className="lg:col-span-7 p-8 sm:p-12 flex flex-col justify-center space-y-6">
                        <div className="space-y-3">
                          <p className="text-xs font-medium text-[#939aab]">
                            Empty sandbox · Saved locally in your browser
                          </p>
                          <h1 className="font-display text-3xl sm:text-5xl font-bold tracking-tight text-[#f2f4f8] leading-[1.08]">
                            Your mod stage starts empty.
                          </h1>
                          <p className="text-base text-[#939aab] max-w-xl leading-relaxed">
                            Create a blank mod from scratch, open the chart editor, or drop in an existing Friday Night Funkin&apos; chart JSON or mod pack to play and edit.
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-3 pt-1">
                          <button
                            onClick={handleCreateMod}
                            className="min-h-[48px] px-6 py-2.5 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap"
                          >
                            <Plus className="w-4 h-4" />
                            Create Mod
                          </button>
                          <button
                            onClick={() => folderInputRef.current?.click()}
                            disabled={isImporting}
                            className="min-h-[48px] px-5 py-2.5 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-[#f2f4f8] text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap"
                          >
                            <FolderOpen className="w-4 h-4" />
                            {isImporting ? 'Importing...' : 'Import Folder'}
                          </button>
                          <button
                            onClick={() => zipInputRef.current?.click()}
                            disabled={isImporting}
                            className="min-h-[48px] px-5 py-2.5 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-[#f2f4f8] text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap"
                          >
                            <Upload className="w-4 h-4" />
                            Import .zip
                          </button>
                          <button
                            onClick={() => quickChartInputRef.current?.click()}
                            className="min-h-[48px] px-3 py-2 text-sm font-medium text-[#939aab] hover:text-[#f2f4f8] transition-colors whitespace-nowrap"
                          >
                            Import Chart (.json)
                          </button>
                        </div>
                      </div>

                      {/* Subtle decorative rhythm lane diagram (pure vector SVG) */}
                      <div className="lg:col-span-5 bg-[#0f1117] border-t lg:border-t-0 lg:border-l border-[#272b36] min-h-[220px] flex items-center justify-center p-8">
                        <div className="w-full max-w-[260px] space-y-5">
                          <div className="grid grid-cols-4 gap-3">
                            {[
                              { color: '#d946ef', rot: 'rotate-180', offset: 'mt-0' },
                              { color: '#06b6d4', rot: '-rotate-90', offset: 'mt-6' },
                              { color: '#22c55e', rot: 'rotate-90', offset: 'mt-2' },
                              { color: '#f43f5e', rot: 'rotate-0', offset: 'mt-8' },
                            ].map((lane, i) => (
                              <div key={i} className="flex flex-col items-center gap-4">
                                <div
                                  className="w-11 h-11 rounded-xl border-2 flex items-center justify-center bg-[#15171e]"
                                  style={{ borderColor: 'rgba(242,244,248,0.22)' }}
                                >
                                  <div
                                    className="w-3.5 h-3.5 rounded-sm rotate-45"
                                    style={{ backgroundColor: lane.color }}
                                  />
                                </div>
                                <div className="w-px h-28 bg-gradient-to-b from-[#272b36] to-transparent relative">
                                  <div
                                    className={`w-9 h-9 rounded-lg absolute left-1/2 -translate-x-1/2 ${lane.offset} opacity-90`}
                                    style={{
                                      backgroundColor: lane.color,
                                      boxShadow: `0 6px 20px -6px ${lane.color}`,
                                    }}
                                  />
                                </div>
                              </div>
                            ))}
                          </div>
                          <p className="text-center text-xs font-mono text-[#687082]">
                            0 preloaded tracks · 100% custom
                          </p>
                        </div>
                      </div>
                    </div>
                  </section>

                  {/* 3-Column Overview */}
                  <section className="grid grid-cols-1 md:grid-cols-3 gap-8 pt-2">
                    <div className="space-y-2 border-t border-[#272b36] pt-5">
                      <h2 className="font-display text-lg font-semibold">01. FNF Chart Editor</h2>
                      <p className="text-sm text-[#939aab] leading-relaxed">
                        8-lane step grid with audio waveform preview, sustain tail dragging, live tap-to-chart recording, section BPM changes, and lossless FNF JSON import/export.
                      </p>
                    </div>
                    <div className="space-y-2 border-t border-[#272b36] pt-5">
                      <h2 className="font-display text-lg font-semibold">02. Custom Characters</h2>
                      <p className="text-sm text-[#939aab] leading-relaxed">
                        Import Sparrow XML atlases, grid sprite sheets, or multi-image frame sequences with Psych Engine character JSON offsets and a live animation previewer.
                      </p>
                    </div>
                    <div className="space-y-2 border-t border-[#272b36] pt-5">
                      <h2 className="font-display text-lg font-semibold">03. Dual Audio &amp; Touch Play</h2>
                      <p className="text-sm text-[#939aab] leading-relaxed">
                        Sample-accurate Inst and Voices stems, vocal muting on miss, 60fps canvas rendering, and responsive multi-touch hitpads built for mobile browsers.
                      </p>
                    </div>
                  </section>
                </>
              ) : (
                /* Mod Library Grid */
                <div className="space-y-6">
                  <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#272b36] pb-5">
                    <div>
                      <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight">
                        Your Mods
                      </h1>
                      <p className="text-sm text-[#939aab] mt-1 tabular-nums">
                        {mods.length} {mods.length === 1 ? 'mod' : 'mods'} stored locally
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        onClick={() => folderInputRef.current?.click()}
                        disabled={isImporting}
                        className="min-h-[44px] px-4 py-2 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap"
                      >
                        <FolderOpen className="w-4 h-4" />
                        {isImporting ? 'Importing...' : 'Import Folder'}
                      </button>
                      <button
                        onClick={() => zipInputRef.current?.click()}
                        disabled={isImporting}
                        className="min-h-[44px] px-4 py-2 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap"
                      >
                        <Upload className="w-4 h-4" />
                        Import .zip
                      </button>
                      <button
                        onClick={() => quickChartInputRef.current?.click()}
                        className="min-h-[44px] px-4 py-2 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap"
                      >
                        <Upload className="w-4 h-4" />
                        Import Chart JSON
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                    {mods.map((mod) => (
                      <div
                        key={mod.id}
                        className="rounded-2xl border border-[#272b36] bg-[#15171e] hover:border-[#373c4b] transition-colors p-5 flex flex-col justify-between gap-5"
                      >
                        <div
                          onClick={() => {
                            setActiveModId(mod.id);
                            setModTab('songs');
                            setView('mod');
                          }}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              setActiveModId(mod.id);
                              setModTab('songs');
                              setView('mod');
                            }
                          }}
                          className="cursor-pointer space-y-1.5"
                        >
                          <h2 className="font-display text-xl font-bold truncate">{mod.name}</h2>
                          <p className="text-xs text-[#939aab] font-mono tabular-nums">
                            {mod.songs.length} songs · {mod.characters.length} chars ·{' '}
                            {mod.stages.length} stages
                            {(mod.scripts?.length || 0) > 0 ? ` · ${mod.scripts!.length} scripts` : ''}
                          </p>
                        </div>

                        <div className="flex items-center gap-2 pt-3 border-t border-[#272b36]">
                          <button
                            onClick={() => {
                              setActiveModId(mod.id);
                              setModTab('songs');
                              setView('mod');
                            }}
                            className="flex-1 min-h-[42px] px-3 rounded-lg bg-[#1c1f29] hover:bg-[#252936] text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap"
                          >
                            <FolderOpen className="w-3.5 h-3.5" />
                            Open Mod
                          </button>
                          {mod.songs[0] && (
                            <button
                              onClick={() => {
                                setActiveModId(mod.id);
                                startPlay(mod.songs[0]);
                              }}
                              aria-label={`Play ${mod.songs[0].title}`}
                              className="min-h-[42px] px-3.5 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
                            >
                              <Play className="w-3.5 h-3.5 fill-current" />
                              Play
                            </button>
                          )}
                          <button
                            onClick={async () => {
                              try {
                                const blob = await exportModToZip(mod);
                                const safe =
                                  mod.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'fnf-mod';
                                triggerDownload(blob, `${safe}.zip`);
                                showToast(`Exported ${mod.name}.zip`);
                              } catch {
                                showToast('Export failed.', 'error');
                              }
                            }}
                            aria-label={`Export ${mod.name}`}
                            className="min-h-[42px] min-w-[42px] rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] flex items-center justify-center text-[#939aab] hover:text-[#f2f4f8]"
                          >
                            <Download className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {view === 'mod' && activeMod && (
            <ModWorkspace
              mod={activeMod}
              initialTab={modTab}
              onBack={() => setView('library')}
              onUpdateMod={handlePersistMod}
              onDeleteMod={handleDeleteMod}
              onPlaySong={(s) => startPlay(s, 0)}
              onEditSong={(s) => {
                setActiveSongId(s.id);
                setView('editor');
              }}
              onToast={showToast}
            />
          )}

          {view === 'editor' && activeMod && activeSong && (
            <ChartEditor
              modId={activeMod.id}
              song={activeSong}
              availableModEvents={Array.from(
                new Set(
                  [
                    ...activeMod.songs.flatMap((s) => (s.chart.events || []).map((ev) => ev.name)),
                    ...(activeMod.scripts || []).flatMap((sc) => [
                      ...(sc.scope === 'event' ? [sc.name] : []),
                      ...(sc.detectedEvents || []),
                    ]),
                  ]
                    .map((n) => n.trim())
                    .filter(Boolean)
                )
              )}
              availableModNoteTypes={Array.from(
                new Set(
                  [
                    ...activeMod.songs.flatMap((s) =>
                      s.chart.notes.flatMap((sec) =>
                        sec.sectionNotes.map((n) => (typeof n[3] === 'string' ? n[3] : ''))
                      )
                    ),
                    ...(activeMod.scripts || []).flatMap((sc) => [
                      ...(sc.scope === 'notetype' ? [sc.name] : []),
                      ...(sc.detectedNoteTypes || []),
                    ]),
                  ]
                    .map((n) => n.trim())
                    .filter(Boolean)
                )
              )}
              playerChar={playerChar}
              opponentChar={opponentChar}
              gfChar={gfChar}
              modImages={activeMod.images}
              settings={settings}
              onUpdateSong={handleUpdateSongInMod}
              onPlaytest={(s, fromMs) => startPlay(s, fromMs)}
              onUpdateSettings={handleUpdateSettings}
              onToast={showToast}
            />
          )}

          {view === 'settings' && (
            <SettingsView
              settings={settings}
              onUpdateSettings={handleUpdateSettings}
              onToast={showToast}
            />
          )}
        </main>
      )}

      {/* Mobile Bottom Navigation Bar (stays well within 15% sticky height cap) */}
      {view !== 'play' && view !== 'editor' && (
        <nav className="md:hidden fixed bottom-0 left-0 right-0 z-30 h-12 bg-[#0d0e12]/95 border-t border-[#272b36] grid grid-cols-4 items-center pb-safe">
          <button
            onClick={() => setView('library')}
            className={`h-full flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
              view === 'library' || view === 'mod' ? 'text-[#ff4655]' : 'text-[#939aab]'
            }`}
          >
            <FolderOpen className="w-4 h-4" />
            <span>Mods</span>
          </button>
          <button
            onClick={handleOpenChartEditorShortcut}
            className="h-full flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium text-[#939aab]"
          >
            <SlidersHorizontal className="w-4 h-4" />
            <span>Chart</span>
          </button>
          <button
            onClick={handleOpenCharactersShortcut}
            className={`h-full flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
              view === 'mod' && modTab === 'characters' ? 'text-[#ff4655]' : 'text-[#939aab]'
            }`}
          >
            <Users className="w-4 h-4" />
            <span>Chars</span>
          </button>
          <button
            onClick={() => setView('settings')}
            className={`h-full flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
              view === 'settings' ? 'text-[#ff4655]' : 'text-[#939aab]'
            }`}
          >
            <Settings className="w-4 h-4" />
            <span>Settings</span>
          </button>
        </nav>
      )}

      {/* Subtle Toast Feedback */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-14 md:bottom-6 left-1/2 -translate-x-1/2 z-50 max-w-[calc(100%-32px)] truncate px-4 py-2.5 rounded-xl border text-xs font-medium shadow-lg whitespace-nowrap ${
            toast.tone === 'error'
              ? 'bg-[#2a1216]/95 border-[#f43f5e]/60 text-[#fecdd3]'
              : 'bg-[#15171e]/95 border-[#272b36] text-[#f2f4f8]'
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
