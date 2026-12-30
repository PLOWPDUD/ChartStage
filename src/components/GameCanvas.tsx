import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, RotateCcw, SlidersHorizontal, ArrowLeft, FastForward, Volume2 } from 'lucide-react';
import {
  AnimationName,
  CharacterRecord,
  ChartNote,
  DEFAULT_HOLD_TIMEOUT_MS,
  DialogueCharacterRecord,
  DialogueConfig,
  DialogueLine,
  FnfEvent,
  ModImageRecord,
  ModVideoRecord,
  NOTE_COLORS,
  NOTE_LABELS,
  NoteLane,
  PlayResult,
  PlayerSettings,
  ScriptRecord,
  SongRecord,
  StageRecord,
} from '../types/fnf';
import {
  buildTimingMap,
  flattenChartNotes,
  formatTimeMs,
  getBpmAtTime,
  getFramesForAnimation,
  getRatingFromAccuracy,
  isGfDuetNoteType,
  isHurtNoteType,
  stepToTime,
  timeToStep,
} from '../lib/fnfParser';
import { slugifySimple } from '../lib/scriptParser';
import { RhythmAudioEngine } from '../lib/audioEngine';
import {
  drawCharacter,
  LoadedCharacterAssets,
  loadCharacterAssets,
} from '../lib/spriteRenderer';
import {
  downscaleImageIfNeeded,
  drawCachedArrow,
  getMaxStageTextureDim,
  getOptimalCanvasDpr,
} from '../lib/perf';
import { getAsset, getAssetObjectUrl, savePersonalBest } from '../lib/storage';
import {
  drawSparrowIconFrame,
  loadCustomNoteSkin,
  loadCustomNoteSplashes,
  LoadedNoteSkin,
  LoadedNoteSplashes,
} from '../lib/noteSkin';
import {
  buildImageLookupMap,
  drawLuaSpriteObject,
  LoadedLuaScriptInput,
  LuaCharModifier,
  LuaHostBridge,
  LuaHudModifier,
  LuaImageLookupEntry,
  LuaStrumState,
  PsychLuaRuntime,
} from '../lib/luaEngine';
import { computeStageBgRect } from '../lib/stageTemplate';
import { playDialogueBlip } from '../lib/dialogueHelper';
import { DialogueStageView } from './DialogueStageView';

interface GameCanvasProps {
  modId?: string;
  song: SongRecord;
  playerChar?: CharacterRecord;
  opponentChar?: CharacterRecord;
  gfChar?: CharacterRecord;
  modCharacters?: CharacterRecord[];
  modStages?: StageRecord[];
  modImages?: ModImageRecord[];
  modVideos?: ModVideoRecord[];
  modScripts?: ScriptRecord[];
  modDialogues?: DialogueConfig[];
  modDialogueCharacters?: DialogueCharacterRecord[];
  stage?: StageRecord;
  noteSkinAssetId?: string;
  noteSkinXmlAssetId?: string;
  noteSplashAssetId?: string;
  noteSplashXmlAssetId?: string;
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

interface NoteSplashEffect {
  lane: NoteLane;
  createdAt: number;
  seed: number;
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

const createDefaultLuaCharMod = (): LuaCharModifier => ({
  offsetX: 0,
  offsetY: 0,
  alpha: 1,
  visible: true,
  angle: 0,
  scaleX: 1,
  scaleY: 1,
});

const createDefaultLuaHudMod = (): LuaHudModifier => ({
  zoom: 1,
  alpha: 1,
  visible: true,
  angle: 0,
  x: 0,
  y: 0,
  healthBarAlpha: 1,
  healthBarVisible: true,
  scoreTxtAlpha: 1,
  scoreTxtVisible: true,
  timeBarAlpha: 1,
  timeBarVisible: true,
  iconP1Alpha: 1,
  iconP1Visible: true,
  iconP1ScaleX: 1,
  iconP1ScaleY: 1,
  iconP1Angle: 0,
  iconP2Alpha: 1,
  iconP2Visible: true,
  iconP2ScaleX: 1,
  iconP2ScaleY: 1,
  iconP2Angle: 0,
});

const createInitialLuaStrums = (downscroll: boolean, middlescroll: boolean): LuaStrumState[] => {
  const oppX = [92, 204, 316, 428];
  const plyX = middlescroll ? [412, 524, 636, 748] : [732, 844, 956, 1068];
  const defY = downscroll ? 570 : 50;
  return [
    ...oppX.map((x) => ({ x, y: defY, defaultX: x, defaultY: defY, alpha: 1, angle: 0, scaleX: 1, scaleY: 1, direction: 90 })),
    ...plyX.map((x) => ({ x, y: defY, defaultX: x, defaultY: defY, alpha: 1, angle: 0, scaleX: 1, scaleY: 1, direction: 90 })),
  ];
};

const normalizeLuaKeyName = (e: KeyboardEvent): string => {
  const code = e.code;
  if (code.startsWith('Key')) return code.slice(3).toUpperCase();
  if (code.startsWith('Digit')) {
    const map: Record<string, string> = {
      '0': 'ZERO',
      '1': 'ONE',
      '2': 'TWO',
      '3': 'THREE',
      '4': 'FOUR',
      '5': 'FIVE',
      '6': 'SIX',
      '7': 'SEVEN',
      '8': 'EIGHT',
      '9': 'NINE',
    };
    return map[code.slice(5)] || code.slice(5);
  }
  if (code === 'Space') return 'SPACE';
  if (code === 'ShiftLeft' || code === 'ShiftRight') return 'SHIFT';
  if (code === 'ControlLeft' || code === 'ControlRight') return 'CONTROL';
  if (code === 'ArrowLeft') return 'LEFT';
  if (code === 'ArrowDown') return 'DOWN';
  if (code === 'ArrowUp') return 'UP';
  if (code === 'ArrowRight') return 'RIGHT';
  if (code === 'Enter') return 'ENTER';
  if (code === 'Escape') return 'ESCAPE';
  return (e.key || code).toUpperCase();
};

export const GameCanvas: React.FC<GameCanvasProps> = ({
  modId,
  song,
  playerChar,
  opponentChar,
  gfChar,
  modCharacters,
  modStages,
  modImages,
  modVideos,
  modScripts,
  modDialogues,
  modDialogueCharacters,
  stage,
  noteSkinAssetId,
  noteSkinXmlAssetId,
  noteSplashAssetId,
  noteSplashXmlAssetId,
  settings,
  startTimeMs = 0,
  onExit,
  onEditChart,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const safeBottomProbeRef = useRef<HTMLDivElement | null>(null);
  const canvasMetricsRef = useRef({
    w: typeof window !== 'undefined' ? window.innerWidth : 800,
    h: typeof window !== 'undefined' ? window.innerHeight : 600,
    dpr: getOptimalCanvasDpr(settings.performanceMode),
    safeBottom: 0,
  });
  const engineRef = useRef<RhythmAudioEngine | null>(null);
  const luaRuntimeRef = useRef<PsychLuaRuntime | null>(null);
  const loadedLuaScriptsRef = useRef<LoadedLuaScriptInput[]>([]);
  const eventDepthRef = useRef(0);
  const rafRef = useRef<number>(0);
  const cutsceneVideoRef = useRef<HTMLVideoElement | null>(null);
  const cutsceneHookPhaseRef = useRef<'none' | 'countdown' | 'endSong'>('none');
  const cutscenePendingStartMsRef = useRef<number>(startTimeMs);

  const [loading, setLoading] = useState(true);
  const [paused, setPaused] = useState(false);
  const [result, setResult] = useState<PlayResult | null>(null);
  const [isNewBest, setIsNewBest] = useState(false);
  const [countdownText, setCountdownText] = useState<string | null>(null);
  const [countdownKey, setCountdownKey] = useState(0);
  const [isTouchDevice, setIsTouchDevice] = useState(false);
  const [activeCutscene, setActiveCutscene] = useState<{
    url: string;
    title: string;
    canSkip: boolean;
    forMidSong: boolean;
    shouldLoop: boolean;
    autoplayBlocked?: boolean;
  } | null>(null);
  const [activeDialogue, setActiveDialogue] = useState<{
    config: DialogueConfig;
    lineIndex: number;
    displayedText: string;
    typing: boolean;
    boxType: 'normal' | 'pixel';
  } | null>(null);
  const activeDialogueRef = useRef(activeDialogue);
  activeDialogueRef.current = activeDialogue;
  const lastDialogueBlipRef = useRef(0);

  useEffect(() => {
    if (!activeDialogue) return;
    const currentLine = activeDialogue.config.lines[activeDialogue.lineIndex];
    if (!currentLine || !activeDialogue.typing) return;

    const fullText = currentLine.text || '';
    const charIdx = activeDialogue.displayedText.length;
    if (charIdx >= fullText.length) {
      setActiveDialogue((prev) => (prev ? { ...prev, typing: false } : null));
      return;
    }

    const speedSec =
      typeof currentLine.speed === 'number' && Number.isFinite(currentLine.speed)
        ? Math.max(0, currentLine.speed)
        : 0.05;

    if (speedSec === 0) {
      setActiveDialogue((prev) => (prev ? { ...prev, displayedText: fullText, typing: false } : null));
      return;
    }

    const timer = window.setTimeout(() => {
      const nextChar = fullText[charIdx];
      if (nextChar && !/\s/.test(nextChar)) {
        const now = performance.now();
        if (now - lastDialogueBlipRef.current >= 36) {
          lastDialogueBlipRef.current = now;
          playDialogueBlip({
            sound: currentLine.sound,
            boxType: activeDialogue.boxType,
            boxState: currentLine.boxState,
            portrait: currentLine.portrait,
          });
        }
      }
      setActiveDialogue((prev) => {
        if (!prev) return null;
        const nextText = fullText.slice(0, charIdx + 1);
        return {
          ...prev,
          displayedText: nextText,
          typing: nextText.length < fullText.length,
        };
      });
    }, Math.max(8, Math.round(speedSec * 1000)));

    return () => window.clearTimeout(timer);
  }, [activeDialogue]);

  const advanceDialogue = () => {
    const dlg = activeDialogueRef.current;
    if (!dlg) return;
    const currentLine = dlg.config.lines[dlg.lineIndex];
    if (dlg.typing && currentLine) {
      setActiveDialogue({
        ...dlg,
        displayedText: currentLine.text,
        typing: false,
      });
      return;
    }

    playDialogueBlip({
      sound: currentLine?.sound,
      boxType: dlg.boxType,
      isAdvance: true,
    });

    const nextIdx = dlg.lineIndex + 1;
    if (nextIdx < dlg.config.lines.length) {
      setActiveDialogue({
        ...dlg,
        lineIndex: nextIdx,
        displayedText: '',
        typing: true,
      });
    } else {
      setActiveDialogue(null);
      beginCountdownOrPlay(0);
    }
  };

  const skipDialogue = () => {
    setActiveDialogue(null);
    beginCountdownOrPlay(0);
  };

  const assetsRef = useRef<{
    player: LoadedCharacterAssets | null;
    opponent: LoadedCharacterAssets | null;
    gf: LoadedCharacterAssets | null;
    basePlayer: LoadedCharacterAssets | null;
    baseOpponent: LoadedCharacterAssets | null;
    baseGf: LoadedCharacterAssets | null;
    byName: Map<string, LoadedCharacterAssets>;
    stageImg: HTMLImageElement | HTMLCanvasElement | null;
    baseStageImg: HTMLImageElement | HTMLCanvasElement | null;
    rawStageImg: HTMLImageElement | null;
    rawBaseStageImg: HTMLImageElement | null;
    baseStage: StageRecord | undefined;
    stagesByName: Map<
      string,
      { stage: StageRecord; img: HTMLImageElement | HTMLCanvasElement | null; rawImg: HTMLImageElement | null }
    >;
    imagesByKey: Map<string, HTMLImageElement>;
    luaImageMap: Map<string, LuaImageLookupEntry>;
    videosByKey: Map<string, { url: string; fileName: string; name: string; path: string }>;
    allVideos: Array<{ url: string; fileName: string; name: string; path: string }>;
    noteSkin: LoadedNoteSkin | null;
    noteSplashes: LoadedNoteSplashes | null;
  }>({
    player: null,
    opponent: null,
    gf: null,
    basePlayer: null,
    baseOpponent: null,
    baseGf: null,
    byName: new Map(),
    stageImg: null,
    baseStageImg: null,
    rawStageImg: null,
    rawBaseStageImg: null,
    baseStage: undefined,
    stagesByName: new Map(),
    imagesByKey: new Map(),
    luaImageMap: new Map(),
    videosByKey: new Map(),
    allVideos: [],
    noteSkin: null,
    noteSplashes: null,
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
    countdownBeatMs: 480,
    countdownMs: 0,
    songTimeMs: startTimeMs,
    durationMs: song.durationMs || 60000,
    notes: [] as ActiveNoteState[],
    events: [] as Array<FnfEvent & { fired: boolean }>,
    splashes: [] as NoteSplashEffect[],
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
    baseEventZoom: 1,
    targetCamZoom: 1,
    camFollowX: 0,
    camFollowY: 0,
    targetCamFollowX: 0,
    targetCamFollowY: 0,
    stageCameraX: 0,
    stageCameraY: 0,
    cameraSpeed: 1,
    camOffsetBoyfriend: [0, 0] as [number, number],
    camOffsetOpponent: [0, 0] as [number, number],
    camOffsetGf: [0, 0] as [number, number],
    scrollSpeedMult: 1,
    playerAltIdle: false,
    oppAltIdle: false,
    gfAltIdle: false,
    shakeUntil: 0,
    shakeIntensity: 0,
    flashAlpha: 0,
    flashColor: '#ffffff',
    flashDecay: 1.9,
    fadeAlpha: 0,
    fadeTarget: 0,
    fadeSpeed: 1,
    fadeColor: '#000000',
    fadeLayer: 'all' as 'all' | 'game',
    hudAlpha: 1,
    targetHudAlpha: 1,
    hudFadeSpeed: 4,
    barsRatio: 0,
    targetBarsRatio: 0,
    subtitle: '' as string,
    subtitleUntil: 0,
    gfSpeedMult: 1,
    activeStage: undefined as StageRecord | undefined,
    popupImages: [] as Array<{
      img: HTMLImageElement;
      createdAt: number;
      durationMs: number;
      fadeOutMs: number;
      scale: number;
      alpha: number;
    }>,
    judgement: null as JudgementPopup | null,
    activePointers: new Map<number, NoteLane>(),
    touchPadRects: [] as Array<{ lane: NoteLane; x: number; y: number; w: number; h: number }>,
    keyMap: new Map<string, NoteLane>(),
    lastTickStep: -1,
    lastStep: -1,
    lastSection: -1,
    noteScanStart: 0,
    camZooming: true,
    camZoomingMult: 1,
    luaStrums: createInitialLuaStrums(settings.downscroll, settings.middlescroll),
    luaChars: {
      boyfriend: createDefaultLuaCharMod(),
      dad: createDefaultLuaCharMod(),
      gf: createDefaultLuaCharMod(),
    },
    luaHud: createDefaultLuaHudMod(),
    luaCamGame: { zoom: 1, alpha: 1, visible: true, angle: 0, x: 0, y: 0 },
    luaCamOther: { zoom: 1, alpha: 1, visible: true, angle: 0 },
    keysPressed: new Set<string>(),
    keysJustPressed: new Set<string>(),
    cutsceneWaitMode: 'none' as 'none' | 'countdown' | 'midSong' | 'endSong',
    seenCutscene: false,
    seenDialogue: false,
    endCutsceneHandled: false,
  });

  const findVideoAsset = (rawName: string) => {
    const clean = rawName
      .trim()
      .toLowerCase()
      .replace(/\\/g, '/')
      .replace(/^(\.\/)?(?:mods\/[^/]+\/)?videos\//, '');
    if (!clean) return null;
    const noExt = clean.replace(/\.(mp4|m4v|webm|mov)$/i, '');
    const stem = noExt.split('/').pop() || noExt;
    const compact = stem.replace(/[^a-z0-9]/g, '');
    const map = assetsRef.current.videosByKey;
    const direct =
      map.get(clean) ||
      map.get(noExt) ||
      map.get(stem) ||
      map.get(`videos/${noExt}`) ||
      (compact ? map.get(`__compact:${compact}`) : undefined);
    if (direct) return direct;
    for (const vid of assetsRef.current.allVideos) {
      const vidCompact = vid.name.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (
        compact &&
        vidCompact &&
        (vidCompact.includes(compact) || compact.includes(vidCompact))
      ) {
        return vid;
      }
    }
    return null;
  };

  const triggerCutsceneVideo = (
    videoName: string,
    canSkip = true,
    forMidSong = false,
    shouldLoop = false
  ): boolean => {
    const entry = findVideoAsset(videoName);
    if (!entry) {
      console.debug('[Cutscene] Video not found in videos/ folder:', videoName);
      return false;
    }
    const sim = simRef.current;
    const waitMode: 'none' | 'countdown' | 'midSong' | 'endSong' =
      cutsceneHookPhaseRef.current === 'endSong'
        ? 'endSong'
        : cutsceneHookPhaseRef.current === 'countdown'
          ? 'countdown'
          : !forMidSong
            ? 'midSong'
            : 'none';
    sim.cutsceneWaitMode = waitMode;
    if (waitMode === 'midSong') {
      sim.paused = true;
      sim.songTimeMs = engineRef.current?.pause() ?? sim.songTimeMs;
    }
    setActiveCutscene({
      url: entry.url,
      title: entry.fileName,
      canSkip,
      forMidSong,
      shouldLoop,
      autoplayBlocked: false,
    });
    return true;
  };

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

  const findLoadedCharByName = (rawName: string) => {
    const target = rawName.trim().toLowerCase();
    if (!target) return undefined;
    const exact = assetsRef.current.byName.get(target);
    if (exact) return exact;
    for (const [k, val] of assetsRef.current.byName.entries()) {
      if (k === target || k.includes(target) || target.includes(k)) return val;
    }
    return undefined;
  };

  const triggerCharAnim = (side: 'player' | 'opponent' | 'gf', animName: string) => {
    const now = performance.now();
    const sim = simRef.current;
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

  const playLuaSoundEffect = (rawName: string, volume = 0.8) => {
    const engine = engineRef.current;
    if (!engine) return;
    const vol = Math.max(0, Math.min(1, volume));
    if (vol <= 0.01) return;
    try {
      const ctx = engine.ensureContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const lower = rawName.toLowerCase();
      if (lower.includes('miss') || lower.includes('bad') || lower.includes('hurt')) {
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(210, ctx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(95, ctx.currentTime + 0.14);
      } else if (lower.includes('confirm') || lower.includes('cheer') || lower.includes('hey')) {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(580, ctx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(920, ctx.currentTime + 0.11);
      } else if (lower.includes('cancel') || lower.includes('back')) {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(480, ctx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(240, ctx.currentTime + 0.09);
      } else {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(760, ctx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(420, ctx.currentTime + 0.06);
      }
      gain.gain.setValueAtTime(vol * 0.16, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.15);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.16);
    } catch {
      // ignore audio lock
    }
  };

  const executeChartEvent = (evNameRaw: string, v1Raw: string, v2Raw: string, timeMs: number) => {
    const sim = simRef.current;
    const now = performance.now();
    const evName = evNameRaw.toLowerCase().trim();
    const evCompact = evName.replace(/[\s_-]+/g, '');
    const v1 = v1Raw.trim();
    const v2 = v2Raw.trim();

    if (eventDepthRef.current < 8) {
      eventDepthRef.current++;
      try {
        luaRuntimeRef.current?.callHook('onEvent', [evNameRaw, v1, v2, timeMs]);
      } finally {
        eventDepthRef.current--;
      }
    }

    const NAMED_COLORS: Record<string, string> = {
      black: '#000000',
      white: '#ffffff',
      red: '#ef4444',
      crimson: '#ff2a3c',
      blue: '#3b82f6',
      cyan: '#06b6d4',
      green: '#22c55e',
      lime: '#84cc16',
      yellow: '#facc15',
      orange: '#f97316',
      purple: '#a855f7',
      magenta: '#d946ef',
      pink: '#ec4899',
    };
    const parseEventColor = (raw: string, fallback: string): string => {
      const c = raw.trim().toLowerCase();
      if (!c) return fallback;
      if (NAMED_COLORS[c]) return NAMED_COLORS[c];
      if (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(c)) return c;
      if (/^0x[0-9a-f]{6}$/i.test(c)) return `#${c.slice(2)}`;
      if (/^0x[0-9a-f]{8}$/i.test(c)) return `#${c.slice(4)}`;
      if (/^[0-9a-f]{6}$/i.test(c) || /^[0-9a-f]{3}$/i.test(c)) return `#${c}`;
      return fallback;
    };
    const parseToggleState = (raw: string): boolean | null => {
      const v = raw.trim().toLowerCase();
      if (!v) return null;
      if (['1', 'true', 'on', 'out', 'hide', 'show_black', 'black', 'yes', 'start', 'enable'].includes(v)) {
        return true;
      }
      if (['0', 'false', 'off', 'in', 'clear', 'none', 'no', 'end', 'disable', 'hide_black'].includes(v)) {
        return false;
      }
      return null;
    };

    if (
      evName.includes('add camera zoom') ||
      evName.includes('cam boom') ||
      evName.includes('camera beat') ||
      evName.includes('beat bump') ||
      evCompact === 'addzoom' ||
      evCompact === 'bump'
    ) {
      const camAdd = parseFloat(v1);
      sim.eventCamZoom = Math.min(
        0.16,
        sim.eventCamZoom + (Number.isFinite(camAdd) && camAdd > 0 ? Math.min(0.12, camAdd) : 0.035)
      );
    } else if (evName.includes('shake')) {
      const parts = v1.split(',').map((s) => parseFloat(s.trim()));
      const durSec = Number.isFinite(parts[0]) && parts[0] > 0 ? Math.min(3, parts[0]) : 0.25;
      const intensity = Number.isFinite(parts[1]) && parts[1] > 0 ? parts[1] : 0.015;
      sim.shakeUntil = now + durSec * 1000;
      sim.shakeIntensity = Math.min(20, Math.max(4, intensity * 650));
    } else if (
      evName.includes('black screen') ||
      evCompact.includes('blackscreen') ||
      evName.includes('black out') ||
      evCompact.includes('blackout') ||
      evName.includes('white screen') ||
      evCompact.includes('whitescreen') ||
      evName.includes('fade screen') ||
      evName.includes('screen fade') ||
      evName.includes('camera fade') ||
      evName.includes('cam fade') ||
      evName.includes('fade black') ||
      evName === 'fade' ||
      evName === 'fade in' ||
      evName === 'fade out' ||
      evName === 'cover screen' ||
      evName === 'darkness'
    ) {
      const isWhite = evName.includes('white screen') || evCompact.includes('whitescreen');
      const v1Parts = v1.split(',').map((s) => s.trim());
      const v2Parts = v2.split(',').map((s) => s.trim());

      let nextColor = isWhite ? '#ffffff' : '#000000';
      if (v1Parts[0]) {
        const maybeColor = parseEventColor(v1Parts[0], '');
        if (maybeColor) nextColor = maybeColor;
      }
      sim.fadeColor = nextColor;

      const combinedLower = `${v1} ${v2}`.toLowerCase();
      sim.fadeLayer =
        combinedLower.includes('camgame') ||
        combinedLower.includes('behind') ||
        combinedLower.includes('stage')
          ? 'game'
          : 'all';

      let target: number;
      if (evName.includes('fade in')) {
        target = 0;
      } else if (evName.includes('fade out')) {
        target = 1;
      } else {
        const t1 = parseToggleState(v1Parts[0] || '');
        const t2 = parseToggleState(v2Parts[0] || '');
        if (t1 !== null) target = t1 ? 1 : 0;
        else if (t2 !== null) target = t2 ? 1 : 0;
        else target = sim.fadeTarget > 0.5 ? 0 : 1;
      }

      let durSec = evName.includes('fade') ? 0.6 : 0;
      for (const token of [...v1Parts, ...v2Parts]) {
        const n = parseFloat(token);
        if (!Number.isFinite(n)) continue;
        if ((token === '0' || token === '1') && parseToggleState(token) !== null) continue;
        if (n >= 0 && n <= 10) {
          durSec = n;
          break;
        }
      }
      if (evName.includes('fade')) {
        const n1 = parseFloat(v1Parts[0] || '');
        if (Number.isFinite(n1) && n1 > 0 && n1 <= 10) durSec = n1;
      }

      sim.fadeTarget = target;
      if (durSec <= 0.04) {
        sim.fadeAlpha = target;
        sim.fadeSpeed = 100;
      } else {
        sim.fadeSpeed = 1 / durSec;
      }
    } else if (evName.includes('flash')) {
      if (settings.flashingLights !== false) {
        const parts = v2.split(',').map((s) => s.trim());
        sim.flashColor = parseEventColor(v1, '#ffffff');
        const durSec = parseFloat(parts[0] || v2);
        const resolvedDur = Number.isFinite(durSec) && durSec > 0 ? Math.min(4, durSec) : 0.45;
        sim.flashAlpha = 0.85;
        sim.flashDecay = 0.85 / Math.max(0.08, resolvedDur);
      }
    } else if (evName.includes('hud') && (evName.includes('hide') || evName.includes('show') || evName.includes('toggle') || evName.includes('fade') || evName.includes('alpha'))) {
      if (evName.includes('hide')) {
        sim.targetHudAlpha = 0;
        sim.hudFadeSpeed = 4;
      } else if (evName.includes('show')) {
        sim.targetHudAlpha = 1;
        sim.hudFadeSpeed = 4;
      } else {
        const num = parseFloat(v1);
        if (Number.isFinite(num) && num >= 0 && num <= 1) {
          sim.targetHudAlpha = num;
        } else {
          const t = parseToggleState(v1);
          sim.targetHudAlpha = t !== null ? (t ? 0 : 1) : sim.targetHudAlpha > 0.5 ? 0 : 1;
        }
        const d = parseFloat(v2);
        sim.hudFadeSpeed = Number.isFinite(d) && d > 0 ? 1 / d : 4;
      }
    } else if (
      evName.includes('cinema') ||
      evName.includes('letterbox') ||
      evName.includes('black bar') ||
      evName === 'bars'
    ) {
      const num = parseFloat(v1);
      const t = parseToggleState(v1);
      if (t !== null) {
        sim.targetBarsRatio = t ? 0.13 : 0;
      } else if (Number.isFinite(num)) {
        sim.targetBarsRatio = num <= 0 ? 0 : num > 1 ? Math.min(0.26, num / 720) : Math.min(0.26, num);
      } else {
        sim.targetBarsRatio = sim.targetBarsRatio > 0.02 ? 0 : 0.13;
      }
    } else if (
      evName.includes('lyric') ||
      evName.includes('subtitle') ||
      evName.includes('caption') ||
      evName === 'text' ||
      evName === 'show text'
    ) {
      sim.subtitle = v1;
      const dur = parseFloat(v2);
      sim.subtitleUntil = v1 && Number.isFinite(dur) && dur > 0 ? now + dur * 1000 : 0;
    } else if (evName.includes('set gf speed')) {
      const mult = parseFloat(v1);
      if (Number.isFinite(mult) && mult >= 0.5 && mult <= 8) {
        sim.gfSpeedMult = mult;
      }
    } else if (evName.includes('change character')) {
      const found = findLoadedCharByName(v2);
      if (found) {
        const slot = v1.toLowerCase();
        if (slot === 'bf' || slot === '0' || slot === 'boyfriend' || slot === 'player') {
          assetsRef.current.player = found;
        } else if (slot === 'dad' || slot === '1' || slot === 'opponent') {
          assetsRef.current.opponent = found;
        } else if (slot === 'gf' || slot === '2' || slot === 'girlfriend') {
          assetsRef.current.gf = found;
        }
      }
    } else if (evName.includes('play anim')) {
      const animName = v1;
      const who = v2.toLowerCase();
      if (animName) {
        if (who === 'dad' || who === '1' || who === 'opponent') {
          triggerCharAnim('opponent', animName);
        } else if (who === 'bf' || who === '0' || who === 'boyfriend' || who === 'player') {
          triggerCharAnim('player', animName);
          if (/^hey!?$/i.test(animName)) {
            triggerGfAnimByCandidates(['hey', 'cheer'], now);
          }
        } else if (who === 'gf' || who === '2' || who === 'girlfriend') {
          triggerCharAnim('gf', animName);
        } else {
          const playedPlayer = triggerCharAnim('player', animName);
          if (playedPlayer && /^hey!?$/i.test(animName)) {
            triggerGfAnimByCandidates(['hey', 'cheer'], now);
          } else if (!playedPlayer && !triggerCharAnim('opponent', animName)) {
            triggerCharAnim('gf', animName);
          }
        }
      }
    } else if (evName.includes('change scroll speed')) {
      const mult = parseFloat(v1);
      if (Number.isFinite(mult) && mult > 0.25 && mult < 4) {
        sim.scrollSpeedMult = mult;
      }
    } else if (evName.includes('alt idle')) {
      const who = v1.toLowerCase();
      const suffix = Boolean(v2);
      if (who === 'bf' || who === '0' || who === 'boyfriend' || who === 'player') {
        sim.playerAltIdle = suffix;
      } else if (who === 'gf' || who === '2' || who === 'girlfriend') {
        sim.gfAltIdle = suffix;
      } else {
        sim.oppAltIdle = suffix;
      }
    } else if (evName.includes('hey')) {
      const didPlayer = triggerCharAnim('player', 'hey');
      const didGf = triggerGfAnimByCandidates(['hey', 'cheer'], now);
      if (!didPlayer && !didGf) {
        triggerJudgement('Hey!', '#22c55e');
      }
    } else if (
      evName.includes('set cam zoom') ||
      evName.includes('set camera zoom') ||
      evName.includes('set default zoom') ||
      evName.includes('tween zoom') ||
      evName === 'camera zoom' ||
      evName === 'cam zoom' ||
      evName === 'zoom'
    ) {
      const nextZoom = parseFloat(v1);
      if (Number.isFinite(nextZoom) && nextZoom >= 0.45 && nextZoom <= 2.2) {
        sim.targetCamZoom = nextZoom;
      }
    } else if (evName.includes('camera follow pos') || evName.includes('move camera')) {
      if (!v1 && !v2) {
        sim.targetCamFollowX = sim.stageCameraX;
        sim.targetCamFollowY = sim.stageCameraY;
      } else if (v1.toLowerCase() === 'bf' || v1.toLowerCase() === 'player') {
        focusCameraOn('boyfriend');
      } else if (v1.toLowerCase() === 'dad' || v1.toLowerCase() === 'opponent') {
        focusCameraOn('dad');
      } else if (v1.toLowerCase() === 'gf' || v1.toLowerCase() === 'girlfriend') {
        focusCameraOn('gf');
      } else {
        const px = parseFloat(v1);
        const py = parseFloat(v2);
        if (Number.isFinite(px)) {
          sim.targetCamFollowX = Math.max(-420, Math.min(420, sim.stageCameraX + (px - 640) * 0.45));
        }
        if (Number.isFinite(py)) {
          sim.targetCamFollowY = Math.max(-280, Math.min(280, sim.stageCameraY + (py - 360) * 0.45));
        }
      }
    } else if (
      evName.includes('hide image') ||
      evName.includes('clear image') ||
      evName.includes('remove image') ||
      evName.includes('hide popup')
    ) {
      sim.popupImages = [];
    } else if (
      evCompact.includes('imagepopup') ||
      evName.includes('image popup') ||
      evName.includes('popup image') ||
      evName.includes('image flash') ||
      evCompact.includes('imageflash') ||
      evName.includes('show image') ||
      evCompact.includes('showimage') ||
      evName.includes('jumpscare')
    ) {
      const v1Parts = v1.split(',').map((s) => s.trim());
      const v2Parts = v2.split(',').map((s) => s.trim());
      const rawTarget = (v1Parts[0] || '').trim();
      const targetLower = rawTarget.toLowerCase();
      if (!targetLower || ['off', 'hide', 'clear', 'none', 'remove'].includes(targetLower)) {
        sim.popupImages = [];
      } else {
        const norm = targetLower.replace(/\\/g, '/').replace(/^images\//, '');
        const normNoExt = norm.replace(/\.(png|jpg|jpeg|webp|gif)$/i, '');
        const stem = normNoExt.split('/').pop() || normNoExt;
        const imgMap = assetsRef.current.imagesByKey;
        let resolvedImg =
          imgMap.get(norm) ||
          imgMap.get(normNoExt) ||
          imgMap.get(stem) ||
          imgMap.get(`images/${norm}`);
        if (!resolvedImg) {
          for (const [k, candidate] of imgMap.entries()) {
            if (k.includes(normNoExt) || normNoExt.includes(k)) {
              resolvedImg = candidate;
              break;
            }
          }
        }
        if (resolvedImg) {
          const combinedLower = `${v1} ${v2}`.toLowerCase();
          const isStay =
            combinedLower.includes('stay') ||
            combinedLower.includes('forever') ||
            combinedLower.includes('perm') ||
            v2Parts[0] === '-1';
          const numV2 = parseFloat(v2Parts[0] || '');
          const numV1Second = parseFloat(v1Parts[1] || '');
          const durSec = isStay
            ? 0
            : Number.isFinite(numV2) && numV2 > 0
              ? Math.min(20, numV2)
              : Number.isFinite(numV1Second) && numV1Second > 0
                ? Math.min(20, numV1Second)
                : evName.includes('flash')
                  ? 0.85
                  : 1.2;
          const maybeScale = parseFloat(v2Parts[1] || '');
          const scale =
            Number.isFinite(maybeScale) && maybeScale >= 0.1 && maybeScale <= 3 ? maybeScale : 1;
          sim.popupImages = [
            {
              img: resolvedImg,
              createdAt: now,
              durationMs: durSec * 1000,
              fadeOutMs: evName.includes('flash')
                ? Math.max(200, durSec * 1000)
                : Math.min(350, durSec * 300),
              scale,
              alpha: 1,
            },
          ];
        }
      }
    } else if (
      evName.includes('change stage') ||
      evName.includes('stage change') ||
      evName.includes('changestage')
    ) {
      const target = v1.toLowerCase();
      if (target) {
        let found = assetsRef.current.stagesByName.get(target);
        if (!found) {
          for (const [k, entry] of assetsRef.current.stagesByName.entries()) {
            if (k.includes(target) || target.includes(k)) {
              found = entry;
              break;
            }
          }
        }
        if (found) {
          assetsRef.current.stageImg = found.img;
          assetsRef.current.rawStageImg = found.rawImg;
          sim.activeStage = found.stage;
          applyStageCameraDefaults(found.stage);

          if (found.stage.luaScriptId || found.stage.luaFileName) {
            const stageScriptRec = (modScripts || []).find(
              (sc) =>
                sc.id === found.stage.luaScriptId ||
                (sc.scope === 'stage' &&
                  (sc.name.toLowerCase() === found.stage.name.toLowerCase() ||
                    (found.stage.luaFileName && sc.fileName.toLowerCase() === found.stage.luaFileName.toLowerCase())))
            );
            if (stageScriptRec?.assetId) {
              getAsset(stageScriptRec.assetId)
                .then((asset) => (asset ? asset.blob.text() : ''))
                .then((code) => {
                  if (code.trim() && luaRuntimeRef.current) {
                    try {
                      luaRuntimeRef.current.mountScript({
                        id: stageScriptRec.id,
                        name: stageScriptRec.name,
                        fileName: stageScriptRec.fileName,
                        code,
                      });
                    } catch {
                      // ignore mount error
                    }
                  }
                })
                .catch(() => {});
            }
          }
        }
      }
    } else if (
      evName.includes('play video') ||
      evName.includes('start video') ||
      evCompact === 'cutscene' ||
      evCompact === 'playvideo' ||
      evCompact === 'startvideo'
    ) {
      if (v1) {
        const forMid = v2.toLowerCase().includes('mid');
        triggerCutsceneVideo(v1, !v2.toLowerCase().includes('noskip'), forMid, false);
      }
    }
  };

  const applyStageCameraDefaults = (stageRec?: StageRecord | null) => {
    const sim = simRef.current;
    const zoom = stageRec?.cameraZoom && Number.isFinite(stageRec.cameraZoom) ? stageRec.cameraZoom : 1;
    sim.baseEventZoom = zoom;
    sim.targetCamZoom = zoom;
    sim.stageCameraX = Number.isFinite(stageRec?.cameraX) ? stageRec!.cameraX! : 0;
    sim.stageCameraY = Number.isFinite(stageRec?.cameraY) ? stageRec!.cameraY! : 0;
    sim.cameraSpeed = Number.isFinite(stageRec?.cameraSpeed) ? Math.max(0.2, stageRec!.cameraSpeed!) : 1;
    sim.camOffsetBoyfriend = [
      stageRec?.cameraPlayer?.[0] ?? 0,
      stageRec?.cameraPlayer?.[1] ?? 0,
    ];
    sim.camOffsetOpponent = [
      stageRec?.cameraOpponent?.[0] ?? 0,
      stageRec?.cameraOpponent?.[1] ?? 0,
    ];
    sim.camOffsetGf = [
      stageRec?.cameraGf?.[0] ?? 0,
      stageRec?.cameraGf?.[1] ?? 0,
    ];
  };

  const focusCameraOn = (target: 'boyfriend' | 'dad' | 'gf') => {
    const sim = simRef.current;
    if (target === 'boyfriend') {
      sim.targetCamFollowX = sim.stageCameraX + 85 + sim.camOffsetBoyfriend[0];
      sim.targetCamFollowY = sim.stageCameraY + 8 + sim.camOffsetBoyfriend[1];
    } else if (target === 'gf') {
      sim.targetCamFollowX = sim.stageCameraX + sim.camOffsetGf[0];
      sim.targetCamFollowY = sim.stageCameraY - 10 + sim.camOffsetGf[1];
    } else {
      sim.targetCamFollowX = sim.stageCameraX - 85 + sim.camOffsetOpponent[0];
      sim.targetCamFollowY = sim.stageCameraY + 8 + sim.camOffsetOpponent[1];
    }
  };

  const createLuaHostBridge = (): LuaHostBridge => {
    const getCurTimingVars = () => {
      const sim = simRef.current;
      const logicTime = sim.songTimeMs - settings.audioOffsetMs;
      const curBpm = getBpmAtTime(logicTime, timing);
      const crochet = (60 / Math.max(40, curBpm)) * 1000;
      const stepCrochet = crochet / 4;
      const curDecStep = Math.max(0, timeToStep(logicTime, timing));
      const curDecBeat = curDecStep / 4;
      const curStep = Math.floor(curDecStep);
      const curBeat = Math.floor(curDecBeat);
      const secIdx = Math.max(0, Math.floor(curBeat / 4));
      const sec = song.chart.notes[secIdx];
      return {
        sim,
        logicTime,
        curBpm,
        crochet,
        stepCrochet,
        curDecStep,
        curDecBeat,
        curStep,
        curBeat,
        mustHitSection: sec ? Boolean(sec.mustHitSection) : true,
        gfSection: sec ? Boolean(sec.gfSection) : false,
      };
    };

    const resolveStrumIndex = (groupLower: string, index: number): number | null => {
      const i = Math.round(index);
      if (groupLower.includes('playerstrum')) return i >= 0 && i < 4 ? i + 4 : null;
      if (groupLower.includes('opponentstrum')) return i >= 0 && i < 4 ? i : null;
      if (groupLower.includes('strum')) return i >= 0 && i < 8 ? i : null;
      return null;
    };

    return {
      getGlobalsSnapshot: () => {
        const {
          sim,
          logicTime,
          curBpm,
          crochet,
          stepCrochet,
          curDecStep,
          curDecBeat,
          curStep,
          curBeat,
          mustHitSection,
          gfSection,
        } = getCurTimingVars();
        const st = sim.luaStrums;
        return {
          curBeat,
          curStep,
          curDecBeat,
          curDecStep,
          curBpm,
          bpm: curBpm,
          crochet,
          stepCrochet,
          songPosition: logicTime,
          songLength: sim.durationMs,
          songName: song.title,
          difficulty: 1,
          difficultyName: song.difficulty,
          scrollSpeed:
            (settings.scrollSpeedOverride && settings.scrollSpeedOverride > 0
              ? settings.scrollSpeedOverride
              : song.speed || 2.2) * sim.scrollSpeedMult,
          downscroll: Boolean(settings.downscroll),
          middlescroll: Boolean(settings.middlescroll),
          botPlay: Boolean(settings.botplay),
          ghostTapping: Boolean(settings.ghostTapping),
          flashingLights: settings.flashingLights !== false,
          health: sim.health,
          score: Math.round(sim.score),
          misses: sim.misses,
          combo: sim.combo,
          rating:
            sim.totalJudged > 0 ? Math.min(1, sim.weightedHitSum / sim.totalJudged) : 1,
          mustHitSection,
          gfSection,
          defaultCamZoom: sim.targetCamZoom,
          screenWidth: 1280,
          screenHeight: 720,
          cameraX: sim.camFollowX,
          cameraY: sim.camFollowY,
          boyfriendName: assetsRef.current.player?.record.name || song.chart.player1 || 'bf',
          dadName: assetsRef.current.opponent?.record.name || song.chart.player2 || 'dad',
          gfName: assetsRef.current.gf?.record.name || song.chart.gfVersion || 'gf',
          defaultOpponentStrumX0: st[0]?.defaultX ?? 92,
          defaultOpponentStrumX1: st[1]?.defaultX ?? 204,
          defaultOpponentStrumX2: st[2]?.defaultX ?? 316,
          defaultOpponentStrumX3: st[3]?.defaultX ?? 428,
          defaultPlayerStrumX0: st[4]?.defaultX ?? 732,
          defaultPlayerStrumX1: st[5]?.defaultX ?? 844,
          defaultPlayerStrumX2: st[6]?.defaultX ?? 956,
          defaultPlayerStrumX3: st[7]?.defaultX ?? 1068,
          defaultOpponentStrumY0: st[0]?.defaultY ?? 50,
          defaultOpponentStrumY1: st[1]?.defaultY ?? 50,
          defaultOpponentStrumY2: st[2]?.defaultY ?? 50,
          defaultOpponentStrumY3: st[3]?.defaultY ?? 50,
          defaultPlayerStrumY0: st[4]?.defaultY ?? 50,
          defaultPlayerStrumY1: st[5]?.defaultY ?? 50,
          defaultPlayerStrumY2: st[6]?.defaultY ?? 50,
          defaultPlayerStrumY3: st[7]?.defaultY ?? 50,
          defaultBoyfriendX: 770,
          defaultBoyfriendY: 450,
          defaultOpponentX: 100,
          defaultOpponentY: 100,
          defaultGirlfriendX: 400,
          defaultGirlfriendY: 130,
          isStoryMode: cutscenePendingStartMsRef.current <= 0,
          seenCutscene: sim.seenCutscene,
          inCutscene: sim.cutsceneWaitMode !== 'none',
        };
      },

      getBuiltinProperty: (path: string) => {
        const { sim, curBpm, curStep, curBeat, curDecBeat, curDecStep, logicTime, mustHitSection, gfSection } =
          getCurTimingVars();
        const lower = path.trim().toLowerCase();
        switch (lower) {
          case 'health':
            return sim.health;
          case 'score':
          case 'songscore':
            return Math.round(sim.score);
          case 'misses':
          case 'songmisses':
            return sim.misses;
          case 'combo':
            return sim.combo;
          case 'rating':
            return sim.totalJudged > 0 ? Math.min(1, sim.weightedHitSum / sim.totalJudged) : 1;
          case 'ratingname':
            return getRatingFromAccuracy(
              sim.totalJudged > 0 ? Math.min(100, (sim.weightedHitSum / sim.totalJudged) * 100) : 100,
              sim.misses
            );
          case 'curbeat':
            return curBeat;
          case 'curstep':
            return curStep;
          case 'curdecbeat':
            return curDecBeat;
          case 'curdecstep':
            return curDecStep;
          case 'curbpm':
          case 'bpm':
            return curBpm;
          case 'songlength':
            return sim.durationMs;
          case 'songposition':
            return logicTime;
          case 'scrollspeed':
          case 'songspeed':
            return (
              (settings.scrollSpeedOverride && settings.scrollSpeedOverride > 0
                ? settings.scrollSpeedOverride
                : song.speed || 2.2) * sim.scrollSpeedMult
            );
          case 'musthitsection':
            return mustHitSection;
          case 'gfsection':
            return gfSection;
          case 'isstorymode':
            return cutscenePendingStartMsRef.current <= 0;
          case 'seencutscene':
            return sim.seenCutscene;
          case 'incutscene':
            return sim.cutsceneWaitMode !== 'none';
          case 'defaultcamzoom':
            return sim.targetCamZoom;
          case 'cameraspeed':
            return sim.cameraSpeed;
          case 'stagecamerax':
            return sim.stageCameraX;
          case 'stagecameray':
            return sim.stageCameraY;
          case 'boyfriendcameraoffset[0]':
            return sim.camOffsetBoyfriend[0];
          case 'boyfriendcameraoffset[1]':
            return sim.camOffsetBoyfriend[1];
          case 'opponentcameraoffset[0]':
            return sim.camOffsetOpponent[0];
          case 'opponentcameraoffset[1]':
            return sim.camOffsetOpponent[1];
          case 'girlfriendcameraoffset[0]':
            return sim.camOffsetGf[0];
          case 'girlfriendcameraoffset[1]':
            return sim.camOffsetGf[1];
          case 'camzooming':
            return sim.camZooming;
          case 'camzoomingmult':
            return sim.camZoomingMult;
          case 'camgame.zoom':
            return sim.baseEventZoom * sim.luaCamGame.zoom;
          case 'camgame.alpha':
            return sim.luaCamGame.alpha;
          case 'camgame.visible':
            return sim.luaCamGame.visible;
          case 'camgame.angle':
            return sim.luaCamGame.angle;
          case 'camgame.x':
            return sim.luaCamGame.x;
          case 'camgame.y':
            return sim.luaCamGame.y;
          case 'camgame.scroll.x':
            return sim.camFollowX;
          case 'camgame.scroll.y':
            return sim.camFollowY;
          case 'camhud.zoom':
            return sim.luaHud.zoom;
          case 'camhud.alpha':
            return sim.luaHud.alpha;
          case 'camhud.visible':
            return sim.luaHud.visible;
          case 'camhud.angle':
            return sim.luaHud.angle;
          case 'camhud.x':
            return sim.luaHud.x;
          case 'camhud.y':
            return sim.luaHud.y;
          case 'camother.zoom':
            return sim.luaCamOther.zoom;
          case 'camother.alpha':
            return sim.luaCamOther.alpha;
          case 'camother.visible':
            return sim.luaCamOther.visible;
          case 'camother.angle':
            return sim.luaCamOther.angle;
          case 'healthbar.alpha':
          case 'healthbarbg.alpha':
            return sim.luaHud.healthBarAlpha;
          case 'healthbar.visible':
          case 'healthbarbg.visible':
            return sim.luaHud.healthBarVisible;
          case 'scoretxt.alpha':
            return sim.luaHud.scoreTxtAlpha;
          case 'scoretxt.visible':
            return sim.luaHud.scoreTxtVisible;
          case 'scoretxt.text':
            return sim.luaHud.scoreTxtOverride ?? '';
          case 'timebar.alpha':
          case 'timetxt.alpha':
            return sim.luaHud.timeBarAlpha;
          case 'timebar.visible':
          case 'timetxt.visible':
            return sim.luaHud.timeBarVisible;
          case 'iconp1.alpha':
            return sim.luaHud.iconP1Alpha;
          case 'iconp1.visible':
            return sim.luaHud.iconP1Visible;
          case 'iconp1.scale.x':
            return sim.luaHud.iconP1ScaleX;
          case 'iconp1.scale.y':
            return sim.luaHud.iconP1ScaleY;
          case 'iconp1.angle':
            return sim.luaHud.iconP1Angle;
          case 'iconp2.alpha':
            return sim.luaHud.iconP2Alpha;
          case 'iconp2.visible':
            return sim.luaHud.iconP2Visible;
          case 'iconp2.scale.x':
            return sim.luaHud.iconP2ScaleX;
          case 'iconp2.scale.y':
            return sim.luaHud.iconP2ScaleY;
          case 'iconp2.angle':
            return sim.luaHud.iconP2Angle;
          case 'boyfriend.x':
          case 'boyfriendgroup.x':
            return 770 + sim.luaChars.boyfriend.offsetX;
          case 'boyfriend.y':
          case 'boyfriendgroup.y':
            return 450 + sim.luaChars.boyfriend.offsetY;
          case 'boyfriend.alpha':
            return sim.luaChars.boyfriend.alpha;
          case 'boyfriend.visible':
            return sim.luaChars.boyfriend.visible;
          case 'boyfriend.angle':
            return sim.luaChars.boyfriend.angle;
          case 'boyfriend.scale.x':
            return sim.luaChars.boyfriend.scaleX;
          case 'boyfriend.scale.y':
            return sim.luaChars.boyfriend.scaleY;
          case 'boyfriend.flipx':
            return sim.luaChars.boyfriend.flipX ?? true;
          case 'boyfriend.animation.curanim.name':
            return sim.playerAnim;
          case 'dad.x':
          case 'dadgroup.x':
            return 100 + sim.luaChars.dad.offsetX;
          case 'dad.y':
          case 'dadgroup.y':
            return 100 + sim.luaChars.dad.offsetY;
          case 'dad.alpha':
            return sim.luaChars.dad.alpha;
          case 'dad.visible':
            return sim.luaChars.dad.visible;
          case 'dad.angle':
            return sim.luaChars.dad.angle;
          case 'dad.scale.x':
            return sim.luaChars.dad.scaleX;
          case 'dad.scale.y':
            return sim.luaChars.dad.scaleY;
          case 'dad.flipx':
            return Boolean(sim.luaChars.dad.flipX);
          case 'dad.animation.curanim.name':
            return sim.oppAnim;
          case 'gf.x':
          case 'gfgroup.x':
            return 400 + sim.luaChars.gf.offsetX;
          case 'gf.y':
          case 'gfgroup.y':
            return 130 + sim.luaChars.gf.offsetY;
          case 'gf.alpha':
            return sim.luaChars.gf.alpha;
          case 'gf.visible':
            return sim.luaChars.gf.visible;
          case 'gf.angle':
            return sim.luaChars.gf.angle;
          case 'gf.scale.x':
            return sim.luaChars.gf.scaleX;
          case 'gf.scale.y':
            return sim.luaChars.gf.scaleY;
          case 'gf.flipx':
            return Boolean(sim.luaChars.gf.flipX);
          case 'gf.animation.curanim.name':
            return sim.gfAnim;
          default:
            return undefined;
        }
      },

      setBuiltinProperty: (path: string, value: unknown) => {
        const sim = simRef.current;
        const lower = path.trim().toLowerCase();
        const num = Number(value);
        switch (lower) {
          case 'health':
            if (Number.isFinite(num)) sim.health = Math.max(0, Math.min(2, num));
            return true;
          case 'score':
          case 'songscore':
            if (Number.isFinite(num)) sim.score = Math.max(0, num);
            return true;
          case 'misses':
          case 'songmisses':
            if (Number.isFinite(num)) sim.misses = Math.max(0, Math.round(num));
            return true;
          case 'defaultcamzoom':
            if (Number.isFinite(num) && num >= 0.35 && num <= 2.8) sim.targetCamZoom = num;
            return true;
          case 'cameraspeed':
            if (Number.isFinite(num) && num >= 0.1 && num <= 5) sim.cameraSpeed = num;
            return true;
          case 'stagecamerax':
            if (Number.isFinite(num)) {
              sim.stageCameraX = Math.max(-640, Math.min(640, num));
            }
            return true;
          case 'stagecameray':
            if (Number.isFinite(num)) {
              sim.stageCameraY = Math.max(-360, Math.min(360, num));
            }
            return true;
          case 'boyfriendcameraoffset[0]':
            if (Number.isFinite(num)) sim.camOffsetBoyfriend[0] = num;
            return true;
          case 'boyfriendcameraoffset[1]':
            if (Number.isFinite(num)) sim.camOffsetBoyfriend[1] = num;
            return true;
          case 'opponentcameraoffset[0]':
            if (Number.isFinite(num)) sim.camOffsetOpponent[0] = num;
            return true;
          case 'opponentcameraoffset[1]':
            if (Number.isFinite(num)) sim.camOffsetOpponent[1] = num;
            return true;
          case 'girlfriendcameraoffset[0]':
            if (Number.isFinite(num)) sim.camOffsetGf[0] = num;
            return true;
          case 'girlfriendcameraoffset[1]':
            if (Number.isFinite(num)) sim.camOffsetGf[1] = num;
            return true;
          case 'camzooming':
            sim.camZooming = Boolean(value);
            return true;
          case 'camzoomingmult':
            if (Number.isFinite(num)) sim.camZoomingMult = Math.max(0, Math.min(5, num));
            return true;
          case 'scrollspeed':
          case 'songspeed': {
            const baseSpd =
              settings.scrollSpeedOverride && settings.scrollSpeedOverride > 0
                ? settings.scrollSpeedOverride
                : song.speed || 2.2;
            if (Number.isFinite(num) && num > 0.2) {
              sim.scrollSpeedMult = Math.max(0.25, Math.min(4, num / Math.max(0.5, baseSpd)));
            }
            return true;
          }
          case 'camgame.zoom':
            if (Number.isFinite(num) && num > 0.1) {
              sim.luaCamGame.zoom = Math.max(0.25, Math.min(4, num / Math.max(0.25, sim.baseEventZoom)));
            }
            return true;
          case 'camgame.alpha':
            if (Number.isFinite(num)) sim.luaCamGame.alpha = Math.max(0, Math.min(1, num));
            return true;
          case 'camgame.visible':
            sim.luaCamGame.visible = Boolean(value);
            return true;
          case 'camgame.angle':
            if (Number.isFinite(num)) sim.luaCamGame.angle = num;
            return true;
          case 'camgame.x':
            if (Number.isFinite(num)) sim.luaCamGame.x = num;
            return true;
          case 'camgame.y':
            if (Number.isFinite(num)) sim.luaCamGame.y = num;
            return true;
          case 'camgame.scroll.x':
            if (Number.isFinite(num)) sim.targetCamFollowX = Math.max(-640, Math.min(640, num));
            return true;
          case 'camgame.scroll.y':
            if (Number.isFinite(num)) sim.targetCamFollowY = Math.max(-360, Math.min(360, num));
            return true;
          case 'camhud.zoom':
            if (Number.isFinite(num) && num > 0.1) sim.luaHud.zoom = Math.max(0.3, Math.min(3, num));
            return true;
          case 'camhud.alpha':
            if (Number.isFinite(num)) sim.luaHud.alpha = Math.max(0, Math.min(1, num));
            return true;
          case 'camhud.visible':
            sim.luaHud.visible = Boolean(value);
            return true;
          case 'camhud.angle':
            if (Number.isFinite(num)) sim.luaHud.angle = num;
            return true;
          case 'camhud.x':
            if (Number.isFinite(num)) sim.luaHud.x = num;
            return true;
          case 'camhud.y':
            if (Number.isFinite(num)) sim.luaHud.y = num;
            return true;
          case 'camother.zoom':
            if (Number.isFinite(num) && num > 0.1) sim.luaCamOther.zoom = Math.max(0.3, Math.min(3, num));
            return true;
          case 'camother.alpha':
            if (Number.isFinite(num)) sim.luaCamOther.alpha = Math.max(0, Math.min(1, num));
            return true;
          case 'camother.visible':
            sim.luaCamOther.visible = Boolean(value);
            return true;
          case 'camother.angle':
            if (Number.isFinite(num)) sim.luaCamOther.angle = num;
            return true;
          case 'healthbar.alpha':
          case 'healthbarbg.alpha':
            if (Number.isFinite(num)) sim.luaHud.healthBarAlpha = Math.max(0, Math.min(1, num));
            return true;
          case 'healthbar.visible':
          case 'healthbarbg.visible':
            sim.luaHud.healthBarVisible = Boolean(value);
            return true;
          case 'scoretxt.alpha':
            if (Number.isFinite(num)) sim.luaHud.scoreTxtAlpha = Math.max(0, Math.min(1, num));
            return true;
          case 'scoretxt.visible':
            sim.luaHud.scoreTxtVisible = Boolean(value);
            return true;
          case 'scoretxt.text':
            sim.luaHud.scoreTxtOverride = String(value ?? '');
            return true;
          case 'timebar.alpha':
          case 'timetxt.alpha':
            if (Number.isFinite(num)) sim.luaHud.timeBarAlpha = Math.max(0, Math.min(1, num));
            return true;
          case 'timebar.visible':
          case 'timetxt.visible':
            sim.luaHud.timeBarVisible = Boolean(value);
            return true;
          case 'iconp1.alpha':
            if (Number.isFinite(num)) sim.luaHud.iconP1Alpha = Math.max(0, Math.min(1, num));
            return true;
          case 'iconp1.visible':
            sim.luaHud.iconP1Visible = Boolean(value);
            return true;
          case 'iconp1.scale.x':
            if (Number.isFinite(num)) sim.luaHud.iconP1ScaleX = num;
            return true;
          case 'iconp1.scale.y':
            if (Number.isFinite(num)) sim.luaHud.iconP1ScaleY = num;
            return true;
          case 'iconp1.angle':
            if (Number.isFinite(num)) sim.luaHud.iconP1Angle = num;
            return true;
          case 'iconp2.alpha':
            if (Number.isFinite(num)) sim.luaHud.iconP2Alpha = Math.max(0, Math.min(1, num));
            return true;
          case 'iconp2.visible':
            sim.luaHud.iconP2Visible = Boolean(value);
            return true;
          case 'iconp2.scale.x':
            if (Number.isFinite(num)) sim.luaHud.iconP2ScaleX = num;
            return true;
          case 'iconp2.scale.y':
            if (Number.isFinite(num)) sim.luaHud.iconP2ScaleY = num;
            return true;
          case 'iconp2.angle':
            if (Number.isFinite(num)) sim.luaHud.iconP2Angle = num;
            return true;
          case 'boyfriend.x':
          case 'boyfriendgroup.x':
            if (Number.isFinite(num)) sim.luaChars.boyfriend.offsetX = num - 770;
            return true;
          case 'boyfriend.y':
          case 'boyfriendgroup.y':
            if (Number.isFinite(num)) sim.luaChars.boyfriend.offsetY = num - 450;
            return true;
          case 'boyfriend.alpha':
            if (Number.isFinite(num)) sim.luaChars.boyfriend.alpha = Math.max(0, Math.min(1, num));
            return true;
          case 'boyfriend.visible':
            sim.luaChars.boyfriend.visible = Boolean(value);
            return true;
          case 'boyfriend.angle':
            if (Number.isFinite(num)) sim.luaChars.boyfriend.angle = num;
            return true;
          case 'boyfriend.scale.x':
            if (Number.isFinite(num)) sim.luaChars.boyfriend.scaleX = num;
            return true;
          case 'boyfriend.scale.y':
            if (Number.isFinite(num)) sim.luaChars.boyfriend.scaleY = num;
            return true;
          case 'boyfriend.flipx':
            sim.luaChars.boyfriend.flipX = Boolean(value);
            return true;
          case 'dad.x':
          case 'dadgroup.x':
            if (Number.isFinite(num)) sim.luaChars.dad.offsetX = num - 100;
            return true;
          case 'dad.y':
          case 'dadgroup.y':
            if (Number.isFinite(num)) sim.luaChars.dad.offsetY = num - 100;
            return true;
          case 'dad.alpha':
            if (Number.isFinite(num)) sim.luaChars.dad.alpha = Math.max(0, Math.min(1, num));
            return true;
          case 'dad.visible':
            sim.luaChars.dad.visible = Boolean(value);
            return true;
          case 'dad.angle':
            if (Number.isFinite(num)) sim.luaChars.dad.angle = num;
            return true;
          case 'dad.scale.x':
            if (Number.isFinite(num)) sim.luaChars.dad.scaleX = num;
            return true;
          case 'dad.scale.y':
            if (Number.isFinite(num)) sim.luaChars.dad.scaleY = num;
            return true;
          case 'dad.flipx':
            sim.luaChars.dad.flipX = Boolean(value);
            return true;
          case 'gf.x':
          case 'gfgroup.x':
            if (Number.isFinite(num)) sim.luaChars.gf.offsetX = num - 400;
            return true;
          case 'gf.y':
          case 'gfgroup.y':
            if (Number.isFinite(num)) sim.luaChars.gf.offsetY = num - 130;
            return true;
          case 'gf.alpha':
            if (Number.isFinite(num)) sim.luaChars.gf.alpha = Math.max(0, Math.min(1, num));
            return true;
          case 'gf.visible':
            sim.luaChars.gf.visible = Boolean(value);
            return true;
          case 'gf.angle':
            if (Number.isFinite(num)) sim.luaChars.gf.angle = num;
            return true;
          case 'gf.scale.x':
            if (Number.isFinite(num)) sim.luaChars.gf.scaleX = num;
            return true;
          case 'gf.scale.y':
            if (Number.isFinite(num)) sim.luaChars.gf.scaleY = num;
            return true;
          case 'gf.flipx':
            sim.luaChars.gf.flipX = Boolean(value);
            return true;
          default:
            return false;
        }
      },

      getGroupProperty: (group: string, index: number, variable: string) => {
        const grp = group.trim().toLowerCase();
        const v = variable.trim().toLowerCase();
        const strumIdx = resolveStrumIndex(grp, index);
        if (strumIdx !== null) {
          const st = simRef.current.luaStrums[strumIdx];
          if (!st) return undefined;
          switch (v) {
            case 'x':
              return st.x;
            case 'y':
              return st.y;
            case 'alpha':
              return st.alpha;
            case 'angle':
              return st.angle;
            case 'scale.x':
              return st.scaleX;
            case 'scale.y':
              return st.scaleY;
            case 'direction':
              return st.direction;
            default:
              return undefined;
          }
        }
        if (grp === 'notes' || grp === 'unspawnnotes') {
          const n = simRef.current.notes[index];
          if (!n) return undefined;
          if (v === 'notedata') return n.lane;
          if (v === 'strumtime') return n.timeMs;
          if (v === 'mustpress') return n.side === 'player';
          if (v === 'notetype') return n.noteType || '';
          if (v === 'issustainnote') return n.sustainMs > 30;
          if (v === 'gfnote') return Boolean(n.gfNote);
        }
        return undefined;
      },

      setGroupProperty: (group: string, index: number, variable: string, value: unknown) => {
        const grp = group.trim().toLowerCase();
        const v = variable.trim().toLowerCase();
        const strumIdx = resolveStrumIndex(grp, index);
        const num = Number(value);
        if (strumIdx !== null) {
          const st = simRef.current.luaStrums[strumIdx];
          if (!st || !Number.isFinite(num)) return;
          switch (v) {
            case 'x':
              st.x = num;
              break;
            case 'y':
              st.y = num;
              break;
            case 'alpha':
              st.alpha = Math.max(0, Math.min(1, num));
              break;
            case 'angle':
              st.angle = num;
              break;
            case 'scale.x':
              st.scaleX = num;
              break;
            case 'scale.y':
              st.scaleY = num;
              break;
            case 'direction':
              st.direction = num;
              break;
          }
        }
      },

      triggerEvent: (name: string, v1: string, v2: string) => {
        executeChartEvent(name, v1, v2, simRef.current.songTimeMs);
      },

      cameraShake: (_camera: string, intensity: number, duration: number) => {
        const now = performance.now();
        const durSec = Number.isFinite(duration) && duration > 0 ? Math.min(5, duration) : 0.35;
        const intVal = Number.isFinite(intensity) && intensity > 0 ? intensity : 0.015;
        simRef.current.shakeUntil = now + durSec * 1000;
        simRef.current.shakeIntensity = Math.min(28, Math.max(3, intVal * 700));
      },

      cameraFlash: (_camera: string, colorHex: string, duration: number) => {
        if (settings.flashingLights === false) return;
        const durSec = Number.isFinite(duration) && duration > 0 ? Math.min(4, duration) : 0.5;
        simRef.current.flashColor = colorHex || '#ffffff';
        simRef.current.flashAlpha = 0.88;
        simRef.current.flashDecay = 0.88 / Math.max(0.08, durSec);
      },

      cameraFade: (camera: string, colorHex: string, duration: number, _forced: boolean) => {
        const durSec = Number.isFinite(duration) && duration > 0 ? Math.min(10, duration) : 0.5;
        const sim = simRef.current;
        sim.fadeColor = colorHex || '#000000';
        sim.fadeLayer = camera.toLowerCase().includes('game') ? 'game' : 'all';
        const target = sim.fadeTarget > 0.5 ? 0 : 1;
        sim.fadeTarget = target;
        if (durSec <= 0.04) {
          sim.fadeAlpha = target;
          sim.fadeSpeed = 100;
        } else {
          sim.fadeSpeed = 1 / durSec;
        }
      },

      characterPlayAnim: (who: string, anim: string) => {
        const lower = who.trim().toLowerCase();
        if (lower === 'bf' || lower === '0' || lower === 'boyfriend' || lower === 'player') {
          triggerCharAnim('player', anim);
        } else if (lower === 'gf' || lower === '2' || lower === 'girlfriend') {
          triggerCharAnim('gf', anim);
        } else {
          triggerCharAnim('opponent', anim);
        }
      },

      cameraSetTarget: (target: string) => {
        const lower = target.trim().toLowerCase();
        if (lower === 'bf' || lower === 'boyfriend' || lower === 'player') {
          focusCameraOn('boyfriend');
        } else if (lower === 'gf' || lower === 'girlfriend') {
          focusCameraOn('gf');
        } else {
          focusCameraOn('dad');
        }
      },

      addHealth: (delta: number) => {
        if (Number.isFinite(delta)) {
          simRef.current.health = Math.max(0, Math.min(2, simRef.current.health + delta));
        }
      },
      setHealth: (val: number) => {
        if (Number.isFinite(val)) {
          simRef.current.health = Math.max(0, Math.min(2, val));
        }
      },
      getHealth: () => simRef.current.health,
      playSound: (name: string, volume: number) => {
        playLuaSoundEffect(name, volume);
      },
      startVideo: (
        videoName: string,
        canSkip = true,
        forMidSong = false,
        shouldLoop = false
      ) => triggerCutsceneVideo(videoName, canSkip, forMidSong, shouldLoop),
      stopVideo: () => {
        completeActiveCutscene();
      },
      getImageEntry: (rawName: string) => {
        const clean = rawName.trim().toLowerCase().replace(/\\/g, '/').replace(/^images\//, '');
        if (!clean) return null;
        const noExt = clean.replace(/\.[^.]+$/, '');
        const stem = noExt.split('/').pop() || noExt;
        const map = assetsRef.current.luaImageMap;
        const direct = map.get(clean) || map.get(noExt) || map.get(stem) || map.get(`images/${noExt}`);
        if (direct) return direct;
        for (const [k, entry] of map.entries()) {
          if (k.includes(noExt) || noExt.includes(k)) return entry;
        }
        return null;
      },
      hasImageOrAsset: (rawPath: string) => {
        const clean = rawPath.trim().toLowerCase().replace(/\\/g, '/');
        if (!clean) return false;
        const noExt = clean.replace(/^images\//, '').replace(/\.[^.]+$/, '');
        if (assetsRef.current.luaImageMap.has(noExt)) return true;
        if (assetsRef.current.imagesByKey.has(noExt)) return true;
        if (findVideoAsset(clean)) return true;
        return loadedLuaScriptsRef.current.some((s) => s.fileName.toLowerCase().includes(clean));
      },
      isKeyPressed: (keyName: string) => simRef.current.keysPressed.has(keyName.trim().toUpperCase()),
      isKeyJustPressed: (keyName: string) => simRef.current.keysJustPressed.has(keyName.trim().toUpperCase()),
      debugPrint: (msg: string) => {
        console.debug('[PsychLua]', msg);
      },
    };
  };

  const beginCountdownOrPlay = (initialMs = cutscenePendingStartMsRef.current) => {
    const sim = simRef.current;
    if (settings.skipCountdown) {
      sim.countdownActive = false;
      sim.countdownMs = 0;
      sim.running = true;
      setCountdownText(null);
      engineRef.current?.stop();
      engineRef.current?.play(initialMs);
      luaRuntimeRef.current?.callHook('onSongStart', []);
    } else {
      // BPM-synced 3-2-1-GO! countdown
      const startBpm = getBpmAtTime(initialMs, timing);
      const beatMs = Math.max(360, Math.min(680, (60 / Math.max(40, startBpm)) * 1000));
      sim.countdownActive = true;
      sim.countdownStartPerf = performance.now();
      sim.countdownBeatMs = beatMs;
      sim.countdownMs = beatMs * 4;
      sim.running = true;
      engineRef.current?.stop();
      engineRef.current?.playMetronomeClick(false);
      setCountdownText('3');
      setCountdownKey((k) => k + 1);
      luaRuntimeRef.current?.callHook('onCountdownTick', [0]);
    }
  };

  const completeActiveCutscene = () => {
    const sim = simRef.current;
    const mode = sim.cutsceneWaitMode;
    sim.cutsceneWaitMode = 'none';
    setActiveCutscene(null);
    sim.seenCutscene = true;
    engineRef.current?.ensureContext();

    if (mode === 'countdown') {
      cutsceneHookPhaseRef.current = 'countdown';
      try {
        luaRuntimeRef.current?.callHook('onStartCountdown', []);
      } finally {
        cutsceneHookPhaseRef.current = 'none';
      }
      if ((simRef.current.cutsceneWaitMode as string) !== 'countdown') {
        beginCountdownOrPlay(cutscenePendingStartMsRef.current);
      }
    } else if (mode === 'midSong') {
      sim.paused = false;
      setPaused(false);
      engineRef.current?.play(sim.songTimeMs);
    } else if (mode === 'endSong') {
      sim.endCutsceneHandled = true;
      finishSong(true);
    }
  };

  const resetAndStart = (initialMs = startTimeMs) => {
    const flat = flattenChartNotes(song.chart).filter((n) => n.timeMs >= Math.max(0, initialMs - 200));
    const sim = simRef.current;
    sim.notes = flat
      .map((n) => ({
        ...n,
        hit: false,
        missed: false,
        holding: false,
        holdProgressMs: 0,
        holdReleasedEarly: false,
      }))
      .sort((a, b) => a.timeMs - b.timeMs);
    sim.noteScanStart = 0;
    sim.events = (song.chart.events || [])
      .filter((ev) => ev.timeMs >= Math.max(0, initialMs - 100))
      .map((ev) => ({ ...ev, fired: false }));
    assetsRef.current.player = assetsRef.current.basePlayer;
    assetsRef.current.opponent = assetsRef.current.baseOpponent;
    assetsRef.current.gf = assetsRef.current.baseGf;
    assetsRef.current.stageImg = assetsRef.current.baseStageImg;
    assetsRef.current.rawStageImg = assetsRef.current.rawBaseStageImg;
    sim.activeStage = assetsRef.current.baseStage;
    sim.splashes = [];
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
    sim.lastStep = -1;
    sim.lastSection = -1;
    sim.lastBeatTimeMs = initialMs;
    sim.playerIdleBeatMs = initialMs;
    sim.oppIdleBeatMs = initialMs;
    sim.gfIdleBeatMs = initialMs;
    sim.playerIdleHoldUntil = 0;
    sim.oppIdleHoldUntil = 0;
    sim.gfIdleHoldUntil = 0;
    sim.beatPulse = 0;
    sim.eventCamZoom = 0;
    applyStageCameraDefaults(assetsRef.current.baseStage);
    const sec0 = song.chart.notes[0];
    const initialWho = sec0?.gfSection ? 'gf' : sec0?.mustHitSection !== false ? 'boyfriend' : 'dad';
    focusCameraOn(initialWho);
    sim.camFollowX = sim.targetCamFollowX;
    sim.camFollowY = sim.targetCamFollowY;
    sim.camZooming = true;
    sim.camZoomingMult = 1;
    sim.scrollSpeedMult = 1;
    sim.playerAltIdle = false;
    sim.oppAltIdle = false;
    sim.gfAltIdle = false;
    sim.shakeUntil = 0;
    sim.shakeIntensity = 0;
    sim.flashAlpha = 0;
    sim.flashDecay = 1.9;
    sim.fadeAlpha = 0;
    sim.fadeTarget = 0;
    sim.fadeSpeed = 1;
    sim.fadeColor = '#000000';
    sim.fadeLayer = 'all';
    sim.hudAlpha = 1;
    sim.targetHudAlpha = 1;
    sim.hudFadeSpeed = 4;
    sim.barsRatio = 0;
    sim.targetBarsRatio = 0;
    sim.subtitle = '';
    sim.subtitleUntil = 0;
    sim.gfSpeedMult = 1;
    sim.popupImages = [];
    sim.judgement = null;
    sim.finished = false;
    sim.paused = false;
    sim.lastTickStep = -1;
    sim.songTimeMs = initialMs;
    sim.luaStrums = createInitialLuaStrums(settings.downscroll, settings.middlescroll);
    sim.luaChars = {
      boyfriend: createDefaultLuaCharMod(),
      dad: createDefaultLuaCharMod(),
      gf: createDefaultLuaCharMod(),
    };
    sim.luaHud = createDefaultLuaHudMod();
    sim.luaCamGame = { zoom: 1, alpha: 1, visible: true, angle: 0, x: 0, y: 0 };
    sim.luaCamOther = { zoom: 1, alpha: 1, visible: true, angle: 0 };
    sim.keysPressed.clear();
    sim.keysJustPressed.clear();
    sim.cutsceneWaitMode = 'none';
    sim.endCutsceneHandled = false;
    sim.seenCutscene = initialMs > 0;
    sim.seenDialogue = initialMs > 0;
    const songDialogue = initialMs === 0 ? modDialogues?.find((d) => d.songId === song.id || d.songSlug === slugifySimple(song.title)) : null;
    if (songDialogue && songDialogue.enabled !== false && songDialogue.lines && songDialogue.lines.length > 0 && !sim.seenDialogue) {
      sim.seenDialogue = true;
      sim.running = false;
      sim.countdownActive = false;
      setActiveDialogue({
        config: songDialogue,
        lineIndex: 0,
        displayedText: '',
        typing: true,
        boxType: songDialogue.boxType || 'normal',
      });
      engineRef.current?.stop();
      return;
    }
    cutscenePendingStartMsRef.current = initialMs;
    setActiveCutscene(null);
    setPaused(false);
    setResult(null);
    setIsNewBest(false);

    // Mount active Lua 5.3 runtime for this run
    luaRuntimeRef.current?.destroy();
    luaRuntimeRef.current = null;
    if (loadedLuaScriptsRef.current.length > 0) {
      const rt = new PsychLuaRuntime(createLuaHostBridge(), loadedLuaScriptsRef.current);
      luaRuntimeRef.current = rt;
      cutsceneHookPhaseRef.current = 'countdown';
      try {
        rt.callHook('onCreate', []);
        rt.callHook('onCreatePost', []);
        rt.callHook('onStartCountdown', []);
      } finally {
        cutsceneHookPhaseRef.current = 'none';
      }
      if (rt.errors.length > 0) {
        console.warn('[PsychLua errors]', rt.errors);
      }
    }

    if ((simRef.current.cutsceneWaitMode as string) === 'countdown') {
      sim.running = false;
      sim.countdownActive = false;
      setCountdownText(null);
      engineRef.current?.stop();
      return;
    }

    beginCountdownOrPlay(initialMs);
  };

  // Load audio + character sprites + stage background
  useEffect(() => {
    let cancelled = false;
    const engine = new RhythmAudioEngine();
    engine.setVolumes(settings.instVolume, settings.voicesVolume);
    engineRef.current = engine;

    const loadAll = async () => {
      setLoading(true);
      const [instAsset, voicesAsset, pAssets, oAssets, gAssets, stageUrl, loadedSkin, loadedSplashes] =
        await Promise.all([
          song.instAssetId ? getAsset(song.instAssetId) : Promise.resolve(undefined),
          song.voicesAssetId ? getAsset(song.voicesAssetId) : Promise.resolve(undefined),
          loadCharacterAssets(playerChar),
          loadCharacterAssets(opponentChar),
          loadCharacterAssets(gfChar),
          getAssetObjectUrl(stage?.bgAssetId),
          loadCustomNoteSkin(noteSkinAssetId, noteSkinXmlAssetId),
          loadCustomNoteSplashes(noteSplashAssetId, noteSplashXmlAssetId),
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

      // Preload stages referenced by Change Stage events (downscale large textures for mobile FPS)
      const maxStageDim = getMaxStageTextureDim(settings.performanceMode);
      const scaledMainStageImg = downscaleImageIfNeeded(stageImg, maxStageDim);
      const stagesByName = new Map<
        string,
        { stage: StageRecord; img: HTMLImageElement | HTMLCanvasElement | null; rawImg: HTMLImageElement | null }
      >();
      if (stage) {
        stagesByName.set(stage.name.toLowerCase(), {
          stage,
          img: scaledMainStageImg,
          rawImg: stageImg,
        });
      }
      const hasStageSwapEvent = (song.chart.events || []).some((ev) =>
        /change\s*stage/i.test(ev.name)
      );
      if (hasStageSwapEvent && modStages && modStages.length > 0) {
        await Promise.all(
          modStages.map(async (st) => {
            const key = st.name.toLowerCase();
            if (stagesByName.has(key)) return;
            const url = await getAssetObjectUrl(st.bgAssetId);
            let img: HTMLImageElement | null = null;
            if (url) {
              img = await new Promise((resolve) => {
                const el = new Image();
                el.onload = () => resolve(el);
                el.onerror = () => resolve(null);
                el.src = url;
              });
            }
            stagesByName.set(key, {
              stage: st,
              img: downscaleImageIfNeeded(img, maxStageDim),
              rawImg: img,
            });
          })
        );
      }

      // Preload mod images/ assets (plus companion XMLs for makeAnimatedLuaSprite)
      const imagesByKey = new Map<string, HTMLImageElement>();
      const loadedImgsById = new Map<string, { img: HTMLImageElement; xmlText?: string }>();
      if (modImages && modImages.length > 0) {
        await Promise.all(
          modImages.map(async (rec) => {
            const url = await getAssetObjectUrl(rec.assetId);
            if (!url) return;
            const [loadedImg, xmlAsset] = await Promise.all([
              new Promise<HTMLImageElement | null>((resolve) => {
                const el = new Image();
                el.onload = () => resolve(el);
                el.onerror = () => resolve(null);
                el.src = url;
              }),
              rec.xmlAssetId ? getAsset(rec.xmlAssetId) : Promise.resolve(undefined),
            ]);
            if (!loadedImg) return;
            const xmlText = xmlAsset ? await xmlAsset.blob.text() : undefined;
            loadedImgsById.set(rec.id, { img: loadedImg, xmlText });
            const fileStem = rec.fileName.replace(/\.[^.]+$/, '');
            const keys = [
              rec.name.toLowerCase(),
              rec.fileName.toLowerCase(),
              fileStem.toLowerCase(),
              rec.path.toLowerCase(),
              rec.path.replace(/\.[^.]+$/, '').toLowerCase(),
            ];
            for (const k of keys) {
              if (k && !imagesByKey.has(k)) imagesByKey.set(k, loadedImg);
            }
          })
        );
      }

      const luaImageMap = buildImageLookupMap(modImages, loadedImgsById);
      const registerStageImgInLuaMap = (st: StageRecord, img: HTMLImageElement | null) => {
        if (!img) return;
        const fileName = st.bgFileName || `${st.name}.png`;
        const fileStem = fileName.replace(/\.[^.]+$/, '').toLowerCase();
        const stNameLower = st.name.toLowerCase();
        const stSlugLower = slugifySimple(st.name);
        const entry: LuaImageLookupEntry = {
          img,
          path: `stages/${fileStem}`,
          fileName,
        };
        for (const k of [
          stNameLower,
          stSlugLower,
          fileName.toLowerCase(),
          fileStem,
          `stages/${stNameLower}`,
          `stages/${stSlugLower}`,
          `stages/${fileStem}`,
          `images/stages/${fileStem}`,
        ]) {
          if (k && !luaImageMap.has(k)) luaImageMap.set(k, entry);
        }
      };
      if (stage && stageImg) {
        registerStageImgInLuaMap(stage, stageImg);
      }
      for (const [, entry] of stagesByName.entries()) {
        registerStageImgInLuaMap(entry.stage, entry.rawImg);
      }

      // Preload mod videos/ cutscene assets (MP4, WebM, MOV)
      const videosByKey = new Map<string, { url: string; fileName: string; name: string; path: string }>();
      const allVideos: Array<{ url: string; fileName: string; name: string; path: string }> = [];
      if (modVideos && modVideos.length > 0) {
        await Promise.all(
          modVideos.map(async (vid) => {
            const url = await getAssetObjectUrl(vid.assetId);
            if (!url) return;
            const entry = { url, fileName: vid.fileName, name: vid.name, path: vid.path };
            allVideos.push(entry);
            const normPath = vid.path.replace(/\\/g, '/').toLowerCase();
            const noExtPath = normPath.replace(/\.[^.]+$/, '');
            const strippedVideos = noExtPath.replace(/^.*?videos\//, '');
            const base = vid.fileName.toLowerCase();
            const stem = base.replace(/\.[^.]+$/, '');
            const slug = vid.name.toLowerCase();
            const compact = stem.replace(/[^a-z0-9]/g, '');
            for (const k of [
              normPath,
              noExtPath,
              strippedVideos,
              base,
              stem,
              slug,
              compact ? `__compact:${compact}` : '',
            ]) {
              if (k && !videosByKey.has(k)) videosByKey.set(k, entry);
            }
          })
        );
      }

      // Filter and load active Lua 5.3 scripts for this song & stage
      const songSlug = slugifySimple(song.title);
      const compactSongSlug = song.title.toLowerCase().replace(/[^a-z0-9]/g, '');
      const songEventNames = new Set(
        (song.chart.events || []).map((ev) => ev.name.trim().toLowerCase()).filter(Boolean)
      );
      const songNoteTypes = new Set(
        song.chart.notes
          .flatMap((sec) => sec.sectionNotes.map((n) => (typeof n[3] === 'string' ? n[3].trim().toLowerCase() : '')))
          .filter(Boolean)
      );
      const stageNameLower = stage?.name.toLowerCase() || '';
      const stageLuaLower = stage?.luaFileName?.toLowerCase() || '';

      const applicableScripts = (modScripts || []).filter((sc) => {
        if (sc.disabled || sc.kind !== 'lua' || sc.source === 'chart' || !sc.assetId) return false;
        if (sc.scope === 'global' || sc.scope === 'custom') return true;
        if (sc.scope === 'song') {
          const scCompact = (sc.songSlug || '').toLowerCase().replace(/[^a-z0-9]/g, '');
          return sc.songSlug === songSlug || (Boolean(compactSongSlug) && scCompact === compactSongSlug);
        }
        if (sc.scope === 'stage') {
          if (!stage) return true;
          return (
            sc.name.toLowerCase() === stageNameLower ||
            (Boolean(stageLuaLower) && sc.fileName.toLowerCase() === stageLuaLower)
          );
        }
        if (sc.scope === 'event') {
          return (
            songEventNames.has(sc.name.toLowerCase()) ||
            sc.detectedEvents.some((e) => songEventNames.has(e.toLowerCase()))
          );
        }
        if (sc.scope === 'notetype') {
          return (
            songNoteTypes.has(sc.name.toLowerCase()) ||
            sc.detectedNoteTypes.some((nt) => songNoteTypes.has(nt.toLowerCase()))
          );
        }
        return false;
      });

      const loadedLuaInputs: LoadedLuaScriptInput[] = [];
      await Promise.all(
        applicableScripts.map(async (sc) => {
          if (!sc.assetId) return;
          try {
            const asset = await getAsset(sc.assetId);
            if (!asset) return;
            const code = await asset.blob.text();
            if (code.trim()) {
              loadedLuaInputs.push({
                id: sc.id,
                name: sc.name,
                fileName: sc.fileName,
                code,
              });
            }
          } catch {
            // ignore unreadable script
          }
        })
      );
      loadedLuaScriptsRef.current = loadedLuaInputs;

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
        stageImg: scaledMainStageImg,
        baseStageImg: scaledMainStageImg,
        rawStageImg: stageImg,
        rawBaseStageImg: stageImg,
        baseStage: stage,
        stagesByName,
        imagesByKey,
        luaImageMap,
        videosByKey,
        allVideos,
        noteSkin: loadedSkin,
        noteSplashes: loadedSplashes,
      };
      simRef.current.durationMs = loaded.durationMs;
      setLoading(false);
      resetAndStart(startTimeMs);
    };

    loadAll();

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafRef.current);
      luaRuntimeRef.current?.destroy();
      luaRuntimeRef.current = null;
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
    modImages,
    modVideos,
    modScripts,
    noteSkinAssetId,
    noteSkinXmlAssetId,
    noteSplashAssetId,
    noteSplashXmlAssetId,
    startTimeMs,
  ]);

  useEffect(() => {
    engineRef.current?.setVolumes(settings.instVolume, settings.voicesVolume);
  }, [settings.instVolume, settings.voicesVolume]);

  const finishSong = (cleared: boolean) => {
    const sim = simRef.current;
    if (sim.finished) return;
    if (cleared && !sim.endCutsceneHandled && luaRuntimeRef.current) {
      cutsceneHookPhaseRef.current = 'endSong';
      try {
        luaRuntimeRef.current.callHook('onEndSong', []);
      } finally {
        cutsceneHookPhaseRef.current = 'none';
      }
      sim.endCutsceneHandled = true;
      if (sim.cutsceneWaitMode === 'endSong') {
        sim.running = false;
        engineRef.current?.pause();
        return;
      }
    } else if (!cleared) {
      luaRuntimeRef.current?.callHook('onGameOver', []);
    }
    sim.finished = true;
    sim.running = false;
    engineRef.current?.pause();

    const accuracy =
      sim.totalJudged > 0 ? Math.min(100, (sim.weightedHitSum / sim.totalJudged) * 100) : 100;
    const finalScore = Math.round(sim.score);
    const finalRating = getRatingFromAccuracy(accuracy, sim.misses);
    let newBest = false;
    if (cleared && !settings.botplay) {
      newBest = savePersonalBest(modId, song.id, song.difficulty, {
        score: finalScore,
        accuracy,
        rating: finalRating,
        misses: sim.misses,
        maxCombo: sim.maxCombo,
        updatedAt: Date.now(),
      });
    }
    setIsNewBest(newBest);
    setResult({
      songId: song.id,
      songTitle: song.title,
      score: finalScore,
      accuracy,
      maxCombo: sim.maxCombo,
      sicks: sim.sicks,
      goods: sim.goods,
      bads: sim.bads,
      shits: sim.shits,
      misses: sim.misses,
      totalNotes: sim.notes.filter((n) => n.side === 'player' && !isHurtNoteType(n.noteType)).length,
      cleared,
      rating: finalRating,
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

  const canAssetsPlayAnim = (
    assets: LoadedCharacterAssets | null,
    animName: AnimationName
  ): boolean => {
    if (!assets) return false;
    if (assets.record.mode === 'none') return true;
    const cfg = assets.record.animations[animName];
    if (!cfg) return false;
    if (assets.record.mode === 'sparrow') {
      return getFramesForAnimation(assets.sparrowFrames, cfg).length > 0;
    }
    if (assets.record.mode === 'grid') {
      return Boolean(cfg.gridFrames && cfg.gridFrames.length > 0);
    }
    if (assets.record.mode === 'frames') {
      return Boolean(assets.frameImages[animName] && assets.frameImages[animName]!.length > 0);
    }
    return false;
  };

  const triggerGfSingForNote = (
    note: ActiveNoteState,
    stepMs: number,
    now: number
  ): { gfSang: boolean; isDuet: boolean } => {
    const ntLower = (note.noteType || '').trim().toLowerCase();
    const isDuet = isGfDuetNoteType(note.noteType);
    if (!note.gfNote || ntLower === 'no animation') {
      return { gfSang: false, isDuet };
    }
    const gfAssets = assetsRef.current.gf;
    if (!gfAssets) return { gfSang: false, isDuet };

    const gfRec = gfAssets.record;
    const baseSing = LANE_SING_ANIMS[note.lane];
    const altKey = `${baseSing}-alt`;
    const resolvedAnim: AnimationName =
      ntLower === 'hey!' && canAssetsPlayAnim(gfAssets, 'hey')
        ? 'hey'
        : ntLower === 'alt animation' && canAssetsPlayAnim(gfAssets, altKey)
          ? altKey
          : canAssetsPlayAnim(gfAssets, baseSing)
            ? baseSing
            : '';

    if (!resolvedAnim) {
      return { gfSang: false, isDuet };
    }
    const gfCfg = gfRec.animations[resolvedAnim];
    const durMs =
      Math.max(stepMs * 2.5, note.sustainMs + (gfRec.singDuration || 4) * stepMs) +
      (gfCfg?.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS);
    const sim = simRef.current;
    sim.gfAnim = resolvedAnim;
    sim.gfAnimStart = now;
    sim.gfHoldUntil = now + durMs;
    return { gfSang: true, isDuet };
  };

  const triggerGfAnimByCandidates = (candidates: string[], now = performance.now()): boolean => {
    const gfAssets = assetsRef.current.gf;
    const anims = gfAssets?.record.animations;
    if (!gfAssets || !anims) return false;
    const keys = Object.keys(anims);
    let resolvedKey: string | undefined;
    for (const c of candidates) {
      const lower = c.toLowerCase();
      resolvedKey = keys.find((k) => k.toLowerCase() === lower);
      if (resolvedKey) break;
    }
    if (!resolvedKey) {
      for (const c of candidates) {
        const lower = c.toLowerCase();
        resolvedKey = keys.find((k) => k.toLowerCase().includes(lower));
        if (resolvedKey) break;
      }
    }
    if (!resolvedKey) return false;
    const cfg = anims[resolvedKey];
    const frameCount =
      cfg.sparrowFrameNames?.length ||
      cfg.frameAssetIds?.length ||
      cfg.gridFrames?.length ||
      12;
    const durMs =
      Math.max(550, Math.min(3000, (frameCount / Math.max(1, cfg.fps || 24)) * 1000)) +
      Math.max(0, cfg.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS);
    const sim = simRef.current;
    sim.gfAnim = resolvedKey;
    sim.gfAnimStart = now;
    sim.gfHoldUntil = now + durMs;
    return true;
  };

  const registerMiss = (lane: NoteLane, note?: ActiveNoteState) => {
    const sim = simRef.current;
    const now = performance.now();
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
    sim.playerAnimStart = now;
    sim.playerHoldUntil =
      now + 420 + (missCfg?.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS);
    triggerGfAnimByCandidates(['cry', 'sad'], now);
    luaRuntimeRef.current?.callHook('noteMiss', [
      note ? sim.notes.indexOf(note) : -1,
      lane,
      note?.noteType || '',
      Boolean(note && note.sustainMs > 30),
    ]);
    if (settings.muteVoicesOnMiss !== false) {
      engineRef.current?.setVoicesMutedByMiss(true);
    }
    triggerJudgement('Miss', '#f43f5e');

    if (sim.health <= 0 && !settings.botplay && !settings.noFail) {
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
        triggerGfAnimByCandidates(['cry', 'sad'], now);
        sim.shakeUntil = now + 260;
        sim.shakeIntensity = 9;
        if (settings.flashingLights !== false) {
          sim.flashAlpha = 0.34;
          sim.flashColor = '#ff2a3c';
        }
        if (settings.muteVoicesOnMiss !== false) {
          engineRef.current?.setVoicesMutedByMiss(true);
        }
        triggerJudgement('Ouch!', '#ff2a3c', bestNote.noteType);
        if (sim.health <= 0 && !settings.botplay && !settings.noFail) {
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
        engineRef.current?.playHitsound(settings.hitsoundVolume ?? 0.7);
      }

      if (bestDiff <= WIN_SICK) {
        sim.sicks += 1;
        sim.score += 350;
        sim.weightedHitSum += 1;
        sim.health = Math.min(2, sim.health + 0.048);
        if (settings.noteSplashes !== false) {
          sim.splashes.push({ lane, createdAt: now, seed: Math.random() });
          if (sim.splashes.length > 24) sim.splashes.shift();
        }
        triggerJudgement('Sick!', '#22c55e', `${Math.round(bestNote.timeMs - currentMs)}ms`);
      } else if (bestDiff <= WIN_GOOD) {
        sim.goods += 1;
        sim.score += 200;
        sim.weightedHitSum += 0.78;
        sim.health = Math.min(2, sim.health + 0.025);
        if (settings.noteSplashes !== false) {
          sim.splashes.push({ lane, createdAt: now, seed: Math.random() });
          if (sim.splashes.length > 24) sim.splashes.shift();
        }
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
      const ntLower = (bestNote.noteType || '').trim().toLowerCase();
      if (ntLower !== 'no animation') {
        const { gfSang, isDuet } = triggerGfSingForNote(bestNote, stepMs, now);
        if (!gfSang || isDuet) {
          const baseSing = LANE_SING_ANIMS[lane];
          const altKey = `${baseSing}-alt`;
          const resolvedAnim: AnimationName =
            ntLower === 'hey!' && activePlayerRec?.animations['hey']
              ? 'hey'
              : ntLower === 'alt animation' && activePlayerRec?.animations[altKey]
                ? altKey
                : baseSing;
          const singCfg = activePlayerRec?.animations[resolvedAnim];
          const singDurMs =
            Math.max(stepMs * 2.5, (activePlayerRec?.singDuration || 4) * stepMs) +
            (singCfg?.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS);
          sim.playerAnim = resolvedAnim;
          sim.playerAnimStart = now;
          sim.playerHoldUntil = now + singDurMs;
        }
        if (ntLower === 'hey!' && !gfSang) {
          triggerGfAnimByCandidates(['hey', 'cheer'], now);
        }
      }
      luaRuntimeRef.current?.callHook('goodNoteHit', [
        sim.notes.indexOf(bestNote),
        lane,
        bestNote.noteType || '',
        bestNote.sustainMs > 30,
      ]);
    } else {
      sim.laneFlash[lane] = { type: 'press', time: now };
      if (!settings.ghostTapping) {
        luaRuntimeRef.current?.callHook('noteMissPress', [lane]);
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
    if (sim.finished || sim.countdownActive || sim.cutsceneWaitMode !== 'none') return;
    if (!sim.paused) {
      sim.paused = true;
      sim.songTimeMs = engineRef.current?.pause() ?? sim.songTimeMs;
      luaRuntimeRef.current?.callHook('onPause', []);
      setPaused(true);
    } else {
      sim.paused = false;
      engineRef.current?.play(sim.songTimeMs);
      luaRuntimeRef.current?.callHook('onResume', []);
      setPaused(false);
    }
  };

  // Auto-pause when switching browser tabs or minimizing window
  useEffect(() => {
    if (settings.autoPause === false) return;
    const onVisibility = () => {
      if (document.hidden && simRef.current.running && !simRef.current.paused && !simRef.current.finished && !simRef.current.countdownActive) {
        simRef.current.paused = true;
        simRef.current.songTimeMs = engineRef.current?.pause() ?? simRef.current.songTimeMs;
        setPaused(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [settings.autoPause]);

  // Keyboard bindings
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const luaKey = normalizeLuaKeyName(e);
      if (!e.repeat) {
        simRef.current.keysPressed.add(luaKey);
        simRef.current.keysJustPressed.add(luaKey);
      }
      if (e.repeat) return;
      if (activeDialogueRef.current) {
        if (e.code === 'Enter' || e.code === 'Space') {
          e.preventDefault();
          advanceDialogue();
        } else if (e.code === 'Escape') {
          e.preventDefault();
          skipDialogue();
        }
        return;
      }
      if (simRef.current.cutsceneWaitMode !== 'none') {
        if (e.code === 'Enter' || e.code === 'Space' || e.code === 'Escape') {
          e.preventDefault();
          completeActiveCutscene();
        }
        return;
      }
      if (e.code === 'Escape' || e.code === 'KeyP') {
        e.preventDefault();
        togglePause();
        return;
      }
      if (simRef.current.paused && !simRef.current.finished) {
        if (e.code === 'KeyR') {
          e.preventDefault();
          resetAndStart(startTimeMs);
          return;
        }
        if (e.code === 'Enter') {
          e.preventDefault();
          togglePause();
          return;
        }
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
      simRef.current.keysPressed.delete(normalizeLuaKeyName(e));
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

  // Pointer multi-touch handling directly on canvas (supports sliding between lanes)
  const resolveTouchLane = (px: number, py: number, width: number, height: number): NoteLane | null => {
    for (const pad of simRef.current.touchPadRects) {
      if (px >= pad.x && px <= pad.x + pad.w && py >= pad.y && py <= pad.y + pad.h) {
        return pad.lane;
      }
    }
    if (showTouchPads && py > height * 0.45) {
      return Math.max(0, Math.min(3, Math.floor((px / Math.max(1, width)) * 4))) as NoteLane;
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    engineRef.current?.ensureContext();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    const lane = resolveTouchLane(px, py, rect.width, rect.height);
    if (lane !== null) {
      e.preventDefault();
      canvas.setPointerCapture?.(e.pointerId);
      simRef.current.activePointers.set(e.pointerId, lane);
      handleLanePress(lane);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const prevLane = simRef.current.activePointers.get(e.pointerId);
    if (prevLane === undefined) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const nextLane = resolveTouchLane(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height);
    if (nextLane !== null && nextLane !== prevLane) {
      simRef.current.activePointers.set(e.pointerId, nextLane);
      const stillHeldPrev = Array.from(simRef.current.activePointers.values()).includes(prevLane);
      if (!stillHeldPrev) {
        handleLaneRelease(prevLane);
      }
      handleLanePress(nextLane);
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
    let cachedGradW = 0;
    let cachedGradH = 0;
    let cachedFallbackGrad: CanvasGradient | null = null;

    const syncCanvasMetrics = () => {
      const dpr = getOptimalCanvasDpr(settings.performanceMode);
      const w = canvas.clientWidth || window.innerWidth;
      const h = canvas.clientHeight || window.innerHeight;
      const safeBottom = safeBottomProbeRef.current?.clientHeight || 0;
      const targetW = Math.max(1, Math.round(w * dpr));
      const targetH = Math.max(1, Math.round(h * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      canvasMetricsRef.current = { w, h, dpr, safeBottom };
      cachedFallbackGrad = null;
    };

    syncCanvasMetrics();
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(syncCanvasMetrics);
      resizeObserver.observe(canvas);
    }
    window.addEventListener('resize', syncCanvasMetrics);

    const tick = (now: number) => {
      const dtSec = Math.min(0.05, Math.max(0, (now - lastFramePerf) / 1000));
      lastFramePerf = now;

      const cw = canvas.clientWidth;
      const ch = canvas.clientHeight;
      if (
        cw > 0 &&
        ch > 0 &&
        (cw !== canvasMetricsRef.current.w || ch !== canvasMetricsRef.current.h)
      ) {
        syncCanvasMetrics();
      }
      const { w, h, dpr: canvasDpr, safeBottom } = canvasMetricsRef.current;
      const isPortrait = h > w * 1.05;
      const sim = simRef.current;

      // BPM-synced 3-2-1-GO! countdown with metronome ticks
      if (sim.running && sim.countdownActive && !sim.paused) {
        const elapsed = now - sim.countdownStartPerf;
        const beatIdx = Math.floor(elapsed / Math.max(100, sim.countdownBeatMs));
        let nextLabel = '';
        if (beatIdx <= 0) nextLabel = '3';
        else if (beatIdx === 1) nextLabel = '2';
        else if (beatIdx === 2) nextLabel = '1';
        else if (beatIdx === 3) nextLabel = 'GO!';
        else {
          sim.countdownActive = false;
          engineRef.current?.play(startTimeMs);
          luaRuntimeRef.current?.callHook('onSongStart', []);
          nextLabel = '';
        }
        if (nextLabel !== lastCountdownLabel) {
          lastCountdownLabel = nextLabel;
          setCountdownText(nextLabel || null);
          if (nextLabel) {
            setCountdownKey((k) => k + 1);
            if (beatIdx > 0) {
              engineRef.current?.playMetronomeClick(nextLabel === 'GO!');
              luaRuntimeRef.current?.callHook('onCountdownTick', [beatIdx]);
            }
          }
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

        const curStepInt = Math.floor(curStep);
        if (curStepInt > sim.lastStep && curStepInt >= 0) {
          const stepsStart = sim.lastStep < 0 ? curStepInt : sim.lastStep + 1;
          for (let sIdx = stepsStart; sIdx <= curStepInt && sIdx < stepsStart + 8; sIdx++) {
            luaRuntimeRef.current?.callHook('onStepHit', []);
          }
          sim.lastStep = curStepInt;
        }

        if (curBeat > sim.lastBeat && curBeat >= 0) {
          sim.lastBeat = curBeat;
          const beatTimeMs = stepToTime(curBeat * 4, timing);
          sim.lastBeatTimeMs = beatTimeMs;

          const playerEvery = Math.max(1, Math.round(activePlayerAssets?.record.idleEveryBeats || 1));
          const oppEvery = Math.max(1, Math.round(activeOppAssets?.record.idleEveryBeats || 1));
          const gfEvery = Math.max(
            1,
            Math.round((activeGfAssets?.record.idleEveryBeats || 1) * sim.gfSpeedMult)
          );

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

          const curSecIdx = Math.floor(curBeat / 4);
          if (curSecIdx > sim.lastSection) {
            sim.lastSection = curSecIdx;
            const sec = song.chart.notes[curSecIdx];
            const camWho = sec?.gfSection ? 'gf' : sec?.mustHitSection !== false ? 'boyfriend' : 'dad';
            focusCameraOn(camWho);
            luaRuntimeRef.current?.callHook('onSectionHit', []);
            luaRuntimeRef.current?.callHook('onMoveCamera', [camWho]);
          }
          luaRuntimeRef.current?.callHook('onBeatHit', []);
        }
        // Phase-locked beat bounce curve (zero drift at any FPS or BPM shift)
        sim.beatPulse = logicTime >= 0 ? Math.pow(1 - beatPhase, 3) : 0;
        sim.eventCamZoom = Math.max(0, sim.eventCamZoom - dtSec * 3.2);
        sim.flashAlpha = Math.max(0, sim.flashAlpha - dtSec * sim.flashDecay);
        sim.baseEventZoom += (sim.targetCamZoom - sim.baseEventZoom) * Math.min(1, dtSec * 5.5);
        const followLerp = Math.min(1, dtSec * 5.2 * Math.max(0.2, sim.cameraSpeed));
        sim.camFollowX += (sim.targetCamFollowX - sim.camFollowX) * followLerp;
        sim.camFollowY += (sim.targetCamFollowY - sim.camFollowY) * followLerp;
        if (Math.abs(sim.fadeTarget - sim.fadeAlpha) > 0.002) {
          const step = sim.fadeSpeed * dtSec;
          if (sim.fadeAlpha < sim.fadeTarget) {
            sim.fadeAlpha = Math.min(sim.fadeTarget, sim.fadeAlpha + step);
          } else {
            sim.fadeAlpha = Math.max(sim.fadeTarget, sim.fadeAlpha - step);
          }
        } else {
          sim.fadeAlpha = sim.fadeTarget;
        }
        if (Math.abs(sim.targetHudAlpha - sim.hudAlpha) > 0.002) {
          const step = sim.hudFadeSpeed * dtSec;
          sim.hudAlpha =
            sim.hudAlpha < sim.targetHudAlpha
              ? Math.min(sim.targetHudAlpha, sim.hudAlpha + step)
              : Math.max(sim.targetHudAlpha, sim.hudAlpha - step);
        } else {
          sim.hudAlpha = sim.targetHudAlpha;
        }
        sim.barsRatio += (sim.targetBarsRatio - sim.barsRatio) * Math.min(1, dtSec * 7.5);
        if (sim.subtitle && sim.subtitleUntil > 0 && now > sim.subtitleUntil) {
          sim.subtitle = '';
          sim.subtitleUntil = 0;
        }

        // Fire chart events at their exact strum time (dispatches built-in engine effects + Lua `onEvent`)
        for (const ev of sim.events) {
          if (ev.fired || ev.timeMs > logicTime) continue;
          ev.fired = true;
          executeChartEvent(ev.name, ev.value1 || '', ev.value2 || '', ev.timeMs);
        }

        const activePlayerRec = assetsRef.current.player?.record || playerChar;
        const activeOppRec = assetsRef.current.opponent?.record || opponentChar;

        // Advance scan cursor past completed/old notes so long charts stay O(visible)
        while (sim.noteScanStart < sim.notes.length) {
          const head = sim.notes[sim.noteScanStart];
          if (!head.holding && (head.hit || head.missed) && head.timeMs + head.sustainMs < logicTime - 2000) {
            sim.noteScanStart += 1;
          } else {
            break;
          }
        }

        // Process opponent auto-play, botplay, sustains, hurt notes, and missed notes
        for (let noteIdx = sim.noteScanStart; noteIdx < sim.notes.length; noteIdx++) {
          const note = sim.notes[noteIdx];
          if (note.timeMs > logicTime + WIN_SHIT + 60) break;
          const isHurt = isHurtNoteType(note.noteType);
          if (note.side === 'opponent') {
            if (!note.hit && note.timeMs <= logicTime) {
              note.hit = true;
              if (isHurt) continue;
              sim.oppFlash[note.lane] = now;
              const ntLower = (note.noteType || '').trim().toLowerCase();
              if (ntLower !== 'no animation') {
                const { gfSang, isDuet } = triggerGfSingForNote(note, stepMsNow, now);
                if (!gfSang || isDuet) {
                  const baseSing = LANE_SING_ANIMS[note.lane];
                  const altKey = `${baseSing}-alt`;
                  const resolvedAnim: AnimationName =
                    ntLower === 'hey!' && activeOppRec?.animations['hey']
                      ? 'hey'
                      : ntLower === 'alt animation' && activeOppRec?.animations[altKey]
                        ? altKey
                        : baseSing;
                  sim.oppAnim = resolvedAnim;
                  sim.oppAnimStart = now;
                  const oppSingCfg = activeOppRec?.animations[resolvedAnim];
                  sim.oppHoldUntil =
                    now +
                    Math.max(stepMsNow * 2.5, note.sustainMs + (activeOppRec?.singDuration || 4) * stepMsNow) +
                    (oppSingCfg?.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS);
                }
              }
              luaRuntimeRef.current?.callHook('opponentNoteHit', [
                noteIdx,
                note.lane,
                note.noteType || '',
                note.sustainMs > 30,
              ]);
            }
          } else {
            // Player side
            if (settings.botplay && !note.hit && !isHurt && note.timeMs <= logicTime) {
              note.hit = true;
              if (note.sustainMs > 40) note.holding = true;
              sim.laneFlash[note.lane] = { type: 'hit', time: now };
              if (settings.noteSplashes !== false) {
                sim.splashes.push({ lane: note.lane, createdAt: now, seed: Math.random() });
                if (sim.splashes.length > 24) sim.splashes.shift();
              }
              sim.sicks += 1;
              sim.score += 350;
              sim.combo += 1;
              sim.maxCombo = Math.max(sim.maxCombo, sim.combo);
              sim.weightedHitSum += 1;
              sim.totalJudged += 1;
              sim.health = Math.min(2, sim.health + 0.04);
              const ntLower = (note.noteType || '').trim().toLowerCase();
              if (ntLower !== 'no animation') {
                const { gfSang, isDuet } = triggerGfSingForNote(note, stepMsNow, now);
                if (!gfSang || isDuet) {
                  const baseSing = LANE_SING_ANIMS[note.lane];
                  const altKey = `${baseSing}-alt`;
                  const resolvedAnim: AnimationName =
                    ntLower === 'hey!' && activePlayerRec?.animations['hey']
                      ? 'hey'
                      : ntLower === 'alt animation' && activePlayerRec?.animations[altKey]
                        ? altKey
                        : baseSing;
                  const plySingCfg = activePlayerRec?.animations[resolvedAnim];
                  sim.playerAnim = resolvedAnim;
                  sim.playerAnimStart = now;
                  sim.playerHoldUntil =
                    now +
                    Math.max(
                      stepMsNow * 2.5,
                      note.sustainMs + (activePlayerRec?.singDuration || 4) * stepMsNow
                    ) +
                    (plySingCfg?.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS);
                }
                if (ntLower === 'hey!' && !gfSang) {
                  triggerGfAnimByCandidates(['hey', 'cheer'], now);
                }
              }
              if (settings.hitsounds) engine?.playHitsound(settings.hitsoundVolume ?? 0.7);
              luaRuntimeRef.current?.callHook('goodNoteHit', [
                noteIdx,
                note.lane,
                note.noteType || '',
                note.sustainMs > 30,
              ]);
            }

            if (note.holding) {
              const endMs = note.timeMs + note.sustainMs;
              const prevProg = note.holdProgressMs;
              note.holdProgressMs = Math.min(note.sustainMs, Math.max(0, logicTime - note.timeMs));
              if (note.holdProgressMs > prevProg) {
                sim.score += (note.holdProgressMs - prevProg) * 0.25;
                sim.health = Math.min(2, sim.health + dtSec * 0.08);
                const gfAssets = assetsRef.current.gf;
                const holdSing = LANE_SING_ANIMS[note.lane];
                const gfHolds = Boolean(note.gfNote && gfAssets && canAssetsPlayAnim(gfAssets, holdSing));
                const isDuet = isGfDuetNoteType(note.noteType);
                if (gfHolds) {
                  sim.gfAnim = holdSing;
                  sim.gfHoldUntil = Math.max(sim.gfHoldUntil, now + 180);
                }
                if (!gfHolds || isDuet) {
                  sim.playerAnim = holdSing;
                  sim.playerHoldUntil = Math.max(sim.playerHoldUntil, now + 180);
                }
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

      // Advance Lua runtime tweens, timers, and onUpdate/onUpdatePost
      if (sim.running && !sim.paused && !sim.finished) {
        luaRuntimeRef.current?.update(dtSec);
        sim.keysJustPressed.clear();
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
      const cameraZoomsOn = settings.cameraZooms !== false && sim.camZooming;
      const beatZoom = cameraZoomsOn
        ? (1 + sim.beatPulse * 0.014 * sim.camZoomingMult + sim.eventCamZoom) *
          sim.baseEventZoom *
          sim.luaCamGame.zoom
        : sim.baseEventZoom * sim.luaCamGame.zoom;
      const shakeActive = cameraZoomsOn && now < sim.shakeUntil;
      const shakeX = shakeActive ? (Math.random() - 0.5) * sim.shakeIntensity * 2 : 0;
      const shakeY = shakeActive ? (Math.random() - 0.5) * sim.shakeIntensity * 2 : 0;
      const currentStage = sim.activeStage || stage;

      // Clear background
      ctx.fillStyle = currentStage?.bgTint || '#0d0e12';
      ctx.fillRect(0, 0, w, h);

      const { stageImg, player: pAssets, opponent: oAssets, gf: gAssets, noteSkin, noteSplashes } =
        assetsRef.current;
      const luaRt = luaRuntimeRef.current;

      // Draw Stage, Lua camGame back sprites, & Characters inside subtle beat-bop & camera transform
      if (sim.luaCamGame.visible && sim.luaCamGame.alpha > 0.005) {
      ctx.save();
      ctx.globalAlpha = sim.luaCamGame.alpha;
      ctx.translate(
        w / 2 + shakeX - (sim.camFollowX / 1280) * w + (sim.luaCamGame.x / 1280) * w,
        h / 2 + shakeY - (sim.camFollowY / 720) * h + (sim.luaCamGame.y / 720) * h
      );
      if (sim.luaCamGame.angle !== 0) {
        ctx.rotate((sim.luaCamGame.angle * Math.PI) / 180);
      }
      ctx.scale(beatZoom, beatZoom);
      ctx.translate(-w / 2, -h / 2);

      const backLuaSprites = luaRt ? luaRt.getSpritesForLayer('camGame', false) : [];
      const rawStageImg = assetsRef.current.rawStageImg;
      const luaDrawsStageBg = Boolean(
        stageImg &&
          backLuaSprites.some(
            (s) =>
              s.visible &&
              s.alpha > 0.005 &&
              (s.img === stageImg || (rawStageImg && s.img === rawStageImg) || s.tag.toLowerCase() === 'stagebg')
          )
      );

      if (stageImg && !luaDrawsStageBg) {
        const rect = computeStageBgRect(
          { width: stageImg.width, height: stageImg.height },
          w,
          h,
          currentStage
        );
        ctx.drawImage(stageImg, rect.drawX, rect.drawY, rect.drawW, rect.drawH);
      } else if (!stageImg && backLuaSprites.length === 0) {
        // Minimal dark studio stage grid + floor plane (cache radial gradient across frames)
        if (!cachedFallbackGrad || cachedGradW !== w || cachedGradH !== h) {
          const grad = ctx.createRadialGradient(w / 2, h * 0.38, 20, w / 2, h * 0.45, Math.max(w, h) * 0.72);
          grad.addColorStop(0, '#1e2230');
          grad.addColorStop(0.55, '#12141c');
          grad.addColorStop(1, '#090a0e');
          cachedFallbackGrad = grad;
          cachedGradW = w;
          cachedGradH = h;
        }
        ctx.fillStyle = cachedFallbackGrad;
        ctx.fillRect(0, 0, w, h);

        const floorY = h * (isPortrait ? 0.46 : currentStage?.floorYRatio ?? 0.82);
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

      // Lua sprites placed on camGame behind characters (`addLuaSprite(tag, false)`)
      for (const spr of backLuaSprites) {
        drawLuaSpriteObject(ctx, spr, w, h, sim.camFollowX, sim.camFollowY);
      }

      // Stage scrim & optional user stage dim overlay for extra note legibility
      if ((stageImg || backLuaSprites.length > 0) && (currentStage?.scrimOpacity ?? 0.35) > 0.005) {
        ctx.fillStyle = `rgba(10, 12, 16, ${currentStage?.scrimOpacity ?? 0.35})`;
        ctx.fillRect(-w, -h, w * 3, h * 3);
      }
      const userStageDim = settings.stageDim ?? 0;
      if (userStageDim > 0.005) {
        ctx.fillStyle = `rgba(6, 7, 11, ${Math.min(0.85, userStageDim)})`;
        ctx.fillRect(-w, -h, w * 3, h * 3);
      }

      // Draw Opponent & Player characters
      const charScale = isPortrait
        ? Math.min(w, h) / 680
        : Math.min(w / 1280, h / 720) * 1.15;

      const drawLuaTransformedChar = (
        mod: LuaCharModifier,
        cx: number,
        cy: number,
        drawFn: (tx: number, ty: number, scaleMultX: number, scaleMultY: number) => void
      ) => {
        if (!mod.visible || mod.alpha <= 0.005) return;
        const shiftedX = cx + (mod.offsetX / 1280) * w;
        const shiftedY = cy + (mod.offsetY / 720) * h;
        ctx.save();
        ctx.globalAlpha *= mod.alpha;
        if (mod.angle !== 0 || mod.scaleX !== mod.scaleY) {
          ctx.translate(shiftedX, shiftedY);
          if (mod.angle !== 0) ctx.rotate((mod.angle * Math.PI) / 180);
          ctx.scale(mod.scaleX, mod.scaleY);
          drawFn(0, 0, 1, 1);
        } else {
          drawFn(shiftedX, shiftedY, mod.scaleX, mod.scaleY);
        }
        ctx.restore();
      };

      // Draw GF behind Opponent & Player when assigned/detected
      const oppX = isPortrait ? w * 0.26 : w * (currentStage?.opponentXRatio ?? 0.24);
      const oppY = isPortrait ? h * 0.42 : h * (currentStage?.opponentYRatio ?? 0.84);
      const plyX = isPortrait ? w * 0.74 : w * (currentStage?.playerXRatio ?? 0.76);
      const plyY = isPortrait ? h * 0.42 : h * (currentStage?.playerYRatio ?? 0.84);
      if (gAssets) {
        const gfX = isPortrait ? w * 0.5 : w * (currentStage?.gfXRatio ?? 0.5);
        const gfY = isPortrait ? h * 0.37 : h * (currentStage?.gfYRatio ?? 0.78);
        drawLuaTransformedChar(sim.luaChars.gf, gfX, gfY, (tx, ty, sx) => {
          drawCharacter({
            ctx,
            assets: gAssets,
            anim: sim.gfAnim,
            animElapsedSec: isIdleAnim(sim.gfAnim)
              ? gfIdleElapsedSec
              : Math.max(0, (now - sim.gfAnimStart) / 1000),
            x: tx,
            y: ty,
            baseScale: charScale * 0.86 * sx,
            flipX: Boolean(sim.luaChars.gf.flipX),
            beatBounce: sim.beatPulse,
            fallbackColor: gAssets.record.healthColor || '#ec4899',
            label: gAssets.record.name || 'GF',
          });
        });
      }

      drawLuaTransformedChar(sim.luaChars.dad, oppX, oppY, (tx, ty, sx) => {
        drawCharacter({
          ctx,
          assets: oAssets,
          anim: sim.oppAnim,
          animElapsedSec: isIdleAnim(sim.oppAnim)
            ? oppIdleElapsedSec
            : Math.max(0, (now - sim.oppAnimStart) / 1000),
          x: tx,
          y: ty,
          baseScale: charScale * sx,
          flipX: Boolean(sim.luaChars.dad.flipX),
          beatBounce: sim.beatPulse,
          fallbackColor: opponentChar?.healthColor || '#a855f7',
          label: opponentChar?.name || song.chart.player2 || 'Opponent',
        });
      });

      drawLuaTransformedChar(sim.luaChars.boyfriend, plyX, plyY, (tx, ty, sx) => {
        drawCharacter({
          ctx,
          assets: pAssets,
          anim: sim.playerAnim,
          animElapsedSec: isIdleAnim(sim.playerAnim)
            ? playerIdleElapsedSec
            : Math.max(0, (now - sim.playerAnimStart) / 1000),
          x: tx,
          y: ty,
          baseScale: charScale * sx,
          flipX: sim.luaChars.boyfriend.flipX ?? true,
          beatBounce: sim.beatPulse,
          fallbackColor: playerChar?.healthColor || '#06b6d4',
          label: playerChar?.name || song.chart.player1 || 'Player',
        });
      });

      // Lua sprites placed on camGame in front of characters (`addLuaSprite(tag, true)`)
      if (luaRt) {
        for (const spr of luaRt.getSpritesForLayer('camGame', true)) {
          drawLuaSpriteObject(ctx, spr, w, h, sim.camFollowX, sim.camFollowY);
        }
      }

      ctx.restore();
      }

      // Stage-only Black Screen / Fade (keeps arrows & notes visible when fadeLayer === 'game')
      if (sim.fadeLayer === 'game' && sim.fadeAlpha > 0.01) {
        ctx.save();
        ctx.globalAlpha = sim.fadeAlpha;
        ctx.fillStyle = sim.fadeColor;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }

      // Subtle dark scrim over lane area for crystal-clear arrow legibility
      const downscroll = settings.downscroll;
      const laneSize = isPortrait
        ? Math.min(82, (w - 32) / 4.15)
        : Math.min(88, Math.max(58, w * 0.068));
      const laneGap = laneSize * 0.1;
      const groupWidth = laneSize * 4 + laneGap * 3;
      const baseSpeed =
        settings.scrollSpeedOverride && settings.scrollSpeedOverride > 0
          ? settings.scrollSpeedOverride
          : song.speed || 2.2;
      const scrollPxPerMs =
        0.45 * Math.max(0.8, baseSpeed * sim.scrollSpeedMult) * (isPortrait ? 0.82 : 1) * (h / 720);

      const playerStartX =
        isPortrait || settings.middlescroll
          ? (w - groupWidth) / 2
          : w * 0.74 - groupWidth / 2;
      const oppStartX = w * 0.26 - groupWidth / 2;

      const padSizeMode = settings.touchPadSize || 'normal';
      const touchPadH = showTouchPads
        ? padSizeMode === 'compact'
          ? isPortrait
            ? 92
            : 68
          : padSizeMode === 'large'
            ? isPortrait
              ? 144
              : 106
            : isPortrait
              ? 116
              : 86
        : 0;
      const touchBottomInset = Math.max(8, safeBottom);
      const strumY = downscroll
        ? h - touchPadH - touchBottomInset - (isPortrait ? 70 : 88)
        : isPortrait
          ? 122
          : 112;

      // Apply Lua camHUD camera wrapper for strumlines, notes, splashes, and camHUD sprites
      const hudCamAlpha = sim.luaHud.visible ? sim.luaHud.alpha : 0;
      const getStrumPos = (side: 'player' | 'opponent', lane: NoteLane) => {
        const idx = (side === 'player' ? 4 : 0) + lane;
        const st = sim.luaStrums[idx];
        const baseStartX = side === 'player' ? playerStartX : oppStartX;
        const baseCx = baseStartX + lane * (laneSize + laneGap) + laneSize / 2;
        if (!st) return { cx: baseCx, cy: strumY, alpha: 1, angle: 0, sx: 1, sy: 1 };
        return {
          cx: baseCx + ((st.x - st.defaultX) / 1280) * w,
          cy: strumY + ((st.y - st.defaultY) / 720) * h,
          alpha: st.alpha,
          angle: st.angle,
          sx: st.scaleX,
          sy: st.scaleY,
        };
      };

      if (hudCamAlpha > 0.005) {
      ctx.save();
      ctx.globalAlpha = hudCamAlpha;
      if (sim.luaHud.zoom !== 1 || sim.luaHud.angle !== 0 || sim.luaHud.x !== 0 || sim.luaHud.y !== 0) {
        ctx.translate(w / 2 + (sim.luaHud.x / 1280) * w, h / 2 + (sim.luaHud.y / 720) * h);
        if (sim.luaHud.angle !== 0) ctx.rotate((sim.luaHud.angle * Math.PI) / 180);
        if (sim.luaHud.zoom !== 1) ctx.scale(sim.luaHud.zoom, sim.luaHud.zoom);
        ctx.translate(-w / 2, -h / 2);
      }

      // Soft translucent track backing behind player strumline
      const laneBgAlpha = Math.max(0, Math.min(0.9, settings.laneBgOpacity ?? 0.36));
      if (laneBgAlpha > 0.005) {
        ctx.fillStyle = `rgba(10, 12, 18, ${laneBgAlpha})`;
        ctx.fillRect(playerStartX - 14, 0, groupWidth + 28, h);
        if (!isPortrait && !settings.middlescroll && settings.opponentNotes !== false) {
          ctx.fillStyle = `rgba(10, 12, 18, ${Math.min(0.7, laneBgAlpha * 0.62)})`;
          ctx.fillRect(oppStartX - 10, 0, groupWidth + 20, h);
        }
      }

      // Draw strumline receptors (uses custom Sparrow NOTE_assets + Lua modchart offsets/alpha/angle)
      const drawReceptorRow = (side: 'player' | 'opponent', baseAlpha = 1) => {
        for (let lane = 0 as NoteLane; lane < 4; lane = (lane + 1) as NoteLane) {
          const sp = getStrumPos(side, lane);
          const effectiveAlpha = baseAlpha * sp.alpha;
          if (effectiveAlpha <= 0.005) continue;

          const color = NOTE_COLORS[lane];
          let scale = 1;
          let fill = 'rgba(20, 23, 32, 0.72)';
          let stroke = 'rgba(242, 244, 248, 0.28)';
          let receptorMode: 'static' | 'press' | 'confirm' = 'static';

          if (side === 'player') {
            const flash = sim.laneFlash[lane];
            if (flash && now - flash.time < 120) {
              scale = flash.type === 'hit' ? 1.1 : 0.92;
              fill = flash.type === 'hit' ? color : 'rgba(255,255,255,0.22)';
              stroke = '#ffffff';
              receptorMode = flash.type === 'hit' ? 'confirm' : 'press';
            } else if (sim.pressedLanes[lane]) {
              scale = 0.92;
              fill = 'rgba(255,255,255,0.16)';
              stroke = color;
              receptorMode = 'press';
            }
          } else if (now - sim.oppFlash[lane] < 110) {
            scale = 1.07;
            fill = color;
            stroke = '#ffffff';
            receptorMode = 'confirm';
          }

          ctx.save();
          ctx.globalAlpha *= effectiveAlpha;
          ctx.translate(sp.cx, sp.cy);
          if (sp.angle !== 0) ctx.rotate((sp.angle * Math.PI) / 180);
          if (sp.sx !== 1 || sp.sy !== 1) ctx.scale(sp.sx, sp.sy);

          const skinFrame =
            noteSkin &&
            (receptorMode === 'confirm'
              ? noteSkin.receptorConfirm[lane] || noteSkin.receptorStatic[lane]
              : receptorMode === 'press'
                ? noteSkin.receptorPress[lane] || noteSkin.receptorStatic[lane]
                : noteSkin.receptorStatic[lane]);
          if (noteSkin && skinFrame) {
            drawSparrowIconFrame(
              ctx,
              noteSkin.image,
              skinFrame,
              0,
              0,
              laneSize * (receptorMode === 'confirm' ? 1.24 : scale * 1.04)
            );
          } else {
            drawCachedArrow(ctx, lane, 0, 0, laneSize * scale, canvasDpr, fill, stroke, 2.5);
          }
          ctx.restore();
        }
      };

      if (!isPortrait && !settings.middlescroll && settings.opponentNotes !== false) {
        drawReceptorRow('opponent', 0.65);
      }
      drawReceptorRow('player', 1);

      // Draw notes & sustain tails (bounded to visible window)
      const logicTime = sim.songTimeMs - settings.audioOffsetMs;
      const dir = downscroll ? -1 : 1;
      const visibleAheadMs = Math.max(2200, (h + laneSize * 3) / Math.max(0.05, scrollPxPerMs) + 300);

      for (let noteIdx = sim.noteScanStart; noteIdx < sim.notes.length; noteIdx++) {
        const note = sim.notes[noteIdx];
        if (note.timeMs - logicTime > visibleAheadMs) break;
        if (
          note.side === 'opponent' &&
          (isPortrait || settings.middlescroll || settings.opponentNotes === false)
        ) {
          continue;
        }
        if (note.hit && note.sustainMs <= 40) continue;
        if (note.hit && !note.holding && logicTime > note.timeMs + note.sustainMs + 80) continue;

        const sp = getStrumPos(note.side, note.lane);
        if (sp.alpha <= 0.005) continue;

        const dtMs = note.timeMs - logicTime;
        const headY = sp.cy + dtMs * scrollPxPerMs * dir;
        const tailEndY = sp.cy + (dtMs + note.sustainMs) * scrollPxPerMs * dir;

        // Cull offscreen notes for blistering 60fps performance
        const minY = Math.min(headY, tailEndY);
        const maxY = Math.max(headY, tailEndY);
        if (maxY < -laneSize * 1.5 || minY > h + laneSize * 1.5) continue;

        const cx = sp.cx;
        const isHurt = isHurtNoteType(note.noteType);
        const color = isHurt ? '#1a070b' : NOTE_COLORS[note.lane];
        const alpha =
          sp.alpha *
          (note.side === 'opponent'
            ? 0.68
            : note.missed && isHurt
              ? 0.45
              : note.missed || note.holdReleasedEarly
                ? 0.35
                : 1);

        ctx.save();
        ctx.globalAlpha *= alpha;

        // Sustain tail
        if (note.sustainMs > 30 && !isHurt) {
          const drawStartY = note.holding ? sp.cy : headY;
          const tailLen = Math.abs(tailEndY - drawStartY);
          if (tailLen > 2) {
            const topY = Math.min(drawStartY, tailEndY);
            const tailW = laneSize * 0.34 * Math.abs(sp.sx);
            ctx.fillStyle = color;
            const baseSustainAlpha = Math.max(0.15, Math.min(1, settings.sustainOpacity ?? 0.7));
            ctx.globalAlpha *= note.holding ? Math.min(1, baseSustainAlpha + 0.2) : baseSustainAlpha;
            ctx.beginPath();
            ctx.roundRect(cx - tailW / 2, topY, tailW, tailLen, tailW / 2);
            ctx.fill();

            ctx.strokeStyle = 'rgba(255,255,255,0.35)';
            ctx.lineWidth = 1.5;
            ctx.stroke();
            ctx.globalAlpha = hudCamAlpha * alpha;
          }
        }

        // Note head (hurt notes get obsidian core + pulsing crimson border + X mark)
        if (!note.hit) {
          ctx.translate(cx, headY);
          if (sp.angle !== 0) ctx.rotate((sp.angle * Math.PI) / 180);
          if (sp.sx !== 1 || sp.sy !== 1) ctx.scale(sp.sx, sp.sy);
          if (isHurt) {
            drawCachedArrow(ctx, note.lane, 0, 0, laneSize * 1.04, canvasDpr, '#1a070b', '#ff2a3c', 3.4);
            const xSize = laneSize * 0.16;
            ctx.strokeStyle = '#ff6b78';
            ctx.lineWidth = 2.6;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(-xSize, -xSize);
            ctx.lineTo(xSize, xSize);
            ctx.moveTo(xSize, -xSize);
            ctx.lineTo(-xSize, xSize);
            ctx.stroke();
          } else if (noteSkin && noteSkin.noteFrames[note.lane]) {
            drawSparrowIconFrame(
              ctx,
              noteSkin.image,
              noteSkin.noteFrames[note.lane]!,
              0,
              0,
              laneSize * 1.06
            );
          } else {
            drawCachedArrow(ctx, note.lane, 0, 0, laneSize, canvasDpr, color, '#f8fafc', 2.4);
          }
        }

        ctx.restore();
      }

      // Draw Note Splashes (custom Sparrow splash frames or procedural radial bursts)
      if (settings.noteSplashes === false) {
        sim.splashes = [];
      } else if (sim.splashes.length > 0) {
        const splashDuration = 280;
        sim.splashes = sim.splashes.filter((sp) => now - sp.createdAt < splashDuration);
        for (const sp of sim.splashes) {
          const age = now - sp.createdAt;
          const t = Math.min(1, age / splashDuration);
          const pos = getStrumPos('player', sp.lane);
          const cx = pos.cx;
          const cy = pos.cy;
          const customList = noteSplashes?.frames[sp.lane];
          if (noteSplashes && customList && customList.length > 0) {
            const frameIdx = Math.min(customList.length - 1, Math.floor(t * customList.length));
            ctx.save();
            ctx.globalAlpha *= Math.max(0, 1 - t * 0.85) * pos.alpha;
            drawSparrowIconFrame(
              ctx,
              noteSplashes.image,
              customList[frameIdx],
              cx,
              cy,
              laneSize * 2.1
            );
            ctx.restore();
          } else {
            const color = NOTE_COLORS[sp.lane];
            ctx.save();
            ctx.globalAlpha *= Math.max(0, 1 - t) * pos.alpha;
            ctx.strokeStyle = color;
            ctx.lineWidth = Math.max(1.5, 4.5 * (1 - t));
            ctx.beginPath();
            ctx.arc(cx, cy, laneSize * (0.36 + t * 0.62), 0, Math.PI * 2);
            ctx.stroke();

            ctx.fillStyle = '#ffffff';
            for (let i = 0; i < 6; i++) {
              const ang = (i / 6) * Math.PI * 2 + sp.seed * Math.PI;
              const dist = laneSize * (0.28 + t * 0.72);
              const px = cx + Math.cos(ang) * dist;
              const py = cy + Math.sin(ang) * dist;
              const r = Math.max(1.5, 4.2 * (1 - t));
              ctx.beginPath();
              ctx.arc(px, py, r, 0, Math.PI * 2);
              ctx.fill();
            }
            ctx.restore();
          }
        }
      }

      // Draw Judgement & Combo Popup
      if (sim.judgement && settings.showJudgements !== false) {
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
            if (settings.showTimingMs !== false && sim.judgement.sub) {
              ctx.font = '500 11px "JetBrains Mono", monospace';
              ctx.fillStyle = 'rgba(242,244,248,0.68)';
              ctx.fillText(sim.judgement.sub, 0, 42);
            }
          } else if (settings.showTimingMs !== false && sim.judgement.sub) {
            ctx.font = '500 12px "JetBrains Mono", monospace';
            ctx.fillStyle = 'rgba(242,244,248,0.75)';
            ctx.fillText(sim.judgement.sub, 0, 22);
          }
          ctx.restore();
        }
      }

      // === HUD: Health Bar, Icons, Song Progress, Score/Accuracy + Lua camHUD Objects ===
      const barY = downscroll
        ? (isPortrait ? 72 : 80)
        : h - touchPadH - touchBottomInset - (isPortrait ? 46 : 60);
      const barW = Math.min(580, w - 48);
      const barH = isPortrait ? 14 : 18;
      const barX = (w - barW) / 2;
      const hpRatio = Math.max(0, Math.min(1, sim.health / 2)); // 0 = opp wins, 1 = player wins

      const effectiveHudAlpha = sim.hudAlpha * hudCamAlpha;
      ctx.save();
      if (effectiveHudAlpha > 0.01) {
        ctx.globalAlpha = effectiveHudAlpha;

        // Health bar (respects healthBar.visible & healthBar.alpha from Lua)
        if (sim.luaHud.healthBarVisible && sim.luaHud.healthBarAlpha > 0.005) {
          ctx.save();
          ctx.globalAlpha *= sim.luaHud.healthBarAlpha;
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
          ctx.restore();
        }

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
          isWinning: boolean,
          luaAlpha: number,
          luaVisible: boolean,
          luaScaleX: number,
          luaScaleY: number,
          luaAngle: number
        ) => {
          if (!luaVisible || luaAlpha <= 0.005) return;
          ctx.save();
          ctx.globalAlpha *= luaAlpha;
          ctx.translate(cx, barY + barH / 2);
          if (luaAngle !== 0) ctx.rotate((luaAngle * Math.PI) / 180);
          ctx.scale(
            (flipIcon ? -iconPulse : iconPulse) * luaScaleX,
            iconPulse * luaScaleY
          );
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
          hpRatio <= 0.2,
          sim.luaHud.iconP2Alpha,
          sim.luaHud.iconP2Visible,
          sim.luaHud.iconP2ScaleX,
          sim.luaHud.iconP2ScaleY,
          sim.luaHud.iconP2Angle
        );
        drawBadgeIcon(
          seamX + iconOffset,
          activePlyRec?.healthColor || '#06b6d4',
          (activePlyRec?.name || 'P')[0].toUpperCase(),
          pAssets?.iconImage || null,
          pAssets?.winIconImage || null,
          plyFlip,
          hpRatio <= 0.2,
          hpRatio >= 0.8,
          sim.luaHud.iconP1Alpha,
          sim.luaHud.iconP1Visible,
          sim.luaHud.iconP1ScaleX,
          sim.luaHud.iconP1ScaleY,
          sim.luaHud.iconP1Angle
        );

        // Stats line under health bar
        if (sim.luaHud.scoreTxtVisible && sim.luaHud.scoreTxtAlpha > 0.005) {
          const acc =
            sim.totalJudged > 0 ? Math.min(100, (sim.weightedHitSum / sim.totalJudged) * 100) : 100;
          const hpPct = Math.round(hpRatio * 100);
          const defaultHudText = settings.botplay
            ? `BOTPLAY · Score ${Math.round(sim.score)} · HP ${hpPct}%`
            : `Score ${Math.round(sim.score)} · Misses ${sim.misses} · ${acc.toFixed(1)}% · HP ${hpPct}%`;
          const hudText = sim.luaHud.scoreTxtOverride || defaultHudText;

          ctx.save();
          ctx.globalAlpha *= sim.luaHud.scoreTxtAlpha;
          ctx.font = '500 12px "JetBrains Mono", monospace';
          ctx.fillStyle = '#f2f4f8';
          ctx.textAlign = 'center';
          ctx.fillText(hudText, w / 2, barY + barH + (isPortrait ? 28 : 34));
          ctx.restore();
        }

        // Top progress line
        if (sim.luaHud.timeBarVisible && sim.luaHud.timeBarAlpha > 0.005) {
          const progW = Math.min(360, w - 160);
          const progX = (w - progW) / 2;
          const progRatio = Math.max(0, Math.min(1, sim.songTimeMs / Math.max(1, sim.durationMs)));
          ctx.save();
          ctx.globalAlpha *= sim.luaHud.timeBarAlpha;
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
          ctx.restore();
        }
      }
      ctx.restore();

      // Lua sprites & texts added to camHUD
      if (luaRt) {
        for (const spr of luaRt.getSpritesForLayer('camHUD')) {
          drawLuaSpriteObject(ctx, spr, w, h, 0, 0);
        }
      }

      ctx.restore();
      }

      // Draw mobile touch hitpads along bottom (always interactive even if Lua hides/moves camHUD)
      sim.touchPadRects = [];
      if (showTouchPads) {
        const padGap = 8;
        const padMargin = 10;
        const padW = (w - padMargin * 2 - padGap * 3) / 4;
        const padY = h - touchPadH - touchBottomInset;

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

          drawCachedArrow(
            ctx,
            lane,
            px + padW / 2,
            padY + touchPadH / 2 - 6,
            Math.min(44, padW * 0.48),
            canvasDpr,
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

      // Cinematic black letterbox bars event
      if (sim.barsRatio > 0.004) {
        const barPx = h * sim.barsRatio;
        ctx.save();
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, w, barPx);
        ctx.fillRect(0, h - barPx, w, barPx);
        ctx.restore();
      }

      // Optional event / hurt flash overlay
      if (settings.flashingLights !== false && sim.flashAlpha > 0.01) {
        ctx.save();
        ctx.globalAlpha = sim.flashAlpha;
        ctx.fillStyle = sim.flashColor;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }

      // Full-screen Black Screen / Screen Fade event overlay
      if (sim.fadeLayer !== 'game' && sim.fadeAlpha > 0.01) {
        ctx.save();
        ctx.globalAlpha = sim.fadeAlpha;
        ctx.fillStyle = sim.fadeColor;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }

      // Image Popup / Image Flash event overlay
      if (sim.popupImages.length > 0) {
        sim.popupImages = sim.popupImages.filter(
          (p) => p.durationMs <= 0 || now - p.createdAt < p.durationMs
        );
        for (const pop of sim.popupImages) {
          const age = Math.max(0, now - pop.createdAt);
          let alpha = pop.alpha;
          if (pop.durationMs > 0) {
            const remaining = pop.durationMs - age;
            if (remaining < pop.fadeOutMs) {
              alpha *= Math.max(0, remaining / Math.max(1, pop.fadeOutMs));
            }
          }
          if (alpha <= 0.01) continue;
          const img = pop.img;
          const maxW = w * 0.78 * pop.scale;
          const maxH = h * 0.78 * pop.scale;
          const ratio = Math.min(maxW / Math.max(1, img.width), maxH / Math.max(1, img.height));
          const dw = img.width * ratio;
          const dh = img.height * ratio;
          const enterPop = age < 85 ? 0.92 + (age / 85) * 0.08 : 1;
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.translate(w / 2, h / 2);
          ctx.scale(enterPop, enterPop);
          ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
          ctx.restore();
        }
      }

      // Optional Lyrics / Subtitle event overlay (drawn cleanly above black screen for dramatic intros!)
      if (sim.subtitle) {
        ctx.save();
        ctx.font = `700 ${isPortrait ? 18 : 24}px "Bricolage Grotesque", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const ly = h * (downscroll ? 0.56 : 0.72);
        ctx.lineWidth = 5;
        ctx.strokeStyle = 'rgba(0,0,0,0.85)';
        ctx.strokeText(sim.subtitle, w / 2, ly);
        ctx.fillStyle = '#f2f4f8';
        ctx.fillText(sim.subtitle, w / 2, ly);
        ctx.restore();
      }

      // Lua sprites & texts added to camOther (top layer above fades/flashes)
      if (luaRt && sim.luaCamOther.visible && sim.luaCamOther.alpha > 0.005) {
        ctx.save();
        ctx.globalAlpha = sim.luaCamOther.alpha;
        if (sim.luaCamOther.zoom !== 1 || sim.luaCamOther.angle !== 0) {
          ctx.translate(w / 2, h / 2);
          if (sim.luaCamOther.angle !== 0) ctx.rotate((sim.luaCamOther.angle * Math.PI) / 180);
          if (sim.luaCamOther.zoom !== 1) ctx.scale(sim.luaCamOther.zoom, sim.luaCamOther.zoom);
          ctx.translate(-w / 2, -h / 2);
        }
        for (const spr of luaRt.getSpritesForLayer('camOther')) {
          drawLuaSpriteObject(ctx, spr, w, h, 0, 0);
        }
        ctx.restore();
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafRef.current);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', syncCanvasMetrics);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, showTouchPads, settings, song, playerChar, opponentChar, gfChar, stage, timing]);

  return (
    <div className="fixed inset-0 z-50 bg-[#0d0e12] text-[#f2f4f8] overflow-hidden select-none">
      <div
        ref={safeBottomProbeRef}
        className="fixed bottom-0 left-0 w-0 h-[env(safe-area-inset-bottom)] pointer-events-none"
        aria-hidden="true"
      />
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUpOrCancel}
        onPointerCancel={handlePointerUpOrCancel}
        onPointerLeave={handlePointerUpOrCancel}
        className="block w-full h-full touch-canvas"
      />

      {/* Minimal top-left back + top-right pause */}
      <div className="absolute top-3 left-3 right-3 pt-safe flex items-center justify-between pointer-events-none">
        <button
          onClick={onExit}
          className="pointer-events-auto min-h-[44px] min-w-[44px] px-3 flex items-center gap-2 rounded-lg bg-[#15171e]/92 border border-[#272b36] text-sm font-medium text-[#f2f4f8] hover:bg-[#1c1f29] transition-colors whitespace-nowrap shrink-0"
          aria-label="Exit song"
        >
          <ArrowLeft className="w-4 h-4" />
          <span className="hidden sm:inline">Back</span>
        </button>

        <div className="flex items-center gap-2 pointer-events-auto">
          {onEditChart && (
            <button
              onClick={onEditChart}
              className="min-h-[44px] px-3 flex items-center gap-1.5 rounded-lg bg-[#15171e]/92 border border-[#272b36] text-sm font-medium text-[#f2f4f8] hover:bg-[#1c1f29] transition-colors whitespace-nowrap shrink-0"
            >
              <SlidersHorizontal className="w-4 h-4" />
              <span className="hidden sm:inline">Chart</span>
            </button>
          )}
          <button
            onClick={togglePause}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg bg-[#15171e]/92 border border-[#272b36] text-[#f2f4f8] hover:bg-[#1c1f29] transition-colors"
            aria-label={paused ? 'Resume' : 'Pause'}
          >
            {paused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* MP4 / WebM Cutscene Video Overlay */}
      {activeCutscene && (
        <div
          className={`absolute inset-0 ${
            activeCutscene.forMidSong
              ? 'z-10 pointer-events-none'
              : 'z-40 bg-black flex items-center justify-center'
          }`}
        >
          <video
            ref={cutsceneVideoRef}
            key={activeCutscene.url}
            src={activeCutscene.url}
            autoPlay
            playsInline
            loop={activeCutscene.shouldLoop}
            className="w-full h-full object-contain"
            onLoadedData={(e) => {
              const v = e.currentTarget;
              v.play().catch(() => {
                v.muted = true;
                v.play()
                  .then(() => {
                    setActiveCutscene((prev) =>
                      prev ? { ...prev, autoplayBlocked: true } : prev
                    );
                  })
                  .catch(() => {
                    setActiveCutscene((prev) =>
                      prev ? { ...prev, autoplayBlocked: true } : prev
                    );
                  });
              });
            }}
            onEnded={() => {
              if (!activeCutscene.shouldLoop) {
                completeActiveCutscene();
              }
            }}
            onError={() => {
              completeActiveCutscene();
            }}
          />

          {!activeCutscene.forMidSong && (
            <>
              <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-3 pointer-events-none">
                <button
                  type="button"
                  onClick={onExit}
                  className="pointer-events-auto min-h-[44px] px-3 flex items-center gap-2 rounded-lg bg-[#15171e]/92 border border-[#272b36] text-sm font-medium text-[#f2f4f8] hover:bg-[#1c1f29] whitespace-nowrap"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back</span>
                </button>
                {activeCutscene.canSkip && (
                  <button
                    type="button"
                    onClick={completeActiveCutscene}
                    className="pointer-events-auto min-h-[44px] px-4 flex items-center gap-2 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-sm font-semibold shadow-lg transition-colors whitespace-nowrap"
                  >
                    <FastForward className="w-4 h-4" />
                    <span>Skip Cutscene</span>
                  </button>
                )}
              </div>

              {activeCutscene.autoplayBlocked && (
                <div className="absolute bottom-6 left-1/2 -translate-x-1/2">
                  <button
                    type="button"
                    onClick={() => {
                      const v = cutsceneVideoRef.current;
                      if (v) {
                        v.muted = false;
                        v.play().catch(() => {});
                      }
                      setActiveCutscene((prev) =>
                        prev ? { ...prev, autoplayBlocked: false } : prev
                      );
                    }}
                    className="min-h-[44px] px-4 py-2 rounded-full bg-[#15171e]/95 border border-[#373c4b] text-xs font-medium text-[#f2f4f8] hover:bg-[#1c1f29] inline-flex items-center gap-2 shadow-xl"
                  >
                    <Volume2 className="w-4 h-4 text-[#ff4655]" />
                    Tap to Unmute Cutscene
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Loading overlay */}
      {loading && (
        <div className="absolute inset-0 bg-[#0d0e12] flex flex-col items-center justify-center gap-3">
          <div className="w-8 h-8 rounded-full border-2 border-[#272b36] border-t-[#ff4655] animate-spin" />
          <p className="text-sm text-[#939aab]">Loading audio &amp; stage assets...</p>
        </div>
      )}

      {/* BPM-synced 3-2-1-GO! Countdown */}
      {!loading && countdownText && !paused && !result && (
        <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
          <span
            key={countdownKey}
            className={`font-display font-bold drop-shadow-[0_6px_28px_rgba(0,0,0,0.9)] tabular-nums animate-[bounce_0.4s_ease-out] ${
              countdownText === 'GO!'
                ? 'text-7xl sm:text-9xl text-[#22c55e] tracking-wider'
                : countdownText === '1'
                  ? 'text-7xl sm:text-8xl text-[#ff4655]'
                  : 'text-7xl sm:text-8xl text-[#f2f4f8]'
            }`}
          >
            {countdownText}
          </span>
        </div>
      )}

      {/* Pause Overlay */}
      {paused && !result && (
        <div className="absolute inset-0 bg-[#0d0e12]/88 flex items-center justify-center p-4 sm:p-6">
          <div className="w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-2xl bg-[#15171e] border border-[#272b36] p-5 sm:p-6 space-y-5">
            <div>
              <h2 className="font-display text-2xl font-bold tracking-tight">Paused</h2>
              <p className="text-sm text-[#939aab] mt-1">
                {song.title} · {song.difficulty}
              </p>
              <p className="text-[11px] text-[#687082] font-mono mt-1.5 hidden sm:block">
                Enter / Esc to resume · R to restart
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
        <div className="absolute inset-0 bg-[#0d0e12]/90 flex items-center justify-center p-4 sm:p-6">
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-2xl bg-[#15171e] border border-[#272b36] p-5 sm:p-6 space-y-5 sm:space-y-6">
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
                {isNewBest && (
                  <div className="mt-1.5 text-[10px] font-mono font-bold tracking-wider text-[#22c55e]">
                    NEW BEST!
                  </div>
                )}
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

      {/* Story Mode Psych Engine Dialogue Box Overlay */}
      {activeDialogue && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 select-none">
          <DialogueStageView
            portraitName={activeDialogue.config.lines[activeDialogue.lineIndex]?.portrait || 'dad'}
            expression={activeDialogue.config.lines[activeDialogue.lineIndex]?.expression || 'talk'}
            text={activeDialogue.displayedText}
            boxState={activeDialogue.config.lines[activeDialogue.lineIndex]?.boxState || 'normal'}
            boxType={activeDialogue.boxType}
            isTalking={activeDialogue.typing}
            customCharacters={modDialogueCharacters}
            modImages={modImages}
            transparentStage
            onAdvance={advanceDialogue}
            onSkip={skipDialogue}
            footerLeft={`Line ${activeDialogue.lineIndex + 1} / ${activeDialogue.config.lines.length}`}
            footerRight="Enter / Space / Click to continue"
            className="w-full h-full max-w-none"
          />
        </div>
      )}
    </div>
  );
};
