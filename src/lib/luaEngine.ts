import { lauxlib, lua, lualib, to_jsstring, to_luastring } from 'fengari';
import { ModImageRecord, SparrowFrame } from '../types/fnf';
import { parseSparrowXml } from './fnfParser';

export type LuaCameraLayer = 'camGame' | 'camHUD' | 'camOther';

export interface LuaSpriteObject {
  tag: string;
  kind: 'sprite' | 'text';
  camera: LuaCameraLayer;
  order: number;
  front: boolean;
  added: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
  alpha: number;
  visible: boolean;
  angle: number;
  scrollFactorX: number;
  scrollFactorY: number;
  flipX: boolean;
  flipY: boolean;
  antialiasing: boolean;
  blend: GlobalCompositeOperation;
  color: string;
  isGraphic: boolean;
  img: HTMLImageElement | null;
  sparrowFrames: SparrowFrame[];
  animations: Map<
    string,
    {
      prefix: string;
      fps: number;
      loop: boolean;
      indices?: number[];
      offsetX: number;
      offsetY: number;
    }
  >;
  curAnim: string;
  animStartMs: number;
  // Text-specific
  text: string;
  fontSize: number;
  fontFamily: string;
  textAlign: CanvasTextAlign;
  borderSize: number;
  borderColor: string;
  fieldWidth: number;
}

export interface LuaStrumState {
  x: number;
  y: number;
  defaultX: number;
  defaultY: number;
  alpha: number;
  angle: number;
  scaleX: number;
  scaleY: number;
  direction: number;
}

export interface LuaCharModifier {
  offsetX: number;
  offsetY: number;
  alpha: number;
  visible: boolean;
  angle: number;
  scaleX: number;
  scaleY: number;
  flipX?: boolean;
  color?: string;
}

export interface LuaHudModifier {
  zoom: number;
  alpha: number;
  visible: boolean;
  angle: number;
  x: number;
  y: number;
  healthBarAlpha: number;
  healthBarVisible: boolean;
  scoreTxtAlpha: number;
  scoreTxtVisible: boolean;
  scoreTxtOverride?: string;
  timeBarAlpha: number;
  timeBarVisible: boolean;
  iconP1Alpha: number;
  iconP1Visible: boolean;
  iconP1ScaleX: number;
  iconP1ScaleY: number;
  iconP1Angle: number;
  iconP2Alpha: number;
  iconP2Visible: boolean;
  iconP2ScaleX: number;
  iconP2ScaleY: number;
  iconP2Angle: number;
}

export interface LuaTween {
  tag: string;
  target: string; // e.g. 'mySprite.x' or 'strum:4:x'
  startValue: number;
  endValue: number;
  durationSec: number;
  elapsedSec: number;
  ease: string;
  kind: 'number' | 'color';
  startColor?: [number, number, number];
  endColor?: [number, number, number];
}

export interface LuaTimer {
  tag: string;
  durationSec: number;
  elapsedSec: number;
  loopsTotal: number;
  loopsLeft: number; // <0 means infinite
}

export interface LuaImageLookupEntry {
  img: HTMLImageElement;
  xmlText?: string;
  path: string;
  fileName: string;
}

export interface LuaHostBridge {
  getGlobalsSnapshot: () => Record<string, string | number | boolean>;
  getBuiltinProperty: (path: string) => unknown;
  setBuiltinProperty: (path: string, value: unknown) => boolean;
  getGroupProperty: (group: string, index: number, variable: string) => unknown;
  setGroupProperty: (group: string, index: number, variable: string, value: unknown) => void;
  triggerEvent: (name: string, v1: string, v2: string) => void;
  cameraShake: (camera: string, intensity: number, duration: number) => void;
  cameraFlash: (camera: string, colorHex: string, duration: number) => void;
  cameraFade: (camera: string, colorHex: string, duration: number, forced: boolean) => void;
  characterPlayAnim: (who: string, anim: string, forced: boolean) => void;
  cameraSetTarget: (target: string) => void;
  addHealth: (delta: number) => void;
  setHealth: (val: number) => void;
  getHealth: () => number;
  playSound: (name: string, volume: number) => void;
  startVideo: (
    videoName: string,
    canSkip?: boolean,
    forMidSong?: boolean,
    shouldLoop?: boolean,
    playOnLoad?: boolean
  ) => boolean;
  stopVideo: () => void;
  getImageEntry: (rawName: string) => LuaImageLookupEntry | null;
  hasImageOrAsset: (rawPath: string) => boolean;
  isKeyPressed: (keyName: string) => boolean;
  isKeyJustPressed: (keyName: string) => boolean;
  debugPrint: (msg: string) => void;
}

export interface LoadedLuaScriptInput {
  id: string;
  name: string;
  fileName: string;
  code: string;
}

interface LuaScriptVM {
  id: string;
  name: string;
  fileName: string;
  L: unknown;
  closed: boolean;
  errorCount: number;
}

const MAX_SCRIPT_ERRORS = 12;

export function parseLuaColorToCss(raw: unknown, fallback = '#ffffff'): string {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const unsigned = raw >>> 0;
    const hex = (unsigned & 0xffffff).toString(16).padStart(6, '0');
    return `#${hex}`;
  }
  const s = String(raw ?? '').trim();
  if (!s) return fallback;
  const lower = s.toLowerCase();
  const named: Record<string, string> = {
    black: '#000000',
    white: '#ffffff',
    red: '#ff0000',
    green: '#00ff00',
    blue: '#0000ff',
    yellow: '#ffff00',
    cyan: '#00ffff',
    magenta: '#ff00ff',
    pink: '#ec4899',
    orange: '#f97316',
    purple: '#a855f7',
    gray: '#808080',
    grey: '#808080',
    transparent: 'transparent',
  };
  if (named[lower]) return named[lower];
  let clean = lower.replace(/^0x/, '').replace(/^#/, '');
  if (/^[0-9a-f]{8}$/.test(clean)) {
    const a = parseInt(clean.slice(0, 2), 16) / 255;
    const r = parseInt(clean.slice(2, 4), 16);
    const g = parseInt(clean.slice(4, 6), 16);
    const b = parseInt(clean.slice(6, 8), 16);
    if (a < 0.995) {
      return `rgba(${r},${g},${b},${a.toFixed(3)})`;
    }
    return `#${clean.slice(2)}`;
  }
  if (/^[0-9a-f]{6}$/.test(clean)) {
    return `#${clean}`;
  }
  if (/^[0-9a-f]{3}$/.test(clean)) {
    return `#${clean}`;
  }
  return fallback;
}

function parseHexToRgb(css: string): [number, number, number] {
  const clean = css.replace('#', '');
  if (clean.length >= 6) {
    return [
      parseInt(clean.slice(0, 2), 16) || 0,
      parseInt(clean.slice(2, 4), 16) || 0,
      parseInt(clean.slice(4, 6), 16) || 0,
    ];
  }
  return [255, 255, 255];
}

function evalFlxEase(easeRaw: string, t: number): number {
  const x = Math.max(0, Math.min(1, t));
  const e = (easeRaw || 'linear').trim().toLowerCase().replace(/[^a-z]/g, '');
  if (!e || e === 'linear') return x;

  const sin = Math.sin;
  const cos = Math.cos;
  const pow = Math.pow;
  const sqrt = Math.sqrt;
  const PI = Math.PI;

  switch (e) {
    case 'quadin':
      return x * x;
    case 'quadout':
      return 1 - (1 - x) * (1 - x);
    case 'quadinout':
      return x < 0.5 ? 2 * x * x : 1 - pow(-2 * x + 2, 2) / 2;
    case 'cubein':
      return x * x * x;
    case 'cubeout':
      return 1 - pow(1 - x, 3);
    case 'cubeinout':
      return x < 0.5 ? 4 * x * x * x : 1 - pow(-2 * x + 2, 3) / 2;
    case 'quartin':
      return x * x * x * x;
    case 'quartout':
      return 1 - pow(1 - x, 4);
    case 'quartinout':
      return x < 0.5 ? 8 * pow(x, 4) : 1 - pow(-2 * x + 2, 4) / 2;
    case 'quintin':
      return pow(x, 5);
    case 'quintout':
      return 1 - pow(1 - x, 5);
    case 'quintinout':
      return x < 0.5 ? 16 * pow(x, 5) : 1 - pow(-2 * x + 2, 5) / 2;
    case 'sinein':
      return 1 - cos((x * PI) / 2);
    case 'sineout':
      return sin((x * PI) / 2);
    case 'sineinout':
      return -(cos(PI * x) - 1) / 2;
    case 'expoin':
      return x === 0 ? 0 : pow(2, 10 * x - 10);
    case 'expoout':
      return x === 1 ? 1 : 1 - pow(2, -10 * x);
    case 'expoinout':
      if (x === 0) return 0;
      if (x === 1) return 1;
      return x < 0.5 ? pow(2, 20 * x - 10) / 2 : (2 - pow(2, -20 * x + 10)) / 2;
    case 'circin':
      return 1 - sqrt(1 - x * x);
    case 'circout':
      return sqrt(1 - pow(x - 1, 2));
    case 'circinout':
      return x < 0.5
        ? (1 - sqrt(1 - pow(2 * x, 2))) / 2
        : (sqrt(1 - pow(-2 * x + 2, 2)) + 1) / 2;
    case 'backin': {
      const c1 = 1.70158;
      return (c1 + 1) * x * x * x - c1 * x * x;
    }
    case 'backout': {
      const c1 = 1.70158;
      return 1 + (c1 + 1) * pow(x - 1, 3) + c1 * pow(x - 1, 2);
    }
    case 'backinout': {
      const c2 = 1.70158 * 1.525;
      return x < 0.5
        ? (pow(2 * x, 2) * ((c2 + 1) * 2 * x - c2)) / 2
        : (pow(2 * x - 2, 2) * ((c2 + 1) * (x * 2 - 2) + c2) + 2) / 2;
    }
    case 'elasticin':
      if (x === 0 || x === 1) return x;
      return -pow(2, 10 * x - 10) * sin((x * 10 - 10.75) * ((2 * PI) / 3));
    case 'elasticout':
      if (x === 0 || x === 1) return x;
      return pow(2, -10 * x) * sin((x * 10 - 0.75) * ((2 * PI) / 3)) + 1;
    case 'elasticinout':
      if (x === 0 || x === 1) return x;
      return x < 0.5
        ? -(pow(2, 20 * x - 10) * sin((20 * x - 11.125) * ((2 * PI) / 4.5))) / 2
        : (pow(2, -20 * x + 10) * sin((20 * x - 11.125) * ((2 * PI) / 4.5))) / 2 + 1;
    case 'bounceout': {
      const n1 = 7.5625;
      const d1 = 2.75;
      let t2 = x;
      if (t2 < 1 / d1) return n1 * t2 * t2;
      if (t2 < 2 / d1) return n1 * (t2 -= 1.5 / d1) * t2 + 0.75;
      if (t2 < 2.5 / d1) return n1 * (t2 -= 2.25 / d1) * t2 + 0.9375;
      return n1 * (t2 -= 2.625 / d1) * t2 + 0.984375;
    }
    case 'bouncein':
      return 1 - evalFlxEase('bounceOut', 1 - x);
    case 'smoothstepin':
    case 'smoothstepout':
    case 'smoothstepinout':
      return x * x * (3 - 2 * x);
    default:
      return x;
  }
}

function normalizeCamera(raw: unknown): LuaCameraLayer {
  const s = String(raw ?? 'camGame').trim().toLowerCase();
  if (s === 'camhud' || s === 'hud') return 'camHUD';
  if (s === 'camother' || s === 'other') return 'camOther';
  return 'camGame';
}

function normalizeBlend(raw: unknown): GlobalCompositeOperation {
  const s = String(raw ?? 'normal').trim().toLowerCase();
  if (s === 'add' || s === 'additive') return 'lighter';
  if (s === 'multiply') return 'multiply';
  if (s === 'screen') return 'screen';
  if (s === 'overlay') return 'overlay';
  if (s === 'darken') return 'darken';
  if (s === 'lighten') return 'lighten';
  return 'source-over';
}

function normalizeTextAlign(raw: unknown): CanvasTextAlign {
  const s = String(raw ?? 'left').trim().toLowerCase();
  if (s === 'center') return 'center';
  if (s === 'right') return 'right';
  return 'left';
}

function pushJsValue(L: unknown, val: unknown): void {
  if (val === null || val === undefined) {
    lua.lua_pushnil(L);
  } else if (typeof val === 'boolean') {
    lua.lua_pushboolean(L, val);
  } else if (typeof val === 'number') {
    lua.lua_pushnumber(L, Number.isFinite(val) ? val : 0);
  } else if (typeof val === 'string') {
    lua.lua_pushstring(L, to_luastring(val));
  } else if (Array.isArray(val)) {
    lua.lua_newtable(L);
    val.forEach((item, i) => {
      pushJsValue(L, item);
      lua.lua_rawseti(L, -2, i + 1);
    });
  } else if (typeof val === 'object') {
    lua.lua_newtable(L);
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      pushJsValue(L, v);
      lua.lua_setfield(L, -2, to_luastring(k));
    }
  } else {
    lua.lua_pushstring(L, to_luastring(String(val)));
  }
}

function readLuaValue(L: unknown, idx: number): unknown {
  const t = lua.lua_type(L, idx);
  if (t === lua.LUA_TNIL || t === -1) return undefined;
  if (t === lua.LUA_TBOOLEAN) return lua.lua_toboolean(L, idx);
  if (t === lua.LUA_TNUMBER) return lua.lua_tonumber(L, idx);
  if (t === lua.LUA_TSTRING) return lua.lua_tojsstring(L, idx);
  if (t === lua.LUA_TTABLE) {
    // Convert small Lua table to JS object/array
    const out: Record<string, unknown> = {};
    const absIdx = idx < 0 ? lua.lua_gettop(L) + idx + 1 : idx;
    lua.lua_pushnil(L);
    let count = 0;
    while (lua.lua_next(L, absIdx) !== 0 && count < 128) {
      const kType = lua.lua_type(L, -2);
      const key =
        kType === lua.LUA_TNUMBER
          ? String(lua.lua_tonumber(L, -2))
          : kType === lua.LUA_TSTRING
            ? lua.lua_tojsstring(L, -2)
            : '';
      if (key) {
        out[key] = readLuaValue(L, -1);
      }
      lua.lua_pop(L, 1);
      count++;
    }
    return out;
  }
  return undefined;
}

function readArgStr(L: unknown, idx: number, fallback = ''): string {
  const v = readLuaValue(L, idx);
  if (v === undefined || v === null) return fallback;
  return String(v);
}

function readArgNum(L: unknown, idx: number, fallback = 0): number {
  const t = lua.lua_type(L, idx);
  if (t === lua.LUA_TNUMBER) {
    const n = lua.lua_tonumber(L, idx);
    return Number.isFinite(n) ? n : fallback;
  }
  if (t === lua.LUA_TSTRING) {
    const parsed = parseFloat(lua.lua_tojsstring(L, idx));
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

function readArgBool(L: unknown, idx: number, fallback = false): boolean {
  const t = lua.lua_type(L, idx);
  if (t === lua.LUA_TNIL || t === -1) return fallback;
  if (t === lua.LUA_TBOOLEAN) return lua.lua_toboolean(L, idx);
  if (t === lua.LUA_TSTRING) {
    const s = lua.lua_tojsstring(L, idx).trim().toLowerCase();
    if (s === 'false' || s === '0' || s === '') return false;
    return true;
  }
  return Boolean(readLuaValue(L, idx));
}

export class PsychLuaRuntime {
  public readonly sprites = new Map<string, LuaSpriteObject>();
  public readonly tweens = new Map<string, LuaTween>();
  public readonly timers = new Map<string, LuaTimer>();
  public readonly sharedVars = new Map<string, unknown>();
  public readonly errors: string[] = [];

  private vms: LuaScriptVM[] = [];
  private orderCounter = 0;
  private bridge: LuaHostBridge;
  private destroyed = false;

  constructor(bridge: LuaHostBridge, scripts: LoadedLuaScriptInput[]) {
    this.bridge = bridge;
    for (const sc of scripts) {
      this.mountScript(sc);
    }
  }

  private createDefaultSprite(tag: string, kind: 'sprite' | 'text'): LuaSpriteObject {
    return {
      tag,
      kind,
      camera: kind === 'text' ? 'camHUD' : 'camGame',
      order: ++this.orderCounter,
      front: false,
      added: false,
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      scaleX: 1,
      scaleY: 1,
      alpha: 1,
      visible: true,
      angle: 0,
      scrollFactorX: kind === 'text' ? 0 : 1,
      scrollFactorY: kind === 'text' ? 0 : 1,
      flipX: false,
      flipY: false,
      antialiasing: true,
      blend: 'source-over',
      color: '#ffffff',
      isGraphic: false,
      img: null,
      sparrowFrames: [],
      animations: new Map(),
      curAnim: '',
      animStartMs: performance.now(),
      text: '',
      fontSize: 20,
      fontFamily: 'VCR OSD Mono, DM Sans, sans-serif',
      textAlign: 'left',
      borderSize: 2,
      borderColor: '#000000',
      fieldWidth: 0,
    };
  }

  private getSpriteProperty(obj: LuaSpriteObject, prop: string): unknown {
    const clean = prop.trim();
    const lower = clean.toLowerCase();
    switch (lower) {
      case 'x':
        return obj.x;
      case 'y':
        return obj.y;
      case 'width':
        return (obj.width || obj.img?.width || 100) * Math.abs(obj.scaleX);
      case 'height':
        return (obj.height || obj.img?.height || 100) * Math.abs(obj.scaleY);
      case 'scale.x':
        return obj.scaleX;
      case 'scale.y':
        return obj.scaleY;
      case 'alpha':
        return obj.alpha;
      case 'visible':
        return obj.visible;
      case 'angle':
        return obj.angle;
      case 'scrollfactor.x':
        return obj.scrollFactorX;
      case 'scrollfactor.y':
        return obj.scrollFactorY;
      case 'flipx':
        return obj.flipX;
      case 'flipy':
        return obj.flipY;
      case 'antialiasing':
        return obj.antialiasing;
      case 'color':
        return obj.color;
      case 'text':
        return obj.text;
      case 'size':
        return obj.fontSize;
      case 'animation.curanim.name':
        return obj.curAnim;
      case 'animation.curanim.finished': {
        const anim = obj.animations.get(obj.curAnim);
        if (!anim || anim.loop) return false;
        const count = obj.sparrowFrames.filter((f) =>
          f.name.toLowerCase().startsWith(anim.prefix.toLowerCase())
        ).length;
        const elapsed = (performance.now() - obj.animStartMs) / 1000;
        return elapsed * Math.max(1, anim.fps) >= Math.max(1, count);
      }
      default:
        return undefined;
    }
  }

  private setSpriteProperty(obj: LuaSpriteObject, prop: string, val: unknown): boolean {
    const lower = prop.trim().toLowerCase();
    const num = Number(val);
    switch (lower) {
      case 'x':
        if (Number.isFinite(num)) obj.x = num;
        return true;
      case 'y':
        if (Number.isFinite(num)) obj.y = num;
        return true;
      case 'scale.x':
        if (Number.isFinite(num)) obj.scaleX = num;
        return true;
      case 'scale.y':
        if (Number.isFinite(num)) obj.scaleY = num;
        return true;
      case 'alpha':
        if (Number.isFinite(num)) obj.alpha = Math.max(0, Math.min(1, num));
        return true;
      case 'visible':
        obj.visible = Boolean(val);
        return true;
      case 'angle':
        if (Number.isFinite(num)) obj.angle = num;
        return true;
      case 'scrollfactor.x':
        if (Number.isFinite(num)) obj.scrollFactorX = num;
        return true;
      case 'scrollfactor.y':
        if (Number.isFinite(num)) obj.scrollFactorY = num;
        return true;
      case 'flipx':
        obj.flipX = Boolean(val);
        return true;
      case 'flipy':
        obj.flipY = Boolean(val);
        return true;
      case 'antialiasing':
        obj.antialiasing = Boolean(val);
        return true;
      case 'color':
        obj.color = parseLuaColorToCss(val, obj.color);
        return true;
      case 'text':
        obj.text = String(val ?? '');
        return true;
      case 'size':
        if (Number.isFinite(num) && num > 1) obj.fontSize = num;
        return true;
      case 'cameras':
      case 'camera':
        obj.camera = normalizeCamera(val);
        return true;
      default:
        return false;
    }
  }

  public getPropertyPath(path: string): unknown {
    const clean = path.trim();
    if (!clean) return undefined;

    // Check sprite/text tag prefix: e.g. 'mySprite.alpha' or 'obj.scale.x'
    const dotIdx = clean.indexOf('.');
    if (dotIdx > 0) {
      const head = clean.slice(0, dotIdx);
      const tail = clean.slice(dotIdx + 1);
      const spr = this.sprites.get(head);
      if (spr) {
        const res = this.getSpriteProperty(spr, tail);
        if (res !== undefined) return res;
      }
    }
    return this.bridge.getBuiltinProperty(clean);
  }

  public setPropertyPath(path: string, value: unknown): void {
    const clean = path.trim();
    if (!clean) return;

    // Support tween-style group key: 'strum:4:x'
    if (clean.startsWith('strum:')) {
      const parts = clean.split(':');
      const idx = Number(parts[1]);
      const prop = parts[2];
      if (Number.isFinite(idx) && prop) {
        this.bridge.setGroupProperty('strumLineNotes', idx, prop, value);
        return;
      }
    }

    const dotIdx = clean.indexOf('.');
    if (dotIdx > 0) {
      const head = clean.slice(0, dotIdx);
      const tail = clean.slice(dotIdx + 1);
      const spr = this.sprites.get(head);
      if (spr && this.setSpriteProperty(spr, tail, value)) {
        return;
      }
    }
    this.bridge.setBuiltinProperty(clean, value);
  }

  private scheduleTween(
    tag: string,
    target: string,
    endValue: number,
    durationSec: number,
    ease = 'linear'
  ): void {
    if (!tag || !target) return;
    const rawStart = this.getPropertyPath(target);
    const startValue = typeof rawStart === 'number' && Number.isFinite(rawStart) ? rawStart : 0;
    const dur = Math.max(0.001, Number.isFinite(durationSec) ? durationSec : 0.25);

    if (dur <= 0.005) {
      this.setPropertyPath(target, endValue);
      this.tweens.delete(tag);
      this.callHook('onTweenCompleted', [tag, target]);
      return;
    }

    this.tweens.set(tag, {
      tag,
      target,
      startValue,
      endValue,
      durationSec: dur,
      elapsedSec: 0,
      ease,
      kind: 'number',
    });
  }

  private registerHostApi(vm: LuaScriptVM): void {
    const { L } = vm;

    const reg = (name: string, fn: (LState: unknown) => number) => {
      lua.lua_pushjsfunction(L, fn);
      lua.lua_setglobal(L, to_luastring(name));
    };

    // Function flow constants
    lua.lua_pushinteger(L, 0);
    lua.lua_setglobal(L, to_luastring('Function_Continue'));
    lua.lua_pushinteger(L, 1);
    lua.lua_setglobal(L, to_luastring('Function_Stop'));
    lua.lua_pushinteger(L, 2);
    lua.lua_setglobal(L, to_luastring('Function_StopLua'));
    lua.lua_pushinteger(L, 3);
    lua.lua_setglobal(L, to_luastring('Function_StopHScript'));
    lua.lua_pushinteger(L, 4);
    lua.lua_setglobal(L, to_luastring('Function_StopAll'));

    // Safe Haxe-style Lua prelude helpers + stubs for unsupported heavy native APIs
    const prelude = `
      function stringStartsWith(str, start)
        if str == nil or start == nil then return false end
        return string.sub(tostring(str), 1, string.len(tostring(start))) == tostring(start)
      end
      function stringEndsWith(str, ending)
        if str == nil or ending == nil then return false end
        local s = tostring(str)
        local e = tostring(ending)
        return e == "" or string.sub(s, -string.len(e)) == e
      end
      function stringTrim(s)
        if s == nil then return "" end
        return (tostring(s):gsub("^%s*(.-)%s*$", "%1"))
      end
      function stringSplit(s, sep)
        if s == nil then return {} end
        sep = sep or "%s"
        local t = {}
        local str = tostring(s)
        if sep == "" then
          for i = 1, #str do table.insert(t, str:sub(i, i)) end
          return t
        end
        local start = 1
        while true do
          local i, j = string.find(str, sep, start, true)
          if not i then
            table.insert(t, string.sub(str, start))
            break
          end
          table.insert(t, string.sub(str, start, i - 1))
          start = j + 1
        end
        return t
      end
      luaDebugMode = false
      luaDeprecatedWarnings = false
      inChartEditor = false
      inGameOver = false
      scriptName = ${JSON.stringify(vm.fileName)}
    `;
    lauxlib.luaL_dostring(L, to_luastring(prelude));

    // Sprites & Graphics
    reg('makeLuaSprite', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const image = readArgStr(Ls, 2);
      const x = readArgNum(Ls, 3, 0);
      const y = readArgNum(Ls, 4, 0);
      if (!tag) return 0;
      const obj = this.createDefaultSprite(tag, 'sprite');
      obj.x = x;
      obj.y = y;
      if (image) {
        const entry = this.bridge.getImageEntry(image);
        if (entry) {
          obj.img = entry.img;
          obj.width = entry.img.width;
          obj.height = entry.img.height;
        }
      }
      this.sprites.set(tag, obj);
      return 0;
    });

    reg('makeAnimatedLuaSprite', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const image = readArgStr(Ls, 2);
      const x = readArgNum(Ls, 3, 0);
      const y = readArgNum(Ls, 4, 0);
      if (!tag) return 0;
      const obj = this.createDefaultSprite(tag, 'sprite');
      obj.x = x;
      obj.y = y;
      if (image) {
        const entry = this.bridge.getImageEntry(image);
        if (entry) {
          obj.img = entry.img;
          obj.width = entry.img.width;
          obj.height = entry.img.height;
          if (entry.xmlText) {
            try {
              obj.sparrowFrames = parseSparrowXml(entry.xmlText);
            } catch {
              obj.sparrowFrames = [];
            }
          }
        }
      }
      this.sprites.set(tag, obj);
      return 0;
    });

    reg('loadGraphic', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const image = readArgStr(Ls, 2);
      const obj = this.sprites.get(tag);
      if (obj && image) {
        const entry = this.bridge.getImageEntry(image);
        if (entry) {
          obj.img = entry.img;
          obj.isGraphic = false;
          obj.width = entry.img.width;
          obj.height = entry.img.height;
        }
      }
      return 0;
    });

    reg('makeGraphic', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const w = Math.max(1, readArgNum(Ls, 2, 100));
      const h = Math.max(1, readArgNum(Ls, 3, 100));
      const color = parseLuaColorToCss(readArgStr(Ls, 4, 'ffffff'), '#ffffff');
      const existing = this.sprites.get(tag) || this.createDefaultSprite(tag, 'sprite');
      existing.isGraphic = true;
      existing.img = null;
      existing.width = w;
      existing.height = h;
      existing.color = color;
      this.sprites.set(tag, existing);
      return 0;
    });

    reg('addLuaSprite', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const front = readArgBool(Ls, 2, false);
      const obj = this.sprites.get(tag);
      if (obj) {
        obj.added = true;
        obj.front = front;
        obj.order = ++this.orderCounter;
      }
      return 0;
    });

    reg('removeLuaSprite', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const destroy = readArgBool(Ls, 2, true);
      const obj = this.sprites.get(tag);
      if (obj) {
        if (destroy) this.sprites.delete(tag);
        else obj.added = false;
      }
      return 0;
    });

    reg('setGraphicSize', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const w = readArgNum(Ls, 2, 0);
      const h = readArgNum(Ls, 3, 0);
      const obj = this.sprites.get(tag);
      if (obj) {
        const baseW = Math.max(1, obj.img?.width || obj.width || 100);
        const baseH = Math.max(1, obj.img?.height || obj.height || 100);
        if (w > 0 && h > 0) {
          obj.scaleX = w / baseW;
          obj.scaleY = h / baseH;
        } else if (w > 0) {
          obj.scaleX = w / baseW;
          obj.scaleY = obj.scaleX;
        } else if (h > 0) {
          obj.scaleY = h / baseH;
          obj.scaleX = obj.scaleY;
        }
      }
      return 0;
    });

    reg('scaleObject', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const sx = readArgNum(Ls, 2, 1);
      const sy = readArgNum(Ls, 3, sx);
      const obj = this.sprites.get(tag);
      if (obj) {
        obj.scaleX = sx;
        obj.scaleY = sy;
      }
      return 0;
    });

    reg('updateHitbox', () => 0);

    reg('screenCenter', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const axes = readArgStr(Ls, 2, 'xy').toLowerCase();
      const obj = this.sprites.get(tag);
      if (obj) {
        const w = (obj.width || obj.img?.width || 100) * Math.abs(obj.scaleX);
        const h = (obj.height || obj.img?.height || 100) * Math.abs(obj.scaleY);
        if (axes.includes('x')) obj.x = (1280 - w) / 2;
        if (axes.includes('y')) obj.y = (720 - h) / 2;
      }
      return 0;
    });

    reg('setObjectCamera', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const cam = normalizeCamera(readArgStr(Ls, 2, 'camGame'));
      const obj = this.sprites.get(tag);
      if (obj) {
        obj.camera = cam;
        if (cam !== 'camGame') {
          obj.scrollFactorX = 0;
          obj.scrollFactorY = 0;
        }
      }
      return 0;
    });

    reg('setObjectOrder', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const pos = readArgNum(Ls, 2, this.orderCounter);
      const obj = this.sprites.get(tag);
      if (obj) obj.order = pos;
      return 0;
    });

    reg('getObjectOrder', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const obj = this.sprites.get(tag);
      lua.lua_pushinteger(L, obj ? Math.round(obj.order) : -1);
      return 1;
    });

    reg('setScrollFactor', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const sx = readArgNum(Ls, 2, 1);
      const sy = readArgNum(Ls, 3, sx);
      const obj = this.sprites.get(tag);
      if (obj) {
        obj.scrollFactorX = sx;
        obj.scrollFactorY = sy;
      }
      return 0;
    });

    reg('setBlendMode', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const blend = normalizeBlend(readArgStr(Ls, 2, 'normal'));
      const obj = this.sprites.get(tag);
      if (obj) obj.blend = blend;
      return 0;
    });

    reg('addAnimationByPrefix', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const name = readArgStr(Ls, 2);
      const prefix = readArgStr(Ls, 3);
      const fps = readArgNum(Ls, 4, 24);
      const loop = readArgBool(Ls, 5, true);
      const obj = this.sprites.get(tag);
      if (obj && name) {
        obj.animations.set(name, { prefix, fps, loop, offsetX: 0, offsetY: 0 });
        if (!obj.curAnim) {
          obj.curAnim = name;
          obj.animStartMs = performance.now();
        }
      }
      return 0;
    });

    reg('addAnimationByIndices', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const name = readArgStr(Ls, 2);
      const prefix = readArgStr(Ls, 3);
      const indicesRaw = readArgStr(Ls, 4, '');
      const fps = readArgNum(Ls, 5, 24);
      const obj = this.sprites.get(tag);
      if (obj && name) {
        const indices = indicesRaw
          .split(',')
          .map((s) => parseInt(s.trim(), 10))
          .filter((n) => Number.isFinite(n));
        obj.animations.set(name, {
          prefix,
          fps,
          loop: false,
          indices: indices.length > 0 ? indices : undefined,
          offsetX: 0,
          offsetY: 0,
        });
      }
      return 0;
    });

    reg('addOffset', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const animName = readArgStr(Ls, 2);
      const ox = readArgNum(Ls, 3, 0);
      const oy = readArgNum(Ls, 4, 0);
      const obj = this.sprites.get(tag);
      const anim = obj?.animations.get(animName);
      if (anim) {
        anim.offsetX = ox;
        anim.offsetY = oy;
      }
      return 0;
    });

    const playAnimFn = (Ls: unknown) => {
      const tag = readArgStr(Ls, 1);
      const name = readArgStr(Ls, 2);
      const forced = readArgBool(Ls, 3, false);
      const lowerTag = tag.toLowerCase();
      if (
        lowerTag === 'boyfriend' ||
        lowerTag === 'bf' ||
        lowerTag === 'dad' ||
        lowerTag === 'opponent' ||
        lowerTag === 'gf' ||
        lowerTag === 'girlfriend'
      ) {
        this.bridge.characterPlayAnim(tag, name, forced);
        return 0;
      }
      const obj = this.sprites.get(tag);
      if (obj && name) {
        obj.curAnim = name;
        obj.animStartMs = performance.now();
      }
      return 0;
    };
    reg('playAnim', playAnimFn);
    reg('objectPlayAnimation', playAnimFn);
    reg('characterPlayAnim', (Ls) => {
      const who = readArgStr(Ls, 1);
      const anim = readArgStr(Ls, 2);
      const forced = readArgBool(Ls, 3, false);
      this.bridge.characterPlayAnim(who, anim, forced);
      return 0;
    });

    // Lua Text
    reg('makeLuaText', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const text = readArgStr(Ls, 2);
      const fieldWidth = readArgNum(Ls, 3, 0);
      const x = readArgNum(Ls, 4, 0);
      const y = readArgNum(Ls, 5, 0);
      if (!tag) return 0;
      const obj = this.createDefaultSprite(tag, 'text');
      obj.text = text;
      obj.fieldWidth = fieldWidth;
      obj.width = fieldWidth > 0 ? fieldWidth : 400;
      obj.x = x;
      obj.y = y;
      this.sprites.set(tag, obj);
      return 0;
    });

    reg('addLuaText', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const obj = this.sprites.get(tag);
      if (obj) {
        obj.added = true;
        obj.order = ++this.orderCounter;
      }
      return 0;
    });

    reg('removeLuaText', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const destroy = readArgBool(Ls, 2, true);
      const obj = this.sprites.get(tag);
      if (obj) {
        if (destroy) this.sprites.delete(tag);
        else obj.added = false;
      }
      return 0;
    });

    reg('setTextString', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const txt = readArgStr(Ls, 2);
      const obj = this.sprites.get(tag);
      if (obj) obj.text = txt;
      return 0;
    });
    reg('getTextString', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const obj = this.sprites.get(tag);
      lua.lua_pushstring(L, to_luastring(obj?.text || ''));
      return 1;
    });
    reg('setTextSize', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const sz = readArgNum(Ls, 2, 20);
      const obj = this.sprites.get(tag);
      if (obj) obj.fontSize = Math.max(6, sz);
      return 0;
    });
    reg('setTextColor', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const col = parseLuaColorToCss(readArgStr(Ls, 2, 'ffffff'), '#ffffff');
      const obj = this.sprites.get(tag);
      if (obj) obj.color = col;
      return 0;
    });
    reg('setTextBorder', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const sz = readArgNum(Ls, 2, 2);
      const col = parseLuaColorToCss(readArgStr(Ls, 3, '000000'), '#000000');
      const obj = this.sprites.get(tag);
      if (obj) {
        obj.borderSize = Math.max(0, sz);
        obj.borderColor = col;
      }
      return 0;
    });
    reg('setTextAlignment', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const align = normalizeTextAlign(readArgStr(Ls, 2, 'left'));
      const obj = this.sprites.get(tag);
      if (obj) obj.textAlign = align;
      return 0;
    });
    reg('setTextFont', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const font = readArgStr(Ls, 2);
      const obj = this.sprites.get(tag);
      if (obj && font) obj.fontFamily = `${font.replace(/\.[^.]+$/, '')}, "DM Sans", sans-serif`;
      return 0;
    });

    // Properties
    reg('getProperty', (Ls) => {
      const prop = readArgStr(Ls, 1);
      const val = this.getPropertyPath(prop);
      pushJsValue(Ls, val);
      return 1;
    });
    reg('setProperty', (Ls) => {
      const prop = readArgStr(Ls, 1);
      const val = readLuaValue(Ls, 2);
      this.setPropertyPath(prop, val);
      return 0;
    });
    reg('getPropertyFromGroup', (Ls) => {
      const grp = readArgStr(Ls, 1);
      const idx = Math.round(readArgNum(Ls, 2, 0));
      const variable = readArgStr(Ls, 3);
      pushJsValue(Ls, this.bridge.getGroupProperty(grp, idx, variable));
      return 1;
    });
    reg('setPropertyFromGroup', (Ls) => {
      const grp = readArgStr(Ls, 1);
      const idx = Math.round(readArgNum(Ls, 2, 0));
      const variable = readArgStr(Ls, 3);
      const val = readLuaValue(Ls, 4);
      this.bridge.setGroupProperty(grp, idx, variable, val);
      return 0;
    });
    reg('getPropertyFromClass', (Ls) => {
      const cls = readArgStr(Ls, 1);
      const variable = readArgStr(Ls, 2);
      // Try reading builtin property using variable path
      const val =
        this.getPropertyPath(variable) ??
        this.getPropertyPath(`${cls}.${variable}`);
      pushJsValue(Ls, val);
      return 1;
    });
    reg('setPropertyFromClass', (Ls) => {
      const cls = readArgStr(Ls, 1);
      const variable = readArgStr(Ls, 2);
      const val = readLuaValue(Ls, 3);
      this.setPropertyPath(variable, val);
      this.setPropertyPath(`${cls}.${variable}`, val);
      return 0;
    });

    // Tweens
    const makePropTween =
      (prop: string) =>
      (Ls: unknown): number => {
        const tag = readArgStr(Ls, 1);
        const vars = readArgStr(Ls, 2);
        const value = readArgNum(Ls, 3, 0);
        const duration = readArgNum(Ls, 4, 0.25);
        const ease = readArgStr(Ls, 5, 'linear');
        this.scheduleTween(tag, `${vars}.${prop}`, value, duration, ease);
        return 0;
      };
    reg('doTweenX', makePropTween('x'));
    reg('doTweenY', makePropTween('y'));
    reg('doTweenAngle', makePropTween('angle'));
    reg('doTweenAlpha', makePropTween('alpha'));
    reg('doTweenZoom', makePropTween('zoom'));

    reg('doTweenColor', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const vars = readArgStr(Ls, 2);
      const targetColor = parseLuaColorToCss(readArgStr(Ls, 3, 'ffffff'), '#ffffff');
      const duration = readArgNum(Ls, 4, 0.25);
      const ease = readArgStr(Ls, 5, 'linear');
      const targetPath = `${vars}.color`;
      const curRaw = this.getPropertyPath(targetPath);
      const startCss = parseLuaColorToCss(curRaw, '#ffffff');
      if (duration <= 0.005) {
        this.setPropertyPath(targetPath, targetColor);
        this.callHook('onTweenCompleted', [tag, targetPath]);
        return 0;
      }
      this.tweens.set(tag, {
        tag,
        target: targetPath,
        startValue: 0,
        endValue: 1,
        durationSec: duration,
        elapsedSec: 0,
        ease,
        kind: 'color',
        startColor: parseHexToRgb(startCss),
        endColor: parseHexToRgb(targetColor),
      });
      return 0;
    });

    const makeNoteTween =
      (prop: string) =>
      (Ls: unknown): number => {
        const tag = readArgStr(Ls, 1);
        const noteIdx = Math.round(readArgNum(Ls, 2, 0));
        const val = readArgNum(Ls, 3, 0);
        const duration = readArgNum(Ls, 4, 0.25);
        const ease = readArgStr(Ls, 5, 'linear');
        this.scheduleTween(tag, `strum:${noteIdx}:${prop}`, val, duration, ease);
        return 0;
      };
    reg('noteTweenX', makeNoteTween('x'));
    reg('noteTweenY', makeNoteTween('y'));
    reg('noteTweenAngle', makeNoteTween('angle'));
    reg('noteTweenAlpha', makeNoteTween('alpha'));
    reg('noteTweenDirection', makeNoteTween('direction'));

    reg('startTween', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const vars = readArgStr(Ls, 2);
      const values = readLuaValue(Ls, 3) as Record<string, unknown> | undefined;
      const duration = readArgNum(Ls, 4, 0.25);
      const options = readLuaValue(Ls, 5) as Record<string, unknown> | undefined;
      const ease = typeof options?.ease === 'string' ? options.ease : 'linear';
      if (values && typeof values === 'object') {
        const flattenAndTween = (obj: Record<string, unknown>, prefix: string) => {
          for (const [k, v] of Object.entries(obj)) {
            const path = prefix ? `${prefix}.${k}` : k;
            if (typeof v === 'number') {
              this.scheduleTween(`${tag}_${path}`, `${vars}.${path}`, v, duration, ease);
            } else if (v && typeof v === 'object' && !Array.isArray(v)) {
              flattenAndTween(v as Record<string, unknown>, path);
            }
          }
        };
        flattenAndTween(values, '');
      }
      return 0;
    });

    reg('cancelTween', (Ls) => {
      const tag = readArgStr(Ls, 1);
      this.tweens.delete(tag);
      return 0;
    });

    // Timers
    reg('runTimer', (Ls) => {
      const tag = readArgStr(Ls, 1);
      const time = Math.max(0.001, readArgNum(Ls, 2, 1));
      const loops = Math.round(readArgNum(Ls, 3, 1));
      if (!tag) return 0;
      this.timers.set(tag, {
        tag,
        durationSec: time,
        elapsedSec: 0,
        loopsTotal: loops,
        loopsLeft: loops <= 0 ? -1 : loops,
      });
      return 0;
    });
    reg('cancelTimer', (Ls) => {
      const tag = readArgStr(Ls, 1);
      this.timers.delete(tag);
      return 0;
    });

    // Camera, Health, Audio, Events
    reg('cameraShake', (Ls) => {
      const cam = readArgStr(Ls, 1, 'camGame');
      const intensity = readArgNum(Ls, 2, 0.01);
      const duration = readArgNum(Ls, 3, 0.5);
      this.bridge.cameraShake(cam, intensity, duration);
      return 0;
    });
    reg('cameraFlash', (Ls) => {
      const cam = readArgStr(Ls, 1, 'camGame');
      const color = parseLuaColorToCss(readArgStr(Ls, 2, 'FFFFFF'), '#ffffff');
      const duration = readArgNum(Ls, 3, 0.5);
      this.bridge.cameraFlash(cam, color, duration);
      return 0;
    });
    reg('cameraFade', (Ls) => {
      const cam = readArgStr(Ls, 1, 'camGame');
      const color = parseLuaColorToCss(readArgStr(Ls, 2, '000000'), '#000000');
      const duration = readArgNum(Ls, 3, 0.5);
      const forced = readArgBool(Ls, 4, false);
      this.bridge.cameraFade(cam, color, duration, forced);
      return 0;
    });
    reg('cameraSetTarget', (Ls) => {
      this.bridge.cameraSetTarget(readArgStr(Ls, 1, 'boyfriend'));
      return 0;
    });
    reg('triggerEvent', (Ls) => {
      const name = readArgStr(Ls, 1);
      const v1 = readArgStr(Ls, 2);
      const v2 = readArgStr(Ls, 3);
      if (name) {
        this.bridge.triggerEvent(name, v1, v2);
      }
      return 0;
    });

    reg('addHealth', (Ls) => {
      this.bridge.addHealth(readArgNum(Ls, 1, 0));
      return 0;
    });
    reg('setHealth', (Ls) => {
      this.bridge.setHealth(readArgNum(Ls, 1, 1));
      return 0;
    });
    reg('getHealth', (Ls) => {
      lua.lua_pushnumber(L, this.bridge.getHealth());
      return 1;
    });

    reg('playSound', (Ls) => {
      const name = readArgStr(Ls, 1);
      const vol = readArgNum(Ls, 2, 1);
      this.bridge.playSound(name, vol);
      return 0;
    });

    // Random & Utilities
    reg('getRandomInt', (Ls) => {
      const min = Math.ceil(readArgNum(Ls, 1, 0));
      const max = Math.floor(readArgNum(Ls, 2, 100));
      const r = Math.floor(Math.random() * (max - min + 1)) + min;
      lua.lua_pushinteger(L, r);
      return 1;
    });
    reg('getRandomFloat', (Ls) => {
      const min = readArgNum(Ls, 1, 0);
      const max = readArgNum(Ls, 2, 1);
      const r = Math.random() * (max - min) + min;
      lua.lua_pushnumber(L, r);
      return 1;
    });
    reg('getRandomBool', (Ls) => {
      const chance = readArgNum(Ls, 1, 50);
      lua.lua_pushboolean(L, Math.random() * 100 < chance);
      return 1;
    });
    reg('getSongPosition', () => {
      pushJsValue(L, this.bridge.getBuiltinProperty('songPosition') ?? 0);
      return 1;
    });
    reg('getColorFromHex', (Ls) => {
      const clean = readArgStr(Ls, 1, 'FFFFFF').replace(/^0x/i, '').replace(/^#/, '');
      const num = parseInt(clean.length === 6 ? `FF${clean}` : clean, 16) || 0xffffff;
      lua.lua_pushinteger(L, num);
      return 1;
    });

    // Cross-script communication & variables
    reg('setVar', (Ls) => {
      const k = readArgStr(Ls, 1);
      const v = readLuaValue(Ls, 2);
      if (k) this.sharedVars.set(k, v);
      return 0;
    });
    reg('getVar', (Ls) => {
      const k = readArgStr(Ls, 1);
      pushJsValue(Ls, this.sharedVars.get(k));
      return 1;
    });
    reg('setGlobalFromScript', (Ls) => {
      const k = readArgStr(Ls, 2);
      const v = readLuaValue(Ls, 3);
      if (k) this.sharedVars.set(k, v);
      return 0;
    });
    reg('getGlobalFromScript', (Ls) => {
      const k = readArgStr(Ls, 2);
      pushJsValue(Ls, this.sharedVars.get(k));
      return 1;
    });
    reg('callOnLuas', (Ls) => {
      const fnName = readArgStr(Ls, 1);
      const args: unknown[] = [];
      const top = lua.lua_gettop(Ls);
      if (top >= 2) {
        const argTable = readLuaValue(Ls, 2);
        if (argTable && typeof argTable === 'object') {
          Object.keys(argTable)
            .sort((a, b) => Number(a) - Number(b))
            .forEach((k) => args.push((argTable as Record<string, unknown>)[k]));
        }
      }
      if (fnName) this.callHook(fnName, args);
      return 0;
    });
    reg('setOnLuas', (Ls) => {
      const varName = readArgStr(Ls, 1);
      const val = readLuaValue(Ls, 2);
      if (varName) {
        for (const targetVm of this.vms) {
          if (targetVm.closed) continue;
          pushJsValue(targetVm.L, val);
          lua.lua_setglobal(targetVm.L, to_luastring(varName));
        }
      }
      return 0;
    });

    // Input checks
    reg('keyboardPressed', (Ls) => {
      lua.lua_pushboolean(L, this.bridge.isKeyPressed(readArgStr(Ls, 1)));
      return 1;
    });
    reg('keyboardJustPressed', (Ls) => {
      lua.lua_pushboolean(L, this.bridge.isKeyJustPressed(readArgStr(Ls, 1)));
      return 1;
    });
    reg('keyPressed', (Ls) => {
      lua.lua_pushboolean(L, this.bridge.isKeyPressed(readArgStr(Ls, 1)));
      return 1;
    });
    reg('keyJustPressed', (Ls) => {
      lua.lua_pushboolean(L, this.bridge.isKeyJustPressed(readArgStr(Ls, 1)));
      return 1;
    });
    reg('checkFileExists', (Ls) => {
      lua.lua_pushboolean(L, this.bridge.hasImageOrAsset(readArgStr(Ls, 1)));
      return 1;
    });

    // Script lifecycle & safe no-ops for engine-specific stubs (shaders/precache/debug/Haxe)
    reg('close', () => {
      vm.closed = true;
      return 0;
    });
    reg('debugPrint', (Ls) => {
      const parts: string[] = [];
      const top = lua.lua_gettop(Ls);
      for (let i = 1; i <= top; i++) {
        parts.push(readArgStr(Ls, i));
      }
      this.bridge.debugPrint(`[${vm.fileName}] ${parts.join(' ')}`);
      return 0;
    });
    reg('print', (Ls) => {
      const parts: string[] = [];
      const top = lua.lua_gettop(Ls);
      for (let i = 1; i <= top; i++) {
        parts.push(readArgStr(Ls, i));
      }
      this.bridge.debugPrint(`[${vm.fileName}] ${parts.join(' ')}`);
      return 0;
    });

    const handleStartVideo = (Ls: unknown) => {
      const videoName = readArgStr(Ls, 1);
      const canSkip = readArgBool(Ls, 2, true);
      const forMidSong = readArgBool(Ls, 3, false);
      const shouldLoop = readArgBool(Ls, 4, false);
      const playOnLoad = readArgBool(Ls, 5, true);
      const started = this.bridge.startVideo(videoName, canSkip, forMidSong, shouldLoop, playOnLoad);
      lua.lua_pushboolean(Ls, started ? 1 : 0);
      return 1;
    };
    reg('startVideo', handleStartVideo);
    reg('playVideo', handleStartVideo);

    const handleStopVideo = () => {
      this.bridge.stopVideo();
      return 0;
    };
    reg('stopVideo', handleStopVideo);
    reg('endVideo', handleStopVideo);
    reg('skipVideo', handleStopVideo);

    const noopFns = [
      'precacheImage',
      'precacheSound',
      'precacheMusic',
      'addCharacterToList',
      'initLuaShader',
      'setSpriteShader',
      'removeSpriteShader',
      'setShaderFloat',
      'setShaderFloatArray',
      'setShaderInt',
      'setShaderBool',
      'setShaderSampler2D',
      'addHaxeLibrary',
      'runHaxeCode',
      'runHaxeFunction',
      'setHealthBarColors',
      'setTimeBarColors',
      'startDialogue',
      'restartSong',
      'endSong',
      'exitSong',
      'addLuaScript',
      'removeLuaScript',
      'addHScript',
    ];
    for (const fnName of noopFns) {
      reg(fnName, () => 0);
    }
  }

  public mountScript(sc: LoadedLuaScriptInput): void {
    try {
      const L = lauxlib.luaL_newstate();
      lauxlib.luaL_requiref(L, to_luastring('_G'), lualib.luaopen_base, 1);
      lua.lua_pop(L, 1);
      lauxlib.luaL_requiref(L, to_luastring('coroutine'), lualib.luaopen_coroutine, 1);
      lua.lua_pop(L, 1);
      lauxlib.luaL_requiref(L, to_luastring('table'), lualib.luaopen_table, 1);
      lua.lua_pop(L, 1);
      lauxlib.luaL_requiref(L, to_luastring('string'), lualib.luaopen_string, 1);
      lua.lua_pop(L, 1);
      lauxlib.luaL_requiref(L, to_luastring('utf8'), lualib.luaopen_utf8, 1);
      lua.lua_pop(L, 1);
      lauxlib.luaL_requiref(L, to_luastring('math'), lualib.luaopen_math, 1);
      lua.lua_pop(L, 1);

      // Provide safe subset of `os` (clock, time, difftime) without native process exit
      lua.lua_newtable(L);
      const t0 = performance.now();
      lua.lua_pushjsfunction(L, (Ls) => {
        lua.lua_pushnumber(Ls, (performance.now() - t0) / 1000);
        return 1;
      });
      lua.lua_setfield(L, -2, to_luastring('clock'));
      lua.lua_pushjsfunction(L, (Ls) => {
        lua.lua_pushinteger(Ls, Math.floor(Date.now() / 1000));
        return 1;
      });
      lua.lua_setfield(L, -2, to_luastring('time'));
      lua.lua_setglobal(L, to_luastring('os'));

      const vm: LuaScriptVM = {
        id: sc.id,
        name: sc.name,
        fileName: sc.fileName,
        L,
        closed: false,
        errorCount: 0,
      };
      this.registerHostApi(vm);
      this.syncVmGlobals(vm, this.bridge.getGlobalsSnapshot());

      const loadRes = lauxlib.luaL_loadstring(L, to_luastring(sc.code));
      if (loadRes !== lua.LUA_OK) {
        const errBytes = lua.lua_tostring(L, -1);
        const errMsg = errBytes ? to_jsstring(errBytes) : 'Lua syntax error';
        lua.lua_pop(L, 1);
        this.errors.push(`${sc.fileName}: ${errMsg}`);
        lua.lua_close(L);
        return;
      }

      const runRes = lua.lua_pcall(L, 0, 0, 0);
      if (runRes !== lua.LUA_OK) {
        const errBytes = lua.lua_tostring(L, -1);
        const errMsg = errBytes ? to_jsstring(errBytes) : 'Lua initialization error';
        lua.lua_pop(L, 1);
        this.errors.push(`${sc.fileName}: ${errMsg}`);
        lua.lua_close(L);
        return;
      }

      this.vms.push(vm);
      this.callHookForVm(vm, 'onCreate', []);
      this.callHookForVm(vm, 'onCreatePost', []);
    } catch (err) {
      this.errors.push(
        `${sc.fileName}: ${err instanceof Error ? err.message : 'Failed to initialize Lua VM'}`
      );
    }
  }

  private syncVmGlobals(vm: LuaScriptVM, snap: Record<string, string | number | boolean>): void {
    const { L } = vm;
    for (const [k, v] of Object.entries(snap)) {
      pushJsValue(L, v);
      lua.lua_setglobal(L, to_luastring(k));
    }
  }

  private callHookForVm(vm: LuaScriptVM, hookName: string, args: unknown[] = []): number {
    if (vm.closed) return 0;
    const snap = this.bridge.getGlobalsSnapshot();
    const { L } = vm;
    const fnType = lua.lua_getglobal(L, to_luastring(hookName));
    if (fnType !== lua.LUA_TFUNCTION) {
      lua.lua_pop(L, 1);
      return 0;
    }
    this.syncVmGlobals(vm, snap);
    for (const a of args) {
      pushJsValue(L, a);
    }
    let finalReturn = 0;
    const status = lua.lua_pcall(L, args.length, 1, 0);
    if (status !== lua.LUA_OK) {
      const errBytes = lua.lua_tostring(L, -1);
      const errMsg = errBytes ? to_jsstring(errBytes) : 'Runtime error';
      lua.lua_pop(L, 1);
      vm.errorCount++;
      if (vm.errorCount <= 3) {
        this.errors.push(`${vm.fileName} (${hookName}): ${errMsg}`);
      }
      if (vm.errorCount >= MAX_SCRIPT_ERRORS) {
        vm.closed = true;
        this.errors.push(`${vm.fileName}: disabled after repeated runtime errors.`);
      }
    } else {
      if (lua.lua_isnumber(L, -1)) {
        const ret = lua.lua_tointeger(L, -1);
        if (ret > 0) finalReturn = ret;
      }
      lua.lua_pop(L, 1);
    }
    return finalReturn;
  }

  public callHook(hookName: string, args: unknown[] = []): number {
    if (this.destroyed || this.vms.length === 0) return 0;
    let finalReturn = 0;
    for (const vm of this.vms) {
      const ret = this.callHookForVm(vm, hookName, args);
      if (ret > finalReturn) finalReturn = ret;
    }
    return finalReturn;
  }

  public update(dtSec: number): void {
    if (this.destroyed) return;
    const clampedDt = Math.max(0, Math.min(0.1, dtSec));

    // Advance tweens
    if (this.tweens.size > 0) {
      const completed: LuaTween[] = [];
      for (const tw of this.tweens.values()) {
        tw.elapsedSec += clampedDt;
        const rawProgress = Math.min(1, tw.elapsedSec / Math.max(0.0001, tw.durationSec));
        const eased = evalFlxEase(tw.ease, rawProgress);
        if (tw.kind === 'color' && tw.startColor && tw.endColor) {
          const r = Math.round(tw.startColor[0] + (tw.endColor[0] - tw.startColor[0]) * eased);
          const g = Math.round(tw.startColor[1] + (tw.endColor[1] - tw.startColor[1]) * eased);
          const b = Math.round(tw.startColor[2] + (tw.endColor[2] - tw.startColor[2]) * eased);
          const hex = `#${[r, g, b].map((c) => Math.max(0, Math.min(255, c)).toString(16).padStart(2, '0')).join('')}`;
          this.setPropertyPath(tw.target, hex);
        } else {
          const val = tw.startValue + (tw.endValue - tw.startValue) * eased;
          this.setPropertyPath(tw.target, val);
        }
        if (rawProgress >= 1) {
          completed.push(tw);
        }
      }
      for (const tw of completed) {
        this.tweens.delete(tw.tag);
        this.callHook('onTweenCompleted', [tw.tag, tw.target]);
      }
    }

    // Advance timers
    if (this.timers.size > 0) {
      const fired: Array<{ tag: string; loopsTotal: number; loopsLeft: number }> = [];
      const toDelete: string[] = [];
      for (const tm of this.timers.values()) {
        tm.elapsedSec += clampedDt;
        if (tm.elapsedSec >= tm.durationSec) {
          tm.elapsedSec -= tm.durationSec;
          if (tm.loopsLeft > 0) {
            tm.loopsLeft -= 1;
            fired.push({ tag: tm.tag, loopsTotal: tm.loopsTotal, loopsLeft: tm.loopsLeft });
            if (tm.loopsLeft <= 0) toDelete.push(tm.tag);
          } else {
            // Infinite loop (0 in Psych)
            fired.push({ tag: tm.tag, loopsTotal: tm.loopsTotal, loopsLeft: 0 });
          }
        }
      }
      for (const tag of toDelete) this.timers.delete(tag);
      for (const f of fired) {
        this.callHook('onTimerCompleted', [f.tag, f.loopsTotal, f.loopsLeft]);
      }
    }

    this.callHook('onUpdate', [clampedDt]);
    this.callHook('onUpdatePost', [clampedDt]);
  }

  public getSpritesForLayer(camera: LuaCameraLayer, front?: boolean): LuaSpriteObject[] {
    const out: LuaSpriteObject[] = [];
    for (const s of this.sprites.values()) {
      if (!s.added || !s.visible || s.alpha <= 0.002) continue;
      if (s.camera !== camera) continue;
      if (front !== undefined && s.front !== front) continue;
      out.push(s);
    }
    out.sort((a, b) => a.order - b.order);
    return out;
  }

  public getActiveScriptCount(): number {
    return this.vms.filter((v) => !v.closed).length;
  }

  public destroy(): void {
    if (this.destroyed) return;
    try {
      this.callHook('onDestroy', []);
    } catch {
      // ignore cleanup errors
    }
    this.destroyed = true;
    for (const vm of this.vms) {
      try {
        lua.lua_close(vm.L);
      } catch {
        // ignore double-close
      }
    }
    this.vms = [];
    this.sprites.clear();
    this.tweens.clear();
    this.timers.clear();
  }
}

const luaSparrowFrameCache = new WeakMap<LuaSpriteObject['sparrowFrames'], Map<string, LuaSpriteObject['sparrowFrames']>>();

function getCachedLuaSparrowFrames(
  frames: LuaSpriteObject['sparrowFrames'],
  pref: string
): LuaSpriteObject['sparrowFrames'] {
  let byPref = luaSparrowFrameCache.get(frames);
  if (!byPref) {
    byPref = new Map();
    luaSparrowFrameCache.set(frames, byPref);
  }
  const hit = byPref.get(pref);
  if (hit) return hit;
  const matched = frames.filter((f) => f.name.toLowerCase().startsWith(pref));
  byPref.set(pref, matched);
  return matched;
}

export function drawLuaSpriteObject(
  ctx: CanvasRenderingContext2D,
  obj: LuaSpriteObject,
  viewW: number,
  viewH: number,
  camFollowX = 0,
  camFollowY = 0
): void {
  const alpha = Math.max(0, Math.min(1, obj.alpha));
  if (alpha <= 0.002) return;

  const vxToPxX = viewW / 1280;
  const vxToPxY = viewH / 720;
  const scaleAvg = Math.min(vxToPxX, vxToPxY);

  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.globalCompositeOperation = obj.blend || 'source-over';
  ctx.imageSmoothingEnabled = obj.antialiasing;

  const parX = camFollowX * (1 - obj.scrollFactorX);
  const parY = camFollowY * (1 - obj.scrollFactorY);

  if (obj.kind === 'text') {
    const px = (obj.x + parX) * vxToPxX;
    const py = (obj.y + parY) * vxToPxY;
    const fontPx = Math.max(8, obj.fontSize * scaleAvg);
    ctx.font = `700 ${fontPx}px ${obj.fontFamily}`;
    ctx.textAlign = obj.textAlign;
    ctx.textBaseline = 'top';
    let drawX = px;
    if (obj.fieldWidth > 0) {
      if (obj.textAlign === 'center') drawX += (obj.fieldWidth * vxToPxX) / 2;
      else if (obj.textAlign === 'right') drawX += obj.fieldWidth * vxToPxX;
    }
    if (obj.angle !== 0) {
      ctx.translate(drawX, py);
      ctx.rotate((obj.angle * Math.PI) / 180);
      drawX = 0;
    }
    const drawY = obj.angle !== 0 ? 0 : py;
    const lines = obj.text.split('\n');
    const lineH = fontPx * 1.18;
    lines.forEach((line, idx) => {
      const ly = drawY + idx * lineH;
      if (obj.borderSize > 0) {
        ctx.lineWidth = Math.max(1.5, obj.borderSize * scaleAvg * 1.6);
        ctx.strokeStyle = obj.borderColor;
        ctx.lineJoin = 'round';
        ctx.strokeText(line, drawX, ly);
      }
      ctx.fillStyle = obj.color;
      ctx.fillText(line, drawX, ly);
    });
    ctx.restore();
    return;
  }

  // Sprite / Graphic
  const baseW = obj.width || obj.img?.width || 100;
  const baseH = obj.height || obj.img?.height || 100;
  const drawW = baseW * Math.abs(obj.scaleX) * vxToPxX;
  const drawH = baseH * Math.abs(obj.scaleY) * vxToPxY;
  const px = (obj.x + parX) * vxToPxX;
  const py = (obj.y + parY) * vxToPxY;

  ctx.translate(px + drawW / 2, py + drawH / 2);
  if (obj.angle !== 0) ctx.rotate((obj.angle * Math.PI) / 180);
  if (obj.flipX || obj.scaleX < 0 || obj.flipY || obj.scaleY < 0) {
    ctx.scale(obj.flipX || obj.scaleX < 0 ? -1 : 1, obj.flipY || obj.scaleY < 0 ? -1 : 1);
  }

  if (obj.isGraphic || !obj.img) {
    if (obj.color !== 'transparent') {
      ctx.fillStyle = obj.color;
      ctx.fillRect(-drawW / 2, -drawH / 2, drawW, drawH);
    }
  } else if (obj.sparrowFrames.length > 0 && obj.curAnim) {
    const anim = obj.animations.get(obj.curAnim);
    const pref = (anim?.prefix || obj.curAnim).toLowerCase();
    const matched = getCachedLuaSparrowFrames(obj.sparrowFrames, pref);
    if (matched.length > 0) {
      const fps = Math.max(1, anim?.fps || 24);
      const elapsed = Math.max(0, (performance.now() - obj.animStartMs) / 1000);
      const fIdx = anim?.loop
        ? Math.floor(elapsed * fps) % matched.length
        : Math.min(matched.length - 1, Math.floor(elapsed * fps));
      const f = matched[fIdx];
      const fw = Math.max(1, f.frameWidth || f.width);
      const fh = Math.max(1, f.frameHeight || f.height);
      const sx = (f.width * Math.abs(obj.scaleX) * vxToPxX) * (drawW / Math.max(1, fw * Math.abs(obj.scaleX) * vxToPxX));
      const sy = (f.height * Math.abs(obj.scaleY) * vxToPxY) * (drawH / Math.max(1, fh * Math.abs(obj.scaleY) * vxToPxY));
      ctx.drawImage(
        obj.img,
        f.x,
        f.y,
        f.width,
        f.height,
        -drawW / 2 - f.frameX * Math.abs(obj.scaleX) * vxToPxX - (anim?.offsetX || 0) * vxToPxX,
        -drawH / 2 - f.frameY * Math.abs(obj.scaleY) * vxToPxY - (anim?.offsetY || 0) * vxToPxY,
        sx,
        sy
      );
    } else {
      ctx.drawImage(obj.img, -drawW / 2, -drawH / 2, drawW, drawH);
    }
  } else {
    ctx.drawImage(obj.img, -drawW / 2, -drawH / 2, drawW, drawH);
  }

  ctx.restore();
}

export function buildImageLookupMap(
  modImages: ModImageRecord[] | undefined,
  loadedImgs: Map<string, { img: HTMLImageElement; xmlText?: string }>
): Map<string, LuaImageLookupEntry> {
  const map = new Map<string, LuaImageLookupEntry>();
  if (!modImages) return map;

  for (const rec of modImages) {
    const loaded = loadedImgs.get(rec.id);
    if (!loaded) continue;
    const entry: LuaImageLookupEntry = {
      img: loaded.img,
      xmlText: loaded.xmlText,
      path: rec.path,
      fileName: rec.fileName,
    };
    const normPath = rec.path.replace(/\\/g, '/').toLowerCase();
    const noExtPath = normPath.replace(/\.[^.]+$/, '');
    const strippedImages = noExtPath.replace(/^.*?images\//, '');
    const base = rec.fileName.toLowerCase();
    const stem = base.replace(/\.[^.]+$/, '');
    const slug = rec.name.toLowerCase();

    for (const k of [normPath, noExtPath, strippedImages, base, stem, slug]) {
      if (k && !map.has(k)) map.set(k, entry);
    }
  }
  return map;
}
