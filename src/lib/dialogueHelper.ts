import {
  DialogueCharacterRecord,
  DialogueConfig,
  DialogueLine,
  DialoguePortraitAnim,
} from '../types/fnf';
import { makeId } from './fnfParser';

export interface BuiltInDialogueProfile extends DialogueCharacterRecord {
  displayName: string;
  accentColor: string;
  builtIn: true;
}

export const BUILT_IN_DIALOGUE_CHARS: BuiltInDialogueProfile[] = [
  {
    id: '__builtin_bf',
    name: 'bf',
    displayName: 'Boyfriend (bf)',
    accentColor: '#38bdf8',
    builtIn: true,
    dialogue_pos: 'right',
    no_antialiasing: false,
    image: 'BF_Dialogue',
    position: [0, 50],
    scale: 1,
    animations: [
      { anim: 'talk', loop_name: 'BF talk', idle_name: 'BF idle', loop_offsets: [0, 0], idle_offsets: [0, 0] },
      { anim: 'excited', loop_name: 'BF excited', idle_name: 'BF excited idle', loop_offsets: [0, 0], idle_offsets: [0, 0] },
      { anim: 'pissed', loop_name: 'BF pissed', idle_name: 'BF pissed idle', loop_offsets: [0, 0], idle_offsets: [0, 0] },
      { anim: 'shocked', loop_name: 'BF shocked', idle_name: 'BF shocked idle', loop_offsets: [0, 0], idle_offsets: [0, 0] },
      { anim: 'confused', loop_name: 'BF confused', idle_name: 'BF confused idle', loop_offsets: [0, 0], idle_offsets: [0, 0] },
    ],
    updatedAt: 0,
  },
  {
    id: '__builtin_dad',
    name: 'dad',
    displayName: 'Daddy Dearest (dad)',
    accentColor: '#c084fc',
    builtIn: true,
    dialogue_pos: 'left',
    no_antialiasing: false,
    image: 'Dad_Dialogue',
    position: [0, 0],
    scale: 1,
    animations: [
      { anim: 'talk', loop_name: 'Dad talk', idle_name: 'Dad idle', loop_offsets: [0, 0], idle_offsets: [0, 0] },
      { anim: 'angry', loop_name: 'Dad angry', idle_name: 'Dad angry idle', loop_offsets: [0, 0], idle_offsets: [0, 0] },
      { anim: 'smirk', loop_name: 'Dad smirk', idle_name: 'Dad smirk idle', loop_offsets: [0, 0], idle_offsets: [0, 0] },
    ],
    updatedAt: 0,
  },
  {
    id: '__builtin_gf',
    name: 'gf',
    displayName: 'Girlfriend (gf)',
    accentColor: '#f43f5e',
    builtIn: true,
    dialogue_pos: 'center',
    no_antialiasing: false,
    image: 'GF_Dialogue',
    position: [0, 0],
    scale: 1,
    animations: [
      { anim: 'talk', loop_name: 'GF talk', idle_name: 'GF idle', loop_offsets: [0, 0], idle_offsets: [0, 0] },
      { anim: 'excited', loop_name: 'GF excited', idle_name: 'GF excited idle', loop_offsets: [0, 0], idle_offsets: [0, 0] },
      { anim: 'confused', loop_name: 'GF confused', idle_name: 'GF confused idle', loop_offsets: [0, 0], idle_offsets: [0, 0] },
    ],
    updatedAt: 0,
  },
  {
    id: '__builtin_senpai',
    name: 'senpai',
    displayName: 'Senpai (senpai)',
    accentColor: '#fbbf24',
    builtIn: true,
    dialogue_pos: 'left',
    no_antialiasing: true,
    image: 'senpai_portrait',
    position: [0, 0],
    scale: 1,
    animations: [
      { anim: 'talk', loop_name: 'Senpai Portrait Enter', idle_name: 'Senpai Portrait Enter', loop_offsets: [0, 0], idle_offsets: [0, 0] },
      { anim: 'angry', loop_name: 'Senpai Angry', idle_name: 'Senpai Angry', loop_offsets: [0, 0], idle_offsets: [0, 0] },
    ],
    updatedAt: 0,
  },
  {
    id: '__builtin_spirit',
    name: 'spirit',
    displayName: 'Spirit (spirit)',
    accentColor: '#fb7185',
    builtIn: true,
    dialogue_pos: 'left',
    no_antialiasing: true,
    image: 'spirit_portrait',
    position: [0, 0],
    scale: 1,
    animations: [
      { anim: 'talk', loop_name: 'Spirit', idle_name: 'Spirit', loop_offsets: [0, 0], idle_offsets: [0, 0] },
      { anim: 'angry', loop_name: 'Spirit', idle_name: 'Spirit', loop_offsets: [0, 0], idle_offsets: [0, 0] },
    ],
    updatedAt: 0,
  },
];

export const DIALOGUE_SOUND_PRESETS = [
  { value: '', label: 'Default (auto)' },
  { value: 'dialogue', label: 'dialogue' },
  { value: 'dialogueClose', label: 'dialogueClose' },
  { value: 'pixelText', label: 'pixelText' },
  { value: 'senpaiText', label: 'senpaiText' },
  { value: 'angry', label: 'angry' },
];

export function resolveDialoguePortrait(
  portraitName: string,
  customChars?: DialogueCharacterRecord[]
): DialogueCharacterRecord & { accentColor: string; builtIn?: boolean } {
  const key = (portraitName || '').trim().toLowerCase();
  const custom = (customChars || []).find((c) => c.name.trim().toLowerCase() === key);
  if (custom) {
    const builtInFallback = BUILT_IN_DIALOGUE_CHARS.find((b) => b.name.toLowerCase() === key);
    return {
      ...custom,
      accentColor: builtInFallback?.accentColor || '#ff4655',
      builtIn: false,
    };
  }
  const builtIn = BUILT_IN_DIALOGUE_CHARS.find((b) => b.name.toLowerCase() === key);
  if (builtIn) return builtIn;
  // Arbitrary custom portrait name
  return {
    id: `__unknown_${key || 'char'}`,
    name: portraitName || 'dad',
    dialogue_pos: key === 'bf' || key === 'boyfriend' ? 'right' : key === 'gf' || key === 'girlfriend' ? 'center' : 'left',
    no_antialiasing: false,
    image: portraitName || 'portrait',
    position: [0, 0],
    scale: 1,
    animations: [
      { anim: 'talk', loop_name: '', idle_name: '', loop_offsets: [0, 0], idle_offsets: [0, 0] },
    ],
    accentColor: '#ff4655',
    builtIn: false,
    updatedAt: 0,
  };
}

export function getDialogueCharOptions(
  customChars?: DialogueCharacterRecord[]
): Array<{ name: string; label: string; isCustom: boolean; pos: 'left' | 'center' | 'right' }> {
  const seen = new Set<string>();
  const options: Array<{ name: string; label: string; isCustom: boolean; pos: 'left' | 'center' | 'right' }> = [];

  for (const c of customChars || []) {
    const k = c.name.trim().toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    options.push({
      name: c.name,
      label: `${c.name} (Custom · ${c.dialogue_pos})`,
      isCustom: true,
      pos: c.dialogue_pos,
    });
  }

  for (const b of BUILT_IN_DIALOGUE_CHARS) {
    const k = b.name.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    options.push({
      name: b.name,
      label: b.displayName,
      isCustom: false,
      pos: b.dialogue_pos,
    });
  }

  return options;
}

export function serializePsychDialogueJson(config: DialogueConfig): {
  dialogue: Array<{
    sound: string;
    speed: number;
    portrait: string;
    boxState: string;
    expression: string;
    text: string;
  }>;
  boxType?: 'pixel';
} {
  const out: {
    dialogue: Array<{
      sound: string;
      speed: number;
      portrait: string;
      boxState: string;
      expression: string;
      text: string;
    }>;
    boxType?: 'pixel';
  } = {
    dialogue: config.lines.map((l) => ({
      sound: typeof l.sound === 'string' ? l.sound : '',
      speed: typeof l.speed === 'number' && Number.isFinite(l.speed) ? Math.max(0, Number(l.speed.toFixed(3))) : 0.05,
      portrait: l.portrait || 'dad',
      boxState: l.boxState || 'normal',
      expression: l.expression || 'talk',
      text: l.text ?? '',
    })),
  };
  if (config.boxType === 'pixel') {
    out.boxType = 'pixel';
  }
  return out;
}

export function parsePsychDialogueJson(text: string): {
  lines: DialogueLine[];
  boxType: 'normal' | 'pixel';
} {
  const parsed = JSON.parse(text);
  const rawLines = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.dialogue)
      ? parsed.dialogue
      : [];

  const lines: DialogueLine[] = rawLines.map((item: Record<string, unknown>) => {
    const rawSpeed = Number(item?.speed);
    return {
      id: makeId('line'),
      portrait: typeof item?.portrait === 'string' && item.portrait.trim() ? item.portrait.trim() : 'bf',
      expression: typeof item?.expression === 'string' && item.expression.trim() ? item.expression.trim() : 'talk',
      text: typeof item?.text === 'string' ? item.text : '',
      boxState: typeof item?.boxState === 'string' && item.boxState.trim() ? item.boxState.trim() : 'normal',
      speed: Number.isFinite(rawSpeed) && rawSpeed >= 0 ? rawSpeed : 0.05,
      sound: typeof item?.sound === 'string' ? item.sound : '',
    };
  });

  const boxType: 'normal' | 'pixel' = parsed?.boxType === 'pixel' ? 'pixel' : 'normal';
  return { lines, boxType };
}

export function serializePsychDialogueCharJson(char: DialogueCharacterRecord) {
  return {
    dialogue_pos: char.dialogue_pos || 'left',
    no_antialiasing: Boolean(char.no_antialiasing),
    image: char.image || char.name || 'BF_Dialogue',
    position: [
      Math.round(char.position?.[0] ?? 0),
      Math.round(char.position?.[1] ?? 0),
    ] as [number, number],
    scale: Number((char.scale ?? 1).toFixed(3)),
    animations: (char.animations || []).map((a) => ({
      loop_offsets: [Math.round(a.loop_offsets?.[0] ?? 0), Math.round(a.loop_offsets?.[1] ?? 0)] as [number, number],
      idle_offsets: [Math.round(a.idle_offsets?.[0] ?? 0), Math.round(a.idle_offsets?.[1] ?? 0)] as [number, number],
      loop_name: a.loop_name || '',
      idle_name: a.idle_name || '',
      anim: a.anim || 'talk',
    })),
  };
}

export function parsePsychDialogueCharJson(
  text: string,
  fallbackName = 'character'
): DialogueCharacterRecord {
  const parsed = JSON.parse(text);
  const posRaw = String(parsed?.dialogue_pos || 'left').toLowerCase();
  const dialogue_pos: 'left' | 'center' | 'right' =
    posRaw === 'right' ? 'right' : posRaw === 'center' ? 'center' : 'left';

  const toPair = (val: unknown): [number, number] => {
    if (Array.isArray(val) && val.length >= 2) {
      return [Number(val[0]) || 0, Number(val[1]) || 0];
    }
    return [0, 0];
  };

  const rawAnims = Array.isArray(parsed?.animations) ? parsed.animations : [];
  const animations: DialoguePortraitAnim[] = rawAnims.map((a: Record<string, unknown>) => ({
    anim: typeof a?.anim === 'string' && a.anim.trim() ? a.anim.trim() : (typeof a?.animation === 'string' ? a.animation.trim() : 'talk'),
    loop_name: typeof a?.loop_name === 'string' ? a.loop_name : '',
    idle_name: typeof a?.idle_name === 'string' ? a.idle_name : (typeof a?.idleName === 'string' ? a.idleName : ''),
    loop_offsets: toPair(a?.loop_offsets),
    idle_offsets: toPair(a?.idle_offsets),
  }));

  if (animations.length === 0) {
    animations.push({
      anim: 'talk',
      loop_name: '',
      idle_name: '',
      loop_offsets: [0, 0],
      idle_offsets: [0, 0],
    });
  }

  return {
    id: makeId('dlgchar'),
    name: fallbackName,
    dialogue_pos,
    no_antialiasing: Boolean(parsed?.no_antialiasing ?? (parsed?.antialiasing === false)),
    image: typeof parsed?.image === 'string' && parsed.image.trim() ? parsed.image.trim() : fallbackName,
    position: toPair(parsed?.position),
    scale: Number(parsed?.scale) > 0 ? Number(parsed.scale) : 1,
    animations,
    updatedAt: Date.now(),
  };
}

let sharedBlipCtx: AudioContext | null = null;

function getBlipAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!sharedBlipCtx) {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    try {
      sharedBlipCtx = new AudioCtx();
    } catch {
      return null;
    }
  }
  if (sharedBlipCtx.state === 'suspended') {
    sharedBlipCtx.resume().catch(() => undefined);
  }
  return sharedBlipCtx;
}

export function playDialogueBlip(options?: {
  sound?: string;
  boxType?: 'normal' | 'pixel';
  boxState?: string;
  portrait?: string;
  isAdvance?: boolean;
}) {
  const ctx = getBlipAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const soundKey = (options?.sound || '').toLowerCase();
    const portraitKey = (options?.portrait || '').toLowerCase();
    const isPixel = options?.boxType === 'pixel' || soundKey.includes('pixel') || soundKey.includes('senpai');
    const isAngry = options?.boxState === 'angry' || soundKey.includes('angry');

    if (options?.isAdvance) {
      osc.type = isPixel ? 'square' : 'triangle';
      osc.frequency.setValueAtTime(isPixel ? 520 : 390, now);
      osc.frequency.exponentialRampToValueAtTime(isPixel ? 760 : 540, now + 0.055);
      gain.gain.setValueAtTime(0.05, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.075);
      return;
    }

    let baseFreq = 320;
    if (portraitKey === 'bf' || portraitKey === 'boyfriend') baseFreq = 460;
    else if (portraitKey === 'gf' || portraitKey === 'girlfriend') baseFreq = 540;
    else if (portraitKey === 'dad') baseFreq = 195;
    else if (portraitKey === 'senpai') baseFreq = 380;
    else if (portraitKey === 'spirit') baseFreq = 155;

    if (isAngry) {
      osc.type = 'sawtooth';
      baseFreq *= 0.85;
    } else if (isPixel) {
      osc.type = 'square';
    } else {
      osc.type = 'triangle';
    }

    const jitter = (Math.random() - 0.5) * (isPixel ? 30 : 22);
    osc.frequency.setValueAtTime(Math.max(80, baseFreq + jitter), now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(60, (baseFreq + jitter) * 0.92), now + 0.04);

    gain.gain.setValueAtTime(isPixel ? 0.025 : 0.032, now);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.045);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.05);
  } catch {
    // Ignore autoplay errors silently
  }
}

export function extractUniqueXmlPrefixes(xmlFrames: Array<{ name: string }>): string[] {
  const seen = new Set<string>();
  const prefixes: string[] = [];
  for (const f of xmlFrames) {
    // Strip trailing 4-digit Sparrow frame numbers like "BF talk0000" -> "BF talk"
    const clean = f.name.replace(/\d{3,5}$/, '').trim();
    const key = clean || f.name;
    if (!seen.has(key)) {
      seen.add(key);
      prefixes.push(key);
    }
  }
  return prefixes;
}
