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
  MoveVertical,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  FnfSection,
  FnfSongData,
  NOTE_COLORS,
  NOTE_LABELS,
  NoteLane,
  PlayerSettings,
  RawFnfNote,
  SongRecord,
} from '../types/fnf';
import {
  buildTimingMap,
  countChartNotes,
  exportFnfChartJson,
  formatTimeMs,
  isHurtNoteType,
  mergeEvents,
  parseFnfChartJson,
  parseFnfEventsJson,
  stepToTime,
  timeToStep,
} from '../lib/fnfParser';
import { extractWaveformPeaks, RhythmAudioEngine, WaveformPeaks } from '../lib/audioEngine';
import { getAsset, saveAsset } from '../lib/storage';
import { triggerDownload } from '../lib/modArchive';

interface ChartEditorProps {
  modId: string;
  song: SongRecord;
  settings: PlayerSettings;
  onUpdateSong: (updated: SongRecord) => void;
  onPlaytest: (song: SongRecord, fromMs: number) => void;
  onUpdateSettings: (patch: Partial<PlayerSettings>) => void;
  onToast: (message: string, tone?: 'ok' | 'error') => void;
}

type EditorTool = 'draw' | 'erase' | 'sustain';

const STEP_HEIGHT_PX = 38;
const RULER_WIDTH_PX = 52;
const MIN_ZOOM = 0.4;
const MAX_ZOOM = 2.5;
const ZOOM_STEP = 0.15;
const SNAP_OPTIONS = [1, 2, 0.5, 4]; // step snap (1 = 1/16, 2 = 1/8, 4 = 1/4 beat, 0.5 = 1/32)

const clampZoom = (v: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(v * 100) / 100));

export const ChartEditor: React.FC<ChartEditorProps> = ({
  modId,
  song,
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
  const [currentMs, setCurrentMs] = useState(0);
  const [activeSectionIdx, setActiveSectionIdx] = useState(0);
  const [tool, setTool] = useState<EditorTool>('draw');
  const [stepSnap, setStepSnap] = useState<number>(1);
  const [recordMode, setRecordMode] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [addingEvent, setAddingEvent] = useState(false);
  const [evName, setEvName] = useState('Play Animation');
  const [evVal1, setEvVal1] = useState('');
  const [evVal2, setEvVal2] = useState('');
  const [zoom, setZoom] = useState(1);
  const [chartWidthPct, setChartWidthPct] = useState(100);

  const [waveform, setWaveform] = useState<WaveformPeaks | null>(null);
  const [audioLoading, setAudioLoading] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<RhythmAudioEngine | null>(null);
  const rafRef = useRef<number>(0);
  const currentMsRef = useRef(0);
  const lastStepHitRef = useRef(-1);
  const lastBeatRef = useRef(-1);
  const chartRef = useRef(chart);
  const zoomRef = useRef(zoom);
  const chartWidthPctRef = useRef(chartWidthPct);
  const stepSnapRef = useRef(stepSnap);
  const touchPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartRef = useRef<{ dist: number; zoom: number } | null>(null);
  const dragSustainRef = useRef<{
    secIdx: number;
    noteIdx: number;
    originTimeMs: number;
  } | null>(null);

  const instInputRef = useRef<HTMLInputElement | null>(null);
  const voicesInputRef = useRef<HTMLInputElement | null>(null);
  const jsonInputRef = useRef<HTMLInputElement | null>(null);

  chartRef.current = chart;
  zoomRef.current = zoom;
  chartWidthPctRef.current = chartWidthPct;
  stepSnapRef.current = stepSnap;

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
    setCurrentMs(0);
    currentMsRef.current = 0;
    setActiveSectionIdx(0);
    setIsPlaying(false);
    setHasChanges(false);
  }, [song.id]);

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
      setWaveform(extractWaveformPeaks(loaded.instBuffer || loaded.voicesBuffer, 18));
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
      setCurrentMs(pos);
      setIsPlaying(false);
    } else {
      lastStepHitRef.current = -1;
      lastBeatRef.current = -1;
      engine.play(currentMsRef.current);
      setIsPlaying(true);
    }
  };

  const seekToMs = (ms: number) => {
    const clamped = Math.max(0, Math.min(durationMs, ms));
    currentMsRef.current = clamped;
    setCurrentMs(clamped);
    engineRef.current?.seek(clamped);
    const step = timeToStep(clamped, timingRef.current);
    const secIdx = findSectionIndexForStep(step);
    setActiveSectionIdx(secIdx);
  };

  const findSectionIndexForStep = (step: number): number => {
    for (let i = sectionOffsets.offsets.length - 1; i >= 0; i--) {
      if (step >= sectionOffsets.offsets[i]) return i;
    }
    return 0;
  };

  const findSectionIndexForTime = (timeMs: number): number => {
    const step = timeToStep(timeMs, timingRef.current);
    return findSectionIndexForStep(step);
  };

  const addOrToggleNote = (timeMs: number, data: number, forceAdd = false) => {
    const secIdx = Math.max(0, Math.min(chartRef.current.notes.length - 1, findSectionIndexForTime(timeMs)));
    const nextSections = chartRef.current.notes.map((sec, idx) => {
      if (idx !== secIdx) return sec;
      const notes = [...sec.sectionNotes];
      const existingIdx = notes.findIndex(
        (n) => Math.abs(n[0] - timeMs) < 18 && Math.floor(n[1]) === data
      );
      if (existingIdx >= 0) {
        if (!forceAdd) notes.splice(existingIdx, 1);
      } else {
        notes.push([Math.round(timeMs * 100) / 100, data, 0]);
        notes.sort((a, b) => a[0] - b[0]);
      }
      return { ...sec, sectionNotes: notes };
    });

    const next = { ...chartRef.current, notes: nextSections };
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
  }, [isPlaying, recordMode, stepSnap, settings.keybinds, settings.altKeybinds]);

  // Helper: convert canvas coordinates to (timeMs, dataLane 0..7)
  const canvasPointToNote = (clientX: number, clientY: number) => {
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
    const snappedStep = Math.floor(clampedStep / stepSnap) * stepSnap;
    const timeMs = stepToTime(snappedStep, timingRef.current);

    return { data, timeMs, exactStep: clampedStep, snappedStep, stepH };
  };

  const findNoteNear = (clientX: number, clientY: number) => {
    const pt = canvasPointToNote(clientX, clientY);
    if (!pt) return null;
    const hitTolerance = Math.max(0.45, Math.min(0.65, 22 / pt.stepH));
    const c = chartRef.current;
    for (let sIdx = 0; sIdx < c.notes.length; sIdx++) {
      const notes = c.notes[sIdx].sectionNotes;
      for (let nIdx = 0; nIdx < notes.length; nIdx++) {
        const n = notes[nIdx];
        if (Math.floor(n[1]) !== pt.data) continue;
        const nStep = timeToStep(n[0], timingRef.current);
        if (Math.abs(nStep - pt.exactStep) < hitTolerance) {
          return { secIdx: sIdx, noteIdx: nIdx, note: n, pt };
        }
      }
    }
    return null;
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'touch') {
      touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchPointersRef.current.size === 2) {
        const pts = Array.from(touchPointersRef.current.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        pinchStartRef.current = { dist: Math.max(1, dist), zoom: zoomRef.current };
        dragSustainRef.current = null;
        return;
      }
    }

    if (e.button === 2) {
      e.preventDefault();
      const hit = findNoteNear(e.clientX, e.clientY);
      if (hit) {
        const nextSections = chartRef.current.notes.map((sec, idx) =>
          idx === hit.secIdx
            ? { ...sec, sectionNotes: sec.sectionNotes.filter((_, i) => i !== hit.noteIdx) }
            : sec
        );
        setChart({ ...chartRef.current, notes: nextSections });
        setHasChanges(true);
      }
      return;
    }

    const pt = canvasPointToNote(e.clientX, e.clientY);
    if (!pt) return;

    const hit = findNoteNear(e.clientX, e.clientY);

    if (tool === 'erase') {
      if (hit) {
        const nextSections = chartRef.current.notes.map((sec, idx) =>
          idx === hit.secIdx
            ? { ...sec, sectionNotes: sec.sectionNotes.filter((_, i) => i !== hit.noteIdx) }
            : sec
        );
        setChart({ ...chartRef.current, notes: nextSections });
        setHasChanges(true);
      }
      return;
    }

    if (tool === 'sustain' || e.shiftKey) {
      if (hit) {
        dragSustainRef.current = {
          secIdx: hit.secIdx,
          noteIdx: hit.noteIdx,
          originTimeMs: hit.note[0],
        };
        canvasRef.current?.setPointerCapture?.(e.pointerId);
      }
      return;
    }

    // Draw mode: toggle existing note or place new one (and allow immediate drag to stretch sustain)
    if (hit) {
      const nextSections = chartRef.current.notes.map((sec, idx) =>
        idx === hit.secIdx
          ? { ...sec, sectionNotes: sec.sectionNotes.filter((_, i) => i !== hit.noteIdx) }
          : sec
      );
      setChart({ ...chartRef.current, notes: nextSections });
      setHasChanges(true);
    } else {
      addOrToggleNote(pt.timeMs, pt.data, true);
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

    const drag = dragSustainRef.current;
    if (!drag) return;
    const pt = canvasPointToNote(e.clientX, e.clientY);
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
    setChart({ ...chartRef.current, notes: nextSections });
    setHasChanges(true);
  };

  const handleCanvasPointerUp = (e?: React.PointerEvent<HTMLCanvasElement>) => {
    if (e && e.pointerType === 'touch') {
      touchPointersRef.current.delete(e.pointerId);
      if (touchPointersRef.current.size < 2) {
        pinchStartRef.current = null;
      }
    }
    dragSustainRef.current = null;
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
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const render = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w === 0 || h === 0) {
        rafRef.current = requestAnimationFrame(render);
        return;
      }
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Update playhead if playing
      const engine = engineRef.current;
      if (engine?.getIsPlaying()) {
        const ms = engine.getSongTimeMs();
        currentMsRef.current = ms;
        setCurrentMs(ms);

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
          setActiveSectionIdx(secIdx);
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
          setIsPlaying(false);
        }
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

      // Draw audio waveform backdrop behind the lanes
      if (settings.showWaveform && waveform) {
        ctx.save();
        const centerLeft = gridStartX + gridW * 0.5;
        const maxHalfW = gridW * 0.44;
        ctx.fillStyle = 'rgba(255, 70, 85, 0.14)';
        for (let y = 0; y < h; y += 3) {
          const s = curStep + (y - playheadY) / stepH;
          if (s < 0) continue;
          const tMs = stepToTime(s, timingRef.current);
          const bucket = Math.floor(tMs / waveform.bucketMs);
          if (bucket < 0 || bucket >= waveform.peaks.length) continue;
          const amp = waveform.peaks[bucket];
          const barW = amp * maxHalfW;
          if (barW > 1) {
            ctx.fillRect(centerLeft - barW, y, barW * 2, 2);
          }
        }
        ctx.restore();
      }

      // Section headers & horizontal step/beat lines
      const c = chartRef.current;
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
          ctx.fillStyle = sIdx === activeSectionIdx ? '#ff4655' : '#939aab';
          ctx.font = '600 10px "JetBrains Mono", monospace';
          ctx.textAlign = 'right';
          ctx.fillText(`S${sIdx + 1}`, gridStartX - 8, secTopY + 13);

          ctx.fillStyle = sec.mustHitSection ? '#22c55e' : '#a855f7';
          ctx.font = '500 9px "DM Sans", sans-serif';
          ctx.fillText(sec.mustHitSection ? 'Ply' : 'Opp', gridStartX - 8, secTopY + 25);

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
      for (let sIdx = 0; sIdx < c.notes.length; sIdx++) {
        const sec = c.notes[sIdx];
        for (const n of sec.sectionNotes) {
          const nTime = Number(n[0]);
          const data = Math.floor(Number(n[1]));
          const sustainMs = Math.max(0, Number(n[2]) || 0);
          const noteType = typeof n[3] === 'string' ? n[3] : undefined;
          const isHurt = isHurtNoteType(noteType);
          if (data < 0 || data > 7) continue;

          const startStep = timeToStep(nTime, timingRef.current);
          const endStep = sustainMs > 0 ? timeToStep(nTime + sustainMs, timingRef.current) : startStep;
          if (endStep < minVisStep - 1 || startStep > maxVisStep + 1) continue;

          const lx = gridStartX + data * laneW;
          const headY = playheadY + (startStep - curStep) * stepH;
          const tailY = playheadY + (endStep - curStep) * stepH;
          const color = isHurt ? '#1a070b' : NOTE_COLORS[(data % 4) as NoteLane];

          if (sustainMs > 10 && tailY > headY && !isHurt) {
            const tw = Math.max(6, laneW * 0.28);
            ctx.fillStyle = `${color}80`;
            ctx.beginPath();
            ctx.roundRect(lx + (laneW - tw) / 2, headY + stepH * 0.5, tw, tailY - headY, 4);
            ctx.fill();
          }

          ctx.fillStyle = color;
          ctx.strokeStyle = isHurt ? '#ff2a3c' : '#f8fafc';
          ctx.lineWidth = isHurt ? 2 : 1.5;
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

          if (showNoteLetter) {
            ctx.font = `700 ${Math.min(12, Math.max(8, Math.round(stepH * 0.26)))}px "JetBrains Mono", monospace`;
            ctx.fillStyle = isHurt ? '#ff6b78' : '#0d0e12';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(
              isHurt ? '×' : NOTE_LABELS[(data % 4) as NoteLane][0],
              lx + laneW / 2,
              headY + stepH / 2 + 0.5
            );
          }
        }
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

      const activeSec = c.notes[activeSectionIdx];
      const leftLabel = activeSec?.mustHitSection ? 'PLAYER (0–3)' : 'OPPONENT (0–3)';
      const rightLabel = activeSec?.mustHitSection ? 'OPPONENT (4–7)' : 'PLAYER (4–7)';
      ctx.font = '600 10px "DM Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = activeSec?.mustHitSection ? '#22c55e' : '#a855f7';
      ctx.fillText(leftLabel, gridStartX + gridW * 0.25, 14);
      ctx.fillStyle = activeSec?.mustHitSection ? '#a855f7' : '#22c55e';
      ctx.fillText(rightLabel, gridStartX + gridW * 0.75, 14);

      rafRef.current = requestAnimationFrame(render);
    };

    rafRef.current = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafRef.current);
  }, [activeSectionIdx, durationMs, settings.hitsounds, settings.metronome, settings.showWaveform, waveform]);

  // Section operations
  const activeSec: FnfSection = chart.notes[activeSectionIdx] || {
    sectionNotes: [],
    lengthInSteps: 16,
    mustHitSection: true,
  };

  const updateActiveSection = (patch: Partial<FnfSection>) => {
    const nextSections = chart.notes.map((sec, idx) =>
      idx === activeSectionIdx ? { ...sec, ...patch } : sec
    );
    setChart({ ...chart, notes: nextSections });
    setHasChanges(true);
  };

  const addSection = () => {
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
    setChart(next);
    setHasChanges(true);
    setActiveSectionIdx(next.notes.length - 1);
    const newStep = sectionOffsets.totalSteps;
    seekToMs(stepToTime(newStep, timing));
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

  const clearSection = () => {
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
          <button
            onClick={addSection}
            className="text-xs font-medium text-[#ff4655] hover:text-[#ff5b69] flex items-center gap-1 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Section
          </button>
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
            <div className="text-[11px] font-mono text-[#939aab]">
              At playhead: {formatTimeMs(currentMs)}
            </div>
            <input
              type="text"
              list="fnf-event-presets"
              value={evName}
              onChange={(e) => setEvName(e.target.value)}
              placeholder="Event name (or custom)"
              className="w-full px-2.5 py-1.5 rounded-lg bg-[#15171e] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
            />
            <datalist id="fnf-event-presets">
              <option value="Play Animation" />
              <option value="Change Character" />
              <option value="Add Camera Zoom" />
              <option value="Screen Shake" />
              <option value="Camera Flash" />
              <option value="Change Scroll Speed" />
              <option value="Change BPM" />
              <option value="Alt Idle Animation" />
              <option value="Hey!" />
            </datalist>
            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="text"
                value={evVal1}
                onChange={(e) => setEvVal1(e.target.value)}
                placeholder="Value 1"
                className="px-2.5 py-1.5 rounded-lg bg-[#15171e] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
              />
              <input
                type="text"
                value={evVal2}
                onChange={(e) => setEvVal2(e.target.value)}
                placeholder="Value 2"
                className="px-2.5 py-1.5 rounded-lg bg-[#15171e] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
              />
            </div>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => {
                  const name = evName.trim();
                  if (!name) return;
                  const nextEvents = [
                    ...(chart.events || []),
                    {
                      timeMs: Math.round(currentMsRef.current),
                      name,
                      value1: evVal1.trim(),
                      value2: evVal2.trim(),
                    },
                  ].sort((a, b) => a.timeMs - b.timeMs);
                  setChart({ ...chart, events: nextEvents });
                  setHasChanges(true);
                  setEvVal1('');
                  setEvVal2('');
                  setAddingEvent(false);
                  onToast(`Added event "${name}" at ${formatTimeMs(currentMsRef.current)}.`);
                }}
                className="flex-1 min-h-[34px] rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs font-semibold"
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

        {chart.events && chart.events.length > 0 && (
          <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
            {chart.events.map((ev, idx) => (
              <div
                key={`${ev.timeMs}_${ev.name}_${idx}`}
                className="w-full px-2 py-1 rounded bg-[#0d0e12] border border-[#272b36] flex items-center justify-between gap-1.5 text-[11px] font-mono"
              >
                <button
                  type="button"
                  onClick={() => seekToMs(ev.timeMs)}
                  className="flex-1 min-w-0 text-left truncate text-[#f59e0b] hover:underline"
                  title={`${ev.name} (${ev.value1 || '-'}, ${ev.value2 || '-'})`}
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
                    const nextEvents = (chart.events || []).filter((_, i) => i !== idx);
                    setChart({ ...chart, events: nextEvents.length > 0 ? nextEvents : undefined });
                    setHasChanges(true);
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
    <div className="flex flex-col h-[calc(100vh-64px)] max-h-[calc(100dvh-64px)] bg-[#0d0e12]">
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
            className={`min-h-[32px] px-2.5 rounded-md text-xs font-medium flex items-center gap-1 whitespace-nowrap ${
              tool === 'draw' ? 'bg-[#1c1f29] text-[#f2f4f8]' : 'text-[#939aab]'
            }`}
          >
            <Pencil className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Draw</span>
          </button>
          <button
            onClick={() => setTool('sustain')}
            className={`min-h-[32px] px-2.5 rounded-md text-xs font-medium flex items-center gap-1 whitespace-nowrap ${
              tool === 'sustain' ? 'bg-[#1c1f29] text-[#f2f4f8]' : 'text-[#939aab]'
            }`}
          >
            <MoveVertical className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Hold</span>
          </button>
          <button
            onClick={() => setTool('erase')}
            className={`min-h-[32px] px-2.5 rounded-md text-xs font-medium flex items-center gap-1 whitespace-nowrap ${
              tool === 'erase' ? 'bg-[#1c1f29] text-[#f2f4f8]' : 'text-[#939aab]'
            }`}
          >
            <Eraser className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Erase</span>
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
                {v === 0.5 ? '1/32' : v === 1 ? '1/16' : v === 2 ? '1/8' : '1/4'}
              </option>
            ))}
          </select>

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

      {/* Main Split Body */}
      <div className="flex-1 flex min-h-0">
        {/* Grid Canvas Column */}
        <div className="flex-1 flex flex-col min-w-0">
          <div className="px-4 py-1.5 border-b border-[#272b36] bg-[#111319] flex items-center justify-between gap-4 text-xs text-[#939aab]">
            <div className="truncate font-mono tabular-nums">
              {formatTimeMs(currentMs)} / {formatTimeMs(durationMs)} · {bpm} BPM · {noteCounts.total}{' '}
              notes
            </div>
            <div className="hidden sm:block shrink-0">
              {audioLoading
                ? 'Decoding audio...'
                : instName
                  ? `Audio: ${instName}`
                  : 'No audio attached (metronome preview)'}
            </div>
          </div>

          <div className="relative flex-1 min-h-0">
            <canvas
              ref={canvasRef}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              onPointerCancel={handleCanvasPointerUp}
              onContextMenu={(e) => e.preventDefault()}
              onWheel={handleCanvasWheel}
              className="block w-full h-full touch-canvas cursor-crosshair"
            />
          </div>

          {/* Scrub bar + Mobile Record Tap Pads */}
          <div className="px-4 py-2.5 border-t border-[#272b36] bg-[#15171e] space-y-2 shrink-0 pb-safe">
            <input
              type="range"
              min={0}
              max={durationMs}
              step={50}
              value={Math.min(durationMs, currentMs)}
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
        <div className="lg:hidden fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end">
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
