import { NoteLane, SparrowFrame } from '../types/fnf';
import { parseSparrowXml } from './fnfParser';
import { getAsset, getAssetObjectUrl } from './storage';

export interface LoadedNoteSkin {
  image: HTMLImageElement;
  frames: SparrowFrame[];
  noteFrames: Record<NoteLane, SparrowFrame | null>;
  receptorStatic: Record<NoteLane, SparrowFrame | null>;
  receptorPress: Record<NoteLane, SparrowFrame | null>;
  receptorConfirm: Record<NoteLane, SparrowFrame | null>;
}

export interface LoadedNoteSplashes {
  image: HTMLImageElement;
  frames: Record<NoteLane, SparrowFrame[]>;
}

const LANE_COLOR_TOKENS: Record<NoteLane, string[]> = {
  0: ['purple', 'left'],
  1: ['blue', 'down'],
  2: ['green', 'up'],
  3: ['red', 'right'],
};

const LANE_DIR_TOKENS: Record<NoteLane, string> = {
  0: 'left',
  1: 'down',
  2: 'up',
  3: 'right',
};

function loadImg(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function findFirstFrame(frames: SparrowFrame[], matchers: Array<(n: string) => boolean>): SparrowFrame | null {
  for (const m of matchers) {
    const hit = frames.find((f) => m(f.name.toLowerCase()));
    if (hit) return hit;
  }
  return null;
}

export async function loadCustomNoteSkin(
  imageAssetId?: string,
  xmlAssetId?: string
): Promise<LoadedNoteSkin | null> {
  if (!imageAssetId || !xmlAssetId) return null;
  const [imgUrl, xmlAsset] = await Promise.all([
    getAssetObjectUrl(imageAssetId),
    getAsset(xmlAssetId),
  ]);
  if (!imgUrl || !xmlAsset) return null;

  const [image, xmlText] = await Promise.all([loadImg(imgUrl), xmlAsset.blob.text()]);
  if (!image) return null;

  const frames = parseSparrowXml(xmlText);
  if (frames.length === 0) return null;

  const noteFrames = {} as Record<NoteLane, SparrowFrame | null>;
  const receptorStatic = {} as Record<NoteLane, SparrowFrame | null>;
  const receptorPress = {} as Record<NoteLane, SparrowFrame | null>;
  const receptorConfirm = {} as Record<NoteLane, SparrowFrame | null>;

  for (const lane of [0, 1, 2, 3] as NoteLane[]) {
    const color = LANE_COLOR_TOKENS[lane][0];
    const dir = LANE_DIR_TOKENS[lane];
    noteFrames[lane] = findFirstFrame(frames, [
      (n) => n.startsWith(color) && !n.includes('hold') && !n.includes('end'),
      (n) => n.includes(color) && !n.includes('hold') && !n.includes('end') && !n.includes('splash'),
    ]);
    receptorStatic[lane] = findFirstFrame(frames, [
      (n) => n.startsWith(`arrow${dir}`),
      (n) => n.includes(`arrow`) && n.includes(dir),
      (n) => n.includes('static') && n.includes(dir),
    ]);
    receptorPress[lane] = findFirstFrame(frames, [
      (n) => n.startsWith(`${dir} press`),
      (n) => n.includes(dir) && n.includes('press'),
    ]);
    receptorConfirm[lane] = findFirstFrame(frames, [
      (n) => n.startsWith(`${dir} confirm`),
      (n) => n.includes(dir) && n.includes('confirm'),
    ]);
  }

  return {
    image,
    frames,
    noteFrames,
    receptorStatic,
    receptorPress,
    receptorConfirm,
  };
}

export async function loadCustomNoteSplashes(
  imageAssetId?: string,
  xmlAssetId?: string
): Promise<LoadedNoteSplashes | null> {
  if (!imageAssetId || !xmlAssetId) return null;
  const [imgUrl, xmlAsset] = await Promise.all([
    getAssetObjectUrl(imageAssetId),
    getAsset(xmlAssetId),
  ]);
  if (!imgUrl || !xmlAsset) return null;

  const [image, xmlText] = await Promise.all([loadImg(imgUrl), xmlAsset.blob.text()]);
  if (!image) return null;

  const allFrames = parseSparrowXml(xmlText);
  if (allFrames.length === 0) return null;

  const frames: Record<NoteLane, SparrowFrame[]> = { 0: [], 1: [], 2: [], 3: [] };
  for (const lane of [0, 1, 2, 3] as NoteLane[]) {
    const color = LANE_COLOR_TOKENS[lane][0];
    const dir = LANE_DIR_TOKENS[lane];
    let list = allFrames.filter((f) => {
      const n = f.name.toLowerCase();
      return n.includes('splash') && n.includes(color) && !n.includes('2 ');
    });
    if (list.length === 0) {
      list = allFrames.filter((f) => {
        const n = f.name.toLowerCase();
        return n.includes(color) || n.includes(dir);
      });
    }
    frames[lane] = list.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 8);
  }

  return { image, frames };
}

export function drawSparrowIconFrame(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  frame: SparrowFrame,
  cx: number,
  cy: number,
  size: number
): void {
  const srcW = frame.rotated ? frame.height : frame.width;
  const srcH = frame.rotated ? frame.width : frame.height;
  const maxDim = Math.max(1, srcW, srcH);
  const scale = size / maxDim;
  const dw = srcW * scale;
  const dh = srcH * scale;

  ctx.save();
  ctx.translate(cx, cy);
  if (frame.rotated) {
    ctx.rotate(-Math.PI / 2);
    ctx.drawImage(
      image,
      frame.x,
      frame.y,
      frame.width,
      frame.height,
      -dh / 2,
      -dw / 2,
      dh,
      dw
    );
  } else {
    ctx.drawImage(
      image,
      frame.x,
      frame.y,
      frame.width,
      frame.height,
      -dw / 2,
      -dh / 2,
      dw,
      dh
    );
  }
  ctx.restore();
}
