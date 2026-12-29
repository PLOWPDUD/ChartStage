import { AssetRecord, ModRecord, PersonalBestRecord, PlayerSettings } from '../types/fnf';
import { makeId } from './fnfParser';

const DB_NAME = 'chartstage-db';
const DB_VERSION = 1;
const STORE_MODS = 'mods';
const STORE_ASSETS = 'assets';
const SETTINGS_KEY = 'chartstage-settings-v1';
const SCORES_KEY = 'chartstage-scores-v1';

export const DEFAULT_SETTINGS: PlayerSettings = {
  downscroll: false,
  middlescroll: false,
  ghostTapping: true,
  botplay: false,
  noFail: false,
  skipCountdown: false,
  autoPause: true,
  scrollSpeedOverride: 0,
  noteSplashes: true,
  laneBgOpacity: 0.36,
  stageDim: 0,
  cameraZooms: true,
  flashingLights: true,
  opponentNotes: true,
  sustainOpacity: 0.7,
  showJudgements: true,
  showTimingMs: true,
  performanceMode: 'auto',
  audioOffsetMs: 0,
  instVolume: 0.85,
  voicesVolume: 0.9,
  hitsounds: false,
  hitsoundVolume: 0.7,
  muteVoicesOnMiss: true,
  metronome: false,
  showWaveform: true,
  waveformSource: 'inst',
  touchControls: 'auto',
  touchPadSize: 'normal',
  keybinds: ['KeyA', 'KeyS', 'KeyW', 'KeyD'],
  altKeybinds: ['ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowRight'],
};

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_MODS)) {
        db.createObjectStore(STORE_MODS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_ASSETS)) {
        const assetStore = db.createObjectStore(STORE_ASSETS, { keyPath: 'id' });
        assetStore.createIndex('modId', 'modId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

export async function getAllMods(): Promise<ModRecord[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MODS, 'readonly');
    const req = tx.objectStore(STORE_MODS).getAll();
    req.onsuccess = () => {
      const mods = (req.result as ModRecord[]) || [];
      mods.sort((a, b) => b.updatedAt - a.updatedAt);
      resolve(mods);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveMod(mod: ModRecord): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MODS, 'readwrite');
    tx.objectStore(STORE_MODS).put({ ...mod, updatedAt: Date.now() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteMod(modId: string): Promise<void> {
  const db = await openDb();
  const assets = await getAssetsForMod(modId);
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_MODS, STORE_ASSETS], 'readwrite');
    tx.objectStore(STORE_MODS).delete(modId);
    const assetStore = tx.objectStore(STORE_ASSETS);
    for (const a of assets) {
      assetStore.delete(a.id);
      revokeAssetUrl(a.id);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveAsset(
  modId: string,
  file: Blob,
  name: string,
  mimeType?: string,
  explicitId?: string
): Promise<AssetRecord> {
  const db = await openDb();
  const record: AssetRecord = {
    id: explicitId || makeId('asset'),
    modId,
    name,
    mimeType: mimeType || file.type || 'application/octet-stream',
    blob: file,
    size: file.size,
    createdAt: Date.now(),
  };

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_ASSETS, 'readwrite');
    tx.objectStore(STORE_ASSETS).put(record);
    tx.oncomplete = () => {
      revokeAssetUrl(record.id);
      resolve(record);
    };
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAsset(assetId: string): Promise<AssetRecord | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_ASSETS, 'readonly');
    const req = tx.objectStore(STORE_ASSETS).get(assetId);
    req.onsuccess = () => resolve(req.result as AssetRecord | undefined);
    req.onerror = () => reject(req.error);
  });
}

export async function getAssetsForMod(modId: string): Promise<AssetRecord[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_ASSETS, 'readonly');
    const idx = tx.objectStore(STORE_ASSETS).index('modId');
    const req = idx.getAll(modId);
    req.onsuccess = () => resolve((req.result as AssetRecord[]) || []);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteAsset(assetId: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_ASSETS, 'readwrite');
    tx.objectStore(STORE_ASSETS).delete(assetId);
    tx.oncomplete = () => {
      revokeAssetUrl(assetId);
      resolve();
    };
    tx.onerror = () => reject(tx.error);
  });
}

const urlCache = new Map<string, string>();

export async function getAssetObjectUrl(assetId?: string): Promise<string | null> {
  if (!assetId) return null;
  if (urlCache.has(assetId)) return urlCache.get(assetId)!;
  const asset = await getAsset(assetId);
  if (!asset) return null;
  const url = URL.createObjectURL(asset.blob);
  urlCache.set(assetId, url);
  return url;
}

export function revokeAssetUrl(assetId: string): void {
  const url = urlCache.get(assetId);
  if (url) {
    URL.revokeObjectURL(url);
    urlCache.delete(assetId);
  }
}

export function loadSettings(): PlayerSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<PlayerSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      waveformSource:
        parsed.waveformSource === 'inst' ||
        parsed.waveformSource === 'voices' ||
        parsed.waveformSource === 'both'
          ? parsed.waveformSource
          : DEFAULT_SETTINGS.waveformSource,
      touchPadSize:
        parsed.touchPadSize === 'compact' ||
        parsed.touchPadSize === 'normal' ||
        parsed.touchPadSize === 'large'
          ? parsed.touchPadSize
          : DEFAULT_SETTINGS.touchPadSize,
      performanceMode:
        parsed.performanceMode === 'auto' ||
        parsed.performanceMode === 'high' ||
        parsed.performanceMode === 'low'
          ? parsed.performanceMode
          : DEFAULT_SETTINGS.performanceMode,
      keybinds:
        Array.isArray(parsed.keybinds) && parsed.keybinds.length === 4
          ? (parsed.keybinds as [string, string, string, string])
          : DEFAULT_SETTINGS.keybinds,
      altKeybinds:
        Array.isArray(parsed.altKeybinds) && parsed.altKeybinds.length === 4
          ? (parsed.altKeybinds as [string, string, string, string])
          : DEFAULT_SETTINGS.altKeybinds,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: PlayerSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
}

export function makeScoreKey(modId: string | undefined, songId: string, difficulty: string): string {
  return `${modId || 'local'}::${songId}::${(difficulty || 'normal').trim().toLowerCase()}`;
}

export function loadPersonalBests(): Record<string, PersonalBestRecord> {
  try {
    const raw = localStorage.getItem(SCORES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, PersonalBestRecord>) : {};
  } catch {
    return {};
  }
}

export function getPersonalBest(
  modId: string | undefined,
  songId: string,
  difficulty: string
): PersonalBestRecord | null {
  const map = loadPersonalBests();
  return map[makeScoreKey(modId, songId, difficulty)] || null;
}

export function savePersonalBest(
  modId: string | undefined,
  songId: string,
  difficulty: string,
  record: PersonalBestRecord
): boolean {
  const map = loadPersonalBests();
  const key = makeScoreKey(modId, songId, difficulty);
  const existing = map[key];
  const isNewBest =
    !existing ||
    record.score > existing.score ||
    (record.score === existing.score && record.accuracy > existing.accuracy);
  if (isNewBest) {
    map[key] = record;
    try {
      localStorage.setItem(SCORES_KEY, JSON.stringify(map));
    } catch {
      // ignore quota errors
    }
  }
  return isNewBest;
}

export function clearPersonalBests(): void {
  try {
    localStorage.removeItem(SCORES_KEY);
  } catch {
    // ignore storage errors
  }
}

export async function getModStorageUsage(modId: string): Promise<number> {
  const assets = await getAssetsForMod(modId);
  return assets.reduce((sum, a) => sum + (a.size || 0), 0);
}
