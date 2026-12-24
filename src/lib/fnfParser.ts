import {
  ANIMATION_NAMES,
  CharacterAnimationConfig,
  CharacterRecord,
  ChartNote,
  DEFAULT_HOLD_TIMEOUT_MS,
  FnfEvent,
  FnfSection,
  FnfSongData,
  NoteLane,
  PsychCharacterJson,
  RawFnfNote,
  SparrowFrame,
  TimingPoint,
} from '../types/fnf';
import { extractChartScriptRefs } from './scriptParser';

export function makeId(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function createEmptyAnimations(): Record<string, CharacterAnimationConfig> {
  const defaults: Record<CharacterAnimationConfig['anim'], string> = {
    idle: 'idle',
    singLEFT: 'LEFT',
    singDOWN: 'DOWN',
    singUP: 'UP',
    singRIGHT: 'RIGHT',
    singLEFTmiss: 'LEFT miss',
    singDOWNmiss: 'DOWN miss',
    singUPmiss: 'UP miss',
    singRIGHTmiss: 'RIGHT miss',
  };

  const result = {} as Record<CharacterAnimationConfig['anim'], CharacterAnimationConfig>;
  ANIMATION_NAMES.forEach((anim, idx) => {
    result[anim] = {
      anim,
      prefix: defaults[anim],
      fps: 24,
      loop: anim === 'idle',
      offsetX: 0,
      offsetY: 0,
      holdTimeoutMs: DEFAULT_HOLD_TIMEOUT_MS,
      indices: [],
      gridFrames: [idx],
      frameAssetIds: [],
    };
  });
  return result;
}

export function createBlankChart(title = 'Untitled Song', bpm = 120, speed = 2.2): FnfSongData {
  const sections: FnfSection[] = Array.from({ length: 16 }, (_, i) => ({
    sectionNotes: [],
    lengthInSteps: 16,
    mustHitSection: i % 2 === 1,
  }));

  return {
    song: title,
    notes: sections,
    bpm,
    needsVoices: true,
    speed,
    player1: 'player',
    player2: 'opponent',
    gfVersion: 'gf',
    stage: 'stage',
    validScore: true,
  };
}

const HURT_NOTE_REGEX =
  /hurt|death|kill|mine|bomb|spike|trap|poison|hazard|danger|blaze|fire\s*note|hell\s*note|warning\s*note|caution|bullet/i;

/**
 * Returns true if an FNF / Psych Engine noteType represents a hurting/hazard note.
 */
export function isHurtNoteType(noteType?: string): boolean {
  if (!noteType) return false;
  return HURT_NOTE_REGEX.test(noteType);
}

const GF_NOTE_TYPE_REGEX =
  /^(?:gf|girlfriend)(?:\s*[_&-]*\s*(?:sing|note|duet|only|and\s*(?:bf|dad|player|opp|opponent)|&\s*(?:bf|dad|player|opp|opponent)))?$|^duet\s*(?:with\s*)?(?:gf|girlfriend)$/i;
const GF_DUET_REGEX = /duet|(?:and|&)\s*(?:bf|dad|player|opp|opponent)/i;

/**
 * Returns true if a noteType triggers Girlfriend singing (e.g. "GF Sing", "GF Duet").
 */
export function isGfNoteType(noteType?: string): boolean {
  if (!noteType) return false;
  const trimmed = noteType.trim();
  if (!trimmed) return false;
  return GF_NOTE_TYPE_REGEX.test(trimmed);
}

/**
 * Returns true if a GF noteType is a duet where both GF and the main singer sing together.
 */
export function isGfDuetNoteType(noteType?: string): boolean {
  if (!noteType) return false;
  return GF_DUET_REGEX.test(noteType);
}

/**
 * Scans a chart to detect if it contains any Girlfriend singing parts
 * (either via `gfSection: true` sections or GF singing note types like `GF Sing`).
 */
export function detectChartGfPart(chart: FnfSongData): {
  hasGfPart: boolean;
  gfSections: number;
  gfNotes: number;
} {
  let gfSections = 0;
  let gfNotes = 0;
  for (const sec of chart.notes) {
    if (sec.gfSection) gfSections++;
    for (const n of sec.sectionNotes) {
      const data = Math.floor(Number(n[1]));
      if (data < 0 || data > 7) continue;
      const noteType = typeof n[3] === 'string' ? n[3] : undefined;
      if ((sec.gfSection && data < 4) || isGfNoteType(noteType)) {
        gfNotes++;
      }
    }
  }
  return {
    hasGfPart: gfSections > 0 || gfNotes > 0,
    gfSections,
    gfNotes,
  };
}

/**
 * Parses Psych Engine / FNF event arrays into flat, time-sorted FnfEvent entries.
 * Supports:
 *  - Modern Psych format: [timeMs, [[name, val1, val2], ...]]
 *  - Flat object format: { timeMs, name, value1, value2 }
 */
export function parseFnfEventsList(rawEvents: unknown): FnfEvent[] {
  if (!Array.isArray(rawEvents)) return [];
  const events: FnfEvent[] = [];

  for (const entry of rawEvents) {
    if (Array.isArray(entry) && entry.length >= 2) {
      const timeMs = Number(entry[0]);
      if (!Number.isFinite(timeMs)) continue;
      const sub = entry[1];
      if (Array.isArray(sub)) {
        for (const ev of sub) {
          if (!Array.isArray(ev) || ev.length === 0) continue;
          const name = String(ev[0] ?? '').trim();
          if (!name) continue;
          events.push({
            timeMs,
            name,
            value1: ev[1] !== undefined && ev[1] !== null ? String(ev[1]) : '',
            value2: ev[2] !== undefined && ev[2] !== null ? String(ev[2]) : '',
          });
        }
      }
    } else if (entry && typeof entry === 'object') {
      const obj = entry as Record<string, unknown>;
      const timeMs = Number(obj.timeMs ?? obj.time ?? 0);
      const name = String(obj.name ?? obj.event ?? '').trim();
      if (!Number.isFinite(timeMs) || !name) continue;
      events.push({
        timeMs,
        name,
        value1: obj.value1 !== undefined && obj.value1 !== null ? String(obj.value1) : '',
        value2: obj.value2 !== undefined && obj.value2 !== null ? String(obj.value2) : '',
      });
    }
  }

  events.sort((a, b) => a.timeMs - b.timeMs);
  return events;
}

/**
 * Parses a standalone Psych Engine `events.json` file.
 */
export function parseFnfEventsJson(rawText: string): FnfEvent[] {
  const parsed = JSON.parse(rawText);
  const src = parsed && typeof parsed.song === 'object' && parsed.song !== null ? parsed.song : parsed;
  if (Array.isArray(src?.events)) {
    return parseFnfEventsList(src.events);
  }
  if (Array.isArray(parsed)) {
    return parseFnfEventsList(parsed);
  }
  return [];
}

/**
 * Merges two event lists without exact duplicates, sorted chronologically.
 */
export function mergeEvents(a?: FnfEvent[], b?: FnfEvent[]): FnfEvent[] {
  const all = [...(a || []), ...(b || [])];
  const seen = new Set<string>();
  const out: FnfEvent[] = [];
  for (const ev of all) {
    const key = `${Math.round(ev.timeMs)}|${ev.name}|${ev.value1}|${ev.value2}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(ev);
    }
  }
  out.sort((x, y) => x.timeMs - y.timeMs);
  return out;
}

/**
 * Parses classic Friday Night Funkin' / Psych Engine / Kade Engine chart JSON.
 * Handles both `{ song: { ... } }` wrapped format and unwrapped root format,
 * including `events` and legacy `-1` event entries inside `sectionNotes`.
 */
export function parseFnfChartJson(rawText: string): {
  chart: FnfSongData;
  estimatedDurationMs: number;
} {
  const parsed = JSON.parse(rawText);
  const src = parsed && typeof parsed.song === 'object' && parsed.song !== null ? parsed.song : parsed;

  if (!src || typeof src !== 'object' || !Array.isArray(src.notes)) {
    throw new Error('Invalid FNF chart JSON: missing "notes" sections array.');
  }

  let bpm = Number(src.bpm) > 0 ? Number(src.bpm) : 120;
  const speed = Number(src.speed) > 0 ? Number(src.speed) : 2.2;
  const songTitle = typeof src.song === 'string' && src.song.trim() ? src.song.trim() : 'Imported Song';

  let maxTimeMs = 0;
  const legacyEvents: FnfEvent[] = [];

  const sections: FnfSection[] = src.notes.map((sec: Record<string, unknown>) => {
    const lengthInSteps =
      Number(sec?.lengthInSteps) > 0
        ? Math.round(Number(sec.lengthInSteps))
        : Number(sec?.sectionBeats) > 0
          ? Math.round(Number(sec.sectionBeats) * 4)
          : 16;
    const mustHitSection = Boolean(sec?.mustHitSection);
    const gfSection = Boolean(sec?.gfSection);
    const changeBPM = Boolean(sec?.changeBPM);
    const secBpm = changeBPM && Number(sec?.bpm) > 0 ? Number(sec.bpm) : undefined;
    const altAnim = Boolean(sec?.altAnim);

    const rawNotes: RawFnfNote[] = [];
    if (Array.isArray(sec?.sectionNotes)) {
      for (const n of sec.sectionNotes) {
        if (!Array.isArray(n) || n.length < 2) continue;
        const strumTime = Number(n[0]);
        const noteData = Math.floor(Number(n[1]));
        if (!Number.isFinite(strumTime) || !Number.isFinite(noteData)) continue;

        // Legacy Psych Engine event stored in sectionNotes with noteData === -1
        if (noteData === -1) {
          const evName = String(n[2] ?? '').trim();
          if (evName) {
            legacyEvents.push({
              timeMs: strumTime,
              name: evName,
              value1: n[3] !== undefined && n[3] !== null ? String(n[3]) : '',
              value2: n[4] !== undefined && n[4] !== null ? String(n[4]) : '',
            });
          }
          continue;
        }

        const sustainLength = Number(n[2]) > 0 ? Number(n[2]) : 0;
        if (noteData < 0 || noteData > 7) {
          continue;
        }
        const noteType = typeof n[3] === 'string' && n[3].length > 0 ? n[3] : undefined;
        rawNotes.push(
          noteType ? [strumTime, noteData, sustainLength, noteType] : [strumTime, noteData, sustainLength]
        );
        maxTimeMs = Math.max(maxTimeMs, strumTime + sustainLength);
      }
    }

    const section: FnfSection = {
      sectionNotes: rawNotes,
      lengthInSteps,
      mustHitSection,
    };
    if (gfSection) {
      section.gfSection = true;
    }
    if (changeBPM && secBpm) {
      section.changeBPM = true;
      section.bpm = secBpm;
    }
    if (altAnim) {
      section.altAnim = true;
    }
    return section;
  });

  // Ensure chart has at least 1 section
  if (sections.length === 0) {
    sections.push({
      sectionNotes: [],
      lengthInSteps: 16,
      mustHitSection: true,
    });
  }

  const events = mergeEvents(parseFnfEventsList(src.events), legacyEvents);
  const scriptRefs = extractChartScriptRefs(src as Record<string, unknown>, events, sections);

  // If there's a BPM event right at time 0, reflect it on the base BPM
  const startBpmEv = events.find(
    (ev) => ev.timeMs <= 1 && isBpmEventName(ev.name) && Number(ev.value1) > 0
  );
  if (startBpmEv) {
    bpm = Number(startBpmEv.value1);
  }

  const timing = buildTimingMap(bpm, sections, events);
  const totalSteps = sections.reduce((sum, s) => sum + (s.lengthInSteps || 16), 0);
  const chartLengthMs = stepToTime(totalSteps, timing);
  const estimatedDurationMs = Math.max(chartLengthMs, maxTimeMs + 2000, 10000);

  return {
    chart: {
      song: songTitle,
      notes: sections,
      events: events.length > 0 ? events : undefined,
      scriptRefs: scriptRefs.length > 0 ? scriptRefs : undefined,
      bpm,
      needsVoices: src.needsVoices !== false,
      speed,
      player1: typeof src.player1 === 'string' ? src.player1 : 'player',
      player2: typeof src.player2 === 'string' ? src.player2 : 'opponent',
      gfVersion: typeof src.gfVersion === 'string' ? src.gfVersion : 'gf',
      stage: typeof src.stage === 'string' ? src.stage : 'stage',
      validScore: src.validScore !== false,
    },
    estimatedDurationMs,
  };
}

export function isBpmEventName(name: string): boolean {
  return /^(change|set)\s*bpm$|^bpm\s*change$/i.test(name.trim());
}

/**
 * Exports a clean FNF / Psych Engine compatible chart JSON string (preserving events).
 */
export function exportFnfChartJson(chart: FnfSongData): string {
  // Group events into Psych Engine format: [timeMs, [[name, val1, val2], ...]]
  const groupedEvents: Array<[number, Array<[string, string, string]>]> = [];
  if (chart.events && chart.events.length > 0) {
    const byTime = new Map<number, Array<[string, string, string]>>();
    for (const ev of chart.events) {
      const key = Math.round(ev.timeMs * 100) / 100;
      const list = byTime.get(key) || [];
      list.push([ev.name, ev.value1, ev.value2]);
      byTime.set(key, list);
    }
    Array.from(byTime.entries())
      .sort((a, b) => a[0] - b[0])
      .forEach(([timeMs, list]) => groupedEvents.push([timeMs, list]));
  }

  const payload = {
    song: {
      song: chart.song,
      notes: chart.notes.map((sec) => {
        const sortedNotes = [...sec.sectionNotes].sort((a, b) => a[0] - b[0]);
        const out: FnfSection = {
          sectionNotes: sortedNotes,
          lengthInSteps: sec.lengthInSteps || 16,
          mustHitSection: sec.mustHitSection,
        };
        if (sec.gfSection) {
          out.gfSection = true;
        }
        if (sec.changeBPM && sec.bpm) {
          out.changeBPM = true;
          out.bpm = sec.bpm;
        }
        if (sec.altAnim) {
          out.altAnim = true;
        }
        return out;
      }),
      events: groupedEvents,
      ...(chart.scriptRefs && chart.scriptRefs.length > 0 ? { scripts: chart.scriptRefs } : {}),
      bpm: chart.bpm,
      needsVoices: chart.needsVoices,
      speed: Number(chart.speed.toFixed(2)),
      player1: chart.player1 || 'player',
      player2: chart.player2 || 'opponent',
      gfVersion: chart.gfVersion || 'gf',
      stage: chart.stage || 'stage',
      validScore: true,
    },
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Builds timing map accounting for per-section `changeBPM` AND BPM-change events.
 */
export function buildTimingMap(
  baseBpm: number,
  sections: FnfSection[],
  events?: FnfEvent[]
): TimingPoint[] {
  const points: TimingPoint[] = [];
  let curBpm = baseBpm > 0 ? baseBpm : 120;
  let curStep = 0;
  let curTimeMs = 0;

  points.push({ timeMs: 0, step: 0, bpm: curBpm });

  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    if (sec.changeBPM && sec.bpm && sec.bpm > 0 && sec.bpm !== curBpm) {
      curBpm = sec.bpm;
      if (i > 0) {
        points.push({ timeMs: curTimeMs, step: curStep, bpm: curBpm });
      } else {
        points[0].bpm = curBpm;
      }
    }
    const steps = sec.lengthInSteps > 0 ? sec.lengthInSteps : 16;
    const stepMs = (60 / curBpm / 4) * 1000;
    curStep += steps;
    curTimeMs += steps * stepMs;
  }

  // Merge any BPM-change events from chart.events / events.json
  if (events && events.length > 0) {
    const bpmEvents = events
      .filter((ev) => isBpmEventName(ev.name))
      .map((ev) => ({ timeMs: ev.timeMs, bpm: Number(ev.value1) }))
      .filter((ev) => Number.isFinite(ev.timeMs) && ev.timeMs >= 0 && Number.isFinite(ev.bpm) && ev.bpm > 0)
      .sort((a, b) => a.timeMs - b.timeMs);

    for (const bev of bpmEvents) {
      if (bev.timeMs <= 1) {
        points[0].bpm = bev.bpm;
        continue;
      }
      // Compute step position using existing points up to bev.timeMs
      let prev = points[0];
      for (let i = 1; i < points.length; i++) {
        if (points[i].timeMs <= bev.timeMs) prev = points[i];
        else break;
      }
      const existingAtTime = points.find((p) => Math.abs(p.timeMs - bev.timeMs) < 5);
      if (existingAtTime) {
        existingAtTime.bpm = bev.bpm;
      } else {
        const stepMs = (60 / prev.bpm / 4) * 1000;
        const step = prev.step + (bev.timeMs - prev.timeMs) / stepMs;
        points.push({ timeMs: bev.timeMs, step, bpm: bev.bpm });
        points.sort((a, b) => a.timeMs - b.timeMs);
      }
    }

    // Recompute step consistency across sorted timing points
    for (let i = 1; i < points.length; i++) {
      const prev = points[i - 1];
      const stepMs = (60 / prev.bpm / 4) * 1000;
      points[i].step = prev.step + (points[i].timeMs - prev.timeMs) / stepMs;
    }
  }

  return points;
}

export function stepToTime(step: number, timing: TimingPoint[]): number {
  if (timing.length === 0) return step * ((60 / 120 / 4) * 1000);
  let pt = timing[0];
  for (let i = 1; i < timing.length; i++) {
    if (timing[i].step <= step) {
      pt = timing[i];
    } else {
      break;
    }
  }
  const stepMs = (60 / pt.bpm / 4) * 1000;
  return pt.timeMs + (step - pt.step) * stepMs;
}

export function timeToStep(timeMs: number, timing: TimingPoint[]): number {
  if (timing.length === 0) return timeMs / ((60 / 120 / 4) * 1000);
  let pt = timing[0];
  for (let i = 1; i < timing.length; i++) {
    if (timing[i].timeMs <= timeMs) {
      pt = timing[i];
    } else {
      break;
    }
  }
  const stepMs = (60 / pt.bpm / 4) * 1000;
  return pt.step + (timeMs - pt.timeMs) / stepMs;
}

export function getBpmAtTime(timeMs: number, timing: TimingPoint[]): number {
  if (timing.length === 0) return 120;
  let pt = timing[0];
  for (let i = 1; i < timing.length; i++) {
    if (timing[i].timeMs <= timeMs) {
      pt = timing[i];
    } else {
      break;
    }
  }
  return pt.bpm;
}

/**
 * Converts FNF section notes into flat, sorted ChartNote objects ready for 60fps gameplay.
 * Follows exact FNF convention:
 *   mustHitSection === true  => 0-3 = player, 4-7 = opponent
 *   mustHitSection === false => 0-3 = opponent, 4-7 = player
 */
export function flattenChartNotes(chart: FnfSongData): ChartNote[] {
  const flat: ChartNote[] = [];

  chart.notes.forEach((sec, secIdx) => {
    const mustHit = Boolean(sec.mustHitSection);
    sec.sectionNotes.forEach((n, noteIdx) => {
      const timeMs = Number(n[0]);
      const data = Math.floor(Number(n[1]));
      const sustainMs = Math.max(0, Number(n[2]) || 0);
      const noteType = typeof n[3] === 'string' ? n[3] : undefined;
      if (data < 0 || data > 7 || !Number.isFinite(timeMs)) return;

      const lane = (data % 4) as NoteLane;
      const gottaHit = mustHit ? data < 4 : data >= 4;
      const gfNote = Boolean(sec.gfSection && data < 4) || isGfNoteType(noteType);
      flat.push({
        id: `${secIdx}_${noteIdx}_${Math.round(timeMs)}_${data}`,
        timeMs,
        lane,
        side: gottaHit ? 'player' : 'opponent',
        sustainMs,
        noteType,
        gfNote: gfNote || undefined,
        sectionIndex: secIdx,
      });
    });
  });

  flat.sort((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);
  return flat;
}

export function countChartNotes(chart: FnfSongData): {
  total: number;
  player: number;
  opponent: number;
  hurt: number;
} {
  let player = 0;
  let opponent = 0;
  let hurt = 0;
  for (const sec of chart.notes) {
    for (const n of sec.sectionNotes) {
      const data = Math.floor(Number(n[1]));
      if (data < 0 || data > 7) continue;
      const noteType = typeof n[3] === 'string' ? n[3] : undefined;
      if (isHurtNoteType(noteType)) {
        hurt++;
        continue;
      }
      const gottaHit = sec.mustHitSection ? data < 4 : data >= 4;
      if (gottaHit) player++;
      else opponent++;
    }
  }
  return { total: player + opponent, player, opponent, hurt };
}

/**
 * Parses an Adobe Animate / Friday Night Funkin' Sparrow XML atlas string.
 */
export function parseSparrowXml(xmlText: string): SparrowFrame[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const parseError = doc.querySelector('parsererror');
  if (parseError) {
    throw new Error('Invalid Sparrow XML file.');
  }

  const nodes = Array.from(doc.querySelectorAll('SubTexture'));
  if (nodes.length === 0) {
    throw new Error('No <SubTexture> entries found in XML atlas.');
  }

  return nodes.map((el) => {
    const width = Number(el.getAttribute('width') || 0);
    const height = Number(el.getAttribute('height') || 0);
    const rotated = el.getAttribute('rotated') === 'true';
    const rawFrameW = el.getAttribute('frameWidth');
    const rawFrameH = el.getAttribute('frameHeight');

    return {
      name: el.getAttribute('name') || '',
      x: Number(el.getAttribute('x') || 0),
      y: Number(el.getAttribute('y') || 0),
      width,
      height,
      frameX: Number(el.getAttribute('frameX') || 0),
      frameY: Number(el.getAttribute('frameY') || 0),
      frameWidth: rawFrameW !== null ? Number(rawFrameW) : rotated ? height : width,
      frameHeight: rawFrameH !== null ? Number(rawFrameH) : rotated ? width : height,
      rotated,
    };
  });
}

/**
 * Extracts unique animation prefixes by stripping trailing frame digits from Sparrow frame names.
 */
export function detectSparrowPrefixes(frames: SparrowFrame[]): string[] {
  const seen = new Set<string>();
  const prefixes: string[] = [];
  for (const f of frames) {
    const prefix = f.name.replace(/\d+$/, '').trim();
    const key = prefix || f.name;
    if (key && !seen.has(key)) {
      seen.add(key);
      prefixes.push(key);
    }
  }
  return prefixes;
}

/**
 * Extracts normalized animation prefix by stripping trailing frame digits and whitespace.
 */
function normalizeFramePrefix(name: string): string {
  return name.replace(/\d+$/, '').trim();
}

/**
 * Finds best matching Sparrow prefix for a standard FNF animation slot.
 * Strictly prevents miss prefixes from matching non-miss animations.
 */
export function autoMapSparrowAnimations(
  frames: SparrowFrame[],
  current: Record<string, CharacterAnimationConfig>
): Record<string, CharacterAnimationConfig> {
  const prefixes = detectSparrowPrefixes(frames);
  const next = { ...current };

  const isMissPrefix = (p: string) => /miss/i.test(p);

  const findBest = (patterns: RegExp[], expectMiss: boolean): string | undefined => {
    const pool = prefixes.filter((p) => (expectMiss ? isMissPrefix(p) : !isMissPrefix(p)));
    for (const pat of patterns) {
      const hit = pool.find((p) => pat.test(p));
      if (hit) return hit;
    }
    return undefined;
  };

  const mappings: Record<CharacterAnimationConfig['anim'], RegExp[]> = {
    idle: [/^idle$/i, /idle/i, /dance/i, /stand/i],
    singLEFT: [/sing\s*left/i, /\bleft\b/i, /left/i],
    singDOWN: [/sing\s*down/i, /\bdown\b/i, /down/i],
    singUP: [/sing\s*up/i, /\bup\b/i, /up/i],
    singRIGHT: [/sing\s*right/i, /\bright\b/i, /right/i],
    singLEFTmiss: [/left.*miss/i, /miss.*left/i],
    singDOWNmiss: [/down.*miss/i, /miss.*down/i],
    singUPmiss: [/up.*miss/i, /miss.*up/i],
    singRIGHTmiss: [/right.*miss/i, /miss.*right/i],
  };

  for (const anim of ANIMATION_NAMES) {
    const expectMiss = anim.endsWith('miss');
    const found = findBest(mappings[anim], expectMiss);
    if (found) {
      next[anim] = { ...next[anim], prefix: found };
    }
  }
  return next;
}

/**
 * Filters and sorts frames belonging to an animation prefix (plus optional indices list).
 * Prevents prefixes like "BF NOTE LEFT" from accidentally grabbing "BF NOTE LEFT MISS".
 */
export function getFramesForAnimation(
  allFrames: SparrowFrame[],
  config: CharacterAnimationConfig
): SparrowFrame[] {
  // 0. If user explicitly picked specific frames from the Sparrow XML atlas, play those exact frames in order
  if (config.sparrowFrameNames && config.sparrowFrameNames.length > 0) {
    const byName = new Map<string, SparrowFrame>();
    for (const f of allFrames) byName.set(f.name, f);
    const picked = config.sparrowFrameNames
      .map((name) => byName.get(name))
      .filter((f): f is SparrowFrame => Boolean(f));
    if (picked.length > 0) return picked;
  }

  if (!config.prefix) return [];
  const prefixLower = normalizeFramePrefix(config.prefix).toLowerCase();
  const expectMiss = config.anim.endsWith('miss');

  // 1. Exact normalized prefix match (handles "BF NOTE LEFT0000" vs "BF NOTE LEFT MISS0000")
  let matched = allFrames.filter(
    (f) => normalizeFramePrefix(f.name).toLowerCase() === prefixLower
  );

  // 2. Fallback startsWith ONLY when suffix is pure digits/whitespace and respects miss separation
  if (matched.length === 0) {
    matched = allFrames.filter((f) => {
      const lower = f.name.toLowerCase();
      if (!lower.startsWith(prefixLower)) return false;
      const suffix = lower.slice(prefixLower.length);
      if (!/^\s*\d*$/.test(suffix)) {
        // Only allow extra non-digit text if it matches the miss expectation
        const hasMiss = /miss/.test(lower);
        if (expectMiss !== hasMiss) return false;
        if (!expectMiss) return false;
      }
      return true;
    });
  }

  // Final safety guard: never mix miss frames into non-miss animations
  if (!expectMiss) {
    const prefixHasMiss = /miss/.test(prefixLower);
    if (!prefixHasMiss) {
      matched = matched.filter((f) => !/miss/i.test(f.name));
    }
  }

  matched.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  if (matched.length === 0) return [];
  if (config.indices && config.indices.length > 0) {
    const picked = config.indices
      .map((i) => matched[i])
      .filter((f): f is SparrowFrame => Boolean(f));
    if (picked.length > 0) return picked;
  }
  return matched;
}

/**
 * Imports a Psych Engine character JSON into a CharacterRecord patch.
 */
export function parsePsychCharacterJson(rawText: string): Partial<CharacterRecord> {
  const data = JSON.parse(rawText) as PsychCharacterJson;
  const anims = createEmptyAnimations();

  if (Array.isArray(data.animations)) {
    for (const a of data.animations) {
      const rawAnim = typeof a.anim === 'string' ? a.anim.trim() : '';
      if (!rawAnim) continue;
      const existing = anims[rawAnim];
      anims[rawAnim] = {
        anim: rawAnim,
        prefix: a.name || existing?.prefix || rawAnim,
        fps: Number(a.fps) > 0 ? Number(a.fps) : existing?.fps || 24,
        loop: Boolean(a.loop),
        offsetX: Array.isArray(a.offsets) ? Number(a.offsets[0] || 0) : 0,
        offsetY: Array.isArray(a.offsets) ? Number(a.offsets[1] || 0) : 0,
        holdTimeoutMs: existing?.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS,
        indices: Array.isArray(a.indices) ? a.indices : [],
        gridFrames: existing?.gridFrames || [0],
        frameAssetIds: existing?.frameAssetIds || [],
      };
    }
  }

  let healthColor = '#ff4655';
  if (Array.isArray(data.healthbar_colors) && data.healthbar_colors.length === 3) {
    const [r, g, b] = data.healthbar_colors.map((c) => Math.max(0, Math.min(255, Math.round(c))));
    healthColor = `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
  }

  return {
    flipX: Boolean(data.flip_x),
    scale: Number(data.scale) > 0 ? Number(data.scale) : 1,
    positionX: Array.isArray(data.position) ? Number(data.position[0] || 0) : 0,
    positionY: Array.isArray(data.position) ? Number(data.position[1] || 0) : 0,
    singDuration: Number(data.sing_duration) > 0 ? Number(data.sing_duration) : 4,
    healthColor,
    animations: anims,
  };
}

/**
 * Exports a CharacterRecord into Psych Engine compatible character JSON.
 */
export function exportPsychCharacterJson(char: CharacterRecord): string {
  const hex = char.healthColor.replace('#', '');
  const r = parseInt(hex.slice(0, 2), 16) || 255;
  const g = parseInt(hex.slice(2, 4), 16) || 70;
  const b = parseInt(hex.slice(4, 6), 16) || 85;

  const payload: PsychCharacterJson = {
    animations: Object.entries(char.animations).map(([anim, cfg]) => ({
      offsets: [Math.round(cfg.offsetX), Math.round(cfg.offsetY)],
      loop: cfg.loop,
      fps: cfg.fps,
      anim,
      indices: cfg.indices || [],
      name: cfg.prefix || anim,
    })),
    no_antialiasing: false,
    image: `characters/${char.name.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}`,
    position: [Math.round(char.positionX), Math.round(char.positionY)],
    healthicon: char.name.toLowerCase().replace(/[^a-z0-9_-]/g, '_'),
    flip_x: char.flipX,
    healthbar_colors: [r, g, b],
    camera_position: [0, 0],
    sing_duration: char.singDuration || 4,
    scale: char.scale || 1,
  };

  return JSON.stringify(payload, null, 2);
}

export function formatTimeMs(ms: number): string {
  const clamped = Math.max(0, ms);
  const totalSec = Math.floor(clamped / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function getRatingFromAccuracy(accuracy: number, misses: number): string {
  if (accuracy >= 100 && misses === 0) return 'PFC';
  if (accuracy >= 95) return 'S';
  if (accuracy >= 90) return 'A';
  if (accuracy >= 80) return 'B';
  if (accuracy >= 70) return 'C';
  if (accuracy >= 60) return 'D';
  return 'F';
}
