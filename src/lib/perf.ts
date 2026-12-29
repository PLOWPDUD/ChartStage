import { NoteLane, PerformanceMode } from '../types/fnf';

export function isMobileOrCoarseDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  return coarse || window.innerWidth <= 900 || (navigator.maxTouchPoints ?? 0) > 0;
}

export function getOptimalCanvasDpr(mode: PerformanceMode = 'auto'): number {
  if (typeof window === 'undefined') return 1;
  const rawDpr = window.devicePixelRatio || 1;
  if (mode === 'low') return 1;
  if (mode === 'high') return Math.min(rawDpr, 2);
  // Auto: keep crisp on desktop (up to 2x), cap mobile/touch devices at 1.25x to slash pixel fill cost
  return isMobileOrCoarseDevice() ? Math.min(rawDpr, 1.25) : Math.min(rawDpr, 2);
}

export function getMaxStageTextureDim(mode: PerformanceMode = 'auto'): number {
  if (mode === 'low') return 1280;
  if (mode === 'high') return 4096;
  return isMobileOrCoarseDevice() ? 1600 : 2560;
}

const downscaledCache = new WeakMap<HTMLImageElement, { maxDim: number; canvas: HTMLCanvasElement }>();

/**
 * Pre-downscales oversized background textures once onto an offscreen canvas so 60fps mobile draws
 * don't resample 4K bitmaps every frame.
 */
export function downscaleImageIfNeeded(
  img: HTMLImageElement | null,
  maxDim: number
): HTMLCanvasElement | HTMLImageElement | null {
  if (!img) return null;
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h || (w <= maxDim && h <= maxDim)) {
    return img;
  }

  const cached = downscaledCache.get(img);
  if (cached && cached.maxDim === maxDim) {
    return cached.canvas;
  }

  const scale = maxDim / Math.max(w, h);
  const tw = Math.max(1, Math.round(w * scale));
  const th = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement('canvas');
  canvas.width = tw;
  canvas.height = th;
  const ctx = canvas.getContext('2d');
  if (!ctx) return img;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'medium';
  ctx.drawImage(img, 0, 0, tw, th);
  downscaledCache.set(img, { maxDim, canvas });
  return canvas;
}

interface ArrowSpriteEntry {
  canvas: HTMLCanvasElement;
  logicalSize: number;
}

const arrowSpriteCache = new Map<string, ArrowSpriteEntry>();
const MAX_ARROW_CACHE_ENTRIES = 72;

const LANE_ANGLES: Record<NoteLane, number> = {
  0: Math.PI,
  1: Math.PI / 2,
  2: -Math.PI / 2,
  3: 0,
};

/**
 * Returns a pre-rasterized vector arrow sprite canvas (and its logical size) so gameplay/editor
 * can draw arrows via single drawImage blits instead of 8-vertex Bezier paths every frame.
 */
export function getCachedArrowCanvas(
  lane: NoteLane,
  size: number,
  dpr: number,
  fill: string,
  stroke: string,
  lineWidth = 2.5
): ArrowSpriteEntry {
  // Quantize logical size to whole pixels and dpr to 0.25 steps to maximize cache hit rate
  const qSize = Math.max(12, Math.round(size));
  const qDpr = Math.max(1, Math.round(dpr * 4) / 4);
  const qLw = Math.round(lineWidth * 10) / 10;
  const key = `${lane}|${qSize}|${qDpr}|${fill}|${stroke}|${qLw}`;

  const existing = arrowSpriteCache.get(key);
  if (existing) return existing;

  const pad = Math.ceil(qLw + 3);
  const logicalBox = qSize + pad * 2;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(logicalBox * qDpr));
  canvas.height = Math.max(1, Math.ceil(logicalBox * qDpr));
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.scale(qDpr, qDpr);
    const cx = logicalBox / 2;
    const cy = logicalBox / 2;
    const half = qSize * 0.44;
    ctx.translate(cx, cy);
    ctx.rotate(LANE_ANGLES[lane]);

    ctx.beginPath();
    ctx.moveTo(half, 0);
    ctx.lineTo(-half * 0.08, -half * 0.92);
    ctx.lineTo(-half * 0.08, -half * 0.42);
    ctx.lineTo(-half * 0.95, -half * 0.42);
    ctx.lineTo(-half * 0.95, half * 0.42);
    ctx.lineTo(-half * 0.08, half * 0.42);
    ctx.lineTo(-half * 0.08, half * 0.92);
    ctx.closePath();

    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = qLw;
    ctx.strokeStyle = stroke;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  if (arrowSpriteCache.size >= MAX_ARROW_CACHE_ENTRIES) {
    const firstKey = arrowSpriteCache.keys().next().value;
    if (firstKey !== undefined) arrowSpriteCache.delete(firstKey);
  }
  const entry = { canvas, logicalSize: logicalBox };
  arrowSpriteCache.set(key, entry);
  return entry;
}

export function drawCachedArrow(
  ctx: CanvasRenderingContext2D,
  lane: NoteLane,
  cx: number,
  cy: number,
  size: number,
  dpr: number,
  fill: string,
  stroke: string,
  lineWidth = 2.5
): void {
  const entry = getCachedArrowCanvas(lane, size, dpr, fill, stroke, lineWidth);
  const drawSize = (entry.logicalSize / Math.max(12, Math.round(size))) * size;
  ctx.drawImage(entry.canvas, cx - drawSize / 2, cy - drawSize / 2, drawSize, drawSize);
}
