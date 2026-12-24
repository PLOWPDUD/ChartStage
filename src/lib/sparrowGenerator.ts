export type PackingAlgorithm = 'maxrects' | 'shelf' | 'prefix-rows' | 'grid';
export type FrameAlignMode = 'preserve' | 'bottom-center' | 'center';

export interface GeneratorSourceFrame {
  id: string;
  file: File;
  fileName: string;
  objectUrl: string;
  prefix: string;
  index: number;
  width: number;
  height: number;
  canvas: HTMLCanvasElement;
}

export interface AtlasPackSettings {
  sheetName: string;
  algorithm: PackingAlgorithm;
  maxWidth: number; // 0 = Auto
  padding: number;
  scale: number;
  pixelArt: boolean;
  trim: boolean;
  alphaThreshold: number; // 1..255
  deduplicate: boolean;
  powerOfTwo: boolean;
  alignMode: FrameAlignMode;
  zeroPadDigits: number; // e.g., 4 -> 0000
}

export interface PackedSubTexture {
  sourceId: string;
  prefix: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  frameX: number;
  frameY: number;
  frameWidth: number;
  frameHeight: number;
  deduplicatedFrom?: string;
}

export interface PackedAtlasResult {
  canvas: HTMLCanvasElement;
  xml: string;
  width: number;
  height: number;
  frames: PackedSubTexture[];
  uniquePackedCount: number;
  dedupedCount: number;
  areaEfficiencyPct: number;
  warnings: string[];
}

export const DEFAULT_ATLAS_SETTINGS: AtlasPackSettings = {
  sheetName: 'character',
  algorithm: 'maxrects',
  maxWidth: 2048,
  padding: 2,
  scale: 1,
  pixelArt: false,
  trim: true,
  alphaThreshold: 1,
  deduplicate: true,
  powerOfTwo: false,
  alignMode: 'preserve',
  zeroPadDigits: 4,
};

/**
 * Strips trailing frame digits and file extensions to infer an FNF animation prefix.
 * If the file came from a subfolder (e.g., "idle/frame01.png"), prefers the subfolder name
 * when the filename itself has no clear prefix.
 */
export function inferPrefixFromFile(file: File): string {
  const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
  const parts = rel.split('/').filter(Boolean);
  const baseName = file.name.replace(/\.[^.]+$/, '').trim();
  const stripped = baseName
    .replace(/[\s_-]*\d+$/, '')
    .replace(/[\s_-]+$/, '')
    .trim();

  if (parts.length >= 2) {
    const folder = parts[parts.length - 2].trim();
    if (folder && (!stripped || /^(frame|img|image|sprite|pic)$/i.test(stripped))) {
      return folder;
    }
  }

  return stripped || baseName || 'idle';
}

export function loadImageFileToFrameData(
  file: File
): Promise<{ canvas: HTMLCanvasElement; width: number; height: number; objectUrl: string }> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const w = Math.max(1, img.naturalWidth || img.width);
      const h = Math.max(1, img.naturalHeight || img.height);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        URL.revokeObjectURL(objectUrl);
        reject(new Error(`Could not allocate canvas for ${file.name}.`));
        return;
      }
      ctx.drawImage(img, 0, 0);
      resolve({ canvas, width: w, height: h, objectUrl });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error(`Could not decode image: ${file.name}`));
    };
    img.src = objectUrl;
  });
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

interface PreparedFrame {
  source: GeneratorSourceFrame;
  subName: string;
  canvas: HTMLCanvasElement;
  trimW: number;
  trimH: number;
  cropX: number;
  cropY: number;
  origW: number;
  origH: number;
  hash: string;
  dupTargetIdx: number; // -1 if unique
}

function hashRgba(data: Uint8ClampedArray, w: number, h: number): string {
  let hash = 2166136261 >>> 0;
  // Step by 1 when small, exact full pass for crisp reliability
  for (let i = 0; i < data.length; i++) {
    hash ^= data[i];
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return `${w}x${h}:${hash.toString(16)}`;
}

function prepareFrame(
  source: GeneratorSourceFrame,
  subName: string,
  settings: AtlasPackSettings
): PreparedFrame {
  const scale = Math.max(0.1, Math.min(4, settings.scale || 1));
  const scaledW = Math.max(1, Math.round(source.width * scale));
  const scaledH = Math.max(1, Math.round(source.height * scale));

  let workCanvas: HTMLCanvasElement;
  if (scaledW === source.width && scaledH === source.height) {
    workCanvas = source.canvas;
  } else {
    workCanvas = document.createElement('canvas');
    workCanvas.width = scaledW;
    workCanvas.height = scaledH;
    const wctx = workCanvas.getContext('2d');
    if (wctx) {
      wctx.imageSmoothingEnabled = !settings.pixelArt;
      wctx.drawImage(source.canvas, 0, 0, scaledW, scaledH);
    }
  }

  const ctx = workCanvas.getContext('2d');
  if (!ctx) {
    return {
      source,
      subName,
      canvas: workCanvas,
      trimW: scaledW,
      trimH: scaledH,
      cropX: 0,
      cropY: 0,
      origW: scaledW,
      origH: scaledH,
      hash: '',
      dupTargetIdx: -1,
    };
  }

  const imgData = ctx.getImageData(0, 0, scaledW, scaledH);
  const data = imgData.data;

  if (!settings.trim) {
    return {
      source,
      subName,
      canvas: workCanvas,
      trimW: scaledW,
      trimH: scaledH,
      cropX: 0,
      cropY: 0,
      origW: scaledW,
      origH: scaledH,
      hash: settings.deduplicate ? hashRgba(data, scaledW, scaledH) : '',
      dupTargetIdx: -1,
    };
  }

  const threshold = Math.max(1, Math.min(255, settings.alphaThreshold || 1));
  let minX = scaledW;
  let minY = scaledH;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < scaledH; y++) {
    const rowOffset = y * scaledW * 4;
    for (let x = 0; x < scaledW; x++) {
      if (data[rowOffset + x * 4 + 3] >= threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  // Blank transparent frame -> emit minimal 1x1 transparent cell while preserving frame bounds
  if (maxX < minX || maxY < minY) {
    const blank = document.createElement('canvas');
    blank.width = 1;
    blank.height = 1;
    return {
      source,
      subName,
      canvas: blank,
      trimW: 1,
      trimH: 1,
      cropX: 0,
      cropY: 0,
      origW: scaledW,
      origH: scaledH,
      hash: '1x1:blank',
      dupTargetIdx: -1,
    };
  }

  const trimW = maxX - minX + 1;
  const trimH = maxY - minY + 1;
  const trimmed = document.createElement('canvas');
  trimmed.width = trimW;
  trimmed.height = trimH;
  const tctx = trimmed.getContext('2d');
  let hash = '';
  if (tctx) {
    tctx.drawImage(workCanvas, minX, minY, trimW, trimH, 0, 0, trimW, trimH);
    if (settings.deduplicate) {
      const tData = tctx.getImageData(0, 0, trimW, trimH).data;
      hash = hashRgba(tData, trimW, trimH);
    }
  }

  return {
    source,
    subName,
    canvas: trimmed,
    trimW,
    trimH,
    cropX: minX,
    cropY: minY,
    origW: scaledW,
    origH: scaledH,
    hash,
    dupTargetIdx: -1,
  };
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function rectsIntersect(a: Rect, b: Rect): boolean {
  return !(b.x >= a.x + a.w || b.x + b.w <= a.x || b.y >= a.y + a.h || b.y + b.h <= a.y);
}

function isContainedIn(a: Rect, b: Rect): boolean {
  return a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
}

/**
 * MaxRects Best-Short-Side-Fit packer with unbounded height growth (up to 8192).
 */
function packMaxRects(
  items: { idx: number; w: number; h: number }[],
  maxW: number,
  padding: number
): { placements: Map<number, { x: number; y: number }>; width: number; height: number } {
  const MAX_CANVAS_H = 8192;
  const sorted = [...items].sort((a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h) || b.w * b.h - a.w * a.h);
  const freeRects: Rect[] = [{ x: padding, y: padding, w: Math.max(1, maxW - padding), h: MAX_CANVAS_H - padding }];
  const placements = new Map<number, { x: number; y: number }>();

  let usedW = 0;
  let usedH = 0;

  for (const item of sorted) {
    const reqW = item.w + padding;
    const reqH = item.h + padding;

    let bestNode: Rect | null = null;
    let bestShortSide = Infinity;
    let bestLongSide = Infinity;

    for (const fr of freeRects) {
      if (fr.w >= reqW && fr.h >= reqH) {
        const leftoverH = Math.abs(fr.w - reqW);
        const leftoverV = Math.abs(fr.h - reqH);
        const shortSide = Math.min(leftoverH, leftoverV);
        const longSide = Math.max(leftoverH, leftoverV);
        if (
          bestNode === null ||
          fr.y < bestNode.y - 64 || // keep height compact first
          (Math.abs(fr.y - bestNode.y) <= 64 &&
            (shortSide < bestShortSide || (shortSide === bestShortSide && longSide < bestLongSide)))
        ) {
          bestNode = { x: fr.x, y: fr.y, w: reqW, h: reqH };
          bestShortSide = shortSide;
          bestLongSide = longSide;
        }
      }
    }

    if (!bestNode) {
      // Fallback below everything placed so far
      const fallbackY = usedH + padding;
      bestNode = { x: padding, y: fallbackY, w: reqW, h: reqH };
    }

    placements.set(item.idx, { x: bestNode.x, y: bestNode.y });
    usedW = Math.max(usedW, bestNode.x + item.w + padding);
    usedH = Math.max(usedH, bestNode.y + item.h + padding);

    // Split colliding free rectangles
    const nextFree: Rect[] = [];
    for (const fr of freeRects) {
      if (!rectsIntersect(fr, bestNode)) {
        nextFree.push(fr);
        continue;
      }
      if (bestNode.x > fr.x && bestNode.x < fr.x + fr.w) {
        nextFree.push({ x: fr.x, y: fr.y, w: bestNode.x - fr.x, h: fr.h });
      }
      if (bestNode.x + bestNode.w < fr.x + fr.w) {
        nextFree.push({
          x: bestNode.x + bestNode.w,
          y: fr.y,
          w: fr.x + fr.w - (bestNode.x + bestNode.w),
          h: fr.h,
        });
      }
      if (bestNode.y > fr.y && bestNode.y < fr.y + fr.h) {
        nextFree.push({ x: fr.x, y: fr.y, w: fr.w, h: bestNode.y - fr.y });
      }
      if (bestNode.y + bestNode.h < fr.y + fr.h) {
        nextFree.push({
          x: fr.x,
          y: bestNode.y + bestNode.h,
          w: fr.w,
          h: fr.y + fr.h - (bestNode.y + bestNode.h),
        });
      }
    }

    // Prune redundant free rects contained inside others
    for (let i = 0; i < nextFree.length; i++) {
      for (let j = i + 1; j < nextFree.length; j++) {
        if (isContainedIn(nextFree[i], nextFree[j])) {
          nextFree.splice(i, 1);
          i--;
          break;
        }
        if (isContainedIn(nextFree[j], nextFree[i])) {
          nextFree.splice(j, 1);
          j--;
        }
      }
    }

    freeRects.length = 0;
    // Cap freeRects array size safely on huge sheets
    freeRects.push(...nextFree.slice(0, 600));
  }

  return { placements, width: Math.max(1, usedW), height: Math.max(1, usedH) };
}

function packShelf(
  items: { idx: number; w: number; h: number; prefix: string }[],
  maxW: number,
  padding: number,
  breakOnPrefix: boolean
): { placements: Map<number, { x: number; y: number }>; width: number; height: number } {
  const placements = new Map<number, { x: number; y: number }>();
  let cursorX = padding;
  let cursorY = padding;
  let rowH = 0;
  let usedW = 0;
  let lastPrefix: string | null = null;

  for (const item of items) {
    const prefixBreak = breakOnPrefix && lastPrefix !== null && item.prefix !== lastPrefix;
    if ((cursorX > padding && cursorX + item.w + padding > maxW) || prefixBreak) {
      cursorX = padding;
      cursorY += rowH + padding;
      rowH = 0;
    }
    placements.set(item.idx, { x: cursorX, y: cursorY });
    usedW = Math.max(usedW, cursorX + item.w + padding);
    cursorX += item.w + padding;
    rowH = Math.max(rowH, item.h);
    lastPrefix = item.prefix;
  }

  const usedH = cursorY + rowH + padding;
  return { placements, width: Math.max(1, usedW), height: Math.max(1, usedH) };
}

function packGrid(
  items: { idx: number; w: number; h: number }[],
  maxW: number,
  padding: number
): { placements: Map<number, { x: number; y: number }>; width: number; height: number } {
  const placements = new Map<number, { x: number; y: number }>();
  let cellW = 1;
  let cellH = 1;
  for (const it of items) {
    if (it.w > cellW) cellW = it.w;
    if (it.h > cellH) cellH = it.h;
  }
  const cols = Math.max(1, Math.floor((maxW - padding) / (cellW + padding)));
  let usedW = 0;
  let usedH = 0;

  items.forEach((item, orderIdx) => {
    const col = orderIdx % cols;
    const row = Math.floor(orderIdx / cols);
    const x = padding + col * (cellW + padding);
    const y = padding + row * (cellH + padding);
    placements.set(item.idx, { x, y });
    usedW = Math.max(usedW, x + cellW + padding);
    usedH = Math.max(usedH, y + cellH + padding);
  });

  return { placements, width: Math.max(1, usedW), height: Math.max(1, usedH) };
}

export function buildSparrowXml(imageFileName: string, frames: PackedSubTexture[]): string {
  const safePath = escapeXmlAttr(imageFileName.endsWith('.png') ? imageFileName : `${imageFileName}.png`);
  const lines = [
    '<?xml version="1.0" encoding="utf-8"?>',
    `<TextureAtlas imagePath="${safePath}">`,
    '  <!-- Created with ChartStage Spritesheet & XML Generator -->',
  ];

  for (const f of frames) {
    const needsBounds =
      f.frameX !== 0 ||
      f.frameY !== 0 ||
      f.frameWidth !== f.width ||
      f.frameHeight !== f.height;
    const baseAttrs = `name="${escapeXmlAttr(f.name)}" x="${f.x}" y="${f.y}" width="${f.width}" height="${f.height}"`;
    const boundAttrs = needsBounds
      ? ` frameX="${f.frameX}" frameY="${f.frameY}" frameWidth="${f.frameWidth}" frameHeight="${f.frameHeight}"`
      : '';
    lines.push(`  <SubTexture ${baseAttrs}${boundAttrs}/>`);
  }

  lines.push('</TextureAtlas>');
  return lines.join('\n');
}

export function packSpritesheetAtlas(
  sourceFrames: GeneratorSourceFrame[],
  settings: AtlasPackSettings
): PackedAtlasResult {
  const warnings: string[] = [];
  if (sourceFrames.length === 0) {
    const emptyCanvas = document.createElement('canvas');
    emptyCanvas.width = 1;
    emptyCanvas.height = 1;
    return {
      canvas: emptyCanvas,
      xml: buildSparrowXml(`${settings.sheetName || 'character'}.png`, []),
      width: 0,
      height: 0,
      frames: [],
      uniquePackedCount: 0,
      dedupedCount: 0,
      areaEfficiencyPct: 0,
      warnings: [],
    };
  }

  // Assign per-prefix sequential indices (0000, 0001...)
  const prefixCounts = new Map<string, number>();
  const padDigits = Math.max(0, Math.min(6, settings.zeroPadDigits ?? 4));

  const prepared: PreparedFrame[] = sourceFrames.map((src) => {
    const cleanPrefix = (src.prefix || 'idle').trim() || 'idle';
    const seqIdx = prefixCounts.get(cleanPrefix) ?? 0;
    prefixCounts.set(cleanPrefix, seqIdx + 1);
    const numStr = padDigits > 0 ? String(seqIdx).padStart(padDigits, '0') : String(seqIdx);
    const subName = `${cleanPrefix}${numStr}`;
    return prepareFrame(src, subName, settings);
  });

  // Alignment normalization if requested
  let alignMaxW = 0;
  let alignMaxH = 0;
  if (settings.alignMode !== 'preserve') {
    for (const p of prepared) {
      if (p.origW > alignMaxW) alignMaxW = p.origW;
      if (p.origH > alignMaxH) alignMaxH = p.origH;
    }
  }

  // Deduplicate identical frames by RGBA hash
  const hashToFirstIdx = new Map<string, number>();
  const uniqueItems: { idx: number; w: number; h: number; prefix: string }[] = [];
  let dedupedCount = 0;

  prepared.forEach((p, idx) => {
    if (settings.deduplicate && p.hash) {
      const existingIdx = hashToFirstIdx.get(p.hash);
      if (existingIdx !== undefined) {
        p.dupTargetIdx = existingIdx;
        dedupedCount++;
        return;
      }
      hashToFirstIdx.set(p.hash, idx);
    }
    uniqueItems.push({
      idx,
      w: p.trimW,
      h: p.trimH,
      prefix: p.source.prefix || 'idle',
    });
  });

  const padding = Math.max(0, Math.min(32, Math.round(settings.padding || 0)));
  let widestItem = 1;
  let totalArea = 0;
  for (const it of uniqueItems) {
    if (it.w + padding * 2 > widestItem) widestItem = it.w + padding * 2;
    totalArea += (it.w + padding) * (it.h + padding);
  }

  let targetMaxW = settings.maxWidth > 0 ? settings.maxWidth : Math.ceil(Math.sqrt(totalArea * 1.15));
  targetMaxW = Math.max(targetMaxW, widestItem);
  targetMaxW = Math.min(8192, Math.max(64, targetMaxW));

  let packed: { placements: Map<number, { x: number; y: number }>; width: number; height: number };
  if (settings.algorithm === 'shelf') {
    packed = packShelf(uniqueItems, targetMaxW, padding, false);
  } else if (settings.algorithm === 'prefix-rows') {
    packed = packShelf(uniqueItems, targetMaxW, padding, true);
  } else if (settings.algorithm === 'grid') {
    packed = packGrid(uniqueItems, targetMaxW, padding);
  } else {
    packed = packMaxRects(uniqueItems, targetMaxW, padding);
  }

  let finalW = packed.width;
  let finalH = packed.height;
  if (settings.powerOfTwo) {
    finalW = nextPowerOfTwo(finalW);
    finalH = nextPowerOfTwo(finalH);
  }

  if (finalW > 8192 || finalH > 8192) {
    warnings.push(
      `Atlas reached ${finalW}×${finalH}px. Large textures (>4096px) may fail on some mobile GPUs — try lowering Scale or enabling Trim.`
    );
  }

  const outCanvas = document.createElement('canvas');
  outCanvas.width = Math.max(1, finalW);
  outCanvas.height = Math.max(1, finalH);
  const outCtx = outCanvas.getContext('2d');

  // Render unique packed frames into output spritesheet
  if (outCtx) {
    outCtx.clearRect(0, 0, outCanvas.width, outCanvas.height);
    for (const item of uniqueItems) {
      const pos = packed.placements.get(item.idx);
      const p = prepared[item.idx];
      if (!pos) continue;
      outCtx.drawImage(p.canvas, pos.x, pos.y);
    }
  }

  // Build SubTexture entries in original user sequence order
  const subTextures: PackedSubTexture[] = prepared.map((p, idx) => {
    const ownerIdx = p.dupTargetIdx >= 0 ? p.dupTargetIdx : idx;
    const owner = prepared[ownerIdx];
    const pos = packed.placements.get(ownerIdx) || { x: 0, y: 0 };

    let frameWidth = p.origW;
    let frameHeight = p.origH;
    let shiftX = 0;
    let shiftY = 0;

    if (settings.alignMode === 'bottom-center') {
      frameWidth = alignMaxW;
      frameHeight = alignMaxH;
      shiftX = Math.round((alignMaxW - p.origW) / 2);
      shiftY = alignMaxH - p.origH;
    } else if (settings.alignMode === 'center') {
      frameWidth = alignMaxW;
      frameHeight = alignMaxH;
      shiftX = Math.round((alignMaxW - p.origW) / 2);
      shiftY = Math.round((alignMaxH - p.origH) / 2);
    }

    const frameX = -(p.cropX + shiftX);
    const frameY = -(p.cropY + shiftY);

    return {
      sourceId: p.source.id,
      prefix: p.source.prefix || 'idle',
      name: p.subName,
      x: pos.x,
      y: pos.y,
      width: owner.trimW,
      height: owner.trimH,
      frameX,
      frameY,
      frameWidth,
      frameHeight,
      deduplicatedFrom: p.dupTargetIdx >= 0 ? owner.subName : undefined,
    };
  });

  const cleanSheetName = (settings.sheetName || 'character').replace(/\.png$/i, '').trim() || 'character';
  const xml = buildSparrowXml(`${cleanSheetName}.png`, subTextures);

  const usedPixels = uniqueItems.reduce((acc, it) => acc + it.w * it.h, 0);
  const sheetPixels = Math.max(1, finalW * finalH);
  const areaEfficiencyPct = Math.min(100, Math.round((usedPixels / sheetPixels) * 100));

  return {
    canvas: outCanvas,
    xml,
    width: finalW,
    height: finalH,
    frames: subTextures,
    uniquePackedCount: uniqueItems.length,
    dedupedCount,
    areaEfficiencyPct,
    warnings,
  };
}
