import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, RotateCcw, SlidersHorizontal, ArrowLeft } from 'lucide-react';
import {
  AnimationName,
  CharacterRecord,
  ChartNote,
  DEFAULT_HOLD_TIMEOUT_MS,
  FnfEvent,
  NOTE_COLORS,
  NOTE_LABELS,
  NoteLane,
  PlayResult,
  PlayerSettings,
  SongRecord,
  StageRecord,
} from '../types/fnf';
import {
  buildTimingMap,
  flattenChartNotes,
  formatTimeMs,
  getBpmAtTime,
  getRatingFromAccuracy,
  isHurtNoteType,
  stepToTime,
  timeToStep,
} from '../lib/fnfParser';
import { RhythmAudioEngine } from '../lib/audioEngine';
import {
  drawArrowShape,
  drawCharacter,
  LoadedCharacterAssets,
  loadCharacterAssets,
} from '../lib/spriteRenderer';
import { getAsset, getAssetObjectUrl } from '../lib/storage';

interface GameCanvasProps {
  song: SongRecord;
  playerChar?: CharacterRecord;
  opponentChar?: CharacterRecord;
  gfChar?: CharacterRecord;
  modCharacters?: CharacterRecord[];
  stage?: StageRecord;
  settings: PlayerSettings;
  startTimeMs?: number;
  onExit: () => void;
  onEditChart?: () => void;
}

interface ActiveNoteState extends ChartNote {
  hit: boolean;
  missed: boolean;
  holding: boolean;
  holdProgressMs: number;
  holdReleasedEarly: boolean;
}

interface JudgementPopup {
  label: string;
  color: string;
  sub?: string;
  createdAt: number;
}

interface LaneFlash {
  type: 'press' | 'hit';
  time: number;
}

const LANE_SING_ANIMS: Record<NoteLane, AnimationName> = {
  0: 'singLEFT',
  1: 'singDOWN',
  2: 'singUP',
  3: 'singRIGHT',
};

const LANE_MISS_ANIMS: Record<NoteLane, AnimationName> = {
  0: 'singLEFTmiss',
  1: 'singDOWNmiss',
  2: 'singUPmiss',
  3: 'singRIGHTmiss',
};

// Classic FNF judgement windows in ms
const WIN_SICK = 45;
const WIN_GOOD = 90;
const WIN_BAD = 135;
const WIN_SHIT = 166;

export const GameCanvas: React.FC<GameCanvasProps> = ({
  song,
  playerChar,
  opponentChar,
  gfChar,
  modCharacters,
  stage,
  settings,
  startTimeMs = 0,
  onExit,
  onEditChart,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<RhythmAudioEngine | null>(null);
  const rafRef = useRef<number>(0);

  const [loading, setLoading] = useState(true);
  const [paused, setPaused] = useState(false);
  const [result, setResult] = useState<PlayResult | null>(null);
  const [countdownText, setCountdownText] = useState<string | null>(null);
  const [isTouchDevice, setIsTouchDevice] = useState(false);

  const assetsRef = useRef<{
    player: LoadedCharacterAssets | null;
    opponent: LoadedCharacterAssets | null;
    gf: LoadedCharacterAssets | null;
    basePlayer: LoadedCharacterAssets | null;
    baseOpponent: LoadedCharacterAssets | null;
    baseGf: LoadedCharacterAssets | null;
    byName: Map<string, LoadedCharacterAssets>;
    stageImg: HTMLImageElement | null;
  }>({
    player: null,
    opponent: null,
    gf: null,
    basePlayer: null,
    baseOpponent: null,
    baseGf: null,
    byName: new Map(),
    stageImg: null,
  });

  const timing = useMemo(
    () => buildTimingMap(song.bpm, song.chart.notes, song.chart.events),
    [song.bpm, song.chart.notes, song.chart.events]
  );

  // Detect touch capability for automatic touch hitpads
  useEffect(() => {
    const coarse =
      window.matchMedia?.('(pointer: coarse)').matches ||
      'ontouchstart' in window ||
      navigator.maxTouchPoints > 0;
    setIsTouchDevice(Boolean(coarse));
  }, []);

  const showTouchPads =
    settings.touchControls === 'always' ||
    (settings.touchControls === 'auto' && isTouchDevice);

  // Core mutable simulation state (kept in refs for zero-overhead 60fps loop)
  const simRef = useRef({
    running: false,
    paused: false,
    finished: false,
    countdownActive: false,
    countdownStartPerf: 0,
    countdownMs: 0,
    songTimeMs: startTimeMs,
    durationMs: song.durationMs || 60000,
    notes: [] as ActiveNoteState[],
    events: [] as Array<FnfEvent & { fired: boolean }>,
    score: 0,
    combo: 0,
    maxCombo: 0,
    health: 1, // 0..2 (1 = 50% middle)
    sicks: 0,
    goods: 0,
    bads: 0,
    shits: 0,
    misses: 0,
    weightedHitSum: 0,
    totalJudged: 0,
    pressedLanes: [false, false, false, false] as boolean[],
    laneFlash: [null, null, null, null] as Array<LaneFlash | null>,
    oppFlash: [0, 0, 0, 0] as number[],
    playerAnim: 'idle' as AnimationName,
    playerAnimStart: 0,
    playerHoldUntil: 0,
    oppAnim: 'idle' as AnimationName,
    oppAnimStart: 0,
    oppHoldUntil: 0,
    gfAnim: 'idle' as AnimationName,
    gfAnimStart: 0,
    gfHoldUntil: 0,
    gfDancedRight: false,
    lastBeat: -1,
    lastBeatTimeMs: 0,
    playerIdleBeatMs: 0,
    oppIdleBeatMs: 0,
    gfIdleBeatMs: 0,
    playerIdleHoldUntil: 0,
    oppIdleHoldUntil: 0,
    gfIdleHoldUntil: 0,
    beatPulse: 0,
    eventCamZoom: 0,
    scrollSpeedMult: 1,
    playerAltIdle: false,
    oppAltIdle: false,
    gfAltIdle: false,
    shakeUntil: 0,
    shakeIntensity: 0,
    flashAlpha: 0,
    flashColor: '#ffffff',
    judgement: null as JudgementPopup | null,
    activePointers: new Map<number, NoteLane>(),
    touchPadRects: [] as Array<{ lane: NoteLane; x: number; y: number; w: number; h: number }>,
    keyMap: new Map<string, NoteLane>(),
    lastTickStep: -1,
  });

  // Update keymap when settings change
  useEffect(() => {
    const map = new Map<string, NoteLane>();
    settings.keybinds.forEach((code, i) => {
      if (code) map.set(code, i as NoteLane);
    });
    settings.altKeybinds.forEach((code, i) => {
      if (code) map.set(code, i as NoteLane);
    });
    simRef.current.keyMap = map;
  }, [settings.keybinds, settings.altKeybinds]);

  const resetAndStart = (initialMs = startTimeMs) => {
    const flat = flattenChartNotes(song.chart).filter((n) => n.timeMs >= Math.max(0, initialMs - 200));
    const sim = simRef.current;
    sim.notes = flat.map((n) => ({
      ...n,
      hit: false,
      missed: false,
      holding: false,
      holdProgressMs: 0,
      holdReleasedEarly: false,
    }));
    sim.events = (song.chart.events || [])
      .filter((ev) => ev.timeMs >= Math.max(0, initialMs - 100))
      .map((ev) => ({ ...ev, fired: false }));
    assetsRef.current.player = assetsRef.current.basePlayer;
    assetsRef.current.opponent = assetsRef.current.baseOpponent;
    assetsRef.current.gf = assetsRef.current.baseGf;
    sim.score = 0;
    sim.combo = 0;
    sim.maxCombo = 0;
    sim.health = 1;
    sim.sicks = 0;
    sim.goods = 0;
    sim.bads = 0;
    sim.shits = 0;
    sim.misses = 0;
    sim.weightedHitSum = 0;
    sim.totalJudged = 0;
    sim.pressedLanes = [false, false, false, false];
    sim.laneFlash = [null, null, null, null];
    sim.oppFlash = [0, 0, 0, 0];
    sim.playerAnim = 'idle';
    sim.playerAnimStart = performance.now();
    sim.playerHoldUntil = 0;
    sim.oppAnim = 'idle';
    sim.oppAnimStart = performance.now();
    sim.oppHoldUntil = 0;
    sim.gfAnim = 'idle';
    sim.gfAnimStart = performance.now();
    sim.gfHoldUntil = 0;
    sim.gfDancedRight = false;
    sim.lastBeat = -1;
    sim.lastBeatTimeMs = initialMs;
    sim.playerIdleBeatMs = initialMs;
    sim.oppIdleBeatMs = initialMs;
    sim.gfIdleBeatMs = initialMs;
    sim.playerIdleHoldUntil = 0;
    sim.oppIdleHoldUntil = 0;
    sim.gfIdleHoldUntil = 0;
    sim.beatPulse = 0;
    sim.eventCamZoom = 0;
    sim.scrollSpeedMult = 1;
    sim.playerAltIdle = false;
    sim.oppAltIdle = false;
    sim.gfAltIdle = false;
    sim.shakeUntil = 0;
    sim.shakeIntensity = 0;
    sim.flashAlpha = 0;
    sim.judgement = null;
    sim.finished = false;
    sim.paused = false;
    sim.lastTickStep = -1;
    sim.songTimeMs = initialMs;
    setPaused(false);
    setResult(null);

    // Brief 3-2-1-Go countdown
    sim.countdownActive = true;
    sim.countdownStartPerf = performance.now();
    sim.countdownMs = 1500;
    sim.running = true;
    engineRef.current?.stop();
    setCountdownText('3');
  };

  // Load audio + character sprites + stage background
  useEffect(() => {
    let cancelled = false;
    const engine = new RhythmAudioEngine();
    engine.setVolumes(settings.instVolume, settings.voicesVolume);
    engineRef.current = engine;

    const loadAll = async () => {
      setLoading(true);
      const [instAsset, voicesAsset, pAssets, oAssets, gAssets, stageUrl] = await Promise.all([
        song.instAssetId ? getAsset(song.instAssetId) : Promise.resolve(undefined),
        song.voicesAssetId ? getAsset(song.voicesAssetId) : Promise.resolve(undefined),
        loadCharacterAssets(playerChar),
        loadCharacterAssets(opponentChar),
        loadCharacterAssets(gfChar),
        getAssetObjectUrl(stage?.bgAssetId),
      ]);

      let stageImg: HTMLImageElement | null = null;
      if (stageUrl) {
        stageImg = await new Promise((resolve) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => resolve(null);
          img.src = stageUrl;
        });
      }

      const loaded = await engine.loadTracks(
        instAsset?.blob || null,
        voicesAsset?.blob || null,
        song.durationMs
      );

      if (cancelled) {
        engine.dispose();
        return;
      }

      // Build quick lookup map for Change Character chart events
      const byName = new Map<string, LoadedCharacterAssets>();
      if (pAssets) byName.set(pAssets.record.name.toLowerCase(), pAssets);
      if (oAssets) byName.set(oAssets.record.name.toLowerCase(), oAssets);
      if (gAssets) byName.set(gAssets.record.name.toLowerCase(), gAssets);

      const hasCharSwapEvent = (song.chart.events || []).some((ev) =>
        /change\s*character/i.test(ev.name)
      );
      if (hasCharSwapEvent && modCharacters && modCharacters.length > 0) {
        const needed = new Set<string>();
        for (const ev of song.chart.events || []) {
          if (/change\s*character/i.test(ev.name) && ev.value2.trim()) {
            needed.add(ev.value2.trim().toLowerCase());
          }
        }
        await Promise.all(
          modCharacters
            .filter(
              (c) =>
                needed.has(c.name.toLowerCase()) &&
                c.id !== playerChar?.id &&
                c.id !== opponentChar?.id &&
                c.id !== gfChar?.id
            )
            .map(async (c) => {
              const loadedChar = await loadCharacterAssets(c);
              if (loadedChar) byName.set(c.name.toLowerCase(), loadedChar);
            })
        );
      }

      if (cancelled) {
        engine.dispose();
        return;
      }

      assetsRef.current = {
        player: pAssets,
        opponent: oAssets,
        gf: gAssets,
        basePlayer: pAssets,
        baseOpponent: oAssets,
        baseGf: gAssets,
        byName,
        stageImg,
      };
      simRef.current.durationMs = loaded.durationMs;
      setLoading(false);
      resetAndStart(startTimeMs);
    };

    loadAll();

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafRef.current);
      engine.dispose();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    song.id,
    song.instAssetId,
    song.voicesAssetId,
    playerChar?.id,
    playerChar?.spriteAssetId,
    playerChar?.xmlAssetId,
    playerChar?.iconAssetId,
    playerChar?.winIconAssetId,
    playerChar?.updatedAt,
    opponentChar?.id,
    opponentChar?.spriteAssetId,
    opponentChar?.xmlAssetId,
    opponentChar?.iconAssetId,
    opponentChar?.winIconAssetId,
    opponentChar?.updatedAt,
    gfChar?.id,
    gfChar?.spriteAssetId,
    gfChar?.xmlAssetId,
    gfChar?.updatedAt,
    stage?.id,
    stage?.bgAssetId,
    stage?.updatedAt,
    startTimeMs,
  ]);

  useEffect(() => {
    engineRef.current?.setVolumes(settings.instVolume, settings.voicesVolume);
  }, [settings.instVolume, settings.voicesVolume]);

  const finishSong = (cleared: boolean) => {
    const sim = simRef.current;
    if (sim.finished) return;
    sim.finished = true;
    sim.running = false;
    engineRef.current?.pause();

    const accuracy =
      sim.totalJudged > 0 ? Math.min(100, (sim.weightedHitSum / sim.totalJudged) * 100) : 100;
    setResult({
      songId: song.id,
      songTitle: song.title,
      score: Math.round(sim.score),
      accuracy,
      maxCombo: sim.maxCombo,
      sicks: sim.sicks,
      goods: sim.goods,
      bads: sim.bads,
      shits: sim.shits,
      misses: sim.misses,
      totalNotes: sim.notes.filter((n) => n.side === 'player' && !isHurtNoteType(n.noteType)).length,
      cleared,
      rating: getRatingFromAccuracy(accuracy, sim.misses),
      botplay: settings.botplay,
    });
  };

  const triggerJudgement = (label: string, color: string, sub?: string) => {
    simRef.current.judgement = {
      label,
      color,
      sub,
      createdAt: performance.now(),
    };
  };

  const registerMiss = (lane: NoteLane, note?: ActiveNoteState) => {
    const sim = simRef.current;
    if (note) {
      note.missed = true;
      note.holding = false;
    }
    sim.misses += 1;
    sim.combo = 0;
    sim.score = Math.max(0, sim.score - 10);
    sim.health = Math.max(0, sim.health - 0.095);
    sim.totalJudged += 1;
    const missCfg = assetsRef.current.player?.record.animations[LANE_MISS_ANIMS[lane]];
    sim.playerAnim = LANE_MISS_ANIMS[lane];
    sim.playerAnimStart = performance.now();
    sim.playerHoldUntil =
      performance.now() + 420 + (missCfg?.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS);
    engineRef.current?.setVoicesMutedByMiss(true);
    triggerJudgement('Miss', '#f43f5e');

    if (sim.health <= 0 && !settings.botplay) {
      finishSong(false);
    }
  };

  const handleLanePress = (lane: NoteLane) => {
    const sim = simRef.current;
    if (!sim.running || sim.paused || sim.finished || sim.countdownActive) return;
    if (sim.pressedLanes[lane]) return;
    sim.pressedLanes[lane] = true;

    if (settings.botplay) return;

    const currentMs = sim.songTimeMs - settings.audioOffsetMs;
    const now = performance.now();

    // Find closest unhit, unmissed player note in this lane inside window
    let bestNote: ActiveNoteState | null = null;
    let bestDiff = Infinity;

    for (const note of sim.notes) {
      if (note.side !== 'player' || note.lane !== lane || note.hit || note.missed) continue;
      const diff = Math.abs(note.timeMs - currentMs);
      if (diff <= WIN_SHIT && diff < bestDiff) {
        bestDiff = diff;
        bestNote = note;
      }
      if (note.timeMs - currentMs > WIN_SHIT) break;
    }

    if (bestNote) {
      bestNote.hit = true;
      const isHurt = isHurtNoteType(bestNote.noteType);

      if (isHurt) {
        sim.misses += 1;
        sim.combo = 0;
        sim.score = Math.max(0, sim.score - 150);
        sim.health = Math.max(0, sim.health - 0.28);
        sim.laneFlash[lane] = { type: 'press', time: now };
        const hurtMissCfg = assetsRef.current.player?.record.animations[LANE_MISS_ANIMS[lane]];
        sim.playerAnim = LANE_MISS_ANIMS[lane];
        sim.playerAnimStart = now;
        sim.playerHoldUntil = now + 460 + (hurtMissCfg?.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS);
        sim.shakeUntil = now + 260;
        sim.shakeIntensity = 9;
        sim.flashAlpha = 0.34;
        sim.flashColor = '#ff2a3c';
        engineRef.current?.setVoicesMutedByMiss(true);
        triggerJudgement('Ouch!', '#ff2a3c', bestNote.noteType);
        if (sim.health <= 0 && !settings.botplay) {
          finishSong(false);
        }
        return;
      }

      if (bestNote.sustainMs > 40) {
        bestNote.holding = true;
      }

      sim.laneFlash[lane] = { type: 'hit', time: now };
      sim.combo += 1;
      sim.maxCombo = Math.max(sim.maxCombo, sim.combo);
      sim.totalJudged += 1;

      engineRef.current?.setVoicesMutedByMiss(false);
      if (settings.hitsounds) {
        engineRef.current?.playHitsound();
      }

      if (bestDiff <= WIN_SICK) {
        sim.sicks += 1;
        sim.score += 350;
        sim.weightedHitSum += 1;
        sim.health = Math.min(2, sim.health + 0.048);
        triggerJudgement('Sick!', '#22c55e', `${Math.round(bestNote.timeMs - currentMs)}ms`);
      } else if (bestDiff <= WIN_GOOD) {
        sim.goods += 1;
        sim.score += 200;
        sim.weightedHitSum += 0.78;
        sim.health = Math.min(2, sim.health + 0.025);
        triggerJudgement('Good', '#06b6d4', `${Math.round(bestNote.timeMs - currentMs)}ms`);
      } else if (bestDiff <= WIN_BAD) {
        sim.bads += 1;
        sim.score += 100;
        sim.weightedHitSum += 0.45;
        triggerJudgement('Bad', '#f59e0b', `${Math.round(bestNote.timeMs - currentMs)}ms`);
      } else {
        sim.shits += 1;
        sim.score += 50;
        sim.weightedHitSum += 0.15;
        sim.health = Math.max(0, sim.health - 0.03);
        triggerJudgement('Shit', '#94a3b8');
      }

      const curBpm = getBpmAtTime(sim.songTimeMs, timing);
      const stepMs = (60 / Math.max(40, curBpm) / 4) * 1000;
      const activePlayerRec = assetsRef.current.player?.record || playerChar;
      const singCfg = activePlayerRec?.animations[LANE_SING_ANIMS[lane]];
      const singDurMs =
        Math.max(stepMs * 2.5, (activePlayerRec?.singDuration || 4) * stepMs) +
        (singCfg?.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS);
      sim.playerAnim = LANE_SING_ANIMS[lane];
      sim.playerAnimStart = now;
      sim.playerHoldUntil = now + singDurMs;
    } else {
      sim.laneFlash[lane] = { type: 'press', time: now };
      if (!settings.ghostTapping) {
        registerMiss(lane);
      }
    }
  };

  const handleLaneRelease = (lane: NoteLane) => {
    const sim = simRef.current;
    sim.pressedLanes[lane] = false;
    for (const note of sim.notes) {
      if (note.side === 'player' && note.lane === lane && note.holding) {
        if (sim.songTimeMs < note.timeMs + note.sustainMs - 140) {
          note.holding = false;
          note.holdReleasedEarly = true;
        }
      }
    }
  };

  const togglePause = () => {
    const sim = simRef.current;
    if (sim.finished || sim.countdownActive) return;
    if (!sim.paused) {
      sim.paused = true;
      sim.songTimeMs = engineRef.current?.pause() ?? sim.songTimeMs;
      setPaused(true);
    } else {
      sim.paused = false;
      engineRef.current?.play(sim.songTimeMs);
      setPaused(false);
    }
  };

  // Keyboard bindings
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.code === 'Escape' || e.code === 'KeyP') {
        e.preventDefault();
        togglePause();
        return;
      }
      if (e.code === 'KeyR' && !simRef.current.paused) {
        return;
      }
      const lane = simRef.current.keyMap.get(e.code);
      if (lane !== undefined) {
        e.preventDefault();
        engineRef.current?.ensureContext();
        handleLanePress(lane);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const lane = simRef.current.keyMap.get(e.code);
      if (lane !== undefined) {
        handleLaneRelease(lane);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.botplay, settings.ghostTapping, settings.hitsounds, settings.audioOffsetMs]);

  // Pointer multi-touch handling directly on canvas
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    engineRef.current?.ensureContext();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    // Check touch pad hitboxes
    for (const pad of simRef.current.touchPadRects) {
      if (px >= pad.x && px <= pad.x + pad.w && py >= pad.y && py <= pad.y + pad.h) {
        e.preventDefault();
        canvas.setPointerCapture?.(e.pointerId);
        simRef.current.activePointers.set(e.pointerId, pad.lane);
        handleLanePress(pad.lane);
        return;
      }
    }

    // Fallback: lower 45% of screen split evenly into 4 lanes on touch
    if (showTouchPads && py > rect.height * 0.45) {
      e.preventDefault();
      const lane = Math.max(0, Math.min(3, Math.floor((px / rect.width) * 4))) as NoteLane;
      canvas.setPointerCapture?.(e.pointerId);
      simRef.current.activePointers.set(e.pointerId, lane);
      handleLanePress(lane);
    }
  };

  const handlePointerUpOrCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const lane = simRef.current.activePointers.get(e.pointerId);
    if (lane !== undefined) {
      simRef.current.activePointers.delete(e.pointerId);
      // Only release if no other finger is holding this same lane
      const stillHeld = Array.from(simRef.current.activePointers.values()).includes(lane);
      if (!stillHeld) {
        handleLaneRelease(lane);
      }
    }
  };

  // Main 60fps requestAnimationFrame render & simulation loop
  useEffect(() => {
    if (loading) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    let lastFramePerf = performance.now();
    let lastCountdownLabel = '';

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const tick = (now: number) => {
      resize();
      const dtSec = Math.min(0.05, Math.max(0, (now - lastFramePerf) / 1000));
      lastFramePerf = now;

      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const isPortrait = h > w * 1.05;
      const sim = simRef.current;

      // Countdown update
      if (sim.running && sim.countdownActive && !sim.paused) {
        const elapsed = now - sim.countdownStartPerf;
        const remain = sim.countdownMs - elapsed;
        let nextLabel = '';
        if (remain > 1000) nextLabel = '3';
        else if (remain > 500) nextLabel = '2';
        else if (remain > 0) nextLabel = '1';
        else {
          sim.countdownActive = false;
          engineRef.current?.play(startTimeMs);
          nextLabel = '';
        }
        if (nextLabel !== lastCountdownLabel) {
          lastCountdownLabel = nextLabel;
          setCountdownText(nextLabel || null);
        }
      }

      // Advance song time
      if (sim.running && !sim.paused && !sim.finished && !sim.countdownActive) {
        const engine = engineRef.current;
        sim.songTimeMs = engine ? engine.getSongTimeMs() : sim.songTimeMs;

        // Beat detection & bounce curve locked directly to song clock + audioOffset + BPM timing map
        const logicTime = sim.songTimeMs - settings.audioOffsetMs;
        const curBpmNow = getBpmAtTime(logicTime, timing);
        const stepMsNow = (60 / Math.max(40, curBpmNow) / 4) * 1000;
        const curStep = timeToStep(logicTime, timing);
        const beatFloat = Math.max(0, curStep / 4);
        const curBeat = Math.floor(beatFloat);
        const beatPhase = beatFloat - curBeat;
        const activePlayerAssets = assetsRef.current.player;
        const activeOppAssets = assetsRef.current.opponent;
        const activeGfAssets = assetsRef.current.gf;
        const playerIdleName: AnimationName =
          sim.playerAltIdle && activePlayerAssets?.record.animations['idle-alt'] ? 'idle-alt' : 'idle';
        const oppIdleName: AnimationName =
          sim.oppAltIdle && activeOppAssets?.record.animations['idle-alt'] ? 'idle-alt' : 'idle';
        const gfAnims = activeGfAssets?.record.animations;
        const gfHasDancePair = Boolean(gfAnims?.['danceLeft'] && gfAnims?.['danceRight']);

        const getIdleWaitMs = (assets: LoadedCharacterAssets | null, animName: AnimationName) => {
          const cfg = assets?.record.animations[animName];
          const timeoutMs = Math.max(0, cfg?.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS);
          if (timeoutMs <= 0) return 0;
          const frameCount =
            cfg?.sparrowFrameNames?.length ||
            cfg?.frameAssetIds?.length ||
            cfg?.gridFrames?.length ||
            assets?.sparrowFrames.length ||
            12;
          const fps = Math.max(1, cfg?.fps || 24);
          return (frameCount / fps) * 1000 + timeoutMs;
        };

        if (curBeat > sim.lastBeat && curBeat >= 0) {
          sim.lastBeat = curBeat;
          const beatTimeMs = stepToTime(curBeat * 4, timing);
          sim.lastBeatTimeMs = beatTimeMs;

          const playerEvery = Math.max(1, Math.round(activePlayerAssets?.record.idleEveryBeats || 1));
          const oppEvery = Math.max(1, Math.round(activeOppAssets?.record.idleEveryBeats || 1));
          const gfEvery = Math.max(1, Math.round(activeGfAssets?.record.idleEveryBeats || 1));

          // Restart idle animations on their beat interval once any frame timeout has finished
          if (
            curBeat % playerEvery === 0 &&
            (sim.playerAnim === 'idle' || sim.playerAnim === 'idle-alt') &&
            now >= sim.playerIdleHoldUntil
          ) {
            sim.playerAnim = playerIdleName;
            sim.playerAnimStart = now;
            sim.playerIdleBeatMs = beatTimeMs;
            const waitMs = getIdleWaitMs(activePlayerAssets, playerIdleName);
            sim.playerIdleHoldUntil = waitMs > 0 ? now + waitMs : 0;
          }
          if (
            curBeat % oppEvery === 0 &&
            (sim.oppAnim === 'idle' || sim.oppAnim === 'idle-alt') &&
            now >= sim.oppIdleHoldUntil
          ) {
            sim.oppAnim = oppIdleName;
            sim.oppAnimStart = now;
            sim.oppIdleBeatMs = beatTimeMs;
            const waitMs = getIdleWaitMs(activeOppAssets, oppIdleName);
            sim.oppIdleHoldUntil = waitMs > 0 ? now + waitMs : 0;
          }
          if (
            activeGfAssets &&
            curBeat % gfEvery === 0 &&
            now >= sim.gfHoldUntil &&
            now >= sim.gfIdleHoldUntil
          ) {
            if (gfHasDancePair) {
              sim.gfDancedRight = !sim.gfDancedRight;
              sim.gfAnim = sim.gfDancedRight ? 'danceRight' : 'danceLeft';
            } else {
              sim.gfAnim = sim.gfAltIdle && gfAnims?.['idle-alt'] ? 'idle-alt' : 'idle';
            }
            sim.gfAnimStart = now;
            sim.gfIdleBeatMs = beatTimeMs;
            const waitMs = getIdleWaitMs(activeGfAssets, sim.gfAnim);
            sim.gfIdleHoldUntil = waitMs > 0 ? now + waitMs : 0;
          }
          if (!engine?.hasAudio() || settings.metronome) {
            engine?.playMetronomeClick(curBeat % 4 === 0);
          }
        }
        // Phase-locked beat bounce curve (zero drift at any FPS or BPM shift)
        sim.beatPulse = logicTime >= 0 ? Math.pow(1 - beatPhase, 3) : 0;
        sim.eventCamZoom = Math.max(0, sim.eventCamZoom - dtSec * 3.2);
        sim.flashAlpha = Math.max(0, sim.flashAlpha - dtSec * 1.9);

        // Helper: find loaded character by exact, case-insensitive, or partial name
        const findLoadedChar = (rawName: string) => {
          const target = rawName.trim().toLowerCase();
          if (!target) return undefined;
          const exact = assetsRef.current.byName.get(target);
          if (exact) return exact;
          for (const [k, val] of assetsRef.current.byName.entries()) {
            if (k === target || k.includes(target) || target.includes(k)) return val;
          }
          return undefined;
        };

        // Helper: trigger an animation (built-in or custom) on player, opponent, or gf with computed duration
        const triggerCharAnim = (side: 'player' | 'opponent' | 'gf', animName: string) => {
          const targetAssets =
            side === 'player'
              ? assetsRef.current.player
              : side === 'opponent'
                ? assetsRef.current.opponent
                : assetsRef.current.gf;
          const anims = targetAssets?.record.animations;
          const resolvedKey =
            anims && anims[animName]
              ? animName
              : anims
                ? Object.keys(anims).find((k) => k.toLowerCase() === animName.toLowerCase())
                : undefined;
          if (!resolvedKey) return false;
          const cfg = anims![resolvedKey];
          const frameCount =
            cfg.sparrowFrameNames?.length ||
            cfg.frameAssetIds?.length ||
            cfg.gridFrames?.length ||
            12;
          const durMs =
            Math.max(550, Math.min(3000, (frameCount / Math.max(1, cfg.fps || 24)) * 1000)) +
            Math.max(0, cfg.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS);
          if (side === 'player') {
            sim.playerAnim = resolvedKey;
            sim.playerAnimStart = now;
            sim.playerHoldUntil = now + durMs;
          } else if (side === 'opponent') {
            sim.oppAnim = resolvedKey;
            sim.oppAnimStart = now;
            sim.oppHoldUntil = now + durMs;
          } else {
            sim.gfAnim = resolvedKey;
            sim.gfAnimStart = now;
            sim.gfHoldUntil = now + durMs;
          }
          return true;
        };

        // Fire chart events at their exact strum time
        for (const ev of sim.events) {
          if (ev.fired || ev.timeMs > logicTime) continue;
          ev.fired = true;
          const evName = ev.name.toLowerCase();
          if (evName.includes('add camera zoom')) {
            const camAdd = parseFloat(ev.value1);
            sim.eventCamZoom = Math.min(
              0.12,
              sim.eventCamZoom + (Number.isFinite(camAdd) && camAdd > 0 ? Math.min(0.08, camAdd) : 0.03)
            );
          } else if (evName.includes('screen shake')) {
            const parts = (ev.value1 || '').split(',').map((s) => parseFloat(s.trim()));
            const durSec = Number.isFinite(parts[0]) && parts[0] > 0 ? Math.min(2, parts[0]) : 0.25;
            const intensity = Number.isFinite(parts[1]) && parts[1] > 0 ? parts[1] : 0.015;
            sim.shakeUntil = now + durSec * 1000;
            sim.shakeIntensity = Math.min(18, Math.max(4, intensity * 650));
          } else if (evName.includes('flash')) {
            sim.flashAlpha = 0.45;
            sim.flashColor = /^#[0-9a-f]{3,6}$/i.test(ev.value1.trim())
              ? ev.value1.trim()
              : '#ffffff';
          } else if (evName.includes('change character')) {
            const found = findLoadedChar(ev.value2);
            if (found) {
              const slot = ev.value1.trim().toLowerCase();
              if (slot === 'bf' || slot === '0' || slot === 'boyfriend' || slot === 'player') {
                assetsRef.current.player = found;
              } else if (slot === 'dad' || slot === '1' || slot === 'opponent') {
                assetsRef.current.opponent = found;
              } else if (slot === 'gf' || slot === '2' || slot === 'girlfriend') {
                assetsRef.current.gf = found;
              }
            }
          } else if (evName.includes('play anim')) {
            const animName = ev.value1.trim();
            const who = ev.value2.trim().toLowerCase();
            if (animName) {
              if (who === 'dad' || who === '1' || who === 'opponent') {
                triggerCharAnim('opponent', animName);
              } else if (who === 'bf' || who === '0' || who === 'boyfriend' || who === 'player') {
                triggerCharAnim('player', animName);
              } else if (who === 'gf' || who === '2' || who === 'girlfriend') {
                triggerCharAnim('gf', animName);
              } else {
                // Default: play on whichever character has this custom animation
                if (!triggerCharAnim('player', animName) && !triggerCharAnim('opponent', animName)) {
                  triggerCharAnim('gf', animName);
                }
              }
            }
          } else if (evName.includes('change scroll speed')) {
            const mult = parseFloat(ev.value1);
            if (Number.isFinite(mult) && mult > 0.25 && mult < 4) {
              sim.scrollSpeedMult = mult;
            }
          } else if (evName.includes('alt idle')) {
            const who = ev.value1.trim().toLowerCase();
            const suffix = Boolean(ev.value2.trim());
            if (who === 'bf' || who === '0' || who === 'boyfriend' || who === 'player') {
              sim.playerAltIdle = suffix;
            } else if (who === 'gf' || who === '2' || who === 'girlfriend') {
              sim.gfAltIdle = suffix;
            } else {
              sim.oppAltIdle = suffix;
            }
          } else if (evName.includes('hey')) {
            const didPlayer = triggerCharAnim('player', 'hey');
            const didGf = triggerCharAnim('gf', 'cheer');
            if (!didPlayer && !didGf) {
              triggerJudgement('Hey!', '#22c55e');
            }
          }
        }

        const activePlayerRec = assetsRef.current.player?.record || playerChar;
        const activeOppRec = assetsRef.current.opponent?.record || opponentChar;

        // Process opponent auto-play, botplay, sustains, hurt notes, and missed notes
        for (const note of sim.notes) {
          const isHurt = isHurtNoteType(note.noteType);
          if (note.side === 'opponent') {
            if (!note.hit && note.timeMs <= logicTime) {
              note.hit = true;
              if (isHurt) continue;
              sim.oppFlash[note.lane] = now;
              sim.oppAnim = LANE_SING_ANIMS[note.lane];
              sim.oppAnimStart = now;
              const oppSingCfg = activeOppRec?.animations[LANE_SING_ANIMS[note.lane]];
              sim.oppHoldUntil =
                now +
                Math.max(stepMsNow * 2.5, note.sustainMs + (activeOppRec?.singDuration || 4) * stepMsNow) +
                (oppSingCfg?.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS);
            }
          } else {
            // Player side
            if (settings.botplay && !note.hit && !isHurt && note.timeMs <= logicTime) {
              note.hit = true;
              if (note.sustainMs > 40) note.holding = true;
              sim.laneFlash[note.lane] = { type: 'hit', time: now };
              sim.sicks += 1;
              sim.score += 350;
              sim.combo += 1;
              sim.maxCombo = Math.max(sim.maxCombo, sim.combo);
              sim.weightedHitSum += 1;
              sim.totalJudged += 1;
              sim.health = Math.min(2, sim.health + 0.04);
              const plySingCfg = activePlayerRec?.animations[LANE_SING_ANIMS[note.lane]];
              sim.playerAnim = LANE_SING_ANIMS[note.lane];
              sim.playerAnimStart = now;
              sim.playerHoldUntil =
                now +
                Math.max(
                  stepMsNow * 2.5,
                  note.sustainMs + (activePlayerRec?.singDuration || 4) * stepMsNow
                ) +
                (plySingCfg?.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS);
              if (settings.hitsounds) engine?.playHitsound();
            }

            if (note.holding) {
              const endMs = note.timeMs + note.sustainMs;
              const prevProg = note.holdProgressMs;
              note.holdProgressMs = Math.min(note.sustainMs, Math.max(0, logicTime - note.timeMs));
              if (note.holdProgressMs > prevProg) {
                sim.score += (note.holdProgressMs - prevProg) * 0.25;
                sim.health = Math.min(2, sim.health + dtSec * 0.08);
                sim.playerAnim = LANE_SING_ANIMS[note.lane];
                sim.playerHoldUntil = Math.max(sim.playerHoldUntil, now + 180);
              }
              if (logicTime >= endMs) {
                note.holding = false;
              }
            }

            if (!note.hit && !note.missed && logicTime > note.timeMs + WIN_SHIT) {
              if (isHurt) {
                // Skipping a hurt note is rewarded — mark passed without penalty
                note.missed = true;
              } else {
                registerMiss(note.lane, note);
              }
            }
          }
        }

        // Return characters to beat-synced idle (preserving idle-alt and honoring any idle frame timeout)
        if (now > sim.playerHoldUntil && sim.playerAnim !== playerIdleName) {
          sim.playerAnim = playerIdleName;
          sim.playerAnimStart = now;
          sim.playerIdleBeatMs = sim.lastBeatTimeMs;
          const waitMs = getIdleWaitMs(activePlayerAssets, playerIdleName);
          sim.playerIdleHoldUntil = waitMs > 0 ? now + waitMs : 0;
        }
        if (now > sim.oppHoldUntil && sim.oppAnim !== oppIdleName) {
          sim.oppAnim = oppIdleName;
          sim.oppAnimStart = now;
          sim.oppIdleBeatMs = sim.lastBeatTimeMs;
          const waitMs = getIdleWaitMs(activeOppAssets, oppIdleName);
          sim.oppIdleHoldUntil = waitMs > 0 ? now + waitMs : 0;
        }

        // End song once duration passes (plus small buffer)
        if (sim.songTimeMs >= sim.durationMs + 500) {
          finishSong(true);
        }
      } else {
        sim.beatPulse = Math.max(0, sim.beatPulse - dtSec * 4.5);
      }

      // === RENDER ===
      const renderLogicTime = sim.songTimeMs - settings.audioOffsetMs;
      const curBpm = getBpmAtTime(renderLogicTime, timing);
      const isIdleAnim = (a: AnimationName) =>
        a === 'idle' || a === 'idle-alt' || a === 'danceLeft' || a === 'danceRight';
      const playerIdleElapsedSec =
        sim.lastBeat >= 0 ? Math.max(0, (renderLogicTime - sim.playerIdleBeatMs) / 1000) : 0;
      const oppIdleElapsedSec =
        sim.lastBeat >= 0 ? Math.max(0, (renderLogicTime - sim.oppIdleBeatMs) / 1000) : 0;
      const gfIdleElapsedSec =
        sim.lastBeat >= 0 ? Math.max(0, (renderLogicTime - sim.gfIdleBeatMs) / 1000) : 0;
      const beatZoom = 1 + sim.beatPulse * 0.014 + sim.eventCamZoom;
      const shakeActive = now < sim.shakeUntil;
      const shakeX = shakeActive ? (Math.random() - 0.5) * sim.shakeIntensity * 2 : 0;
      const shakeY = shakeActive ? (Math.random() - 0.5) * sim.shakeIntensity * 2 : 0;

      // Clear background
      ctx.fillStyle = stage?.bgTint || '#0d0e12';
      ctx.fillRect(0, 0, w, h);

      // Draw Stage & Characters inside subtle beat-bop & event camera transform
      ctx.save();
      ctx.translate(w / 2 + shakeX, h / 2 + shakeY);
      ctx.scale(beatZoom, beatZoom);
      ctx.translate(-w / 2, -h / 2);

      const { stageImg, player: pAssets, opponent: oAssets, gf: gAssets } = assetsRef.current;
      if (stageImg) {
        const imgAspect = stageImg.width / Math.max(1, stageImg.height);
        const viewAspect = w / Math.max(1, h);
        let drawW = w;
        let drawH = h;
        if (viewAspect > imgAspect) {
          drawH = w / imgAspect;
        } else {
          drawW = h * imgAspect;
        }
        const zoom = stage?.cameraZoom || 1;
        ctx.drawImage(
          stageImg,
          (w - drawW * zoom) / 2,
          (h - drawH * zoom) / 2,
          drawW * zoom,
          drawH * zoom
        );
        ctx.fillStyle = `rgba(10, 12, 16, ${stage?.scrimOpacity ?? 0.35})`;
        ctx.fillRect(0, 0, w, h);
      } else {
        // Minimal dark studio stage grid + floor plane
        const grad = ctx.createRadialGradient(w / 2, h * 0.38, 20, w / 2, h * 0.45, Math.max(w, h) * 0.72);
        grad.addColorStop(0, '#1e2230');
        grad.addColorStop(0.55, '#12141c');
        grad.addColorStop(1, '#090a0e');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);

        const floorY = h * (isPortrait ? 0.46 : stage?.floorYRatio ?? 0.82);
        ctx.strokeStyle = 'rgba(255,255,255,0.06)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, floorY);
        ctx.lineTo(w, floorY);
        ctx.stroke();

        // Subtle perspective grid lines on floor
        ctx.strokeStyle = 'rgba(255,255,255,0.035)';
        for (let i = -5; i <= 5; i++) {
          ctx.beginPath();
          ctx.moveTo(w / 2 + i * (w * 0.08), floorY);
          ctx.lineTo(w / 2 + i * (w * 0.22), h);
          ctx.stroke();
        }
      }

      // Draw Opponent & Player characters
      const charScale = isPortrait
        ? Math.min(w, h) / 680
        : Math.min(w / 1280, h / 720) * 1.15;

      // Draw GF behind Opponent & Player when assigned/detected
      const oppX = isPortrait ? w * 0.26 : w * (stage?.opponentXRatio ?? 0.24);
      const oppY = isPortrait ? h * 0.42 : h * (stage?.opponentYRatio ?? 0.84);
      const plyX = isPortrait ? w * 0.74 : w * (stage?.playerXRatio ?? 0.76);
      const plyY = isPortrait ? h * 0.42 : h * (stage?.playerYRatio ?? 0.84);
      if (gAssets) {
        const gfX = isPortrait ? w * 0.5 : w * (stage?.gfXRatio ?? 0.5);
        const gfY = isPortrait ? h * 0.37 : h * (stage?.gfYRatio ?? 0.78);
        drawCharacter({
          ctx,
          assets: gAssets,
          anim: sim.gfAnim,
          animElapsedSec: isIdleAnim(sim.gfAnim)
            ? gfIdleElapsedSec
            : Math.max(0, (now - sim.gfAnimStart) / 1000),
          x: gfX,
          y: gfY,
          baseScale: charScale * 0.86,
          flipX: false,
          beatBounce: sim.beatPulse,
          fallbackColor: gAssets.record.healthColor || '#ec4899',
          label: gAssets.record.name || 'GF',
        });
      }

      drawCharacter({
        ctx,
        assets: oAssets,
        anim: sim.oppAnim,
        animElapsedSec: isIdleAnim(sim.oppAnim)
          ? oppIdleElapsedSec
          : Math.max(0, (now - sim.oppAnimStart) / 1000),
        x: oppX,
        y: oppY,
        baseScale: charScale,
        flipX: false,
        beatBounce: sim.beatPulse,
        fallbackColor: opponentChar?.healthColor || '#a855f7',
        label: opponentChar?.name || song.chart.player2 || 'Opponent',
      });

      drawCharacter({
        ctx,
        assets: pAssets,
        anim: sim.playerAnim,
        animElapsedSec: isIdleAnim(sim.playerAnim)
          ? playerIdleElapsedSec
          : Math.max(0, (now - sim.playerAnimStart) / 1000),
        x: plyX,
        y: plyY,
        baseScale: charScale,
        flipX: true,
        beatBounce: sim.beatPulse,
        fallbackColor: playerChar?.healthColor || '#06b6d4',
        label: playerChar?.name || song.chart.player1 || 'Player',
      });

      ctx.restore();

      // Subtle dark scrim over lane area for crystal-clear arrow legibility
      const downscroll = settings.downscroll;
      const laneSize = isPortrait
        ? Math.min(82, (w - 32) / 4.15)
        : Math.min(88, Math.max(58, w * 0.068));
      const laneGap = laneSize * 0.1;
      const groupWidth = laneSize * 4 + laneGap * 3;
      const scrollPxPerMs =
        0.45 * Math.max(0.8, (song.speed || 2.2) * sim.scrollSpeedMult) * (isPortrait ? 0.82 : 1) * (h / 720);

      const playerStartX =
        isPortrait || settings.middlescroll
          ? (w - groupWidth) / 2
          : w * 0.74 - groupWidth / 2;
      const oppStartX = w * 0.26 - groupWidth / 2;

      const touchPadH = showTouchPads ? (isPortrait ? 116 : 86) : 0;
      const strumY = downscroll
        ? h - touchPadH - (isPortrait ? 78 : 98)
        : isPortrait
          ? 122
          : 112;

      // Soft translucent track backing behind player strumline
      ctx.fillStyle = 'rgba(10, 12, 18, 0.36)';
      ctx.fillRect(playerStartX - 14, 0, groupWidth + 28, h);
      if (!isPortrait && !settings.middlescroll) {
        ctx.fillStyle = 'rgba(10, 12, 18, 0.22)';
        ctx.fillRect(oppStartX - 10, 0, groupWidth + 20, h);
      }

      // Draw strumline receptors
      const drawReceptorRow = (startX: number, side: 'player' | 'opponent', alpha = 1) => {
        ctx.save();
        ctx.globalAlpha = alpha;
        for (let lane = 0 as NoteLane; lane < 4; lane = (lane + 1) as NoteLane) {
          const cx = startX + lane * (laneSize + laneGap) + laneSize / 2;
          const color = NOTE_COLORS[lane];

          let scale = 1;
          let fill = 'rgba(20, 23, 32, 0.72)';
          let stroke = 'rgba(242, 244, 248, 0.28)';

          if (side === 'player') {
            const flash = sim.laneFlash[lane];
            if (flash && now - flash.time < 120) {
              scale = flash.type === 'hit' ? 1.1 : 0.92;
              fill = flash.type === 'hit' ? color : 'rgba(255,255,255,0.22)';
              stroke = '#ffffff';
            } else if (sim.pressedLanes[lane]) {
              scale = 0.92;
              fill = 'rgba(255,255,255,0.16)';
              stroke = color;
            }
          } else if (now - sim.oppFlash[lane] < 110) {
            scale = 1.07;
            fill = color;
            stroke = '#ffffff';
          }

          drawArrowShape(ctx, lane, cx, strumY, laneSize * scale, fill, stroke, 2.5);
        }
        ctx.restore();
      };

      if (!isPortrait && !settings.middlescroll) {
        drawReceptorRow(oppStartX, 'opponent', 0.65);
      }
      drawReceptorRow(playerStartX, 'player', 1);

      // Draw notes & sustain tails
      const logicTime = sim.songTimeMs - settings.audioOffsetMs;
      const dir = downscroll ? -1 : 1;

      for (const note of sim.notes) {
        if (note.side === 'opponent' && (isPortrait || settings.middlescroll)) continue;
        if (note.hit && note.sustainMs <= 40) continue;
        if (note.hit && !note.holding && logicTime > note.timeMs + note.sustainMs + 80) continue;

        const dtMs = note.timeMs - logicTime;
        const headY = strumY + dtMs * scrollPxPerMs * dir;
        const tailEndY = strumY + (dtMs + note.sustainMs) * scrollPxPerMs * dir;

        // Cull offscreen notes for blistering 60fps performance
        const minY = Math.min(headY, tailEndY);
        const maxY = Math.max(headY, tailEndY);
        if (maxY < -laneSize * 1.5 || minY > h + laneSize * 1.5) continue;

        const startX = note.side === 'player' ? playerStartX : oppStartX;
        const cx = startX + note.lane * (laneSize + laneGap) + laneSize / 2;
        const isHurt = isHurtNoteType(note.noteType);
        const color = isHurt ? '#1a070b' : NOTE_COLORS[note.lane];
        const alpha =
          note.side === 'opponent'
            ? 0.68
            : note.missed && isHurt
              ? 0.45
              : note.missed || note.holdReleasedEarly
                ? 0.35
                : 1;

        ctx.save();
        ctx.globalAlpha = alpha;

        // Sustain tail
        if (note.sustainMs > 30 && !isHurt) {
          const drawStartY = note.holding ? strumY : headY;
          const tailLen = Math.abs(tailEndY - drawStartY);
          if (tailLen > 2) {
            const topY = Math.min(drawStartY, tailEndY);
            const tailW = laneSize * 0.34;
            ctx.fillStyle = color;
            ctx.globalAlpha = alpha * (note.holding ? 0.9 : 0.62);
            ctx.beginPath();
            ctx.roundRect(cx - tailW / 2, topY, tailW, tailLen, tailW / 2);
            ctx.fill();

            ctx.strokeStyle = 'rgba(255,255,255,0.35)';
            ctx.lineWidth = 1.5;
            ctx.stroke();
            ctx.globalAlpha = alpha;
          }
        }

        // Note head (hurt notes get obsidian core + pulsing crimson border + X mark)
        if (!note.hit) {
          if (isHurt) {
            drawArrowShape(ctx, note.lane, cx, headY, laneSize * 1.04, '#1a070b', '#ff2a3c', 3.4);
            const xSize = laneSize * 0.16;
            ctx.strokeStyle = '#ff6b78';
            ctx.lineWidth = 2.6;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(cx - xSize, headY - xSize);
            ctx.lineTo(cx + xSize, headY + xSize);
            ctx.moveTo(cx + xSize, headY - xSize);
            ctx.lineTo(cx - xSize, headY + xSize);
            ctx.stroke();
          } else {
            drawArrowShape(ctx, note.lane, cx, headY, laneSize, color, '#f8fafc', 2.4);
          }
        }

        ctx.restore();
      }

      // Draw mobile touch hitpads along bottom
      sim.touchPadRects = [];
      if (showTouchPads) {
        const padGap = 8;
        const padMargin = 10;
        const padW = (w - padMargin * 2 - padGap * 3) / 4;
        const padY = h - touchPadH - 8;

        for (let lane = 0 as NoteLane; lane < 4; lane = (lane + 1) as NoteLane) {
          const px = padMargin + lane * (padW + padGap);
          sim.touchPadRects.push({ lane, x: px, y: padY, w: padW, h: touchPadH });
          const pressed = sim.pressedLanes[lane];
          const color = NOTE_COLORS[lane];

          ctx.save();
          ctx.fillStyle = pressed ? `${color}4d` : 'rgba(21, 23, 30, 0.78)';
          ctx.strokeStyle = pressed ? color : 'rgba(255, 255, 255, 0.18)';
          ctx.lineWidth = pressed ? 2.5 : 1.5;
          ctx.beginPath();
          ctx.roundRect(px, padY, padW, touchPadH, 14);
          ctx.fill();
          ctx.stroke();

          drawArrowShape(
            ctx,
            lane,
            px + padW / 2,
            padY + touchPadH / 2 - 6,
            Math.min(44, padW * 0.48),
            pressed ? color : 'rgba(255,255,255,0.16)',
            pressed ? '#ffffff' : color,
            2
          );

          ctx.font = '500 11px "DM Sans", sans-serif';
          ctx.fillStyle = pressed ? '#ffffff' : 'rgba(242,244,248,0.65)';
          ctx.textAlign = 'center';
          ctx.fillText(NOTE_LABELS[lane], px + padW / 2, padY + touchPadH - 12);
          ctx.restore();
        }
      }

      // Draw Judgement & Combo Popup
      if (sim.judgement) {
        const ageMs = now - sim.judgement.createdAt;
        if (ageMs < 560) {
          const progress = ageMs / 560;
          const fade = Math.max(0, 1 - progress * progress);
          const popScale = ageMs < 90 ? 1 + (1 - ageMs / 90) * 0.22 : 1;
          const jy = (isPortrait ? h * 0.34 : h * 0.44) - progress * 24;

          ctx.save();
          ctx.globalAlpha = fade;
          ctx.translate(w / 2, jy);
          ctx.scale(popScale, popScale);
          ctx.font = '700 32px "Bricolage Grotesque", sans-serif';
          ctx.textAlign = 'center';
          ctx.fillStyle = '#000000';
          ctx.fillText(sim.judgement.label, 2, 2);
          ctx.fillStyle = sim.judgement.color;
          ctx.fillText(sim.judgement.label, 0, 0);

          if (sim.combo > 1) {
            ctx.font = '600 16px "JetBrains Mono", monospace';
            ctx.fillStyle = '#f2f4f8';
            ctx.fillText(`${sim.combo} combo`, 0, 24);
          } else if (sim.judgement.sub) {
            ctx.font = '500 12px "JetBrains Mono", monospace';
            ctx.fillStyle = 'rgba(242,244,248,0.75)';
            ctx.fillText(sim.judgement.sub, 0, 22);
          }
          ctx.restore();
        }
      }

      // === HUD: Health Bar, Icons, Song Progress, Score/Accuracy ===
      const barY = downscroll ? (isPortrait ? 72 : 80) : h - touchPadH - (isPortrait ? 54 : 68);
      const barW = Math.min(580, w - 48);
      const barH = isPortrait ? 14 : 18;
      const barX = (w - barW) / 2;
      const hpRatio = Math.max(0, Math.min(1, sim.health / 2)); // 0 = opp wins, 1 = player wins

      // Health track (opponent left, player right)
      ctx.save();
      ctx.fillStyle = opponentChar?.healthColor || '#a855f7';
      ctx.beginPath();
      ctx.roundRect(barX, barY, barW, barH, barH / 2);
      ctx.fill();

      ctx.fillStyle = playerChar?.healthColor || '#06b6d4';
      const playerFillW = barW * hpRatio;
      if (playerFillW > 0) {
        ctx.beginPath();
        ctx.roundRect(barX + (barW - playerFillW), barY, playerFillW, barH, barH / 2);
        ctx.fill();
      }
      ctx.strokeStyle = 'rgba(13, 14, 18, 0.92)';
      ctx.lineWidth = isPortrait ? 3 : 4;
      ctx.beginPath();
      ctx.roundRect(barX, barY, barW, barH, barH / 2);
      ctx.stroke();

      // Beat-bouncing FNF-proportioned icon markers at health seam
      const seamX = barX + barW * (1 - hpRatio);
      const iconSize = isPortrait ? 68 : 96;
      const iconOffset = iconSize * 0.44;
      const iconPulse = 1 + sim.beatPulse * 0.14;
      const drawBadgeIcon = (
        cx: number,
        color: string,
        labelChar: string,
        img: HTMLImageElement | null,
        winImg: HTMLImageElement | null,
        flipIcon: boolean,
        isLosing: boolean,
        isWinning: boolean
      ) => {
        ctx.save();
        ctx.translate(cx, barY + barH / 2);
        ctx.scale(flipIcon ? -iconPulse : iconPulse, iconPulse);
        const activeImg = isWinning && winImg ? winImg : img;
        if (activeImg) {
          const isTriple = activeImg.width > activeImg.height * 2.4;
          const isDual = !isTriple && activeImg.width > activeImg.height * 1.4;
          const sw = isTriple ? activeImg.width / 3 : isDual ? activeImg.width / 2 : activeImg.width;
          const sh = activeImg.height;
          let sx = 0;
          if (isTriple) {
            sx = isLosing ? sw : isWinning ? sw * 2 : 0;
          } else if (isDual && isLosing && !(isWinning && winImg)) {
            sx = sw;
          }
          const aspect = sw / Math.max(1, sh);
          let dw = iconSize;
          let dh = iconSize;
          if (aspect > 1) {
            dh = iconSize / aspect;
          } else if (aspect < 1) {
            dw = iconSize * aspect;
          }
          ctx.drawImage(activeImg, sx, 0, sw, sh, -dw / 2, -dh / 2, dw, dh);
        } else {
          const badgeR = isPortrait ? 24 : 30;
          ctx.fillStyle = '#15171e';
          ctx.strokeStyle = isWinning ? '#22c55e' : color;
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(0, 0, badgeR, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.scale(flipIcon ? -1 : 1, 1);
          ctx.font = `700 ${isPortrait ? 18 : 22}px "Bricolage Grotesque", sans-serif`;
          ctx.fillStyle = '#f2f4f8';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(labelChar, 0, 1);
        }
        ctx.restore();
      };

      // Opponent on left (faces right by default), Player on right (flipped to face opponent's side)
      const activeOppRec = oAssets?.record || opponentChar;
      const activePlyRec = pAssets?.record || playerChar;
      const oppFlip = Boolean(activeOppRec?.iconFlipX);
      const plyFlip = !Boolean(activePlyRec?.iconFlipX);
      drawBadgeIcon(
        seamX - iconOffset,
        activeOppRec?.healthColor || '#a855f7',
        (activeOppRec?.name || 'O')[0].toUpperCase(),
        oAssets?.iconImage || null,
        oAssets?.winIconImage || null,
        oppFlip,
        hpRatio >= 0.8,
        hpRatio <= 0.2
      );
      drawBadgeIcon(
        seamX + iconOffset,
        activePlyRec?.healthColor || '#06b6d4',
        (activePlyRec?.name || 'P')[0].toUpperCase(),
        pAssets?.iconImage || null,
        pAssets?.winIconImage || null,
        plyFlip,
        hpRatio <= 0.2,
        hpRatio >= 0.8
      );

      // Stats line under health bar
      const acc =
        sim.totalJudged > 0 ? Math.min(100, (sim.weightedHitSum / sim.totalJudged) * 100) : 100;
      const hpPct = Math.round(hpRatio * 100);
      const hudText = settings.botplay
        ? `BOTPLAY · Score ${Math.round(sim.score)} · HP ${hpPct}%`
        : `Score ${Math.round(sim.score)} · Misses ${sim.misses} · ${acc.toFixed(1)}% · HP ${hpPct}%`;

      ctx.font = '500 12px "JetBrains Mono", monospace';
      ctx.fillStyle = '#f2f4f8';
      ctx.textAlign = 'center';
      ctx.fillText(hudText, w / 2, barY + barH + (isPortrait ? 28 : 34));

      // Top progress line
      const progW = Math.min(360, w - 160);
      const progX = (w - progW) / 2;
      const progRatio = Math.max(0, Math.min(1, sim.songTimeMs / Math.max(1, sim.durationMs)));
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.beginPath();
      ctx.roundRect(progX, 20, progW, 5, 3);
      ctx.fill();
      ctx.fillStyle = '#ff4655';
      ctx.beginPath();
      ctx.roundRect(progX, 20, progW * progRatio, 5, 3);
      ctx.fill();

      ctx.font = '500 11px "JetBrains Mono", monospace';
      ctx.fillStyle = 'rgba(242,244,248,0.82)';
      ctx.textAlign = 'center';
      ctx.fillText(
        `${song.title} · ${formatTimeMs(sim.songTimeMs)} / ${formatTimeMs(sim.durationMs)} · ${Math.round(curBpm)} BPM`,
        w / 2,
        40
      );

      // Optional event / hurt flash overlay
      if (sim.flashAlpha > 0.01) {
        ctx.save();
        ctx.globalAlpha = sim.flashAlpha;
        ctx.fillStyle = sim.flashColor;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }

      ctx.restore();

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, showTouchPads, settings, song, playerChar, opponentChar, gfChar, stage, timing]);

  return (
    <div className="fixed inset-0 z-50 bg-[#0d0e12] text-[#f2f4f8] overflow-hidden select-none">
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUpOrCancel}
        onPointerCancel={handlePointerUpOrCancel}
        onPointerLeave={handlePointerUpOrCancel}
        className="block w-full h-full touch-canvas"
      />

      {/* Minimal top-left back + top-right pause */}
      <div className="absolute top-3 left-3 right-3 flex items-center justify-between pointer-events-none">
        <button
          onClick={onExit}
          className="pointer-events-auto min-h-[44px] min-w-[44px] px-3 flex items-center gap-2 rounded-lg bg-[#15171e]/80 border border-[#272b36] text-sm font-medium text-[#f2f4f8] hover:bg-[#1c1f29] transition-colors backdrop-blur-sm whitespace-nowrap shrink-0"
          aria-label="Exit song"
        >
          <ArrowLeft className="w-4 h-4" />
          <span className="hidden sm:inline">Back</span>
        </button>

        <div className="flex items-center gap-2 pointer-events-auto">
          {onEditChart && (
            <button
              onClick={onEditChart}
              className="min-h-[44px] px-3 flex items-center gap-1.5 rounded-lg bg-[#15171e]/80 border border-[#272b36] text-sm font-medium text-[#f2f4f8] hover:bg-[#1c1f29] transition-colors backdrop-blur-sm whitespace-nowrap shrink-0"
            >
              <SlidersHorizontal className="w-4 h-4" />
              <span className="hidden sm:inline">Chart</span>
            </button>
          )}
          <button
            onClick={togglePause}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg bg-[#15171e]/80 border border-[#272b36] text-[#f2f4f8] hover:bg-[#1c1f29] transition-colors backdrop-blur-sm"
            aria-label={paused ? 'Resume' : 'Pause'}
          >
            {paused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Loading overlay */}
      {loading && (
        <div className="absolute inset-0 bg-[#0d0e12] flex flex-col items-center justify-center gap-3">
          <div className="w-8 h-8 rounded-full border-2 border-[#272b36] border-t-[#ff4655] animate-spin" />
          <p className="text-sm text-[#939aab]">Loading audio &amp; stage assets...</p>
        </div>
      )}

      {/* Countdown */}
      {!loading && countdownText && !paused && !result && (
        <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
          <span className="font-display text-7xl sm:text-8xl font-bold text-[#f2f4f8] drop-shadow-[0_4px_24px_rgba(0,0,0,0.85)] tabular-nums">
            {countdownText}
          </span>
        </div>
      )}

      {/* Pause Overlay */}
      {paused && !result && (
        <div className="absolute inset-0 bg-[#0d0e12]/75 backdrop-blur-sm flex items-center justify-center p-6">
          <div className="w-full max-w-sm rounded-2xl bg-[#15171e] border border-[#272b36] p-6 space-y-5">
            <div>
              <h2 className="font-display text-2xl font-bold tracking-tight">Paused</h2>
              <p className="text-sm text-[#939aab] mt-1">
                {song.title} · {song.difficulty}
              </p>
            </div>
            <div className="flex flex-col gap-2.5">
              <button
                onClick={togglePause}
                className="w-full min-h-[44px] py-2.5 px-4 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
              >
                <Play className="w-4 h-4" />
                Resume
              </button>
              <button
                onClick={() => resetAndStart(startTimeMs)}
                className="w-full min-h-[44px] py-2.5 px-4 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-[#f2f4f8] text-sm font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
              >
                <RotateCcw className="w-4 h-4" />
                Restart Song
              </button>
              {onEditChart && (
                <button
                  onClick={onEditChart}
                  className="w-full min-h-[44px] py-2.5 px-4 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-[#f2f4f8] text-sm font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
                >
                  <SlidersHorizontal className="w-4 h-4" />
                  Open Chart Editor
                </button>
              )}
              <button
                onClick={onExit}
                className="w-full min-h-[44px] py-2.5 px-4 rounded-lg text-[#939aab] hover:text-[#f2f4f8] text-sm font-medium transition-colors whitespace-nowrap"
              >
                Exit to Studio
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Round Summary / Game Over Modal */}
      {result && (
        <div className="absolute inset-0 bg-[#0d0e12]/80 backdrop-blur-sm flex items-center justify-center p-6">
          <div className="w-full max-w-md rounded-2xl bg-[#15171e] border border-[#272b36] p-6 space-y-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-medium text-[#939aab]">
                  {result.cleared ? 'Song Complete' : 'Track Failed'} · {song.difficulty}
                </p>
                <h2 className="font-display text-2xl sm:text-3xl font-bold mt-1">
                  {result.songTitle}
                </h2>
              </div>
              <div className="text-right shrink-0">
                <div className="font-display text-4xl font-bold text-[#ff4655] leading-none">
                  {result.rating}
                </div>
                <div className="font-mono text-xs text-[#939aab] mt-1 tabular-nums">
                  {result.accuracy.toFixed(1)}%
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-x-6 gap-y-3 py-4 border-y border-[#272b36] text-sm">
              <div className="flex justify-between">
                <span className="text-[#939aab]">Score</span>
                <span className="font-mono tabular-nums font-medium">{result.score}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#939aab]">Max Combo</span>
                <span className="font-mono tabular-nums font-medium">{result.maxCombo}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#939aab]">Sick</span>
                <span className="font-mono tabular-nums text-[#22c55e]">{result.sicks}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#939aab]">Good</span>
                <span className="font-mono tabular-nums text-[#06b6d4]">{result.goods}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#939aab]">Bad / Shit</span>
                <span className="font-mono tabular-nums text-[#f59e0b]">
                  {result.bads + result.shits}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#939aab]">Misses</span>
                <span className="font-mono tabular-nums text-[#f43f5e]">{result.misses}</span>
              </div>
            </div>

            {result.botplay && (
              <p className="text-xs text-[#939aab]">Played with Botplay preview enabled.</p>
            )}

            <div className="flex flex-col sm:flex-row gap-2.5">
              <button
                onClick={() => resetAndStart(0)}
                className="flex-1 min-h-[44px] py-2.5 px-4 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
              >
                <RotateCcw className="w-4 h-4" />
                Play Again
              </button>
              {onEditChart && (
                <button
                  onClick={onEditChart}
                  className="flex-1 min-h-[44px] py-2.5 px-4 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-[#f2f4f8] text-sm font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
                >
                  <SlidersHorizontal className="w-4 h-4" />
                  Edit Chart
                </button>
              )}
              <button
                onClick={onExit}
                className="min-h-[44px] py-2.5 px-4 rounded-lg text-[#939aab] hover:text-[#f2f4f8] text-sm font-medium transition-colors whitespace-nowrap"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
