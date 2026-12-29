export type NoteLane = 0 | 1 | 2 | 3; // 0=Left, 1=Down, 2=Up, 3=Right

export type BuiltInAnimationName =
  | 'idle'
  | 'singLEFT'
  | 'singDOWN'
  | 'singUP'
  | 'singRIGHT'
  | 'singLEFTmiss'
  | 'singDOWNmiss'
  | 'singUPmiss'
  | 'singRIGHTmiss';

export type AnimationName = BuiltInAnimationName | (string & {});

export const ANIMATION_NAMES: BuiltInAnimationName[] = [
  'idle',
  'singLEFT',
  'singDOWN',
  'singUP',
  'singRIGHT',
  'singLEFTmiss',
  'singDOWNmiss',
  'singUPmiss',
  'singRIGHTmiss',
];

export const ANIMATION_LABELS: Record<string, string> = {
  idle: 'Idle',
  singLEFT: 'Sing Left',
  singDOWN: 'Sing Down',
  singUP: 'Sing Up',
  singRIGHT: 'Sing Right',
  singLEFTmiss: 'Miss Left',
  singDOWNmiss: 'Miss Down',
  singUPmiss: 'Miss Up',
  singRIGHTmiss: 'Miss Right',
};

export const DEFAULT_HOLD_TIMEOUT_MS = 300;

export const NOTE_COLORS: Record<NoteLane, string> = {
  0: '#d946ef', // Left - Magenta
  1: '#06b6d4', // Down - Cyan
  2: '#22c55e', // Up - Lime
  3: '#f43f5e', // Right - Coral/Red
};

export const NOTE_LABELS: Record<NoteLane, string> = {
  0: 'Left',
  1: 'Down',
  2: 'Up',
  3: 'Right',
};

/** Raw FNF / Psych Engine note tuple: [strumTimeMs, noteData, sustainMs, noteType?] */
export type RawFnfNote = [number, number, number] | [number, number, number, string];

export interface FnfSection {
  sectionNotes: RawFnfNote[];
  lengthInSteps: number;
  mustHitSection: boolean;
  gfSection?: boolean;
  bpm?: number;
  changeBPM?: boolean;
  altAnim?: boolean;
}

export interface FnfEvent {
  timeMs: number;
  name: string;
  value1: string;
  value2: string;
}

export interface FnfSongData {
  song: string;
  notes: FnfSection[];
  events?: FnfEvent[];
  /** Detected script filenames, custom event handlers, and custom noteType handlers referenced by this chart */
  scriptRefs?: string[];
  bpm: number;
  needsVoices: boolean;
  speed: number;
  player1: string;
  player2: string;
  gfVersion?: string;
  stage?: string;
  validScore?: boolean;
}

/** Internal normalized note for fast 60fps gameplay & charting */
export interface ChartNote {
  id: string;
  timeMs: number;
  lane: NoteLane;
  side: 'player' | 'opponent';
  sustainMs: number;
  noteType?: string;
  gfNote?: boolean;
  sectionIndex: number;
}

export interface SongRecord {
  id: string;
  title: string;
  difficulty: string;
  bpm: number;
  speed: number;
  durationMs: number;
  needsVoices: boolean;
  playerId?: string;
  opponentId?: string;
  gfId?: string;
  stageId?: string;
  instAssetId?: string;
  voicesAssetId?: string;
  instFileName?: string;
  voicesFileName?: string;
  targetFolder?: string;
  /** Stored natively in FNF section format for lossless import/export */
  chart: FnfSongData;
  updatedAt: number;
}

export interface SparrowFrame {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  frameX: number;
  frameY: number;
  frameWidth: number;
  frameHeight: number;
  rotated: boolean;
}

export interface CharacterAnimationConfig {
  anim: AnimationName;
  prefix: string;
  fps: number;
  loop: boolean;
  offsetX: number;
  offsetY: number;
  /** Extra frame timeout (ms) to hold on the last frame after the animation finishes */
  holdTimeoutMs?: number;
  indices?: number[];
  /** Exact SubTexture frame names picked directly from the Sparrow XML atlas (ordered) */
  sparrowFrameNames?: string[];
  /** Grid spritesheet frame indices (when mode === 'grid') */
  gridFrames?: number[];
  /** Frame sequence asset IDs (when mode === 'frames') */
  frameAssetIds?: string[];
}

export type CharacterSourceMode = 'none' | 'sparrow' | 'grid' | 'frames';

export interface CharacterRecord {
  id: string;
  name: string;
  mode: CharacterSourceMode;
  spriteAssetId?: string;
  spriteFileName?: string;
  xmlAssetId?: string;
  xmlFileName?: string;
  jsonFileName?: string;
  targetFolder?: string;
  iconAssetId?: string;
  iconFileName?: string;
  winIconAssetId?: string;
  winIconFileName?: string;
  iconFlipX?: boolean;
  gridCols: number;
  gridRows: number;
  scale: number;
  flipX: boolean;
  positionX: number;
  positionY: number;
  singDuration: number;
  /** Beat interval between idle/dance restarts (1 = every beat, 2 = every 2 beats, etc.) */
  idleEveryBeats?: number;
  healthColor: string;
  animations: Record<string, CharacterAnimationConfig>;
  updatedAt: number;
}

export interface StageRecord {
  id: string;
  name: string;
  bgAssetId?: string;
  bgFileName?: string;
  jsonFileName?: string;
  luaFileName?: string;
  luaScriptId?: string;
  sourceDir?: string;
  cameraZoom: number;
  cameraX?: number;
  cameraY?: number;
  cameraPlayer?: [number, number];
  cameraOpponent?: [number, number];
  cameraGf?: [number, number];
  cameraSpeed?: number;
  bgScaleX?: number;
  bgScaleY?: number;
  bgOffsetX?: number;
  bgOffsetY?: number;
  bgFitMode?: 'cover' | 'contain' | 'stretch';
  bgTint: string;
  scrimOpacity: number;
  floorYRatio: number; // 0..1
  playerXRatio: number;
  playerYRatio: number;
  opponentXRatio: number;
  opponentYRatio: number;
  gfXRatio?: number;
  gfYRatio?: number;
  updatedAt: number;
}

export type ScriptKind = 'lua' | 'hscript' | 'chart-ref';
export type ScriptScope = 'global' | 'song' | 'event' | 'notetype' | 'stage' | 'custom';

export interface ScriptRecord {
  id: string;
  name: string;
  fileName: string;
  path: string;
  kind: ScriptKind;
  scope: ScriptScope;
  songSlug?: string;
  assetId?: string;
  source?: 'file' | 'chart';
  detectedHooks: string[];
  detectedEffects: string[];
  detectedEvents: string[];
  detectedNoteTypes: string[];
  disabled?: boolean;
  updatedAt: number;
}

export interface ModImageRecord {
  id: string;
  name: string;
  fileName: string;
  path: string;
  assetId: string;
  xmlAssetId?: string;
  updatedAt: number;
}

export interface ModVideoRecord {
  id: string;
  name: string;
  fileName: string;
  path: string;
  assetId: string;
  updatedAt: number;
}

export interface DialogueLine {
  id: string;
  portrait: string;
  expression: string;
  text: string;
  boxState?: string;
  speed?: number;
  sound?: string;
}

export interface DialoguePortraitAnim {
  anim: string;
  loop_name: string;
  idle_name: string;
  loop_offsets: [number, number];
  idle_offsets: [number, number];
}

export interface DialogueCharacterRecord {
  id: string;
  name: string;
  dialogue_pos: 'left' | 'center' | 'right';
  no_antialiasing: boolean;
  image: string;
  position: [number, number];
  scale: number;
  animations: DialoguePortraitAnim[];
  spriteAssetId?: string;
  spriteFileName?: string;
  xmlAssetId?: string;
  xmlFileName?: string;
  targetFolder?: string;
  updatedAt: number;
}

export interface DialogueConfig {
  id: string;
  songId: string;
  songSlug: string;
  enabled: boolean;
  boxType: 'normal' | 'pixel';
  lines: DialogueLine[];
  assetId?: string;
  fileName?: string;
  targetFolder?: string;
  updatedAt: number;
}

export interface ModFileRecord {
  id: string;
  name: string;
  path: string;
  assetId: string;
  mimeType: string;
  size: number;
  updatedAt: number;
}

export interface ModRecord {
  id: string;
  name: string;
  author: string;
  description: string;
  version: string;
  accentColor: string;
  songs: SongRecord[];
  characters: CharacterRecord[];
  stages: StageRecord[];
  scripts?: ScriptRecord[];
  images?: ModImageRecord[];
  videos?: ModVideoRecord[];
  dialogues?: DialogueConfig[];
  dialogueCharacters?: DialogueCharacterRecord[];
  folders?: string[];
  extraFiles?: ModFileRecord[];
  noteSkinAssetId?: string;
  noteSkinFileName?: string;
  noteSkinXmlAssetId?: string;
  noteSkinXmlFileName?: string;
  noteSplashAssetId?: string;
  noteSplashFileName?: string;
  noteSplashXmlAssetId?: string;
  noteSplashXmlFileName?: string;
  createdAt: number;
  updatedAt: number;
}

export interface AssetRecord {
  id: string;
  modId: string;
  name: string;
  mimeType: string;
  blob: Blob;
  size: number;
  createdAt: number;
}

export type TouchControlsMode = 'auto' | 'always' | 'off';
export type TouchPadSize = 'compact' | 'normal' | 'large';
export type WaveformSource = 'inst' | 'voices' | 'both';
export type PerformanceMode = 'auto' | 'high' | 'low';

export interface PlayerSettings {
  downscroll: boolean;
  middlescroll: boolean;
  ghostTapping: boolean;
  botplay: boolean;
  noFail?: boolean;
  skipCountdown?: boolean;
  autoPause?: boolean;
  scrollSpeedOverride?: number;
  noteSplashes?: boolean;
  laneBgOpacity?: number;
  stageDim?: number;
  cameraZooms?: boolean;
  flashingLights?: boolean;
  opponentNotes?: boolean;
  sustainOpacity?: number;
  showJudgements?: boolean;
  showTimingMs?: boolean;
  performanceMode?: PerformanceMode;
  audioOffsetMs: number;
  instVolume: number;
  voicesVolume: number;
  hitsounds: boolean;
  hitsoundVolume?: number;
  muteVoicesOnMiss?: boolean;
  metronome: boolean;
  showWaveform: boolean;
  waveformSource?: WaveformSource;
  touchControls: TouchControlsMode;
  touchPadSize?: TouchPadSize;
  keybinds: [string, string, string, string]; // Left, Down, Up, Right
  altKeybinds: [string, string, string, string];
}

export interface PlayResult {
  songId: string;
  songTitle: string;
  score: number;
  accuracy: number;
  maxCombo: number;
  sicks: number;
  goods: number;
  bads: number;
  shits: number;
  misses: number;
  totalNotes: number;
  cleared: boolean;
  rating: string;
  botplay: boolean;
}

export interface PersonalBestRecord {
  score: number;
  accuracy: number;
  rating: string;
  misses: number;
  maxCombo: number;
  updatedAt: number;
}

export interface TimingPoint {
  timeMs: number;
  step: number;
  bpm: number;
}

export type AppView = 'library' | 'mod' | 'editor' | 'characters' | 'stages' | 'settings' | 'play';

export interface PsychCharacterJson {
  animations: Array<{
    offsets: [number, number];
    loop: boolean;
    fps: number;
    anim: string;
    indices: number[];
    name: string;
  }>;
  no_antialiasing?: boolean;
  image: string;
  position: [number, number];
  healthicon?: string;
  flip_x: boolean;
  healthbar_colors?: [number, number, number];
  camera_position?: [number, number];
  sing_duration?: number;
  scale?: number;
}
