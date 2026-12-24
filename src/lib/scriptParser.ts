import { FnfEvent, FnfSection, ScriptRecord, ScriptScope } from '../types/fnf';
import { makeId } from './fnfParser';

const SCRIPT_EXT_REGEX = /\.(lua|hx|hxs|hxc|hscript)$/i;

export function isScriptFilePath(path: string): boolean {
  const norm = path.replace(/\\/g, '/');
  if (/(?:^|\/)stages\//i.test(norm)) return false;
  return SCRIPT_EXT_REGEX.test(path.trim());
}

export function detectScriptKind(fileName: string): 'lua' | 'hscript' {
  return /\.lua$/i.test(fileName) ? 'lua' : 'hscript';
}

export function slugifySimple(value: string): string {
  return (
    value
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'item'
  );
}

/**
 * Classifies where a script lives inside a standard FNF / Psych / Codename Engine mod.
 * Handles nested folders under `data/<song>/...`, `songs/<song>/...`, and `scripts/...`.
 */
export function classifyScriptScope(rawPath: string): { scope: ScriptScope; songSlug?: string } {
  const norm = rawPath.replace(/\\/g, '/');
  if (/(?:^|\/)custom_events\//i.test(norm)) return { scope: 'event' };
  if (/(?:^|\/)custom_notetypes\//i.test(norm)) return { scope: 'notetype' };
  if (/(?:^|\/)stages\//i.test(norm)) return { scope: 'stage' };

  const dataSongMatch = norm.match(/(?:^|\/)data\/([^/]+)\/(?:.+\/)?[^/]+\.(lua|hx|hxs|hxc|hscript)$/i);
  if (dataSongMatch) {
    return { scope: 'song', songSlug: slugifySimple(dataSongMatch[1]) };
  }
  const songsFolderMatch = norm.match(/(?:^|\/)songs\/([^/]+)\/(?:.+\/)?[^/]+\.(lua|hx|hxs|hxc|hscript)$/i);
  if (songsFolderMatch) {
    return { scope: 'song', songSlug: slugifySimple(songsFolderMatch[1]) };
  }
  if (/(?:^|\/)scripts\//i.test(norm)) return { scope: 'global' };
  return { scope: 'custom' };
}

const KNOWN_HOOKS = [
  'onCreate',
  'onCreatePost',
  'onStartCountdown',
  'onSongStart',
  'onUpdate',
  'onUpdatePost',
  'onBeatHit',
  'onStepHit',
  'onSectionHit',
  'onEvent',
  'onMoveCamera',
  'goodNoteHit',
  'opponentNoteHit',
  'noteMiss',
  'noteMissPress',
  'onTweenCompleted',
  'onTimerCompleted',
  'onPause',
  'onResume',
  'onGameOver',
  'onEndSong',
  'onDestroy',
  // Codename / HScript hooks
  'create',
  'postCreate',
  'update',
  'beatHit',
  'stepHit',
  'onNoteHit',
  'onPlayerMiss',
];

const EFFECT_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'Camera Zoom', regex: /defaultCamZoom|Add Camera Zoom|doTweenZoom|camGame\.zoom|camHUD\.zoom/i },
  { label: 'Screen Shake', regex: /cameraShake|Screen Shake|camGame\.shake|camHUD\.shake/i },
  { label: 'Camera Flash', regex: /cameraFlash|camGame\.flash|camHUD\.flash/i },
  { label: 'Black Screen / Fade', regex: /cameraFade|camGame\.fade|camHUD\.fade|black\s*screen|blackscreen|blackout|doTweenAlpha/i },
  { label: 'HUD Toggle / Fade', regex: /camHUD\.alpha|camHUD\.visible|hide\s*hud|show\s*hud/i },
  { label: 'Cinematic Bars', regex: /letterbox|cinema|black\s*bars|topBar|bottomBar/i },
  { label: 'Lyrics / Subtitles', regex: /makeLuaText|setTextString|lyric|subtitle/i },
  { label: 'Health Drain', regex: /['"]health['"]|setHealth|addHealth|health\s*[-+]=|health\s*-\s*[\d.]/i },
  { label: 'Modchart Tweens', regex: /noteTween|setPropertyFromGroup\(\s*['"](?:player|opponent)?Strum/i },
  { label: 'Character Swap', regex: /Change Character|changeCharacter|triggerEvent\(\s*['"]Change Character/i },
  { label: 'BPM / Speed Change', regex: /songSpeed|Change BPM|Set BPM|curBpm|conductor\.bpm/i },
  { label: 'Sprite / Stage Spawn', regex: /makeLuaSprite|addLuaSprite|makeAnimatedLuaSprite|new\s+FlxSprite/i },
  { label: 'Shader Effect', regex: /initLuaShader|setSpriteShader|setShaderFloat|CustomShader/i },
  { label: 'Custom Video / Cutscene', regex: /startVideo|startDialogue|playCutscene/i },
  { label: 'Sound / SFX', regex: /playSound|playMusic|FlxG\.sound\.play/i },
];

/**
 * Statically analyzes a Lua or HScript source file without executing any code.
 */
export function analyzeScriptText(text: string): {
  hooks: string[];
  effects: string[];
  events: string[];
  noteTypes: string[];
} {
  const hooks: string[] = [];
  for (const hook of KNOWN_HOOKS) {
    const pat = new RegExp(`\\bfunction\\s+${hook}\\s*\\(|\\bfunction\\s+on${hook}\\b`, 'i');
    if (pat.test(text)) hooks.push(hook);
  }

  const effects: string[] = [];
  for (const item of EFFECT_PATTERNS) {
    if (item.regex.test(text)) effects.push(item.label);
  }

  const eventsSet = new Set<string>();
  const eventPatterns = [
    /(?:name|eventName|n)\s*==\s*['"]([^'"]{1,48})['"]/g,
    /triggerEvent\(\s*['"]([^'"]{1,48})['"]/g,
    /case\s+['"]([^'"]{1,48})['"]\s*:/g,
    /event\.name\s*==\s*['"]([^'"]{1,48})['"]/g,
  ];
  for (const re of eventPatterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const val = m[1].trim();
      if (val) eventsSet.add(val);
    }
  }

  const noteTypesSet = new Set<string>();
  const ntPatterns = [
    /noteType\s*==\s*['"]([^'"]{1,48})['"]/g,
    /ntype\s*==\s*['"]([^'"]{1,48})['"]/g,
    /n\.noteType\s*==\s*['"]([^'"]{1,48})['"]/g,
  ];
  for (const re of ntPatterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const val = m[1].trim();
      if (val) noteTypesSet.add(val);
    }
  }

  return {
    hooks: Array.from(new Set(hooks)),
    effects,
    events: Array.from(eventsSet).slice(0, 24),
    noteTypes: Array.from(noteTypesSet).slice(0, 24),
  };
}

/**
 * Creates a ScriptRecord from an imported `.lua`, `.hx`, `.hxs`, or `.hxc` file.
 */
export function parseScriptFile(
  rawPath: string,
  text: string,
  assetId?: string
): ScriptRecord {
  const normPath = rawPath.replace(/\\/g, '/');
  const fileName = normPath.split('/').pop() || normPath;
  const name = fileName.replace(SCRIPT_EXT_REGEX, '');
  const kind = detectScriptKind(fileName);
  const { scope, songSlug } = classifyScriptScope(normPath);
  const analysis = analyzeScriptText(text);

  // If this script lives in custom_events/ or custom_notetypes/, include its own stem name
  const detectedEvents =
    scope === 'event' && !analysis.events.includes(name)
      ? [name, ...analysis.events]
      : analysis.events;
  const detectedNoteTypes =
    scope === 'notetype' && !analysis.noteTypes.includes(name)
      ? [name, ...analysis.noteTypes]
      : analysis.noteTypes;

  return {
    id: makeId('script'),
    name,
    fileName,
    path: normPath,
    kind,
    scope,
    songSlug,
    assetId,
    source: 'file',
    detectedHooks: analysis.hooks,
    detectedEffects: analysis.effects,
    detectedEvents,
    detectedNoteTypes,
    updatedAt: Date.now(),
  };
}

/**
 * Extracts explicit script references, custom script event triggers, and custom note types
 * directly from a chart JSON object.
 */
export function extractChartScriptRefs(
  src: Record<string, unknown>,
  events?: FnfEvent[],
  sections?: FnfSection[]
): string[] {
  const refs = new Set<string>();

  const addRef = (raw: unknown) => {
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed) refs.add(trimmed);
    } else if (Array.isArray(raw)) {
      for (const item of raw) addRef(item);
    }
  };

  // Explicit chart-level script fields (Psych / Codename / custom forks)
  addRef(src.script);
  addRef(src.scripts);
  addRef(src.modchart);
  addRef(src.hscript);
  addRef(src.luaScript);

  // Built-in engine events that don't require external custom scripts
  const builtInEvents = new Set([
    'add camera zoom',
    'camera follow pos',
    'change character',
    'change scroll speed',
    'hey!',
    'play animation',
    'screen shake',
    'set gf speed',
    'alt idle animation',
    'bg freaks expression',
    'flash',
    'camera flash',
    'change bpm',
    'set bpm',
    'bpm change',
  ]);

  if (events) {
    for (const ev of events) {
      const clean = ev.name.trim();
      if (!clean) continue;
      if (/\.lua$|\.hx[sc]?$/i.test(clean)) {
        refs.add(clean);
      } else if (!builtInEvents.has(clean.toLowerCase())) {
        refs.add(`event:${clean}`);
      }
    }
  }

  // Custom noteTypes (anything outside standard empty/Alt Animation/No Animation)
  const builtInNoteTypes = new Set(['', 'alt animation', 'no animation', 'gf sing', 'normal', 'default']);
  if (sections) {
    for (const sec of sections) {
      for (const n of sec.sectionNotes) {
        const nt = typeof n[3] === 'string' ? n[3].trim() : '';
        if (!nt) continue;
        if (!builtInNoteTypes.has(nt.toLowerCase())) {
          refs.add(`notetype:${nt}`);
        }
      }
    }
  }

  return Array.from(refs).slice(0, 64);
}

/**
 * Converts chart-detected script references into lightweight ScriptRecord entries
 * (skipping any reference that already matches an imported script file).
 */
export function buildChartRefScripts(
  songTitle: string,
  refs: string[],
  existingFileScripts: ScriptRecord[]
): ScriptRecord[] {
  const songSlug = slugifySimple(songTitle);
  const existingNames = new Set(
    existingFileScripts.flatMap((s) => [
      s.name.toLowerCase(),
      s.fileName.toLowerCase(),
      ...s.detectedEvents.map((e) => `event:${e.toLowerCase()}`),
      ...s.detectedNoteTypes.map((nt) => `notetype:${nt.toLowerCase()}`),
    ])
  );

  const out: ScriptRecord[] = [];
  for (const ref of refs) {
    const lower = ref.toLowerCase();
    if (existingNames.has(lower)) continue;

    if (lower.startsWith('event:')) {
      const evName = ref.slice(6).trim();
      if (existingNames.has(evName.toLowerCase())) continue;
      out.push({
        id: makeId('script'),
        name: evName,
        fileName: `${evName}.lua`,
        path: `custom_events/${evName}.lua`,
        kind: 'chart-ref',
        scope: 'event',
        songSlug,
        source: 'chart',
        detectedHooks: ['onEvent'],
        detectedEffects: [],
        detectedEvents: [evName],
        detectedNoteTypes: [],
        updatedAt: Date.now(),
      });
    } else if (lower.startsWith('notetype:')) {
      const ntName = ref.slice(9).trim();
      if (existingNames.has(ntName.toLowerCase())) continue;
      out.push({
        id: makeId('script'),
        name: ntName,
        fileName: `${ntName}.lua`,
        path: `custom_notetypes/${ntName}.lua`,
        kind: 'chart-ref',
        scope: 'notetype',
        songSlug,
        source: 'chart',
        detectedHooks: ['goodNoteHit', 'noteMiss'],
        detectedEffects: [],
        detectedEvents: [],
        detectedNoteTypes: [ntName],
        updatedAt: Date.now(),
      });
    } else {
      const base = ref.split('/').pop() || ref;
      const stem = base.replace(SCRIPT_EXT_REGEX, '');
      if (existingNames.has(stem.toLowerCase())) continue;
      out.push({
        id: makeId('script'),
        name: stem,
        fileName: base,
        path: ref,
        kind: 'chart-ref',
        scope: 'song',
        songSlug,
        source: 'chart',
        detectedHooks: [],
        detectedEffects: [],
        detectedEvents: [],
        detectedNoteTypes: [],
        updatedAt: Date.now(),
      });
    }
  }

  return out;
}
