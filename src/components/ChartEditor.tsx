import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Pause,
  Download,
  Upload,
  Plus,
  Trash2,
  SlidersHorizontal,
  Copy,
  ArrowLeftRight,
  Circle,
  Music2,
  Save,
  X,
  Eraser,
  Pencil,
  Move,
  MoveVertical,
  ZoomIn,
  ZoomOut,
  Flag,
  Skull,
  Undo2,
  Redo2,
  BoxSelect,
  Users,
  ClipboardPaste,
  Magnet,
  Hand,
} from 'lucide-react';
import {
  CharacterRecord,
  FnfEvent,
  FnfSection,
  FnfSongData,
  ModImageRecord,
  NOTE_COLORS,
  NOTE_LABELS,
  NoteLane,
  PlayerSettings,
  RawFnfNote,
  SongRecord,
  WaveformSource,
} from '../types/fnf';
import { EditorCharPreview } from './EditorCharPreview';
import {
  buildTimingMap,
  countChartNotes,
  detectChartGfPart,
  exportFnfChartJson,
  formatTimeMs,
  isGfDuetNoteType,
  isGfNoteType,
  isHurtNoteType,
  mergeEvents,
  parseFnfChartJson,
  parseFnfEventsJson,
  stepToTime,
  timeToStep,
} from '../lib/fnfParser';
import { extractWaveformPeaks, RhythmAudioEngine, WaveformPeaks } from '../lib/audioEngine';
import { getOptimalCanvasDpr, isMobileOrCoarseDevice } from '../lib/perf';
import { getAsset, saveAsset } from '../lib/storage';
import { triggerDownload } from '../lib/modArchive';

interface ChartEditorProps {
  modId: string;
  song: SongRecord;
  availableModEvents?: string[];
  availableModNoteTypes?: string[];
  playerChar?: CharacterRecord;
  opponentChar?: CharacterRecord;
  gfChar?: CharacterRecord;
  modImages?: ModImageRecord[];
  settings: PlayerSettings;
  onUpdateSong: (updated: SongRecord) => void;
  onPlaytest: (song: SongRecord, fromMs: number) => void;
  onUpdateSettings: (patch: Partial<PlayerSettings>) => void;
  onToast: (message: string, tone?: 'ok' | 'error') => void;
}

type EditorTool = 'draw' | 'pan' | 'move' | 'select' | 'erase' | 'sustain' | 'event';

const HURT_NOTE_TYPE = 'Hurt Note';
const GF_NOTE_TYPE = 'GF Sing';
const BUILTIN_NOTE_TYPES = [
  'Normal',
  HURT_NOTE_TYPE,
  GF_NOTE_TYPE,
  'GF Duet',
  'Alt Animation',
  'Hey!',
  'No Animation',
];
const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5];
const MAX_HISTORY = 80;

const BUILTIN_EVENTS = [
  'Play Animation',
  'Change Character',
  'Black Screen',
  'Image Popup',
  'Hide Image',
  'Fade In',
  'Fade Out',
  'Screen Fade',
  'Camera Flash',
  'Add Camera Zoom',
  'Set Cam Zoom',
  'Camera Follow Pos',
  'Screen Shake',
  'Camera Shake',
  'Hide HUD',
  'Show HUD',
  'Cinematic Bars',
  'Lyrics',
  'Change Stage',
  'Change Scroll Speed',
  'Change BPM',
  'Alt Idle Animation',
  'Hey!',
];

const EVENT_VALUE_HINTS: Record<string, [string, string]> = {
  'Play Animation': ['Anim name (e.g. hey)', 'bf | dad | gf'],
  'Change Character': ['bf | dad | gf', 'Character name'],
  'Black Screen': ['1=on / 0=off / blank=toggle', 'Duration (sec) or camGame'],
  'Image Popup': ['Image name (in images/)', 'Duration (sec) or stay'],
  'Hide Image': ['(clears popup image)', ''],
  'Fade In': ['Duration (sec)', 'Color (default 000000)'],
  'Fade Out': ['Duration (sec)', 'Color (default 000000)'],
  'Screen Fade': ['Color (e.g. 000000)', 'in/out, duration (sec)'],
  'Camera Fade': ['Color (e.g. 000000)', 'in/out, duration (sec)'],
  'Camera Flash': ['Color (e.g. FFFFFF)', 'Duration (sec)'],
  'Add Camera Zoom': ['Game zoom (e.g. 0.015)', 'HUD zoom (e.g. 0.03)'],
  'Set Cam Zoom': ['Target zoom (e.g. 1.2)', 'Duration (sec)'],
  'Set Camera Zoom': ['Target zoom (e.g. 1.2)', 'Duration (sec)'],
  'Camera Follow Pos': ['X or bf/dad (blank=reset)', 'Y'],
  'Screen Shake': ['Duration, intensity', 'HUD dur, intensity'],
  'Camera Shake': ['Duration, intensity', ''],
  'Hide HUD': ['(optional) duration', ''],
  'Show HUD': ['(optional) duration', ''],
  'Cinematic Bars': ['1=on / 0=off / ratio', ''],
  'Lyrics': ['Lyric text (blank=clear)', 'Duration (sec)'],
  'Change Stage': ['Stage name', ''],
  'Change Scroll Speed': ['Speed mult (e.g. 1.2)', 'Duration (sec)'],
  'Change BPM': ['New BPM', ''],
  'Alt Idle Animation': ['bf | dad | gf', 'Alt suffix (e.g. -alt)'],
  'Hey!': ['bf | gf | both', 'Duration (sec)'],
};

function getEventHints(name: string): [string, string] {
  if (EVENT_VALUE_HINTS[name]) return EVENT_VALUE_HINTS[name];
  const lower = name.trim().toLowerCase();
  const compact = lower.replace(/[\s_-]+/g, '');
  if (compact.includes('blackscreen') || lower.includes('black screen')) {
    return EVENT_VALUE_HINTS['Black Screen'];
  }
  if (
    compact.includes('imagepopup') ||
    lower.includes('image popup') ||
    lower.includes('image flash') ||
    lower.includes('show image') ||
    lower.includes('popup image') ||
    lower.includes('jumpscare')
  ) {
    return EVENT_VALUE_HINTS['Image Popup'];
  }
  if (lower.includes('hide image') || lower.includes('clear image')) {
    return EVENT_VALUE_HINTS['Hide Image'];
  }
  const foundKey = Object.keys(EVENT_VALUE_HINTS).find((k) => k.toLowerCase() === lower);
  return foundKey ? EVENT_VALUE_HINTS[foundKey] : ['Value 1', 'Value 2'];
}

function getEventHelpInfo(name: string): {
  summary: string;
  presets?: Array<{ label: string; v1: string; v2: string }>;
  isImagePicker?: boolean;
} | null {
  const lower = name.trim().toLowerCase();
  const compact = lower.replace(/[\s_-]+/g, '');
  if (compact.includes('blackscreen') || lower.includes('black screen') || lower.includes('blackout')) {
    return {
      summary:
        'Value 1: 1 / on = show, 0 / off = hide, blank = toggle, or hex color (FFFFFF). Value 2: fade seconds (0 = instant) and/or camGame (behind arrows).',
      presets: [
        { label: 'On (1)', v1: '1', v2: '' },
        { label: 'Off (0)', v1: '0', v2: '' },
        { label: 'Toggle', v1: '', v2: '' },
        { label: 'Fade Out (0.6s)', v1: '1', v2: '0.6' },
        { label: 'Behind Notes', v1: '1', v2: 'camGame' },
      ],
    };
  }
  if (
    compact.includes('imagepopup') ||
    lower.includes('image popup') ||
    lower.includes('image flash') ||
    lower.includes('show image') ||
    lower.includes('popup image') ||
    lower.includes('jumpscare')
  ) {
    return {
      summary:
        'Value 1: image name from images/ (without .png, e.g. warning or popups/scare). Value 2: duration in seconds (default 1.2) or stay.',
      isImagePicker: true,
    };
  }
  if (lower.includes('hide image') || lower.includes('clear image')) {
    return { summary: 'Immediately hides any popup image currently shown on screen.' };
  }
  if (lower === 'fade in' || lower === 'fade out') {
    return {
      summary: 'Value 1: fade duration in seconds (e.g. 0.8). Value 2: hex color (default 000000).',
    };
  }
  if (lower.includes('camera flash') || lower === 'flash') {
    return {
      summary: 'Value 1: flash color (e.g. FFFFFF or FF0000). Value 2: flash duration in seconds (e.g. 0.45).',
    };
  }
  if (lower.includes('cinema') || lower.includes('letterbox')) {
    return {
      summary: 'Value 1: 1 = show letterbox bars, 0 = hide, or custom height ratio (e.g. 0.14).',
    };
  }
  if (lower.includes('lyric') || lower.includes('subtitle')) {
    return {
      summary: 'Value 1: text to display (leave blank to clear). Value 2: duration in seconds (optional).',
    };
  }
  return null;
}

const STEP_HEIGHT_PX = 38;
const RULER_WIDTH_PX = 52;
const MIN_ZOOM = 0.4;
const MAX_ZOOM = 2.5;
const ZOOM_STEP = 0.15;
const DRAG_THRESHOLD_PX = 5;
const SNAP_OPTIONS = [1, 2, 0.5, 4, 0]; // step snap (1 = 1/16, 2 = 1/8, 4 = 1/4 beat, 0.5 = 1/32, 0 = Free)

const clampZoom = (v: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(v * 100) / 100));

function cloneChartData(data: FnfSongData): FnfSongData {
  return {
    ...data,
    notes: data.notes.map((s) => ({
      ...s,
      sectionNotes: s.sectionNotes.map(
        (n): RawFnfNote => (n.length > 3 && n[3] !== undefined ? [n[0], n[1], n[2], n[3]] : [n[0], n[1], n[2]])
      ),
    })),
    events: data.events ? data.events.map((e) => ({ ...e })) : undefined,
  };
}

function getNoteBadgeChar(noteType: string | undefined, data: number, isGfSection?: boolean): string {
  if (!noteType) {
    if (isGfSection && data < 4) return 'G';
    return NOTE_LABELS[(data % 4) as NoteLane][0];
  }
  if (isHurtNoteType(noteType)) return '×';
  if (isGfDuetNoteType(noteType)) return 'D';
  if (isGfNoteType(noteType)) return 'G';
  if (/alt/i.test(noteType)) return 'A';
  if (/hey/i.test(noteType)) return 'H';
  if (/no\s*anim/i.test(noteType)) return 'N';
  return '✦';
}

export const ChartEditor: React.FC<ChartEditorProps> = ({
  modId,
  song,
  availableModEvents = [],
  availableModNoteTypes = [],
  playerChar,
  opponentChar,
  gfChar,
  modImages = [],
  settings,
  onUpdateSong,
  onPlaytest,
  onUpdateSettings,
  onToast,
}) => {
  const [chart, setChart] = useState<FnfSongData>(song.chart);
  const [title, setTitle] = useState(song.title);
  const [difficulty, setDifficulty] = useState(song.difficulty);
  const [bpm, setBpm] = useState(song.bpm);
  const [speed, setSpeed] = useState(song.speed);
  const [durationMs, setDurationMs] = useState(song.durationMs);
  const [instName, setInstName] = useState(song.instFileName || '');
  const [voicesName, setVoicesName] = useState(song.voicesFileName || '');
  const [hasChanges, setHasChanges] = useState(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [activeSectionIdx, setActiveSectionIdx] = useState(0);
  const [tool, setTool] = useState<EditorTool>('draw');
  const [noteTypeBrush, setNoteTypeBrush] = useState<string>(''); // '' = Normal
  const [customNoteTypeMode, setCustomNoteTypeMode] = useState(false);
  const [stepSnap, setStepSnap] = useState<number>(1);
  const [freeMove, setFreeMove] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [recordMode, setRecordMode] = useState(false);
  const [showCharPreview, setShowCharPreview] = useState(false);
  const [autoSaveLabel, setAutoSaveLabel] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [historyMeta, setHistoryMeta] = useState({ canUndo: false, canRedo: false });
  const [selectedCount, setSelectedCount] = useState(0);
  const [hasClipboard, setHasClipboard] = useState(false);
  const [editingEventIdx, setEditingEventIdx] = useState<number | null>(null);
  const [shiftScope, setShiftScope] = useState<'section' | 'chart'>('section');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [addingEvent, setAddingEvent] = useState(false);
  const [evName, setEvName] = useState('Play Animation');
  const [evCustomMode, setEvCustomMode] = useState(false);
  const [evVal1, setEvVal1] = useState('');
  const [evVal2, setEvVal2] = useState('');
  const [selectedNoteInfo, setSelectedNoteInfo] = useState<{
    secIdx: number;
    noteIdx: number;
    isHurt: boolean;
    noteType: string;
  } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [chartWidthPct, setChartWidthPct] = useState(100);
  const [canvasCursor, setCanvasCursor] = useState<string>('crosshair');

  const [instWaveform, setInstWaveform] = useState<WaveformPeaks | null>(null);
  const [voicesWaveform, setVoicesWaveform] = useState<WaveformPeaks | null>(null);
  const [audioLoading, setAudioLoading] = useState(false);

  const pastRef = useRef<FnfSongData[]>([]);
  const futureRef = useRef<FnfSongData[]>([]);
  const clipboardRef = useRef<Array<{ relTimeMs: number; data: number; sustainMs: number; noteType?: string }>>([]);
  const multiSelectedRef = useRef<Set<string>>(new Set()); // "secIdx:noteIdx"
  const marqueeRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    curX: number;
    curY: number;
  } | null>(null);
  const groupDragRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    lastClientX: number;
    lastClientY: number;
    startStep: number;
    startLane: number;
    moved: boolean;
    initialSnapshot: FnfSongData;
    items: Array<{ timeMs: number; step: number; data: number; sustainMs: number; noteType?: string }>;
  } | null>(null);
  const dragEventRef = useRef<{
    pointerId: number;
    evIdx: number;
    startClientY: number;
    moved: boolean;
  } | null>(null);
  const autoSaveTimerRef = useRef<number | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasMetricsRef = useRef({
    w: 0,
    h: 0,
    dpr: getOptimalCanvasDpr(settings.performanceMode),
  });
  const seekInputRef = useRef<HTMLInputElement | null>(null);
  const timeReadoutRef = useRef<HTMLSpanElement | null>(null);
  const activeSectionIdxRef = useRef(activeSectionIdx);
  activeSectionIdxRef.current = activeSectionIdx;
  const engineRef = useRef<RhythmAudioEngine | null>(null);
  const rafRef = useRef<number>(0);
  const currentMsRef = useRef(0);
  const lastStepHitRef = useRef(-1);
  const lastBeatRef = useRef(-1);
  const chartRef = useRef(chart);
  const zoomRef = useRef(zoom);
  const chartWidthPctRef = useRef(chartWidthPct);
  const stepSnapRef = useRef(stepSnap);
  const freeMoveRef = useRef(freeMove);
  const touchPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartRef = useRef<{ dist: number; zoom: number } | null>(null);
  const panDragRef = useRef<{ pointerId: number; lastClientY: number } | null>(null);
  const dragSustainRef = useRef<{
    secIdx: number;
    noteIdx: number;
    originTimeMs: number;
  } | null>(null);
  const dragMoveRef = useRef<{
    pointerId: number;
    secIdx: number;
    noteIdx: number;
    note: RawFnfNote;
    grabOffsetStep: number;
    startClientX: number;
    startClientY: number;
    moved: boolean;
    deleteOnTap: boolean;
    lastClientX: number;
    lastClientY: number;
    altKey: boolean;
  } | null>(null);
  const selectedNoteRef = useRef<{ secIdx: number; noteIdx: number } | null>(null);
  const hoverNoteRef = useRef<{ secIdx: number; noteIdx: number } | null>(null);
  const lastScrollTsRef = useRef<number>(0);

  const instInputRef = useRef<HTMLInputElement | null>(null);
  const voicesInputRef = useRef<HTMLInputElement | null>(null);
  const jsonInputRef = useRef<HTMLInputElement | null>(null);

  const waveformSource: WaveformSource = settings.waveformSource ?? 'inst';

  chartRef.current = chart;
  zoomRef.current = zoom;
  chartWidthPctRef.current = chartWidthPct;
  stepSnapRef.current = stepSnap;
  freeMoveRef.current = freeMove;

  const setSelectedNote = (sel: { secIdx: number; noteIdx: number } | null) => {
    selectedNoteRef.current = sel;
    if (!sel) {
      setSelectedNoteInfo(null);
      return;
    }
    const note = chartRef.current.notes[sel.secIdx]?.sectionNotes[sel.noteIdx];
    if (!note) {
      setSelectedNoteInfo(null);
      return;
    }
    const noteType = typeof note[3] === 'string' ? note[3] : '';
    setSelectedNoteInfo({
      secIdx: sel.secIdx,
      noteIdx: sel.noteIdx,
      isHurt: isHurtNoteType(noteType),
      noteType,
    });
  };

  const syncHistoryMeta = () => {
    setHistoryMeta({
      canUndo: pastRef.current.length > 0,
      canRedo: futureRef.current.length > 0,
    });
  };

  const pushUndoSnapshot = (snapshot?: FnfSongData) => {
    const snap = cloneChartData(snapshot ?? chartRef.current);
    pastRef.current.push(snap);
    if (pastRef.current.length > MAX_HISTORY) pastRef.current.shift();
    futureRef.current = [];
    syncHistoryMeta();
  };

  const handleUndo = () => {
    const prev = pastRef.current.pop();
    if (!prev) return;
    futureRef.current.push(cloneChartData(chartRef.current));
    chartRef.current = prev;
    setChart(prev);
    setHasChanges(true);
    setSelectedNote(null);
    multiSelectedRef.current.clear();
    setSelectedCount(0);
    setEditingEventIdx(null);
    syncHistoryMeta();
    onToast('Undid last edit.');
  };

  const handleRedo = () => {
    const next = futureRef.current.pop();
    if (!next) return;
    pastRef.current.push(cloneChartData(chartRef.current));
    chartRef.current = next;
    setChart(next);
    setHasChanges(true);
    setSelectedNote(null);
    multiSelectedRef.current.clear();
    setSelectedCount(0);
    setEditingEventIdx(null);
    syncHistoryMeta();
    onToast('Redid edit.');
  };

  const availableNoteTypes = useMemo(() => {
    const seen = new Set<string>(BUILTIN_NOTE_TYPES.map((t) => t.toLowerCase()));
    const extras: string[] = [];
    for (const sec of chart.notes) {
      for (const n of sec.sectionNotes) {
        const nt = typeof n[3] === 'string' ? n[3].trim() : '';
        if (nt && !seen.has(nt.toLowerCase())) {
          seen.add(nt.toLowerCase());
          extras.push(nt);
        }
      }
    }
    for (const raw of availableModNoteTypes) {
      const nt = raw.trim();
      if (nt && !seen.has(nt.toLowerCase())) {
        seen.add(nt.toLowerCase());
        extras.push(nt);
      }
    }
    return [...BUILTIN_NOTE_TYPES, ...extras];
  }, [chart.notes, availableModNoteTypes]);

  // Deduplicated available events: current chart events + other mod charts/custom_events + built-ins
  const detectedChartEvents = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const ev of chart.events || []) {
      const n = ev.name.trim();
      if (n && !seen.has(n.toLowerCase())) {
        seen.add(n.toLowerCase());
        out.push(n);
      }
    }
    return out;
  }, [chart.events]);

  const detectedModOnlyEvents = useMemo(() => {
    const chartSet = new Set(detectedChartEvents.map((n) => n.toLowerCase()));
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of availableModEvents) {
      const n = raw.trim();
      const key = n.toLowerCase();
      if (n && !chartSet.has(key) && !seen.has(key)) {
        seen.add(key);
        out.push(n);
      }
    }
    return out;
  }, [availableModEvents, detectedChartEvents]);

  const builtinOnlyEvents = useMemo(() => {
    const used = new Set(
      [...detectedChartEvents, ...detectedModOnlyEvents].map((n) => n.toLowerCase())
    );
    return BUILTIN_EVENTS.filter((n) => !used.has(n.toLowerCase()));
  }, [detectedChartEvents, detectedModOnlyEvents]);

  const allEventOptions = useMemo(
    () => [...detectedChartEvents, ...detectedModOnlyEvents, ...builtinOnlyEvents],
    [detectedChartEvents, detectedModOnlyEvents, builtinOnlyEvents]
  );

  // If the current song has events, default the event picker to the first detected one
  useEffect(() => {
    if (detectedChartEvents.length > 0 && !evCustomMode && !allEventOptions.includes(evName)) {
      setEvName(detectedChartEvents[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song.id, detectedChartEvents.length]);

  const getGridMetrics = (canvasW: number) => {
    const minTotalW = Math.min(canvasW, RULER_WIDTH_PX + 220);
    const totalW = Math.max(minTotalW, canvasW * (chartWidthPctRef.current / 100));
    const offsetX = Math.max(0, (canvasW - totalW) / 2);
    const gridStartX = offsetX + RULER_WIDTH_PX;
    const gridW = Math.max(1, totalW - RULER_WIDTH_PX);
    const laneW = gridW / 8;
    const stepH = STEP_HEIGHT_PX * zoomRef.current;
    return { offsetX, totalW, gridStartX, gridW, laneW, stepH };
  };

  // Reset local editor state if user switches to another song
  useEffect(() => {
    setChart(song.chart);
    setTitle(song.title);
    setDifficulty(song.difficulty);
    setBpm(song.bpm);
    setSpeed(song.speed);
    setDurationMs(song.durationMs);
    setInstName(song.instFileName || '');
    setVoicesName(song.voicesFileName || '');
    currentMsRef.current = 0;
    syncScrubUi(0);
    activeSectionIdxRef.current = 0;
    setActiveSectionIdx(0);
    setIsPlaying(false);
    setHasChanges(false);
    selectedNoteRef.current = null;
    setSelectedNoteInfo(null);
    hoverNoteRef.current = null;
    dragMoveRef.current = null;
    dragSustainRef.current = null;
    dragEventRef.current = null;
    groupDragRef.current = null;
    marqueeRef.current = null;
    panDragRef.current = null;
    multiSelectedRef.current.clear();
    setSelectedCount(0);
    setEditingEventIdx(null);
    pastRef.current = [];
    futureRef.current = [];
    syncHistoryMeta();
    setAutoSaveLabel('idle');
  }, [song.id]);

  useEffect(() => {
    setCanvasCursor(
      tool === 'pan' || tool === 'move' ? 'grab' : tool === 'event' ? 'copy' : 'crosshair'
    );
  }, [tool]);

  // Unsaved changes browser warning + gentle debounced auto-save draft
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (hasChanges) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasChanges]);

  useEffect(() => {
    if (!hasChanges) return;
    setAutoSaveLabel('saving');
    if (autoSaveTimerRef.current) window.clearTimeout(autoSaveTimerRef.current);
    autoSaveTimerRef.current = window.setTimeout(() => {
      persistSong(chartRef.current);
      setAutoSaveLabel('saved');
    }, 2200);
    return () => {
      if (autoSaveTimerRef.current) window.clearTimeout(autoSaveTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chart, title, difficulty, bpm, speed, durationMs, hasChanges]);

  // Keep engine playbackRate in sync
  useEffect(() => {
    engineRef.current?.setPlaybackRate(playbackRate);
  }, [playbackRate]);

  const timing = useMemo(
    () => buildTimingMap(bpm, chart.notes, chart.events),
    [bpm, chart.notes, chart.events]
  );
  const timingRef = useRef(timing);
  timingRef.current = timing;

  const sectionOffsets = useMemo(() => {
    const offsets: number[] = [];
    let acc = 0;
    for (const sec of chart.notes) {
      offsets.push(acc);
      acc += sec.lengthInSteps || 16;
    }
    return { offsets, totalSteps: Math.max(16, acc) };
  }, [chart.notes]);

  const noteCounts = useMemo(() => countChartNotes(chart), [chart]);

  // Load audio & waveform peaks
  useEffect(() => {
    let cancelled = false;
    const engine = new RhythmAudioEngine();
    engine.setVolumes(settings.instVolume, settings.voicesVolume);
    engineRef.current = engine;

    const load = async () => {
      setAudioLoading(true);
      const [instAsset, voicesAsset] = await Promise.all([
        song.instAssetId ? getAsset(song.instAssetId) : Promise.resolve(undefined),
        song.voicesAssetId ? getAsset(song.voicesAssetId) : Promise.resolve(undefined),
      ]);
      const loaded = await engine.loadTracks(
        instAsset?.blob || null,
        voicesAsset?.blob || null,
        song.durationMs
      );
      if (cancelled) {
        engine.dispose();
        return;
      }
      setDurationMs(loaded.durationMs);
      setInstWaveform(loaded.instBuffer ? extractWaveformPeaks(loaded.instBuffer, 18) : null);
      setVoicesWaveform(loaded.voicesBuffer ? extractWaveformPeaks(loaded.voicesBuffer, 18) : null);
      setAudioLoading(false);
    };

    load();
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafRef.current);
      engine.dispose();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song.id, song.instAssetId, song.voicesAssetId]);

  useEffect(() => {
    engineRef.current?.setVolumes(settings.instVolume, settings.voicesVolume);
  }, [settings.instVolume, settings.voicesVolume]);

  const persistSong = (nextChart = chart, overrides: Partial<SongRecord> = {}) => {
    const updated: SongRecord = {
      ...song,
      title: overrides.title ?? title,
      difficulty: overrides.difficulty ?? difficulty,
      bpm: overrides.bpm ?? bpm,
      speed: overrides.speed ?? speed,
      durationMs: overrides.durationMs ?? durationMs,
      chart: {
        ...nextChart,
        song: overrides.title ?? title,
        bpm: overrides.bpm ?? bpm,
        speed: overrides.speed ?? speed,
      },
      updatedAt: Date.now(),
      ...overrides,
    };
    onUpdateSong(updated);
    setHasChanges(false);
  };

  const handleSave = () => {
    persistSong();
    onToast('Chart saved locally.');
  };

  const togglePlayback = () => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.ensureContext();
    if (isPlaying) {
      const pos = engine.pause();
      currentMsRef.current = pos;
      syncScrubUi(pos);
      setIsPlaying(false);
    } else {
      lastStepHitRef.current = -1;
      lastBeatRef.current = -1;
      engine.play(currentMsRef.current, playbackRate);
      setIsPlaying(true);
    }
  };

  const syncScrubUi = (ms: number) => {
    if (seekInputRef.current) {
      seekInputRef.current.value = String(Math.min(durationMs, Math.max(0, ms)));
    }
    if (timeReadoutRef.current) {
      timeReadoutRef.current.textContent = formatTimeMs(ms);
    }
  };

  useEffect(() => {
    syncScrubUi(currentMsRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [durationMs]);

  const scrubToMsDirect = (ms: number) => {
    const clamped = Math.max(0, Math.min(durationMs, ms));
    currentMsRef.current = clamped;
    syncScrubUi(clamped);
    engineRef.current?.seek(clamped);
    const step = timeToStep(clamped, timingRef.current);
    const secIdx = findSectionIndexForStep(step);
    if (secIdx !== activeSectionIdxRef.current) {
      activeSectionIdxRef.current = secIdx;
      setActiveSectionIdx(secIdx);
    }
  };

  const seekToMs = (ms: number) => {
    const clamped = Math.max(0, Math.min(durationMs, ms));
    currentMsRef.current = clamped;
    syncScrubUi(clamped);
    engineRef.current?.seek(clamped);
    const step = timeToStep(clamped, timingRef.current);
    const secIdx = findSectionIndexForStep(step);
    activeSectionIdxRef.current = secIdx;
    setActiveSectionIdx(secIdx);
  };

  const findSectionIdxInNotes = (sections: FnfSection[], step: number): number => {
    let acc = 0;
    for (let i = 0; i < sections.length; i++) {
      const len = sections[i].lengthInSteps || 16;
      if (step < acc + len) return i;
      acc += len;
    }
    return Math.max(0, sections.length - 1);
  };

  const findSectionIndexForStep = (step: number): number => {
    return findSectionIdxInNotes(chartRef.current.notes, step);
  };

  const findSectionIndexForTime = (timeMs: number): number => {
    const step = timeToStep(timeMs, timingRef.current);
    return findSectionIndexForStep(step);
  };

  const moveNoteInChart = (
    fromSecIdx: number,
    fromNoteIdx: number,
    targetTimeMs: number,
    targetData: number
  ): { secIdx: number; noteIdx: number; note: RawFnfNote } | null => {
    const curChart = chartRef.current;
    const fromSec = curChart.notes[fromSecIdx];
    const sourceNote = fromSec?.sectionNotes[fromNoteIdx];
    if (!sourceNote) return null;

    const clampedTime = Math.max(0, Math.round(targetTimeMs * 100) / 100);
    const clampedData = Math.max(0, Math.min(7, Math.floor(targetData)));
    const movedNote: RawFnfNote =
      sourceNote.length > 3 && sourceNote[3]
        ? [clampedTime, clampedData, sourceNote[2], sourceNote[3]]
        : [clampedTime, clampedData, sourceNote[2]];

    const targetStep = timeToStep(clampedTime, timingRef.current);
    const toSecIdx = findSectionIdxInNotes(curChart.notes, targetStep);

    let nextNoteIdx = 0;
    const nextSections = curChart.notes.map((sec, idx) => {
      if (idx === fromSecIdx && idx === toSecIdx) {
        const notes = sec.sectionNotes.filter((_, i) => i !== fromNoteIdx);
        notes.push(movedNote);
        notes.sort((a, b) => a[0] - b[0]);
        nextNoteIdx = notes.indexOf(movedNote);
        return { ...sec, sectionNotes: notes };
      }
      if (idx === fromSecIdx) {
        return { ...sec, sectionNotes: sec.sectionNotes.filter((_, i) => i !== fromNoteIdx) };
      }
      if (idx === toSecIdx) {
        const notes = [...sec.sectionNotes, movedNote];
        notes.sort((a, b) => a[0] - b[0]);
        nextNoteIdx = notes.indexOf(movedNote);
        return { ...sec, sectionNotes: notes };
      }
      return sec;
    });

    const nextChart = { ...curChart, notes: nextSections };
    chartRef.current = nextChart;
    setChart(nextChart);
    setHasChanges(true);
    setActiveSectionIdx(toSecIdx);
    selectedNoteRef.current = { secIdx: toSecIdx, noteIdx: nextNoteIdx };
    return { secIdx: toSecIdx, noteIdx: nextNoteIdx, note: movedNote };
  };

  const deleteNoteAt = (secIdx: number, noteIdx: number) => {
    const curChart = chartRef.current;
    const nextSections = curChart.notes.map((sec, idx) =>
      idx === secIdx ? { ...sec, sectionNotes: sec.sectionNotes.filter((_, i) => i !== noteIdx) } : sec
    );
    const nextChart = { ...curChart, notes: nextSections };
    chartRef.current = nextChart;
    setChart(nextChart);
    setHasChanges(true);
    const sel = selectedNoteRef.current;
    if (sel && sel.secIdx === secIdx) {
      if (sel.noteIdx === noteIdx) setSelectedNote(null);
      else if (sel.noteIdx > noteIdx) setSelectedNote({ secIdx, noteIdx: sel.noteIdx - 1 });
    }
    if (hoverNoteRef.current?.secIdx === secIdx) {
      hoverNoteRef.current = null;
    }
  };

  const toggleSelectedNoteHurt = () => {
    const sel = selectedNoteRef.current;
    if (!sel) return;
    const curChart = chartRef.current;
    const targetNote = curChart.notes[sel.secIdx]?.sectionNotes[sel.noteIdx];
    if (!targetNote) return;
    pushUndoSnapshot();
    const curType = typeof targetNote[3] === 'string' ? targetNote[3] : '';
    const nextIsHurt = !isHurtNoteType(curType);
    const nextType = nextIsHurt ? HURT_NOTE_TYPE : '';
    const updated: RawFnfNote = nextIsHurt
      ? [targetNote[0], targetNote[1], 0, HURT_NOTE_TYPE]
      : [targetNote[0], targetNote[1], targetNote[2]];
    const nextSections = curChart.notes.map((sec, sIdx) =>
      sIdx === sel.secIdx
        ? { ...sec, sectionNotes: sec.sectionNotes.map((n, nIdx) => (nIdx === sel.noteIdx ? updated : n)) }
        : sec
    );
    const nextChart = { ...curChart, notes: nextSections };
    chartRef.current = nextChart;
    setChart(nextChart);
    setHasChanges(true);
    setSelectedNoteInfo({ secIdx: sel.secIdx, noteIdx: sel.noteIdx, isHurt: nextIsHurt, noteType: nextType });
  };

  const applyNoteTypeToSelection = (newType: string) => {
    const trimmed = newType.trim();
    const isHurt = isHurtNoteType(trimmed);
    const keys = multiSelectedRef.current.size > 0
      ? Array.from(multiSelectedRef.current)
      : selectedNoteRef.current
        ? [`${selectedNoteRef.current.secIdx}:${selectedNoteRef.current.noteIdx}`]
        : [];
    if (keys.length === 0) return;
    pushUndoSnapshot();
    const keySet = new Set(keys);
    const nextSections = chartRef.current.notes.map((sec, sIdx) => ({
      ...sec,
      sectionNotes: sec.sectionNotes.map((n, nIdx): RawFnfNote => {
        if (!keySet.has(`${sIdx}:${nIdx}`)) return n;
        if (!trimmed) return [n[0], n[1], n[2]];
        return [n[0], n[1], isHurt ? 0 : n[2], trimmed];
      }),
    }));
    const nextChart = { ...chartRef.current, notes: nextSections };
    chartRef.current = nextChart;
    setChart(nextChart);
    setHasChanges(true);
    if (selectedNoteRef.current) {
      setSelectedNoteInfo({
        secIdx: selectedNoteRef.current.secIdx,
        noteIdx: selectedNoteRef.current.noteIdx,
        isHurt,
        noteType: trimmed,
      });
    }
  };

  const copySelectedNotes = () => {
    const keys = multiSelectedRef.current.size > 0
      ? Array.from(multiSelectedRef.current)
      : selectedNoteRef.current
        ? [`${selectedNoteRef.current.secIdx}:${selectedNoteRef.current.noteIdx}`]
        : [];
    if (keys.length === 0) return;
    const notes: Array<{ timeMs: number; data: number; sustainMs: number; noteType?: string }> = [];
    for (const k of keys) {
      const [sStr, nStr] = k.split(':');
      const n = chartRef.current.notes[Number(sStr)]?.sectionNotes[Number(nStr)];
      if (n) {
        notes.push({
          timeMs: Number(n[0]),
          data: Math.floor(Number(n[1])),
          sustainMs: Math.max(0, Number(n[2]) || 0),
          noteType: typeof n[3] === 'string' && n[3] ? n[3] : undefined,
        });
      }
    }
    if (notes.length === 0) return;
    notes.sort((a, b) => a.timeMs - b.timeMs);
    const baseMs = notes[0].timeMs;
    clipboardRef.current = notes.map((x) => ({
      relTimeMs: x.timeMs - baseMs,
      data: x.data,
      sustainMs: x.sustainMs,
      noteType: x.noteType,
    }));
    setHasClipboard(true);
    onToast(`Copied ${notes.length} note${notes.length === 1 ? '' : 's'}.`);
  };

  const pasteNotesAtPlayhead = () => {
    const clip = clipboardRef.current;
    if (clip.length === 0) return;
    pushUndoSnapshot();
    const snap = stepSnapRef.current;
    const curStep = timeToStep(currentMsRef.current, timingRef.current);
    const anchorStep = snap > 0 ? Math.round(curStep / snap) * snap : curStep;
    const anchorMs = stepToTime(Math.max(0, anchorStep), timingRef.current);

    const nextSections = chartRef.current.notes.map((sec) => ({
      ...sec,
      sectionNotes: [...sec.sectionNotes],
    }));
    const newSelection = new Set<string>();
    const insertedRefs: Array<{ secIdx: number; tuple: RawFnfNote }> = [];

    for (const item of clip) {
      const tMs = Math.max(0, Math.round((anchorMs + item.relTimeMs) * 100) / 100);
      const secIdx = findSectionIdxInNotes(nextSections, timeToStep(tMs, timingRef.current));
      const tuple: RawFnfNote = item.noteType
        ? [tMs, item.data, item.sustainMs, item.noteType]
        : [tMs, item.data, item.sustainMs];
      nextSections[secIdx].sectionNotes.push(tuple);
      insertedRefs.push({ secIdx, tuple });
    }
    for (const sec of nextSections) sec.sectionNotes.sort((a, b) => a[0] - b[0]);
    for (const ref of insertedRefs) {
      const idx = nextSections[ref.secIdx].sectionNotes.indexOf(ref.tuple);
      if (idx >= 0) newSelection.add(`${ref.secIdx}:${idx}`);
    }

    const nextChart = { ...chartRef.current, notes: nextSections };
    chartRef.current = nextChart;
    setChart(nextChart);
    setHasChanges(true);
    multiSelectedRef.current = newSelection;
    setSelectedCount(newSelection.size);
    onToast(`Pasted ${clip.length} note${clip.length === 1 ? '' : 's'}.`);
  };

  const deleteMultiSelectedNotes = () => {
    const keys = multiSelectedRef.current;
    if (keys.size === 0) return;
    pushUndoSnapshot();
    const nextSections = chartRef.current.notes.map((sec, sIdx) => ({
      ...sec,
      sectionNotes: sec.sectionNotes.filter((_, nIdx) => !keys.has(`${sIdx}:${nIdx}`)),
    }));
    const nextChart = { ...chartRef.current, notes: nextSections };
    chartRef.current = nextChart;
    setChart(nextChart);
    setHasChanges(true);
    multiSelectedRef.current.clear();
    setSelectedCount(0);
    setSelectedNote(null);
  };

  const swapMultiSelectedSides = () => {
    const keys = multiSelectedRef.current;
    if (keys.size === 0) return;
    pushUndoSnapshot();
    const nextSections = chartRef.current.notes.map((sec, sIdx) => ({
      ...sec,
      sectionNotes: sec.sectionNotes.map((n, nIdx): RawFnfNote => {
        if (!keys.has(`${sIdx}:${nIdx}`)) return n;
        const nextLane = (Math.floor(n[1]) + 4) % 8;
        return n.length > 3 && n[3] ? [n[0], nextLane, n[2], n[3]] : [n[0], nextLane, n[2]];
      }),
    }));
    const nextChart = { ...chartRef.current, notes: nextSections };
    chartRef.current = nextChart;
    setChart(nextChart);
    setHasChanges(true);
  };

  const placeEventAt = (timeMs: number, customName?: string, customVal1?: string, customVal2?: string) => {
    const name = (customName ?? evName).trim();
    if (!name) return false;
    pushUndoSnapshot();
    const clampedMs = Math.max(0, Math.round(timeMs));
    const nextEvents = [
      ...(chartRef.current.events || []),
      {
        timeMs: clampedMs,
        name,
        value1: (customVal1 ?? evVal1).trim(),
        value2: (customVal2 ?? evVal2).trim(),
      },
    ].sort((a, b) => a.timeMs - b.timeMs);
    const nextChart = { ...chartRef.current, events: nextEvents };
    chartRef.current = nextChart;
    setChart(nextChart);
    setHasChanges(true);
    if (settings.hitsounds) engineRef.current?.playHitsound();
    onToast(`Placed "${name}" at ${formatTimeMs(clampedMs)}.`);
    return true;
  };

  const updateEventAt = (idx: number, patch: Partial<FnfEvent>, skipUndo = false) => {
    const events = chartRef.current.events;
    if (!events || !events[idx]) return;
    if (!skipUndo) pushUndoSnapshot();
    const updated: FnfEvent = { ...events[idx], ...patch };
    const nextEvents = events.map((ev, i) => (i === idx ? updated : ev));
    nextEvents.sort((a, b) => a.timeMs - b.timeMs);
    const newIdx = nextEvents.indexOf(updated);
    const nextChart = { ...chartRef.current, events: nextEvents };
    chartRef.current = nextChart;
    setChart(nextChart);
    setHasChanges(true);
    if (editingEventIdx === idx) setEditingEventIdx(newIdx);
    return newIdx;
  };

  const findEventNearY = (clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return -1;
    const events = chartRef.current.events;
    if (!events || events.length === 0) return -1;
    const rect = canvas.getBoundingClientRect();
    const py = clientY - rect.top;
    const playheadY = rect.height * 0.28;
    const currentStep = timeToStep(currentMsRef.current, timingRef.current);
    const stepH = STEP_HEIGHT_PX * zoomRef.current;
    for (let i = events.length - 1; i >= 0; i--) {
      const evStep = timeToStep(events[i].timeMs, timingRef.current);
      const ey = playheadY + (evStep - currentStep) * stepH;
      if (Math.abs(py - ey) <= 10) return i;
    }
    return -1;
  };

  const addOrToggleNote = (timeMs: number, data: number, forceAdd = false, customType: string = noteTypeBrush) => {
    pushUndoSnapshot();
    const secIdx = Math.max(0, Math.min(chartRef.current.notes.length - 1, findSectionIndexForTime(timeMs)));
    const trimmedType = customType.trim();
    const nextSections = chartRef.current.notes.map((sec, idx) => {
      if (idx !== secIdx) return sec;
      const notes = [...sec.sectionNotes];
      const existingIdx = notes.findIndex(
        (n) => Math.abs(n[0] - timeMs) < 18 && Math.floor(n[1]) === data
      );
      if (existingIdx >= 0) {
        if (!forceAdd) notes.splice(existingIdx, 1);
      } else {
        const roundedMs = Math.round(timeMs * 100) / 100;
        const tuple: RawFnfNote = trimmedType
          ? [roundedMs, data, 0, trimmedType]
          : [roundedMs, data, 0];
        notes.push(tuple);
        notes.sort((a, b) => a[0] - b[0]);
      }
      return { ...sec, sectionNotes: notes };
    });

    const next = { ...chartRef.current, notes: nextSections };
    chartRef.current = next;
    setChart(next);
    setHasChanges(true);
    setActiveSectionIdx(secIdx);
  };

  const recordLaneTap = (lane: NoteLane) => {
    engineRef.current?.ensureContext();
    const rawStep = timeToStep(currentMsRef.current, timingRef.current);
    const snappedStep = Math.round(rawStep / stepSnap) * stepSnap;
    const snappedMs = stepToTime(Math.max(0, snappedStep), timingRef.current);
    const secIdx = findSectionIndexForStep(snappedStep);
    const sec = chartRef.current.notes[secIdx];
    const data = sec?.mustHitSection ? lane : lane + 4;
    addOrToggleNote(snappedMs, data, true);
    engineRef.current?.playHitsound();
  };

  // Keyboard shortcuts (Space = play/pause, arrow/ASWD in record mode)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;

      if (e.code === 'Space') {
        e.preventDefault();
        togglePlayback();
        return;
      }

      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === 'z') {
          e.preventDefault();
          if (e.shiftKey) handleRedo();
          else handleUndo();
          return;
        }
        if (k === 'y') {
          e.preventDefault();
          handleRedo();
          return;
        }
        if (k === 'c') {
          e.preventDefault();
          copySelectedNotes();
          return;
        }
        if (k === 'v') {
          e.preventDefault();
          pasteNotesAtPlayhead();
          return;
        }
        if (e.key === '=' || e.key === '+') {
          e.preventDefault();
          setZoom((z) => clampZoom(z + ZOOM_STEP));
          return;
        }
        if (e.key === '-') {
          e.preventDefault();
          setZoom((z) => clampZoom(z - ZOOM_STEP));
          return;
        }
        if (e.key === '0') {
          e.preventDefault();
          setZoom(1);
          setChartWidthPct(100);
          return;
        }
      }

      if (e.key === 'Escape') {
        setSelectedNote(null);
        multiSelectedRef.current.clear();
        setSelectedCount(0);
        setEditingEventIdx(null);
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (multiSelectedRef.current.size > 0) {
          e.preventDefault();
          deleteMultiSelectedNotes();
          return;
        }
        if (selectedNoteRef.current) {
          e.preventDefault();
          pushUndoSnapshot();
          const { secIdx, noteIdx } = selectedNoteRef.current;
          deleteNoteAt(secIdx, noteIdx);
          return;
        }
      }

      if (selectedNoteRef.current && !recordMode && !e.ctrlKey && !e.metaKey) {
        const sel = selectedNoteRef.current;
        const selNote = chartRef.current.notes[sel.secIdx]?.sectionNotes[sel.noteIdx];
        if (selNote) {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            const nextLane = Math.max(0, Math.min(7, Math.floor(selNote[1]) + (e.key === 'ArrowRight' ? 1 : -1)));
            if (nextLane !== Math.floor(selNote[1])) {
              moveNoteInChart(sel.secIdx, sel.noteIdx, selNote[0], nextLane);
            }
            return;
          }
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const dir = e.key === 'ArrowDown' ? 1 : -1;
            const snap = stepSnapRef.current;
            let nextMs = selNote[0];
            if (e.altKey || snap === 0 || freeMoveRef.current) {
              nextMs = Math.max(0, selNote[0] + dir * (e.altKey ? 5 : 15));
            } else {
              const curStep = timeToStep(selNote[0], timingRef.current);
              const nextStep = Math.max(0, Math.round((curStep + dir * snap) / snap) * snap);
              nextMs = stepToTime(nextStep, timingRef.current);
            }
            moveNoteInChart(sel.secIdx, sel.noteIdx, nextMs, selNote[1]);
            return;
          }
        }
      }

      if (recordMode && !e.repeat) {
        const laneIdx = settings.keybinds.indexOf(e.code);
        const altIdx = settings.altKeybinds.indexOf(e.code);
        const lane = laneIdx >= 0 ? laneIdx : altIdx;
        if (lane >= 0) {
          e.preventDefault();
          recordLaneTap(lane as NoteLane);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, recordMode, stepSnap, freeMove, settings.keybinds, settings.altKeybinds]);

  // Helper: convert canvas coordinates to (timeMs, dataLane 0..7)
  const canvasPointToNote = (clientX: number, clientY: number, bypassSnap = false) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const { gridStartX, gridW, laneW, stepH } = getGridMetrics(rect.width);
    if (px < gridStartX || px > gridStartX + gridW || gridW <= 0) return null;

    const data = Math.max(0, Math.min(7, Math.floor((px - gridStartX) / laneW)));
    const playheadY = rect.height * 0.28;
    const currentStep = timeToStep(currentMsRef.current, timingRef.current);
    const clickedStep = currentStep + (py - playheadY) / stepH;
    const clampedStep = Math.max(0, clickedStep);
    const activeSnap = bypassSnap ? 0 : stepSnapRef.current;
    const snappedStep =
      activeSnap > 0 ? Math.floor(clampedStep / activeSnap) * activeSnap : clampedStep;
    const timeMs = stepToTime(snappedStep, timingRef.current);

    return { data, timeMs, exactStep: clampedStep, snappedStep, stepH, py, height: rect.height };
  };

  const findNoteNear = (clientX: number, clientY: number) => {
    const pt = canvasPointToNote(clientX, clientY, true);
    if (!pt) return null;
    const hitHalf = Math.max(0.55, Math.min(0.85, 22 / pt.stepH));
    const c = chartRef.current;
    for (let sIdx = 0; sIdx < c.notes.length; sIdx++) {
      const notes = c.notes[sIdx].sectionNotes;
      for (let nIdx = notes.length - 1; nIdx >= 0; nIdx--) {
        const n = notes[nIdx];
        if (Math.floor(n[1]) !== pt.data) continue;
        const nStep = timeToStep(n[0], timingRef.current);
        if (Math.abs(nStep + 0.5 - pt.exactStep) <= hitHalf) {
          return { secIdx: sIdx, noteIdx: nIdx, note: n, nStep, pt };
        }
      }
    }
    return null;
  };

  const applyDragMove = (clientX: number, clientY: number, altKey: boolean) => {
    const drag = dragMoveRef.current;
    if (!drag) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const { gridStartX, gridW, laneW, stepH } = getGridMetrics(rect.width);
    if (gridW <= 0) return;

    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const clampedPx = Math.max(gridStartX, Math.min(gridStartX + gridW - 1, px));
    const targetData = Math.max(0, Math.min(7, Math.floor((clampedPx - gridStartX) / laneW)));

    const playheadY = rect.height * 0.28;
    const currentStep = timeToStep(currentMsRef.current, timingRef.current);
    const rawStep = Math.max(0, currentStep + (py - playheadY) / stepH - drag.grabOffsetStep);
    const activeSnap = altKey || freeMoveRef.current ? 0 : stepSnapRef.current;
    const targetStep = activeSnap > 0 ? Math.max(0, Math.round(rawStep / activeSnap) * activeSnap) : rawStep;
    const targetTimeMs = stepToTime(targetStep, timingRef.current);

    const moved = moveNoteInChart(drag.secIdx, drag.noteIdx, targetTimeMs, targetData);
    if (moved) {
      drag.secIdx = moved.secIdx;
      drag.noteIdx = moved.noteIdx;
      drag.note = moved.note;
    }
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'touch') {
      touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchPointersRef.current.size === 2) {
        const pts = Array.from(touchPointersRef.current.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        pinchStartRef.current = { dist: Math.max(1, dist), zoom: zoomRef.current };
        panDragRef.current = null;
        dragSustainRef.current = null;
        dragMoveRef.current = null;
        groupDragRef.current = null;
        dragEventRef.current = null;
        marqueeRef.current = null;
        return;
      }
    }

    // Pan tool OR touch swipe anywhere along the left ruler strip scrolls the chart smoothly
    const canvasEl = canvasRef.current;
    if (canvasEl && e.button !== 2) {
      const rect = canvasEl.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const { gridStartX } = getGridMetrics(rect.width);
      if (tool === 'pan' || px < gridStartX) {
        e.preventDefault();
        panDragRef.current = { pointerId: e.pointerId, lastClientY: e.clientY };
        setCanvasCursor('grabbing');
        canvasEl.setPointerCapture?.(e.pointerId);
        return;
      }
    }

    if (e.button === 2) {
      e.preventDefault();
      if (tool === 'event') {
        const evIdx = findEventNearY(e.clientY);
        if (evIdx >= 0) {
          pushUndoSnapshot();
          const nextEvents = (chartRef.current.events || []).filter((_, i) => i !== evIdx);
          const nextChart = { ...chartRef.current, events: nextEvents.length > 0 ? nextEvents : undefined };
          chartRef.current = nextChart;
          setChart(nextChart);
          setHasChanges(true);
          if (editingEventIdx === evIdx) setEditingEventIdx(null);
          return;
        }
      }
      const hit = findNoteNear(e.clientX, e.clientY);
      if (hit) {
        pushUndoSnapshot();
        deleteNoteAt(hit.secIdx, hit.noteIdx);
      } else {
        const evIdx = findEventNearY(e.clientY);
        if (evIdx >= 0) {
          pushUndoSnapshot();
          const nextEvents = (chartRef.current.events || []).filter((_, i) => i !== evIdx);
          const nextChart = { ...chartRef.current, events: nextEvents.length > 0 ? nextEvents : undefined };
          chartRef.current = nextChart;
          setChart(nextChart);
          setHasChanges(true);
          if (editingEventIdx === evIdx) setEditingEventIdx(null);
        }
      }
      return;
    }

    const pt = canvasPointToNote(e.clientX, e.clientY, e.altKey);
    if (!pt) return;

    if (tool === 'event') {
      const evIdx = findEventNearY(e.clientY);
      if (evIdx >= 0) {
        pushUndoSnapshot();
        dragEventRef.current = {
          pointerId: e.pointerId,
          evIdx,
          startClientY: e.clientY,
          moved: false,
        };
        setCanvasCursor('ns-resize');
        canvasRef.current?.setPointerCapture?.(e.pointerId);
        return;
      }
      if (!evName.trim()) {
        onToast('Pick or type an event name first.', 'error');
        return;
      }
      placeEventAt(pt.timeMs);
      return;
    }

    const hit = findNoteNear(e.clientX, e.clientY);

    if (tool === 'erase') {
      if (hit) {
        pushUndoSnapshot();
        deleteNoteAt(hit.secIdx, hit.noteIdx);
      } else {
        const evIdx = findEventNearY(e.clientY);
        if (evIdx >= 0) {
          pushUndoSnapshot();
          const nextEvents = (chartRef.current.events || []).filter((_, i) => i !== evIdx);
          const nextChart = { ...chartRef.current, events: nextEvents.length > 0 ? nextEvents : undefined };
          chartRef.current = nextChart;
          setChart(nextChart);
          setHasChanges(true);
          if (editingEventIdx === evIdx) setEditingEventIdx(null);
        }
      }
      return;
    }

    if (tool === 'select') {
      if (hit && multiSelectedRef.current.has(`${hit.secIdx}:${hit.noteIdx}`)) {
        const items: Array<{ timeMs: number; step: number; data: number; sustainMs: number; noteType?: string }> = [];
        for (const key of multiSelectedRef.current) {
          const [sStr, nStr] = key.split(':');
          const n = chartRef.current.notes[Number(sStr)]?.sectionNotes[Number(nStr)];
          if (n) {
            items.push({
              timeMs: Number(n[0]),
              step: timeToStep(Number(n[0]), timingRef.current),
              data: Math.floor(Number(n[1])),
              sustainMs: Math.max(0, Number(n[2]) || 0),
              noteType: typeof n[3] === 'string' && n[3] ? n[3] : undefined,
            });
          }
        }
        groupDragRef.current = {
          pointerId: e.pointerId,
          startClientX: e.clientX,
          startClientY: e.clientY,
          lastClientX: e.clientX,
          lastClientY: e.clientY,
          startStep: pt.exactStep,
          startLane: pt.data,
          moved: false,
          initialSnapshot: cloneChartData(chartRef.current),
          items,
        };
        setCanvasCursor('grabbing');
        canvasRef.current?.setPointerCapture?.(e.pointerId);
        return;
      }
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      multiSelectedRef.current.clear();
      setSelectedCount(0);
      setSelectedNote(null);
      marqueeRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX - rect.left,
        startY: e.clientY - rect.top,
        curX: e.clientX - rect.left,
        curY: e.clientY - rect.top,
      };
      canvasRef.current?.setPointerCapture?.(e.pointerId);
      return;
    }

    if (tool === 'sustain' || e.shiftKey) {
      if (hit) {
        pushUndoSnapshot();
        setSelectedNote({ secIdx: hit.secIdx, noteIdx: hit.noteIdx });
        dragSustainRef.current = {
          secIdx: hit.secIdx,
          noteIdx: hit.noteIdx,
          originTimeMs: hit.note[0],
        };
        setCanvasCursor('ns-resize');
        canvasRef.current?.setPointerCapture?.(e.pointerId);
      }
      return;
    }

    if (tool === 'move') {
      if (hit) {
        pushUndoSnapshot();
        setSelectedNote({ secIdx: hit.secIdx, noteIdx: hit.noteIdx });
        dragMoveRef.current = {
          pointerId: e.pointerId,
          secIdx: hit.secIdx,
          noteIdx: hit.noteIdx,
          note: hit.note,
          grabOffsetStep: hit.pt.exactStep - hit.nStep,
          startClientX: e.clientX,
          startClientY: e.clientY,
          moved: true,
          deleteOnTap: false,
          lastClientX: e.clientX,
          lastClientY: e.clientY,
          altKey: e.altKey,
        };
        setCanvasCursor('grabbing');
        canvasRef.current?.setPointerCapture?.(e.pointerId);
      } else {
        const evIdx = findEventNearY(e.clientY);
        if (evIdx >= 0) {
          pushUndoSnapshot();
          dragEventRef.current = {
            pointerId: e.pointerId,
            evIdx,
            startClientY: e.clientY,
            moved: false,
          };
          setCanvasCursor('ns-resize');
          canvasRef.current?.setPointerCapture?.(e.pointerId);
          return;
        }
        setSelectedNote(null);
        multiSelectedRef.current.clear();
        setSelectedCount(0);
      }
      return;
    }

    // Draw mode: grab existing note to move it anywhere, or tap to delete; click empty slot to place.
    if (hit) {
      pushUndoSnapshot();
      setSelectedNote({ secIdx: hit.secIdx, noteIdx: hit.noteIdx });
      dragMoveRef.current = {
        pointerId: e.pointerId,
        secIdx: hit.secIdx,
        noteIdx: hit.noteIdx,
        note: hit.note,
        grabOffsetStep: hit.pt.exactStep - hit.nStep,
        startClientX: e.clientX,
        startClientY: e.clientY,
        moved: false,
        deleteOnTap: true,
        lastClientX: e.clientX,
        lastClientY: e.clientY,
        altKey: e.altKey,
      };
      setCanvasCursor('grabbing');
      canvasRef.current?.setPointerCapture?.(e.pointerId);
    } else {
      setSelectedNote(null);
      addOrToggleNote(pt.timeMs, pt.data, true, noteTypeBrush);
      if (settings.hitsounds) engineRef.current?.playHitsound();
    }
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'touch' && touchPointersRef.current.has(e.pointerId)) {
      touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchPointersRef.current.size === 2 && pinchStartRef.current) {
        const pts = Array.from(touchPointersRef.current.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const factor = dist / pinchStartRef.current.dist;
        setZoom(clampZoom(pinchStartRef.current.zoom * factor));
        return;
      }
    }

    const panDrag = panDragRef.current;
    if (panDrag && e.pointerId === panDrag.pointerId) {
      const dy = e.clientY - panDrag.lastClientY;
      panDrag.lastClientY = e.clientY;
      const stepH = STEP_HEIGHT_PX * zoomRef.current;
      const curStep = timeToStep(currentMsRef.current, timingRef.current);
      const nextStep = Math.max(0, curStep - dy / Math.max(8, stepH));
      scrubToMsDirect(stepToTime(nextStep, timingRef.current));
      return;
    }

    const evDrag = dragEventRef.current;
    if (evDrag && e.pointerId === evDrag.pointerId) {
      if (!evDrag.moved && Math.abs(e.clientY - evDrag.startClientY) >= 4) {
        evDrag.moved = true;
      }
      if (evDrag.moved) {
        const pt = canvasPointToNote(e.clientX, e.clientY, e.altKey);
        if (pt) {
          const nextIdx = updateEventAt(evDrag.evIdx, { timeMs: Math.round(pt.timeMs) }, true);
          if (typeof nextIdx === 'number') evDrag.evIdx = nextIdx;
        }
      }
      return;
    }

    const grpDrag = groupDragRef.current;
    if (grpDrag && e.pointerId === grpDrag.pointerId) {
      const dist = Math.hypot(e.clientX - grpDrag.startClientX, e.clientY - grpDrag.startClientY);
      if (!grpDrag.moved && dist >= DRAG_THRESHOLD_PX) {
        grpDrag.moved = true;
        pushUndoSnapshot(grpDrag.initialSnapshot);
      }
      if (grpDrag.moved) {
        const pt = canvasPointToNote(e.clientX, e.clientY, true);
        if (!pt) return;
        const rawDeltaStep = pt.exactStep - grpDrag.startStep;
        const activeSnap = e.altKey || freeMoveRef.current ? 0 : stepSnapRef.current;
        const deltaStep = activeSnap > 0 ? Math.round(rawDeltaStep / activeSnap) * activeSnap : rawDeltaStep;
        const deltaLane = pt.data - grpDrag.startLane;

        const baseSections = grpDrag.initialSnapshot.notes.map((sec, sIdx) => ({
          ...sec,
          sectionNotes: sec.sectionNotes.filter((_, nIdx) => !multiSelectedRef.current.has(`${sIdx}:${nIdx}`)),
        }));
        const nextSel = new Set<string>();
        const inserted: Array<{ secIdx: number; tuple: RawFnfNote }> = [];
        for (const item of grpDrag.items) {
          const newStep = Math.max(0, item.step + deltaStep);
          const newMs = Math.round(stepToTime(newStep, timingRef.current) * 100) / 100;
          const newLane = Math.max(0, Math.min(7, item.data + deltaLane));
          const secIdx = findSectionIdxInNotes(baseSections, newStep);
          const tuple: RawFnfNote = item.noteType
            ? [newMs, newLane, item.sustainMs, item.noteType]
            : [newMs, newLane, item.sustainMs];
          baseSections[secIdx].sectionNotes.push(tuple);
          inserted.push({ secIdx, tuple });
        }
        for (const sec of baseSections) sec.sectionNotes.sort((a, b) => a[0] - b[0]);
        for (const ref of inserted) {
          const idx = baseSections[ref.secIdx].sectionNotes.indexOf(ref.tuple);
          if (idx >= 0) nextSel.add(`${ref.secIdx}:${idx}`);
        }
        grpDrag.lastClientX = e.clientX;
        grpDrag.lastClientY = e.clientY;
        const nextChart = { ...chartRef.current, notes: baseSections };
        chartRef.current = nextChart;
        setChart(nextChart);
        setHasChanges(true);
        multiSelectedRef.current = nextSel;
        setSelectedCount(nextSel.size);
        grpDrag.startStep += deltaStep;
        grpDrag.startLane += deltaLane;
        grpDrag.items = grpDrag.items.map((item) => {
          const nextStep = Math.max(0, item.step + deltaStep);
          return {
            ...item,
            step: nextStep,
            timeMs: Math.round(stepToTime(nextStep, timingRef.current) * 100) / 100,
            data: Math.max(0, Math.min(7, item.data + deltaLane)),
          };
        });
        grpDrag.initialSnapshot = cloneChartData(nextChart);
      }
      return;
    }

    const mq = marqueeRef.current;
    if (mq && e.pointerId === mq.pointerId) {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (rect) {
        mq.curX = e.clientX - rect.left;
        mq.curY = e.clientY - rect.top;
      }
      return;
    }

    const moveDrag = dragMoveRef.current;
    if (moveDrag && e.pointerId === moveDrag.pointerId) {
      moveDrag.lastClientX = e.clientX;
      moveDrag.lastClientY = e.clientY;
      moveDrag.altKey = e.altKey;
      if (!moveDrag.moved) {
        const dist = Math.hypot(e.clientX - moveDrag.startClientX, e.clientY - moveDrag.startClientY);
        if (dist >= DRAG_THRESHOLD_PX) {
          moveDrag.moved = true;
        }
      }
      if (moveDrag.moved) {
        applyDragMove(e.clientX, e.clientY, e.altKey);
      }
      return;
    }

    const drag = dragSustainRef.current;
    if (drag) {
      const pt = canvasPointToNote(e.clientX, e.clientY, e.altKey);
      if (!pt) return;
      const newSustain = Math.max(0, Math.round(pt.timeMs - drag.originTimeMs));

      const nextSections = chartRef.current.notes.map((sec, idx) => {
        if (idx !== drag.secIdx) return sec;
        const notes = sec.sectionNotes.map((n, i): RawFnfNote => {
          if (i !== drag.noteIdx) return n;
          return n.length > 3 && n[3]
            ? [n[0], n[1], newSustain, n[3]]
            : [n[0], n[1], newSustain];
        });
        return { ...sec, sectionNotes: notes };
      });
      const nextChart = { ...chartRef.current, notes: nextSections };
      chartRef.current = nextChart;
      setChart(nextChart);
      setHasChanges(true);
      return;
    }

    // Hover feedback when not dragging
    if (tool === 'event') {
      hoverNoteRef.current = null;
      const evIdx = findEventNearY(e.clientY);
      setCanvasCursor(evIdx >= 0 ? 'ns-resize' : 'copy');
      return;
    }
    if (tool === 'select') {
      const hit = findNoteNear(e.clientX, e.clientY);
      hoverNoteRef.current = hit ? { secIdx: hit.secIdx, noteIdx: hit.noteIdx } : null;
      setCanvasCursor(hit && multiSelectedRef.current.has(`${hit.secIdx}:${hit.noteIdx}`) ? 'grab' : 'crosshair');
      return;
    }
    const hit = findNoteNear(e.clientX, e.clientY);
    hoverNoteRef.current = hit ? { secIdx: hit.secIdx, noteIdx: hit.noteIdx } : null;
    if (hit) {
      if (tool === 'erase') setCanvasCursor('pointer');
      else if (tool === 'sustain' || e.shiftKey) setCanvasCursor('ns-resize');
      else setCanvasCursor('grab');
    } else if (tool === 'move' && findEventNearY(e.clientY) >= 0) {
      setCanvasCursor('ns-resize');
    } else {
      setCanvasCursor(tool === 'move' ? 'default' : 'crosshair');
    }
  };

  const handleCanvasPointerUp = (e?: React.PointerEvent<HTMLCanvasElement>) => {
    if (e && e.pointerType === 'touch') {
      touchPointersRef.current.delete(e.pointerId);
      if (touchPointersRef.current.size < 2) {
        pinchStartRef.current = null;
      }
    }

    const panDrag = panDragRef.current;
    if (panDrag && (!e || e.pointerId === panDrag.pointerId)) {
      panDragRef.current = null;
      syncScrubUi(currentMsRef.current);
      setCanvasCursor(tool === 'pan' || tool === 'move' ? 'grab' : 'crosshair');
    }

    const evDrag = dragEventRef.current;
    if (evDrag && (!e || e.pointerId === evDrag.pointerId)) {
      if (!evDrag.moved) {
        setEditingEventIdx(evDrag.evIdx);
        setAddingEvent(false);
      } else {
        onToast('Event retimed.');
      }
      dragEventRef.current = null;
      setCanvasCursor(tool === 'event' ? 'copy' : 'crosshair');
    }

    const grpDrag = groupDragRef.current;
    if (grpDrag && (!e || e.pointerId === grpDrag.pointerId)) {
      groupDragRef.current = null;
      setCanvasCursor('grab');
    }

    const mq = marqueeRef.current;
    if (mq && (!e || e.pointerId === mq.pointerId)) {
      const canvas = canvasRef.current;
      if (canvas) {
        const rect = canvas.getBoundingClientRect();
        const { gridStartX, laneW, stepH } = getGridMetrics(rect.width);
        const minX = Math.min(mq.startX, mq.curX);
        const maxX = Math.max(mq.startX, mq.curX);
        const minY = Math.min(mq.startY, mq.curY);
        const maxY = Math.max(mq.startY, mq.curY);
        const playheadY = rect.height * 0.28;
        const curStep = timeToStep(currentMsRef.current, timingRef.current);
        const picked = new Set<string>();
        chartRef.current.notes.forEach((sec, sIdx) => {
          sec.sectionNotes.forEach((n, nIdx) => {
            const data = Math.floor(Number(n[1]));
            const nx = gridStartX + (data + 0.5) * laneW;
            const ny = playheadY + (timeToStep(Number(n[0]), timingRef.current) + 0.5 - curStep) * stepH;
            if (nx >= minX && nx <= maxX && ny >= minY && ny <= maxY) {
              picked.add(`${sIdx}:${nIdx}`);
            }
          });
        });
        multiSelectedRef.current = picked;
        setSelectedCount(picked.size);
      }
      marqueeRef.current = null;
    }

    const moveDrag = dragMoveRef.current;
    if (moveDrag && (!e || e.pointerId === moveDrag.pointerId)) {
      if (!moveDrag.moved && moveDrag.deleteOnTap) {
        deleteNoteAt(moveDrag.secIdx, moveDrag.noteIdx);
      } else if (moveDrag.moved && settings.hitsounds) {
        engineRef.current?.playHitsound();
      }
      dragMoveRef.current = null;
      setCanvasCursor(tool === 'move' ? 'grab' : 'crosshair');
    }
    if (dragSustainRef.current) {
      dragSustainRef.current = null;
      setCanvasCursor('crosshair');
    }
  };

  const handleCanvasWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const delta = e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP;
      setZoom((z) => clampZoom(z + delta));
      return;
    }
    const curStep = timeToStep(currentMsRef.current, timingRef.current);
    const scrollSteps = Math.max(0.5, Math.min(4, 2 / Math.max(0.5, zoomRef.current)));
    const nextStep = Math.max(0, curStep + (e.deltaY > 0 ? scrollSteps : -scrollSteps));
    const nextMs = stepToTime(nextStep, timingRef.current);
    seekToMs(nextMs);
  };

  // 60fps Editor Grid Renderer
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    const lowWaveStep =
      settings.performanceMode === 'low' ||
      (settings.performanceMode !== 'high' && isMobileOrCoarseDevice())
        ? 4
        : 3;

    const syncCanvasMetrics = () => {
      const dpr = getOptimalCanvasDpr(settings.performanceMode);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w > 0 && h > 0) {
        const tw = Math.round(w * dpr);
        const th = Math.round(h * dpr);
        if (canvas.width !== tw || canvas.height !== th) {
          canvas.width = tw;
          canvas.height = th;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        canvasMetricsRef.current = { w, h, dpr };
      }
    };

    syncCanvasMetrics();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(syncCanvasMetrics);
      ro.observe(canvas);
    }
    window.addEventListener('resize', syncCanvasMetrics);

    const render = () => {
      const cw = canvas.clientWidth;
      const ch = canvas.clientHeight;
      if (
        cw > 0 &&
        ch > 0 &&
        (cw !== canvasMetricsRef.current.w || ch !== canvasMetricsRef.current.h)
      ) {
        syncCanvasMetrics();
      }
      const { w, h } = canvasMetricsRef.current;
      if (w === 0 || h === 0) {
        rafRef.current = requestAnimationFrame(render);
        return;
      }

      // Update playhead if playing (without calling setCurrentMs 60x/sec)
      const engine = engineRef.current;
      if (engine?.getIsPlaying()) {
        const ms = engine.getSongTimeMs();
        currentMsRef.current = ms;
        syncScrubUi(ms);

        const curStep = Math.floor(timeToStep(ms, timingRef.current));
        const curBeat = Math.floor(curStep / 4);
        if (curBeat > lastBeatRef.current && curBeat >= 0) {
          lastBeatRef.current = curBeat;
          if (settings.metronome || !engine.hasAudio()) {
            engine.playMetronomeClick(curBeat % 4 === 0);
          }
        }
        if (curStep > lastStepHitRef.current) {
          lastStepHitRef.current = curStep;
          const secIdx = findSectionIndexForStep(curStep);
          if (secIdx !== activeSectionIdxRef.current) {
            activeSectionIdxRef.current = secIdx;
            setActiveSectionIdx(secIdx);
          }
          if (settings.hitsounds) {
            const sec = chartRef.current.notes[secIdx];
            if (sec) {
              const hit = sec.sectionNotes.some(
                (n) => Math.floor(timeToStep(n[0], timingRef.current)) === curStep
              );
              if (hit) engine.playHitsound();
            }
          }
        }

        if (ms >= durationMs) {
          engine.pause();
          syncScrubUi(ms);
          setIsPlaying(false);
        }
      } else if (dragMoveRef.current?.moved) {
        // Auto-scroll smoothly when dragging a note near the top or bottom edge
        const now = performance.now();
        const dt = lastScrollTsRef.current ? Math.min(0.05, (now - lastScrollTsRef.current) / 1000) : 0.016;
        lastScrollTsRef.current = now;
        const rect = canvas.getBoundingClientRect();
        const relY = dragMoveRef.current.lastClientY - rect.top;
        let scrollDir = 0;
        if (relY < 54) scrollDir = -Math.max(0.35, (54 - relY) / 54);
        else if (relY > h - 40) scrollDir = Math.max(0.35, (relY - (h - 40)) / 40);
        if (scrollDir !== 0) {
          const curStep = timeToStep(currentMsRef.current, timingRef.current);
          const nextStep = Math.max(0, curStep + scrollDir * dt * 16);
          const nextMs = Math.max(0, Math.min(durationMs, stepToTime(nextStep, timingRef.current)));
          if (Math.abs(nextMs - currentMsRef.current) > 0.5) {
            currentMsRef.current = nextMs;
            syncScrubUi(nextMs);
            engineRef.current?.seek(nextMs);
            applyDragMove(
              dragMoveRef.current.lastClientX,
              dragMoveRef.current.lastClientY,
              dragMoveRef.current.altKey
            );
          }
        }
      } else {
        lastScrollTsRef.current = 0;
      }

      const curMs = currentMsRef.current;
      const curStep = timeToStep(curMs, timingRef.current);
      const playheadY = h * 0.28;
      const { offsetX, totalW, gridStartX, gridW, laneW, stepH } = getGridMetrics(w);
      const gridEndX = gridStartX + gridW;

      // Background
      ctx.fillStyle = '#0b0c10';
      ctx.fillRect(0, 0, w, h);

      // Ruler + active chart backing
      ctx.fillStyle = '#0f1117';
      ctx.fillRect(offsetX, 0, totalW, h);

      // Subtle checkerboard lanes
      const minVisStep = Math.max(0, Math.floor(curStep - playheadY / stepH) - 2);
      const maxVisStep = Math.ceil(curStep + (h - playheadY) / stepH) + 2;

      // Lane vertical columns (split divider between left 4 and right 4)
      for (let lane = 0; lane < 8; lane++) {
        const lx = gridStartX + lane * laneW;
        ctx.fillStyle =
          lane < 4
            ? lane % 2 === 0
              ? '#131620'
              : '#161a25'
            : lane % 2 === 0
              ? '#151923'
              : '#181d29';
        ctx.fillRect(lx, 0, laneW, h);
      }

      // Draw audio waveform backdrop behind the lanes (Inst, Voices, or Both)
      if (settings.showWaveform && (instWaveform || voicesWaveform)) {
        ctx.save();
        const centerLeft = gridStartX + gridW * 0.5;
        const maxHalfW = gridW * 0.44;
        const barH = lowWaveStep > 3 ? 3 : 2;
        const drawWave = (wf: WaveformPeaks, fill: string) => {
          ctx.fillStyle = fill;
          for (let y = 0; y < h; y += lowWaveStep) {
            const s = curStep + (y - playheadY) / stepH;
            if (s < 0) continue;
            const tMs = stepToTime(s, timingRef.current);
            const bucket = Math.floor(tMs / wf.bucketMs);
            if (bucket < 0 || bucket >= wf.peaks.length) continue;
            const amp = wf.peaks[bucket];
            const barW = amp * maxHalfW;
            if (barW > 1) {
              ctx.fillRect(centerLeft - barW, y, barW * 2, barH);
            }
          }
        };
        if ((waveformSource === 'inst' || waveformSource === 'both') && instWaveform) {
          drawWave(instWaveform, waveformSource === 'both' ? 'rgba(255, 70, 85, 0.14)' : 'rgba(255, 70, 85, 0.18)');
        }
        if ((waveformSource === 'voices' || waveformSource === 'both') && voicesWaveform) {
          drawWave(voicesWaveform, waveformSource === 'both' ? 'rgba(6, 182, 212, 0.18)' : 'rgba(6, 182, 212, 0.22)');
        }
        ctx.restore();
      }

      // Section headers & horizontal step/beat lines
      const c = chartRef.current;
      const curActiveSecIdx = activeSectionIdxRef.current;
      let secStartStep = 0;
      for (let sIdx = 0; sIdx < c.notes.length; sIdx++) {
        const sec = c.notes[sIdx];
        const secLen = sec.lengthInSteps || 16;
        const secEndStep = secStartStep + secLen;

        if (secEndStep >= minVisStep && secStartStep <= maxVisStep) {
          const secTopY = playheadY + (secStartStep - curStep) * stepH;
          // Section divider line
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(offsetX, secTopY);
          ctx.lineTo(gridEndX, secTopY);
          ctx.stroke();

          // Ruler label
          ctx.fillStyle = sIdx === curActiveSecIdx ? '#ff4655' : '#939aab';
          ctx.font = '600 10px "JetBrains Mono", monospace';
          ctx.textAlign = 'right';
          ctx.fillText(`S${sIdx + 1}`, gridStartX - 8, secTopY + 13);

          ctx.fillStyle = sec.gfSection ? '#ec4899' : sec.mustHitSection ? '#22c55e' : '#a855f7';
          ctx.font = '500 9px "DM Sans", sans-serif';
          ctx.fillText(
            sec.gfSection ? (sec.mustHitSection ? 'Ply·GF' : 'Opp·GF') : sec.mustHitSection ? 'Ply' : 'Opp',
            gridStartX - 8,
            secTopY + 25
          );

          if (sec.changeBPM && sec.bpm) {
            ctx.fillStyle = '#f59e0b';
            ctx.font = '500 9px "JetBrains Mono", monospace';
            ctx.fillText(`${sec.bpm}B`, gridStartX - 8, secTopY + 36);
          }
        }
        secStartStep = secEndStep;
      }

      // Beat & step grid lines (plus sub-step lines when zoomed in on 1/32 snap)
      const showSubSteps = stepSnapRef.current < 1 && stepH >= 30;
      for (let st = minVisStep; st <= maxVisStep; st++) {
        const y = playheadY + (st - curStep) * stepH;
        if (st % 4 === 0) {
          ctx.strokeStyle = 'rgba(255,255,255,0.12)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(gridStartX, y);
          ctx.lineTo(gridEndX, y);
          ctx.stroke();
        } else {
          ctx.strokeStyle = 'rgba(255,255,255,0.045)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(gridStartX, y);
          ctx.lineTo(gridEndX, y);
          ctx.stroke();
        }
        if (showSubSteps) {
          const subY = y + stepH * 0.5;
          ctx.strokeStyle = 'rgba(255,255,255,0.025)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(gridStartX, subY);
          ctx.lineTo(gridEndX, subY);
          ctx.stroke();
        }
      }

      // Vertical lane dividers
      for (let lane = 0; lane <= 8; lane++) {
        const lx = gridStartX + lane * laneW;
        ctx.strokeStyle = lane === 4 ? 'rgba(255, 255, 255, 0.34)' : 'rgba(255,255,255,0.06)';
        ctx.lineWidth = lane === 4 ? 2 : 1;
        ctx.beginPath();
        ctx.moveTo(lx, 0);
        ctx.lineTo(lx, h);
        ctx.stroke();
      }

      // Draw Event markers
      if (c.events && c.events.length > 0) {
        for (const ev of c.events) {
          const evStep = timeToStep(ev.timeMs, timingRef.current);
          if (evStep < minVisStep - 1 || evStep > maxVisStep + 1) continue;
          const ey = playheadY + (evStep - curStep) * stepH;
          ctx.save();
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.72)';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(gridStartX, ey);
          ctx.lineTo(gridEndX, ey);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = '#f59e0b';
          ctx.font = '600 9px "JetBrains Mono", monospace';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'bottom';
          ctx.fillText(`◆ ${ev.name}`, gridStartX + 6, ey - 2);
          ctx.restore();
        }
      }

      // Draw Notes & Sustain Tails
      const notePad = Math.min(4, Math.max(1.5, stepH * 0.1));
      const noteH = Math.max(6, stepH - notePad * 2);
      const showNoteLetter = stepH >= 18 && laneW >= 24;
      const selNote = selectedNoteRef.current;
      const hovNote = hoverNoteRef.current;
      const activeDrag = dragMoveRef.current?.moved ? dragMoveRef.current : null;
      let draggedBadge: { x: number; y: number; text: string } | null = null;

      for (let sIdx = 0; sIdx < c.notes.length; sIdx++) {
        const sec = c.notes[sIdx];
        for (let nIdx = 0; nIdx < sec.sectionNotes.length; nIdx++) {
          const n = sec.sectionNotes[nIdx];
          const nTime = Number(n[0]);
          const data = Math.floor(Number(n[1]));
          const sustainMs = Math.max(0, Number(n[2]) || 0);
          const noteType = typeof n[3] === 'string' ? n[3] : undefined;
          const isHurt = isHurtNoteType(noteType);
          const isGfSingNote = Boolean(sec.gfSection && data < 4) || isGfNoteType(noteType);
          if (data < 0 || data > 7) continue;

          const startStep = timeToStep(nTime, timingRef.current);
          const endStep = sustainMs > 0 ? timeToStep(nTime + sustainMs, timingRef.current) : startStep;
          if (endStep < minVisStep - 1 || startStep > maxVisStep + 1) continue;

          const lx = gridStartX + data * laneW;
          const headY = playheadY + (startStep - curStep) * stepH;
          const tailY = playheadY + (endStep - curStep) * stepH;
          const color = isHurt ? '#1a070b' : NOTE_COLORS[(data % 4) as NoteLane];
          const isSelected = Boolean(
            (selNote && selNote.secIdx === sIdx && selNote.noteIdx === nIdx) ||
              multiSelectedRef.current.has(`${sIdx}:${nIdx}`)
          );
          const isHovered = Boolean(hovNote && hovNote.secIdx === sIdx && hovNote.noteIdx === nIdx);
          const isDraggingThis = Boolean(activeDrag && activeDrag.secIdx === sIdx && activeDrag.noteIdx === nIdx);

          if (sustainMs > 10 && tailY > headY && !isHurt) {
            const tw = Math.max(6, laneW * 0.28);
            ctx.fillStyle = `${color}80`;
            ctx.beginPath();
            ctx.roundRect(lx + (laneW - tw) / 2, headY + stepH * 0.5, tw, tailY - headY, 4);
            ctx.fill();
          }

          ctx.save();
          ctx.fillStyle = color;
          ctx.strokeStyle = isDraggingThis
            ? '#ffffff'
            : isSelected
              ? '#ff4655'
              : isHurt
                ? '#ff2a3c'
                : isGfSingNote
                  ? '#ec4899'
                  : noteType
                    ? '#f59e0b'
                    : isHovered
                      ? '#ffffff'
                      : '#f8fafc';
          ctx.lineWidth =
            isDraggingThis ? 3 : isSelected ? 2.5 : isHurt || isHovered || isGfSingNote || noteType ? 2 : 1.5;
          ctx.beginPath();
          ctx.roundRect(
            lx + notePad,
            headY + notePad,
            Math.max(4, laneW - notePad * 2),
            noteH,
            Math.min(6, noteH * 0.3)
          );
          ctx.fill();
          ctx.stroke();
          ctx.restore();

          if (showNoteLetter) {
            ctx.font = `700 ${Math.min(12, Math.max(8, Math.round(stepH * 0.26)))}px "JetBrains Mono", monospace`;
            ctx.fillStyle = isHurt ? '#ff6b78' : '#0d0e12';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(
              getNoteBadgeChar(noteType, data, sec.gfSection),
              lx + laneW / 2,
              headY + stepH / 2 + 0.5
            );
          }

          if (isDraggingThis) {
            draggedBadge = {
              x: lx + laneW / 2,
              y: Math.max(42, headY - 6),
              text: `${formatTimeMs(nTime)} · L${data + 1}`,
            };
          }
        }
      }

      if (marqueeRef.current) {
        const mq = marqueeRef.current;
        const bx = Math.min(mq.startX, mq.curX);
        const by = Math.min(mq.startY, mq.curY);
        const bw = Math.abs(mq.curX - mq.startX);
        const bh = Math.abs(mq.curY - mq.startY);
        ctx.save();
        ctx.fillStyle = 'rgba(255, 70, 85, 0.16)';
        ctx.strokeStyle = '#ff4655';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);
        ctx.fillRect(bx, by, bw, bh);
        ctx.strokeRect(bx, by, bw, bh);
        ctx.restore();
      }

      if (draggedBadge) {
        ctx.save();
        ctx.font = '600 10px "JetBrains Mono", monospace';
        const tw = ctx.measureText(draggedBadge.text).width + 12;
        const bx = Math.max(gridStartX + 4, Math.min(gridEndX - tw - 4, draggedBadge.x - tw / 2));
        const by = draggedBadge.y - 18;
        ctx.fillStyle = 'rgba(13, 14, 18, 0.94)';
        ctx.strokeStyle = '#ff4655';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(bx, by, tw, 18, 5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#f2f4f8';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(draggedBadge.text, bx + tw / 2, by + 9.5);
        ctx.restore();
      }

      // Playhead line
      ctx.strokeStyle = '#ff4655';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(offsetX, playheadY);
      ctx.lineTo(gridEndX, playheadY);
      ctx.stroke();

      // Sticky side lane header strip at top of canvas
      ctx.fillStyle = 'rgba(13, 14, 18, 0.92)';
      ctx.fillRect(0, 0, w, 28);
      ctx.strokeStyle = '#272b36';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, 28);
      ctx.lineTo(w, 28);
      ctx.stroke();

      const activeSec = c.notes[curActiveSecIdx];
      const leftLabel = activeSec?.gfSection
        ? activeSec.mustHitSection
          ? 'GF / PLAYER (0–3)'
          : 'GF / OPP (0–3)'
        : activeSec?.mustHitSection
          ? 'PLAYER (0–3)'
          : 'OPPONENT (0–3)';
      const rightLabel = activeSec?.mustHitSection ? 'OPPONENT (4–7)' : 'PLAYER (4–7)';
      ctx.font = '600 10px "DM Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = activeSec?.gfSection ? '#ec4899' : activeSec?.mustHitSection ? '#22c55e' : '#a855f7';
      ctx.fillText(leftLabel, gridStartX + gridW * 0.25, 14);
      ctx.fillStyle = activeSec?.mustHitSection ? '#a855f7' : '#22c55e';
      ctx.fillText(rightLabel, gridStartX + gridW * 0.75, 14);

      rafRef.current = requestAnimationFrame(render);
    };

    rafRef.current = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(rafRef.current);
      ro?.disconnect();
      window.removeEventListener('resize', syncCanvasMetrics);
    };
  }, [
    durationMs,
    settings.hitsounds,
    settings.metronome,
    settings.showWaveform,
    settings.performanceMode,
    waveformSource,
    instWaveform,
    voicesWaveform,
  ]);

  // Section operations
  const activeSec: FnfSection = chart.notes[activeSectionIdx] || {
    sectionNotes: [],
    lengthInSteps: 16,
    mustHitSection: true,
  };

  const updateActiveSection = (patch: Partial<FnfSection>) => {
    pushUndoSnapshot();
    const nextSections = chart.notes.map((sec, idx) =>
      idx === activeSectionIdx ? { ...sec, ...patch } : sec
    );
    const next = { ...chart, notes: nextSections };
    chartRef.current = next;
    setChart(next);
    setHasChanges(true);
  };

  const addSection = () => {
    pushUndoSnapshot();
    const next = {
      ...chart,
      notes: [
        ...chart.notes,
        {
          sectionNotes: [],
          lengthInSteps: 16,
          mustHitSection: !chart.notes[chart.notes.length - 1]?.mustHitSection,
        },
      ],
    };
    chartRef.current = next;
    setChart(next);
    setHasChanges(true);
    setActiveSectionIdx(next.notes.length - 1);
    const newStep = sectionOffsets.totalSteps;
    seekToMs(stepToTime(newStep, timing));
  };

  const deleteSection = () => {
    if (chart.notes.length <= 1) {
      onToast('Cannot delete the last remaining section.', 'error');
      return;
    }
    pushUndoSnapshot();
    const nextNotes = chart.notes.filter((_, idx) => idx !== activeSectionIdx);
    const next = { ...chart, notes: nextNotes };
    chartRef.current = next;
    setChart(next);
    setHasChanges(true);
    const nextIdx = Math.max(0, activeSectionIdx - 1);
    setActiveSectionIdx(nextIdx);
    const targetStep = sectionOffsets.offsets[nextIdx] || 0;
    seekToMs(stepToTime(targetStep, timing));
    onToast('Deleted section.');
  };

  const copyPrevSection = () => {
    if (activeSectionIdx === 0) return;
    const prev = chart.notes[activeSectionIdx - 1];
    const prevStart = stepToTime(sectionOffsets.offsets[activeSectionIdx - 1], timing);
    const curStart = stepToTime(sectionOffsets.offsets[activeSectionIdx], timing);
    const delta = curStart - prevStart;
    const cloned = prev.sectionNotes.map(
      (n): RawFnfNote =>
        n.length > 3 && n[3] ? [n[0] + delta, n[1], n[2], n[3]] : [n[0] + delta, n[1], n[2]]
    );
    updateActiveSection({ sectionNotes: [...activeSec.sectionNotes, ...cloned] });
    onToast('Copied notes from previous section.');
  };

  const swapSectionSides = () => {
    const swapped = activeSec.sectionNotes.map((n): RawFnfNote => {
      const nextData = (n[1] + 4) % 8;
      return n.length > 3 && n[3] ? [n[0], nextData, n[2], n[3]] : [n[0], nextData, n[2]];
    });
    updateActiveSection({ sectionNotes: swapped });
  };

  const quantizeActiveSection = () => {
    const snap = stepSnapRef.current || 1;
    const quantized = activeSec.sectionNotes.map((n): RawFnfNote => {
      const qStep = Math.max(0, Math.round(timeToStep(n[0], timingRef.current) / snap) * snap);
      const qMs = Math.round(stepToTime(qStep, timingRef.current) * 100) / 100;
      return n.length > 3 && n[3] ? [qMs, n[1], n[2], n[3]] : [qMs, n[1], n[2]];
    });
    quantized.sort((a, b) => a[0] - b[0]);
    updateActiveSection({ sectionNotes: quantized });
    onToast(`Quantized section ${activeSectionIdx + 1} to grid.`);
  };

  const mirrorActiveSection = () => {
    const mirrored = activeSec.sectionNotes.map((n): RawFnfNote => {
      const d = Math.floor(n[1]);
      const sideBase = d < 4 ? 0 : 4;
      const flipped = sideBase + (3 - (d % 4));
      return n.length > 3 && n[3] ? [n[0], flipped, n[2], n[3]] : [n[0], flipped, n[2]];
    });
    updateActiveSection({ sectionNotes: mirrored });
    onToast(`Mirrored arrows in section ${activeSectionIdx + 1}.`);
  };

  const shiftNotesByMs = (deltaMs: number, scope: 'section' | 'chart') => {
    pushUndoSnapshot();
    const nextSections = chartRef.current.notes.map((sec, sIdx) => {
      if (scope === 'section' && sIdx !== activeSectionIdx) return sec;
      const notes = sec.sectionNotes.map((n): RawFnfNote => {
        const nextMs = Math.max(0, Math.round((n[0] + deltaMs) * 100) / 100);
        return n.length > 3 && n[3] ? [nextMs, n[1], n[2], n[3]] : [nextMs, n[1], n[2]];
      });
      notes.sort((a, b) => a[0] - b[0]);
      return { ...sec, sectionNotes: notes };
    });
    const nextEvents =
      scope === 'chart' && chartRef.current.events
        ? chartRef.current.events.map((ev) => ({ ...ev, timeMs: Math.max(0, Math.round(ev.timeMs + deltaMs)) }))
        : chartRef.current.events;
    const nextChart = { ...chartRef.current, notes: nextSections, events: nextEvents };
    chartRef.current = nextChart;
    setChart(nextChart);
    setHasChanges(true);
    onToast(`Shifted ${scope} by ${deltaMs > 0 ? `+${deltaMs}` : deltaMs}ms.`);
  };

  const clearSection = () => {
    if (selectedNoteRef.current?.secIdx === activeSectionIdx) {
      setSelectedNote(null);
    }
    hoverNoteRef.current = null;
    updateActiveSection({ sectionNotes: [] });
  };

  // Audio upload handlers
  const handleAudioUpload = async (kind: 'inst' | 'voices', file?: File) => {
    if (!file) return;
    try {
      const saved = await saveAsset(modId, file, file.name, file.type || 'audio/mpeg');
      if (kind === 'inst') {
        setInstName(file.name);
        persistSong(chart, { instAssetId: saved.id, instFileName: file.name });
        onToast(`Attached instrumental: ${file.name}`);
      } else {
        setVoicesName(file.name);
        persistSong(chart, { voicesAssetId: saved.id, voicesFileName: file.name });
        onToast(`Attached vocals: ${file.name}`);
      }
    } catch {
      onToast('Could not save audio file.', 'error');
    }
  };

  const handleImportJson = async (file?: File) => {
    if (!file) return;
    try {
      const text = await file.text();
      if (/events/i.test(file.name)) {
        const events = parseFnfEventsJson(text);
        if (events.length > 0) {
          const merged = mergeEvents(chart.events, events);
          const next = { ...chart, events: merged };
          setChart(next);
          persistSong(next);
          onToast(`Merged ${events.length} chart events from ${file.name}`);
          return;
        }
      }
      const parsed = parseFnfChartJson(text);
      setChart(parsed.chart);
      setTitle(parsed.chart.song);
      setBpm(parsed.chart.bpm);
      setSpeed(parsed.chart.speed);
      setDurationMs((prev) => Math.max(prev, parsed.estimatedDurationMs));
      persistSong(parsed.chart, {
        title: parsed.chart.song,
        bpm: parsed.chart.bpm,
        speed: parsed.chart.speed,
        durationMs: Math.max(durationMs, parsed.estimatedDurationMs),
      });
      const evSuffix = parsed.chart.events?.length ? ` (${parsed.chart.events.length} events)` : '';
      onToast(`Imported FNF chart: ${parsed.chart.song}${evSuffix}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Invalid FNF chart JSON.', 'error');
    }
  };

  const handleExportJson = () => {
    const json = exportFnfChartJson({ ...chart, song: title, bpm, speed });
    const safe = title.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'chart';
    triggerDownload(new Blob([json], { type: 'application/json' }), `${safe}.json`);
    onToast('Exported FNF-compatible chart JSON.');
  };

  const inspectorContent = (
    <div className="space-y-5 text-sm">
      {/* Song metadata */}
      <div className="space-y-3">
        <h3 className="font-display text-sm font-semibold text-[#f2f4f8]">Song Settings</h3>
        <div className="grid grid-cols-2 gap-2.5">
          <label className="col-span-2 block">
            <span className="text-xs text-[#939aab]">Song Title</span>
            <input
              type="text"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setHasChanges(true);
              }}
              className="mt-1 w-full px-3 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm text-[#f2f4f8]"
            />
          </label>
          <label className="block">
            <span className="text-xs text-[#939aab]">BPM</span>
            <input
              type="number"
              min={40}
              max={360}
              value={bpm}
              onChange={(e) => {
                setBpm(Math.max(40, Math.min(360, Number(e.target.value) || 120)));
                setHasChanges(true);
              }}
              className="mt-1 w-full px-3 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono tabular-nums text-[#f2f4f8]"
            />
          </label>
          <label className="block">
            <span className="text-xs text-[#939aab]">Scroll Speed</span>
            <input
              type="number"
              step={0.1}
              min={0.8}
              max={6}
              value={speed}
              onChange={(e) => {
                setSpeed(Math.max(0.8, Math.min(6, Number(e.target.value) || 2)));
                setHasChanges(true);
              }}
              className="mt-1 w-full px-3 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono tabular-nums text-[#f2f4f8]"
            />
          </label>
          <label className="block">
            <span className="text-xs text-[#939aab]">Difficulty</span>
            <input
              type="text"
              value={difficulty}
              onChange={(e) => {
                setDifficulty(e.target.value);
                setHasChanges(true);
              }}
              className="mt-1 w-full px-3 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm text-[#f2f4f8]"
            />
          </label>
          <label className="block">
            <span className="text-xs text-[#939aab]">Length (sec)</span>
            <input
              type="number"
              min={10}
              max={900}
              value={Math.round(durationMs / 1000)}
              onChange={(e) => {
                const nextMs = Math.max(10, Number(e.target.value) || 60) * 1000;
                setDurationMs(nextMs);
                engineRef.current?.setDurationMs(nextMs);
                setHasChanges(true);
              }}
              className="mt-1 w-full px-3 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono tabular-nums text-[#f2f4f8]"
            />
          </label>
        </div>
      </div>

      {/* Audio Tracks */}
      <div className="space-y-2.5 pt-4 border-t border-[#272b36]">
        <h3 className="font-display text-sm font-semibold text-[#f2f4f8]">Audio Tracks</h3>
        <input
          ref={instInputRef}
          type="file"
          accept="audio/*,.ogg,.mp3,.wav,.m4a"
          className="hidden"
          onChange={(e) => handleAudioUpload('inst', e.target.files?.[0])}
        />
        <input
          ref={voicesInputRef}
          type="file"
          accept="audio/*,.ogg,.mp3,.wav,.m4a"
          className="hidden"
          onChange={(e) => handleAudioUpload('voices', e.target.files?.[0])}
        />
        <button
          onClick={() => instInputRef.current?.click()}
          className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] flex items-center justify-between gap-2 text-left transition-colors"
        >
          <span className="flex items-center gap-2 text-xs text-[#f2f4f8] min-w-0">
            <Music2 className="w-4 h-4 text-[#ff4655] shrink-0" />
            <span className="truncate">{instName || 'Attach Inst (.ogg/.mp3/.wav)'}</span>
          </span>
          <span className="text-xs text-[#939aab] shrink-0">Inst</span>
        </button>
        <button
          onClick={() => voicesInputRef.current?.click()}
          className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] flex items-center justify-between gap-2 text-left transition-colors"
        >
          <span className="flex items-center gap-2 text-xs text-[#f2f4f8] min-w-0">
            <Music2 className="w-4 h-4 text-[#06b6d4] shrink-0" />
            <span className="truncate">{voicesName || 'Attach Voices (optional)'}</span>
          </span>
          <span className="text-xs text-[#939aab] shrink-0">Vocals</span>
        </button>
      </div>

      {/* Section Controls */}
      <div className="space-y-3 pt-4 border-t border-[#272b36]">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-sm font-semibold text-[#f2f4f8]">
            Section {activeSectionIdx + 1} / {chart.notes.length}
          </h3>
          <div className="flex items-center gap-2">
            <button
              onClick={deleteSection}
              className="text-xs font-medium text-[#f43f5e] hover:text-[#fb7185] flex items-center gap-1 whitespace-nowrap"
              title="Delete current section"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete
            </button>
            <button
              onClick={addSection}
              className="text-xs font-medium text-[#ff4655] hover:text-[#ff5b69] flex items-center gap-1 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Add
            </button>
          </div>
        </div>

        <label className="flex items-center justify-between cursor-pointer py-1">
          <span className="text-xs text-[#f2f4f8]">Must Hit Section (Player Camera)</span>
          <input
            type="checkbox"
            checked={activeSec.mustHitSection}
            onChange={(e) => updateActiveSection({ mustHitSection: e.target.checked })}
            className="w-4 h-4 accent-[#ff4655]"
          />
        </label>

        <label className="flex items-center justify-between cursor-pointer py-1">
          <span className="text-xs text-[#f2f4f8]">GF Section (GF Sings 0–3)</span>
          <input
            type="checkbox"
            checked={Boolean(activeSec.gfSection)}
            onChange={(e) => updateActiveSection({ gfSection: e.target.checked })}
            className="w-4 h-4 accent-[#ec4899]"
          />
        </label>

        {(() => {
          const gfInfo = detectChartGfPart(chart);
          if (!gfInfo.hasGfPart) return null;
          return (
            <p className="text-[11px] font-mono text-[#ec4899] tabular-nums">
              GF part detected · {gfInfo.gfSections} sec · {gfInfo.gfNotes} notes
              {!gfChar ? ' (assign GF in Mod Workspace)' : ''}
            </p>
          );
        })()}

        <label className="flex items-center justify-between cursor-pointer py-1">
          <span className="text-xs text-[#f2f4f8]">Change BPM at Section</span>
          <input
            type="checkbox"
            checked={Boolean(activeSec.changeBPM)}
            onChange={(e) =>
              updateActiveSection({
                changeBPM: e.target.checked,
                bpm: e.target.checked ? activeSec.bpm || bpm : undefined,
              })
            }
            className="w-4 h-4 accent-[#ff4655]"
          />
        </label>

        {activeSec.changeBPM && (
          <input
            type="number"
            min={40}
            max={360}
            value={activeSec.bpm || bpm}
            onChange={(e) =>
              updateActiveSection({ bpm: Math.max(40, Math.min(360, Number(e.target.value) || bpm)) })
            }
            className="w-full px-3 py-1.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono tabular-nums text-[#f2f4f8]"
          />
        )}

        <div className="grid grid-cols-3 gap-2">
          <button
            onClick={copyPrevSection}
            className="min-h-[40px] px-2 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs flex items-center justify-center gap-1 whitespace-nowrap"
          >
            <Copy className="w-3.5 h-3.5" />
            Copy
          </button>
          <button
            onClick={swapSectionSides}
            className="min-h-[40px] px-2 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs flex items-center justify-center gap-1 whitespace-nowrap"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" />
            Swap
          </button>
          <button
            onClick={clearSection}
            className="min-h-[40px] px-2 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs text-[#f43f5e] flex items-center justify-center gap-1 whitespace-nowrap"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear
          </button>
        </div>

        {/* Quantize, Mirror & Time Shift */}
        <div className="pt-2 space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={quantizeActiveSection}
              className="min-h-[36px] px-2 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium whitespace-nowrap"
            >
              Quantize Sec
            </button>
            <button
              type="button"
              onClick={mirrorActiveSection}
              className="min-h-[36px] px-2 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium whitespace-nowrap"
            >
              Mirror Arrows
            </button>
          </div>
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] text-[#939aab]">
              <span>Time Shift</span>
              <select
                value={shiftScope}
                onChange={(e) => setShiftScope(e.target.value as 'section' | 'chart')}
                className="bg-[#0d0e12] border border-[#272b36] rounded px-1.5 py-0.5 text-[10px] text-[#f2f4f8]"
              >
                <option value="section">This Section</option>
                <option value="chart">Whole Chart</option>
              </select>
            </div>
            <div className="grid grid-cols-4 gap-1">
              {[-50, -10, 10, 50].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => shiftNotesByMs(d, shiftScope)}
                  className="min-h-[30px] rounded-md bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-[11px] font-mono tabular-nums"
                >
                  {d > 0 ? `+${d}` : d}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Chart Events & Detected Metadata */}
      <div className="space-y-2.5 pt-4 border-t border-[#272b36]">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-display text-sm font-semibold text-[#f2f4f8]">
            Events &amp; Metadata
          </h3>
          <button
            type="button"
            onClick={() => setAddingEvent((v) => !v)}
            className="text-xs font-medium text-[#ff4655] hover:text-[#ff5b69] flex items-center gap-1 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Event
          </button>
        </div>

        {addingEvent && (
          <div className="rounded-xl bg-[#0d0e12] border border-[#272b36] p-3 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-mono text-[#939aab]">
              <span>At playhead: {formatTimeMs(currentMsRef.current)}</span>
              <button
                type="button"
                onClick={() => {
                  setTool('event');
                  setDrawerOpen(false);
                }}
                className="text-[#f59e0b] hover:underline"
              >
                Click Grid
              </button>
            </div>
            <select
              value={evCustomMode ? '__custom__' : allEventOptions.includes(evName) ? evName : '__custom__'}
              onChange={(e) => {
                if (e.target.value === '__custom__') {
                  setEvCustomMode(true);
                  setEvName('');
                } else {
                  setEvCustomMode(false);
                  setEvName(e.target.value);
                }
              }}
              className="w-full px-2.5 py-1.5 rounded-lg bg-[#15171e] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
            >
              {detectedChartEvents.length > 0 && (
                <optgroup label="Found in this Chart">
                  {detectedChartEvents.map((name) => (
                    <option key={`chart_${name}`} value={name}>
                      {name}
                    </option>
                  ))}
                </optgroup>
              )}
              {detectedModOnlyEvents.length > 0 && (
                <optgroup label="Found in Mod / Custom Events">
                  {detectedModOnlyEvents.map((name) => (
                    <option key={`mod_${name}`} value={name}>
                      {name}
                    </option>
                  ))}
                </optgroup>
              )}
              {builtinOnlyEvents.length > 0 && (
                <optgroup label="Built-in Events">
                  {builtinOnlyEvents.map((name) => (
                    <option key={`bi_${name}`} value={name}>
                      {name}
                    </option>
                  ))}
                </optgroup>
              )}
              <option value="__custom__">Custom event name...</option>
            </select>
            {(evCustomMode || !allEventOptions.includes(evName)) && (
              <input
                type="text"
                value={evName}
                onChange={(e) => setEvName(e.target.value)}
                placeholder="Type custom event name"
                className="w-full px-2.5 py-1.5 rounded-lg bg-[#15171e] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
              />
            )}
            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="text"
                value={evVal1}
                onChange={(e) => setEvVal1(e.target.value)}
                placeholder={getEventHints(evName)[0]}
                className="px-2.5 py-1.5 rounded-lg bg-[#15171e] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
              />
              <input
                type="text"
                value={evVal2}
                onChange={(e) => setEvVal2(e.target.value)}
                placeholder={getEventHints(evName)[1]}
                className="px-2.5 py-1.5 rounded-lg bg-[#15171e] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
              />
            </div>
            {(() => {
              const help = getEventHelpInfo(evName);
              if (!help) return null;
              return (
                <div className="rounded-lg bg-[#15171e] border border-[#272b36] p-2 space-y-1.5">
                  <p className="text-[11px] text-[#939aab] leading-relaxed">{help.summary}</p>
                  {help.presets && (
                    <div className="flex flex-wrap gap-1">
                      {help.presets.map((p) => (
                        <button
                          key={`add_preset_${p.label}`}
                          type="button"
                          onClick={() => {
                            setEvVal1(p.v1);
                            setEvVal2(p.v2);
                          }}
                          className="px-2 py-0.5 rounded bg-[#1c1f29] hover:bg-[#272b36] border border-[#272b36] text-[10px] font-mono text-[#f2f4f8]"
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  )}
                  {help.isImagePicker && modImages.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {modImages.map((img) => (
                        <button
                          key={`add_img_${img.id}`}
                          type="button"
                          onClick={() => setEvVal1(img.name)}
                          className={`px-2 py-0.5 rounded border text-[10px] font-mono ${
                            evVal1 === img.name
                              ? 'bg-[#f59e0b]/20 border-[#f59e0b] text-[#f59e0b]'
                              : 'bg-[#1c1f29] border-[#272b36] text-[#c8cedb] hover:border-[#f59e0b]'
                          }`}
                        >
                          {img.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => {
                  if (placeEventAt(currentMsRef.current)) {
                    setEvVal1('');
                    setEvVal2('');
                    setAddingEvent(false);
                  }
                }}
                className="flex-1 min-h-[34px] rounded-lg bg-[#f59e0b] hover:bg-[#fbbf24] text-[#0d0e12] text-xs font-semibold"
              >
                Place Event
              </button>
              <button
                type="button"
                onClick={() => setAddingEvent(false)}
                className="min-h-[34px] px-3 rounded-lg bg-[#1c1f29] text-xs text-[#939aab] hover:text-white"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {(detectedChartEvents.length > 0 || detectedModOnlyEvents.length > 0) && (
          <div className="space-y-1">
            <div className="text-[10px] uppercase tracking-wider text-[#939aab]">
              Available Events (click to place)
            </div>
            <div className="flex flex-wrap gap-1">
              {[...detectedChartEvents, ...detectedModOnlyEvents].map((name) => (
                <button
                  key={`chip_${name}`}
                  type="button"
                  onClick={() => {
                    setEvCustomMode(false);
                    setEvName(name);
                    setTool('event');
                    setDrawerOpen(false);
                  }}
                  className={`px-2 py-0.5 rounded border text-[10px] font-mono transition-colors ${
                    tool === 'event' && evName === name
                      ? 'bg-[#f59e0b]/20 border-[#f59e0b] text-[#f59e0b]'
                      : 'bg-[#0d0e12] border-[#272b36] text-[#f59e0b]/85 hover:border-[#f59e0b]'
                  }`}
                >
                  {name}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="text-xs text-[#939aab] font-mono space-y-1">
          {timing.length > 1 && <div>{timing.length - 1} BPM shift(s) synced</div>}
          {noteCounts.hurt > 0 && (
            <div className="text-[#ff6b78]">{noteCounts.hurt} hurt note(s)</div>
          )}
          {chart.events && chart.events.length > 0 && (
            <div className="text-[#f59e0b]">{chart.events.length} chart event(s)</div>
          )}
          {chart.scriptRefs && chart.scriptRefs.length > 0 && (
            <div className="text-[#06b6d4]">{chart.scriptRefs.length} script ref(s)</div>
          )}
        </div>

        {chart.scriptRefs && chart.scriptRefs.length > 0 && (
          <div className="max-h-24 overflow-y-auto space-y-1 pr-1">
            {chart.scriptRefs.map((ref, idx) => (
              <div
                key={`${ref}_${idx}`}
                className="px-2 py-1 rounded bg-[#0d0e12] border border-[#272b36] text-[11px] font-mono text-[#06b6d4] truncate"
                title={ref}
              >
                {ref}
              </div>
            ))}
          </div>
        )}

        {editingEventIdx !== null && chart.events && chart.events[editingEventIdx] && (
          <div className="rounded-xl bg-[#0d0e12] border border-[#f59e0b]/60 p-3 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-semibold text-[#f59e0b]">
              <span>Edit Event #{editingEventIdx + 1}</span>
              <button
                type="button"
                onClick={() => setEditingEventIdx(null)}
                className="text-[#939aab] hover:text-white"
              >
                Close
              </button>
            </div>
            <input
              type="text"
              value={chart.events[editingEventIdx].name}
              onChange={(e) => updateEventAt(editingEventIdx, { name: e.target.value })}
              placeholder="Event name"
              className="w-full px-2.5 py-1.5 rounded-lg bg-[#15171e] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
            />
            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="text"
                value={chart.events[editingEventIdx].value1}
                onChange={(e) => updateEventAt(editingEventIdx, { value1: e.target.value })}
                placeholder={getEventHints(chart.events[editingEventIdx].name)[0]}
                className="px-2.5 py-1.5 rounded-lg bg-[#15171e] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
              />
              <input
                type="text"
                value={chart.events[editingEventIdx].value2}
                onChange={(e) => updateEventAt(editingEventIdx, { value2: e.target.value })}
                placeholder={getEventHints(chart.events[editingEventIdx].name)[1]}
                className="px-2.5 py-1.5 rounded-lg bg-[#15171e] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
              />
            </div>
            {(() => {
              const ev = chart.events![editingEventIdx];
              const help = getEventHelpInfo(ev.name);
              if (!help) return null;
              return (
                <div className="rounded-lg bg-[#15171e] border border-[#272b36] p-2 space-y-1.5">
                  <p className="text-[11px] text-[#939aab] leading-relaxed">{help.summary}</p>
                  {help.presets && (
                    <div className="flex flex-wrap gap-1">
                      {help.presets.map((p) => (
                        <button
                          key={`ed_preset_${p.label}`}
                          type="button"
                          onClick={() => updateEventAt(editingEventIdx, { value1: p.v1, value2: p.v2 })}
                          className="px-2 py-0.5 rounded bg-[#1c1f29] hover:bg-[#272b36] border border-[#272b36] text-[10px] font-mono text-[#f2f4f8]"
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  )}
                  {help.isImagePicker && modImages.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {modImages.map((img) => (
                        <button
                          key={`ed_img_${img.id}`}
                          type="button"
                          onClick={() => updateEventAt(editingEventIdx, { value1: img.name })}
                          className={`px-2 py-0.5 rounded border text-[10px] font-mono ${
                            ev.value1 === img.name
                              ? 'bg-[#f59e0b]/20 border-[#f59e0b] text-[#f59e0b]'
                              : 'bg-[#1c1f29] border-[#272b36] text-[#c8cedb] hover:border-[#f59e0b]'
                          }`}
                        >
                          {img.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
            <label className="flex items-center justify-between gap-2 text-[11px] text-[#939aab]">
              <span>Time (ms)</span>
              <input
                type="number"
                min={0}
                value={Math.round(chart.events[editingEventIdx].timeMs)}
                onChange={(e) =>
                  updateEventAt(editingEventIdx, { timeMs: Math.max(0, Number(e.target.value) || 0) })
                }
                className="w-28 px-2 py-1 rounded bg-[#15171e] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
              />
            </label>
          </div>
        )}

        {chart.events && chart.events.length > 0 && (
          <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
            {chart.events.map((ev, idx) => (
              <div
                key={`${ev.timeMs}_${ev.name}_${idx}`}
                className={`w-full px-2 py-1 rounded bg-[#0d0e12] border flex items-center justify-between gap-1.5 text-[11px] font-mono ${
                  editingEventIdx === idx ? 'border-[#f59e0b]' : 'border-[#272b36]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    seekToMs(ev.timeMs);
                    setEditingEventIdx(idx);
                    setAddingEvent(false);
                  }}
                  className="flex-1 min-w-0 text-left truncate text-[#f59e0b] hover:underline"
                  title={`${ev.name} (${ev.value1 || '-'}, ${ev.value2 || '-'}) — click to edit`}
                >
                  {ev.name}
                </button>
                <span className="text-[#939aab] shrink-0 tabular-nums">
                  {formatTimeMs(ev.timeMs)}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${ev.name}`}
                  onClick={() => {
                    pushUndoSnapshot();
                    const nextEvents = (chart.events || []).filter((_, i) => i !== idx);
                    const nextChart = { ...chart, events: nextEvents.length > 0 ? nextEvents : undefined };
                    chartRef.current = nextChart;
                    setChart(nextChart);
                    setHasChanges(true);
                    if (editingEventIdx === idx) setEditingEventIdx(null);
                  }}
                  className="text-[#939aab] hover:text-[#f43f5e] px-0.5 shrink-0"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Chart Sizing & Zoom */}
      <div className="space-y-3 pt-4 border-t border-[#272b36]">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-sm font-semibold text-[#f2f4f8]">Chart Size &amp; Zoom</h3>
          {(zoom !== 1 || chartWidthPct !== 100) && (
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setChartWidthPct(100);
              }}
              className="text-xs text-[#ff4655] hover:underline"
            >
              Reset
            </button>
          )}
        </div>
        <label className="block">
          <span className="text-xs text-[#939aab] flex justify-between">
            <span>Grid Zoom (Row Height)</span>
            <span className="font-mono tabular-nums">{Math.round(zoom * 100)}%</span>
          </span>
          <input
            type="range"
            min={MIN_ZOOM}
            max={MAX_ZOOM}
            step={0.05}
            value={zoom}
            onChange={(e) => setZoom(clampZoom(Number(e.target.value)))}
            className="mt-1.5 w-full accent-[#ff4655]"
          />
        </label>
        <label className="block">
          <span className="text-xs text-[#939aab] flex justify-between">
            <span>Chart Width</span>
            <span className="font-mono tabular-nums">{chartWidthPct}%</span>
          </span>
          <input
            type="range"
            min={45}
            max={100}
            step={5}
            value={chartWidthPct}
            onChange={(e) => setChartWidthPct(Number(e.target.value))}
            className="mt-1.5 w-full accent-[#ff4655]"
          />
        </label>
      </div>

      {/* Editor Preferences */}
      <div className="space-y-2.5 pt-4 border-t border-[#272b36]">
        <h3 className="font-display text-sm font-semibold text-[#f2f4f8]">Playback Aids</h3>
        <div className="space-y-2">
          <label className="flex items-center justify-between text-xs cursor-pointer">
            <span>Show Waveform</span>
            <input
              type="checkbox"
              checked={settings.showWaveform}
              onChange={(e) => onUpdateSettings({ showWaveform: e.target.checked })}
              className="w-4 h-4 accent-[#ff4655]"
            />
          </label>
          {settings.showWaveform && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-[#939aab]">
                <span>Waveform Track</span>
                <span>
                  {waveformSource === 'inst' && !instWaveform
                    ? 'No Inst audio'
                    : waveformSource === 'voices' && !voicesWaveform
                      ? 'No Voices audio'
                      : waveformSource === 'both' && !instWaveform && !voicesWaveform
                        ? 'No audio'
                        : waveformSource === 'both'
                          ? 'Inst + Voices'
                          : waveformSource === 'voices'
                            ? 'Voices'
                            : 'Inst'}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-[#0d0e12] border border-[#272b36]">
                {(['inst', 'voices', 'both'] as WaveformSource[]).map((src) => (
                  <button
                    key={src}
                    type="button"
                    onClick={() => onUpdateSettings({ waveformSource: src })}
                    className={`min-h-[30px] rounded-md text-[11px] font-medium capitalize transition-colors ${
                      waveformSource === src
                        ? src === 'voices'
                          ? 'bg-[#06b6d4]/20 text-[#22d3ee]'
                          : 'bg-[#ff4655]/20 text-[#ff6b78]'
                        : 'text-[#939aab] hover:text-[#f2f4f8]'
                    }`}
                  >
                    {src}
                  </button>
                ))}
              </div>
            </div>
          )}
          <label className="flex items-center justify-between text-xs cursor-pointer">
            <span>Metronome Click</span>
            <input
              type="checkbox"
              checked={settings.metronome}
              onChange={(e) => onUpdateSettings({ metronome: e.target.checked })}
              className="w-4 h-4 accent-[#ff4655]"
            />
          </label>
          <label className="flex items-center justify-between text-xs cursor-pointer">
            <span>Note Hitsounds</span>
            <input
              type="checkbox"
              checked={settings.hitsounds}
              onChange={(e) => onUpdateSettings({ hitsounds: e.target.checked })}
              className="w-4 h-4 accent-[#ff4655]"
            />
          </label>
        </div>
      </div>

      {/* Import / Export FNF JSON */}
      <div className="space-y-2 pt-4 border-t border-[#272b36]">
        <input
          ref={jsonInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => handleImportJson(e.target.files?.[0])}
        />
        <div className="grid grid-cols-2 gap-2">
          <button
            onClick={() => jsonInputRef.current?.click()}
            className="min-h-[44px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            Import JSON
          </button>
          <button
            onClick={handleExportJson}
            className="min-h-[44px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Export JSON
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[#0d0e12]">
      {/* Top Toolbar */}
      <div className="flex items-center justify-between gap-2 px-3 sm:px-5 py-2 border-b border-[#272b36] bg-[#15171e] shrink-0 overflow-x-auto">
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={togglePlayback}
            className="min-h-[40px] min-w-[40px] px-3 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>

          <button
            onClick={() => {
              const saved: SongRecord = {
                ...song,
                title,
                difficulty,
                bpm,
                speed,
                durationMs,
                chart: { ...chart, song: title, bpm, speed },
                updatedAt: Date.now(),
              };
              onUpdateSong(saved);
              setHasChanges(false);
              engineRef.current?.pause();
              setIsPlaying(false);
              onPlaytest(saved, currentMsRef.current);
            }}
            className="min-h-[40px] px-3 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-medium whitespace-nowrap shrink-0"
          >
            Test From Here
          </button>

          <button
            onClick={() => setRecordMode((r) => !r)}
            className={`min-h-[40px] px-3 rounded-lg border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
              recordMode
                ? 'bg-[#ff4655]/20 border-[#ff4655] text-[#ff4655]'
                : 'bg-[#1c1f29] border-[#272b36] text-[#939aab] hover:text-[#f2f4f8]'
            }`}
          >
            <Circle className={`w-3.5 h-3.5 ${recordMode ? 'fill-[#ff4655]' : ''}`} />
            <span>Record</span>
          </button>
        </div>

        {/* Tool Selector */}
        <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0d0e12] border border-[#272b36] shrink-0">
          <button
            onClick={() => setTool('draw')}
            className={`min-h-[36px] px-2.5 rounded-md text-xs font-medium flex items-center gap-1 whitespace-nowrap ${
              tool === 'draw' ? 'bg-[#1c1f29] text-[#f2f4f8]' : 'text-[#939aab]'
            }`}
          >
            <Pencil className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Draw</span>
          </button>
          <button
            onClick={() => setTool('pan')}
            title="Touch/drag anywhere on canvas to scroll timeline"
            className={`min-h-[36px] px-2.5 rounded-md text-xs font-medium flex items-center gap-1 whitespace-nowrap ${
              tool === 'pan' ? 'bg-[#1c1f29] text-[#f2f4f8]' : 'text-[#939aab]'
            }`}
          >
            <Hand className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Scroll</span>
          </button>
          <button
            onClick={() => setTool('move')}
            title="Drag any note anywhere across lanes & time (toggle Free Move or hold Alt to bypass snap)"
            className={`min-h-[36px] px-2.5 rounded-md text-xs font-medium flex items-center gap-1 whitespace-nowrap ${
              tool === 'move' ? 'bg-[#1c1f29] text-[#f2f4f8]' : 'text-[#939aab]'
            }`}
          >
            <Move className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Move</span>
          </button>
          <button
            onClick={() => setTool('sustain')}
            className={`min-h-[36px] px-2.5 rounded-md text-xs font-medium flex items-center gap-1 whitespace-nowrap ${
              tool === 'sustain' ? 'bg-[#1c1f29] text-[#f2f4f8]' : 'text-[#939aab]'
            }`}
          >
            <MoveVertical className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Hold</span>
          </button>
          <button
            onClick={() => setTool('erase')}
            className={`min-h-[36px] px-2.5 rounded-md text-xs font-medium flex items-center gap-1 whitespace-nowrap ${
              tool === 'erase' ? 'bg-[#1c1f29] text-[#f2f4f8]' : 'text-[#939aab]'
            }`}
          >
            <Eraser className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Erase</span>
          </button>
          <button
            onClick={() => setTool('select')}
            title="Drag a box to select multiple notes (Ctrl+C / Ctrl+V to copy/paste)"
            className={`min-h-[36px] px-2 rounded-md text-xs font-medium flex items-center gap-1 whitespace-nowrap ${
              tool === 'select' ? 'bg-[#1c1f29] text-[#f2f4f8]' : 'text-[#939aab]'
            }`}
          >
            <BoxSelect className="w-3.5 h-3.5" />
            <span className="hidden xl:inline">Select</span>
          </button>
          <button
            onClick={() => setTool('event')}
            title="Click grid to place event · Drag marker to retime · Click marker to edit"
            className={`min-h-[32px] px-2 rounded-md text-xs font-medium flex items-center gap-1 whitespace-nowrap ${
              tool === 'event' ? 'bg-[#f59e0b]/20 text-[#f59e0b]' : 'text-[#939aab]'
            }`}
          >
            <Flag className="w-3.5 h-3.5" />
            <span className="hidden xl:inline">Event</span>
          </button>
        </div>

        {/* Undo / Redo */}
        <div className="flex items-center rounded-lg bg-[#0d0e12] border border-[#272b36] shrink-0">
          <button
            type="button"
            onClick={handleUndo}
            disabled={!historyMeta.canUndo}
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
            className="min-h-[36px] min-w-[32px] flex items-center justify-center text-[#939aab] hover:text-[#f2f4f8] disabled:opacity-30"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={!historyMeta.canRedo}
            title="Redo (Ctrl+Y)"
            aria-label="Redo"
            className="min-h-[36px] min-w-[32px] flex items-center justify-center text-[#939aab] hover:text-[#f2f4f8] disabled:opacity-30"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Note Type Picker (Normal, Hurt, Alt, Hey!, No Anim, custom) */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => {
              const next = isHurtNoteType(noteTypeBrush) ? '' : HURT_NOTE_TYPE;
              setNoteTypeBrush(next);
              setCustomNoteTypeMode(false);
              if (next) setTool('draw');
            }}
            title="Quick toggle Hurt Note brush"
            className={`min-h-[36px] px-2 rounded-lg border text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
              isHurtNoteType(noteTypeBrush) && tool === 'draw'
                ? 'bg-[#ff2a3c]/20 border-[#ff2a3c] text-[#ff6b78]'
                : 'bg-[#0d0e12] border-[#272b36] text-[#939aab] hover:text-[#f2f4f8]'
            }`}
          >
            <Skull className="w-3.5 h-3.5" />
          </button>
          <select
            value={
              customNoteTypeMode
                ? '__custom__'
                : noteTypeBrush === ''
                  ? 'Normal'
                  : availableNoteTypes.includes(noteTypeBrush)
                    ? noteTypeBrush
                    : '__custom__'
            }
            onChange={(e) => {
              const v = e.target.value;
              if (v === '__custom__') {
                setCustomNoteTypeMode(true);
                setNoteTypeBrush('');
              } else {
                setCustomNoteTypeMode(false);
                setNoteTypeBrush(v === 'Normal' ? '' : v);
              }
              setTool('draw');
            }}
            aria-label="Note type brush"
            className="min-h-[36px] px-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-[11px] font-mono text-[#f2f4f8] max-w-[118px]"
          >
            {availableNoteTypes.map((nt) => (
              <option key={nt} value={nt}>
                {nt}
              </option>
            ))}
            <option value="__custom__">Custom...</option>
          </select>
          {customNoteTypeMode && (
            <input
              type="text"
              value={noteTypeBrush}
              onChange={(e) => setNoteTypeBrush(e.target.value)}
              placeholder="Note type"
              className="min-h-[36px] px-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-[11px] font-mono text-[#f2f4f8] w-24"
            />
          )}
        </div>

        {/* Playback Speed + Live Character Preview */}
        <div className="flex items-center gap-1.5 shrink-0">
          <select
            value={playbackRate}
            onChange={(e) => setPlaybackRate(Number(e.target.value))}
            aria-label="Playback speed"
            title="Editor playback speed"
            className="min-h-[36px] px-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-[11px] font-mono text-[#f2f4f8]"
          >
            {PLAYBACK_RATES.map((r) => (
              <option key={r} value={r}>
                {r}×
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setShowCharPreview((v) => !v)}
            title="Toggle live character preview"
            className={`min-h-[36px] px-2 rounded-lg border text-xs flex items-center gap-1 shrink-0 transition-colors ${
              showCharPreview
                ? 'bg-[#ff4655]/20 border-[#ff4655] text-[#ff4655]'
                : 'bg-[#0d0e12] border-[#272b36] text-[#939aab] hover:text-[#f2f4f8]'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Right: Zoom, Snap, Save, Drawer toggle */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center rounded-lg bg-[#0d0e12] border border-[#272b36] shrink-0">
            <button
              type="button"
              onClick={() => setZoom((z) => clampZoom(z - ZOOM_STEP))}
              disabled={zoom <= MIN_ZOOM}
              aria-label="Zoom out chart"
              className="min-h-[38px] min-w-[34px] flex items-center justify-center text-[#939aab] hover:text-[#f2f4f8] disabled:opacity-35"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              title="Reset zoom to 100% (Ctrl+0)"
              className="min-h-[38px] px-1.5 text-[11px] font-mono tabular-nums text-[#f2f4f8] hover:text-[#ff4655] whitespace-nowrap"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => clampZoom(z + ZOOM_STEP))}
              disabled={zoom >= MAX_ZOOM}
              aria-label="Zoom in chart"
              className="min-h-[38px] min-w-[34px] flex items-center justify-center text-[#939aab] hover:text-[#f2f4f8] disabled:opacity-35"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>

          <select
            value={stepSnap}
            onChange={(e) => setStepSnap(Number(e.target.value))}
            aria-label="Step snap"
            className="min-h-[40px] px-2.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
          >
            {SNAP_OPTIONS.map((v) => (
              <option key={v} value={v}>
                {v === 0 ? 'Free' : v === 0.5 ? '1/32' : v === 1 ? '1/16' : v === 2 ? '1/8' : '1/4'}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setFreeMove((v) => !v)}
            title="Free Move: drag or nudge notes anywhere without snapping to the grid (placement snap stays unchanged)"
            aria-pressed={freeMove}
            className={`min-h-[40px] px-2.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
              freeMove
                ? 'bg-[#06b6d4]/15 border-[#06b6d4] text-[#22d3ee]'
                : 'bg-[#0d0e12] border-[#272b36] text-[#939aab] hover:text-[#f2f4f8]'
            }`}
          >
            <Magnet className="w-3.5 h-3.5" />
            <span className="hidden xl:inline">{freeMove ? 'Free Move' : 'Snap Move'}</span>
          </button>

          <button
            onClick={handleSave}
            className={`min-h-[40px] px-3 rounded-lg border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
              hasChanges
                ? 'bg-[#ff4655]/15 border-[#ff4655] text-[#f2f4f8]'
                : 'bg-[#1c1f29] border-[#272b36] text-[#939aab]'
            }`}
          >
            <Save className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{hasChanges ? 'Save*' : 'Saved'}</span>
          </button>

          <button
            onClick={() => setDrawerOpen(true)}
            className="lg:hidden min-h-[40px] min-w-[40px] rounded-lg bg-[#1c1f29] border border-[#272b36] flex items-center justify-center"
            aria-label="Open chart settings"
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Move Mode Strip (shown when Move tool is active) */}
      {tool === 'move' && (
        <div className="px-3 sm:px-5 py-2 border-b border-[#272b36] bg-[#13151d] flex flex-wrap items-center gap-2.5 shrink-0">
          <span className="text-[11px] font-semibold text-[#c8cedb] flex items-center gap-1.5 shrink-0">
            <Move className="w-3.5 h-3.5 text-[#06b6d4]" />
            Move Mode:
          </span>
          <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[#0d0e12] border border-[#272b36]">
            <button
              type="button"
              onClick={() => setFreeMove(false)}
              className={`min-h-[30px] px-2.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                !freeMove
                  ? 'bg-[#1c1f29] text-[#f2f4f8]'
                  : 'text-[#939aab] hover:text-[#f2f4f8]'
              }`}
            >
              <Magnet className="w-3 h-3" />
              Snap to Grid
            </button>
            <button
              type="button"
              onClick={() => setFreeMove(true)}
              className={`min-h-[30px] px-2.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                freeMove
                  ? 'bg-[#06b6d4]/20 text-[#22d3ee]'
                  : 'text-[#939aab] hover:text-[#f2f4f8]'
              }`}
            >
              Free Move (Unsnapped)
            </button>
          </div>
          <span className="text-[11px] text-[#939aab]">
            {freeMove
              ? 'Drag or nudge notes smoothly to any exact millisecond without snapping.'
              : 'Notes snap to the current grid step when moved (or hold Alt to free move temporarily).'}
          </span>
        </div>
      )}

      {/* Event Placement Strip (shown when Event tool is active) */}
      {tool === 'event' && (
        <div className="px-3 sm:px-5 py-2 border-b border-[#272b36] bg-[#13151d] flex flex-wrap items-center gap-2 shrink-0">
          <span className="text-[11px] font-semibold text-[#f59e0b] flex items-center gap-1 shrink-0">
            <Flag className="w-3.5 h-3.5" />
            Place Event:
          </span>
          <select
            value={evCustomMode ? '__custom__' : allEventOptions.includes(evName) ? evName : '__custom__'}
            onChange={(e) => {
              if (e.target.value === '__custom__') {
                setEvCustomMode(true);
                setEvName('');
              } else {
                setEvCustomMode(false);
                setEvName(e.target.value);
              }
            }}
            aria-label="Event to place"
            className="min-h-[34px] px-2.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono text-[#f2f4f8] max-w-[210px]"
          >
            {detectedChartEvents.length > 0 && (
              <optgroup label="Found in this Chart">
                {detectedChartEvents.map((name) => (
                  <option key={`bar_chart_${name}`} value={name}>
                    {name}
                  </option>
                ))}
              </optgroup>
            )}
            {detectedModOnlyEvents.length > 0 && (
              <optgroup label="Found in Mod / Custom Events">
                {detectedModOnlyEvents.map((name) => (
                  <option key={`bar_mod_${name}`} value={name}>
                    {name}
                  </option>
                ))}
              </optgroup>
            )}
            {builtinOnlyEvents.length > 0 && (
              <optgroup label="Built-in Events">
                {builtinOnlyEvents.map((name) => (
                  <option key={`bar_bi_${name}`} value={name}>
                    {name}
                  </option>
                ))}
              </optgroup>
            )}
            <option value="__custom__">Custom event...</option>
          </select>
          {(evCustomMode || !allEventOptions.includes(evName)) && (
            <input
              type="text"
              value={evName}
              onChange={(e) => setEvName(e.target.value)}
              placeholder="Custom event name"
              className="min-h-[34px] px-2.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono text-[#f2f4f8] w-40"
            />
          )}
          <input
            type="text"
            value={evVal1}
            onChange={(e) => setEvVal1(e.target.value)}
            placeholder={getEventHints(evName)[0]}
            className="min-h-[34px] px-2.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono text-[#f2f4f8] w-44"
          />
          <input
            type="text"
            value={evVal2}
            onChange={(e) => setEvVal2(e.target.value)}
            placeholder={getEventHints(evName)[1]}
            className="min-h-[34px] px-2.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono text-[#f2f4f8] w-44"
          />
          <span className="text-[11px] text-[#939aab] hidden md:inline">
            Click grid to place · Right-click marker to remove
          </span>
          {(() => {
            const help = getEventHelpInfo(evName);
            if (!help) return null;
            return (
              <div className="w-full pt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#939aab] border-t border-[#272b36]/70">
                <span>{help.summary}</span>
                {help.presets && (
                  <div className="flex flex-wrap items-center gap-1">
                    {help.presets.map((p) => (
                      <button
                        key={`bar_preset_${p.label}`}
                        type="button"
                        onClick={() => {
                          setEvVal1(p.v1);
                          setEvVal2(p.v2);
                        }}
                        className="px-2 py-0.5 rounded bg-[#1c1f29] hover:bg-[#272b36] border border-[#272b36] text-[10px] font-mono text-[#f2f4f8]"
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                )}
                {help.isImagePicker && (
                  <div className="flex flex-wrap items-center gap-1">
                    {modImages.length > 0 ? (
                      modImages.map((img) => (
                        <button
                          key={`bar_img_${img.id}`}
                          type="button"
                          onClick={() => setEvVal1(img.name)}
                          className={`px-2 py-0.5 rounded border text-[10px] font-mono ${
                            evVal1 === img.name
                              ? 'bg-[#f59e0b]/20 border-[#f59e0b] text-[#f59e0b]'
                              : 'bg-[#1c1f29] border-[#272b36] text-[#c8cedb] hover:border-[#f59e0b]'
                          }`}
                        >
                          {img.name}
                        </button>
                      ))
                    ) : (
                      <span className="text-[#f59e0b]">
                        No images detected yet — add PNGs in the mod&apos;s Images tab.
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {/* Main Split Body */}
      <div className="flex-1 flex min-h-0">
        {/* Grid Canvas Column */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <div className="px-3 sm:px-4 py-1.5 border-b border-[#272b36] bg-[#111319] flex items-center justify-between gap-2 sm:gap-4 text-xs text-[#939aab] shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <div className="truncate font-mono tabular-nums">
                <span ref={timeReadoutRef}>{formatTimeMs(currentMsRef.current)}</span> / {formatTimeMs(durationMs)} · {bpm} BPM · {noteCounts.total}{' '}
                notes{noteCounts.hurt > 0 ? ` (${noteCounts.hurt} hurt)` : ''}
              </div>
              {selectedNoteInfo && (
                <button
                  type="button"
                  onClick={toggleSelectedNoteHurt}
                  className={`px-2 py-0.5 rounded border text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                    selectedNoteInfo.isHurt
                      ? 'bg-[#ff2a3c]/20 border-[#ff2a3c] text-[#ff6b78]'
                      : 'bg-[#1c1f29] border-[#272b36] text-[#f2f4f8] hover:border-[#ff4655]'
                  }`}
                >
                  {selectedNoteInfo.isHurt ? 'Make Normal' : 'Make Hurt'}
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <div
                className="flex items-center rounded-md bg-[#0d0e12] border border-[#272b36] p-0.5"
                title="Choose which audio track renders in the waveform"
              >
                {(['inst', 'voices', 'both'] as WaveformSource[]).map((src) => (
                  <button
                    key={`wf_${src}`}
                    type="button"
                    onClick={() =>
                      onUpdateSettings({
                        showWaveform: true,
                        waveformSource: src,
                      })
                    }
                    className={`px-1.5 py-0.5 rounded text-[10px] font-medium capitalize transition-colors ${
                      settings.showWaveform && waveformSource === src
                        ? src === 'voices'
                          ? 'bg-[#06b6d4]/25 text-[#22d3ee]'
                          : 'bg-[#ff4655]/25 text-[#ff6b78]'
                        : 'text-[#939aab] hover:text-[#f2f4f8]'
                    }`}
                  >
                    {src}
                  </button>
                ))}
              </div>
              <div className="hidden md:block shrink-0 max-w-[200px] truncate">
                {audioLoading
                  ? 'Decoding audio...'
                  : autoSaveLabel === 'saving'
                    ? 'Saving draft...'
                    : autoSaveLabel === 'saved' && !hasChanges
                      ? 'Auto-saved'
                      : waveformSource === 'voices'
                        ? voicesName
                          ? `Voices: ${voicesName}`
                          : 'No Voices attached'
                        : instName
                          ? `Inst: ${instName}`
                          : 'No audio attached'}
              </div>
            </div>
          </div>

          <div className="relative flex-1 min-h-0">
            <canvas
              ref={canvasRef}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              onPointerCancel={handleCanvasPointerUp}
              onPointerLeave={() => {
                if (!dragMoveRef.current) hoverNoteRef.current = null;
              }}
              onContextMenu={(e) => e.preventDefault()}
              onWheel={handleCanvasWheel}
              style={{ cursor: canvasCursor }}
              className="block w-full h-full touch-canvas"
            />
            {(selectedCount > 0 || hasClipboard) && (
              <div className="absolute top-9 left-1/2 -translate-x-1/2 z-10 flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#15171e] border border-[#272b36] shadow-lg text-[11px]">
                {selectedCount > 0 && (
                  <>
                    <span className="font-mono text-[#f2f4f8] pr-1">{selectedCount} sel</span>
                    <button
                      type="button"
                      onClick={copySelectedNotes}
                      className="min-h-[32px] px-2 py-0.5 rounded bg-[#1c1f29] hover:bg-[#272b36] text-[#f2f4f8]"
                    >
                      Copy
                    </button>
                    <button
                      type="button"
                      onClick={swapMultiSelectedSides}
                      className="min-h-[32px] px-2 py-0.5 rounded bg-[#1c1f29] hover:bg-[#272b36] text-[#f2f4f8]"
                    >
                      Swap
                    </button>
                    <button
                      type="button"
                      onClick={() => applyNoteTypeToSelection(HURT_NOTE_TYPE)}
                      className="min-h-[32px] px-2 py-0.5 rounded bg-[#ff2a3c]/20 hover:bg-[#ff2a3c]/30 text-[#ff6b78]"
                    >
                      Hurt
                    </button>
                    <button
                      type="button"
                      onClick={deleteMultiSelectedNotes}
                      className="min-h-[32px] px-2 py-0.5 rounded bg-[#f43f5e]/20 hover:bg-[#f43f5e]/30 text-[#fda4af]"
                    >
                      Del
                    </button>
                  </>
                )}
                {hasClipboard && (
                  <button
                    type="button"
                    onClick={pasteNotesAtPlayhead}
                    className="min-h-[32px] px-2 py-0.5 rounded bg-[#ff4655] hover:bg-[#ff5b69] text-white inline-flex items-center gap-1"
                  >
                    <ClipboardPaste className="w-3 h-3" />
                    Paste
                  </button>
                )}
              </div>
            )}
            {showCharPreview && (
              <EditorCharPreview
                chart={chart}
                timing={timing}
                currentMsRef={currentMsRef}
                playerChar={playerChar}
                opponentChar={opponentChar}
                gfChar={gfChar}
                performanceMode={settings.performanceMode}
                onClose={() => setShowCharPreview(false)}
              />
            )}
          </div>

          {/* Scrub bar + Mobile Record Tap Pads */}
          <div className="px-4 py-2.5 border-t border-[#272b36] bg-[#15171e] space-y-2 shrink-0 pb-safe">
            <input
              ref={seekInputRef}
              type="range"
              min={0}
              max={durationMs}
              step={50}
              defaultValue={0}
              onChange={(e) => seekToMs(Number(e.target.value))}
              aria-label="Seek timeline"
              className="w-full accent-[#ff4655] h-2 cursor-pointer"
            />

            {recordMode && (
              <div className="grid grid-cols-4 gap-2 pt-1">
                {([0, 1, 2, 3] as NoteLane[]).map((lane) => (
                  <button
                    key={lane}
                    onPointerDown={(e) => {
                      e.preventDefault();
                      recordLaneTap(lane);
                    }}
                    className="min-h-[48px] rounded-xl border border-[#373c4b] bg-[#0d0e12] active:scale-95 transition-transform text-xs font-semibold"
                    style={{ color: NOTE_COLORS[lane] }}
                  >
                    Tap {NOTE_LABELS[lane]}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Desktop Inspector Sidebar */}
        <aside className="hidden lg:block w-80 border-l border-[#272b36] bg-[#15171e] p-5 overflow-y-auto shrink-0">
          {inspectorContent}
        </aside>
      </div>

      {/* Mobile Slide-Up Controls Drawer */}
      {drawerOpen && (
        <div className="lg:hidden fixed inset-0 z-50 bg-black/70 flex items-end">
          <div className="w-full max-h-[82dvh] rounded-t-3xl bg-[#15171e] border-t border-[#272b36] flex flex-col">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#272b36]">
              <h2 className="font-display text-base font-semibold">Chart Properties</h2>
              <button
                onClick={() => setDrawerOpen(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg hover:bg-[#1c1f29]"
                aria-label="Close drawer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto pb-safe">{inspectorContent}</div>
          </div>
        </div>
      )}
    </div>
  );
};
