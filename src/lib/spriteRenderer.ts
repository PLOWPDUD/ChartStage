import {
  AnimationName,
  CharacterAnimationConfig,
  CharacterRecord,
  DEFAULT_HOLD_TIMEOUT_MS,
  SparrowFrame,
} from '../types/fnf';
import { getFramesForAnimation, parseSparrowXml } from './fnfParser';
import { getAsset, getAssetObjectUrl } from './storage';

const sparrowAnimFrameCache = new WeakMap<SparrowFrame[], Map<string, SparrowFrame[]>>();

function getCachedFramesForAnimation(
  sparrowFrames: SparrowFrame[],
  animCfg?: CharacterAnimationConfig
): SparrowFrame[] {
  if (!animCfg || sparrowFrames.length === 0) return [];
  let byKey = sparrowAnimFrameCache.get(sparrowFrames);
  if (!byKey) {
    byKey = new Map<string, SparrowFrame[]>();
    sparrowAnimFrameCache.set(sparrowFrames, byKey);
  }
  const key = `${animCfg.anim}|${animCfg.prefix || ''}|${animCfg.indices?.join(',') || ''}|${animCfg.sparrowFrameNames?.join(',') || ''}`;
  const hit = byKey.get(key);
  if (hit) return hit;
  const resolved = getFramesForAnimation(sparrowFrames, animCfg);
  byKey.set(key, resolved);
  return resolved;
}

export interface LoadedCharacterAssets {
  record: CharacterRecord;
  spriteImage: HTMLImageElement | null;
  sparrowFrames: SparrowFrame[];
  frameImages: Partial<Record<AnimationName, HTMLImageElement[]>>;
  iconImage: HTMLImageElement | null;
  winIconImage: HTMLImageElement | null;
}

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

export async function loadCharacterAssets(
  record?: CharacterRecord | null
): Promise<LoadedCharacterAssets | null> {
  if (!record) return null;

  let spriteImage: HTMLImageElement | null = null;
  let sparrowFrames: SparrowFrame[] = [];
  let iconImage: HTMLImageElement | null = null;
  let winIconImage: HTMLImageElement | null = null;
  const frameImages: Partial<Record<AnimationName, HTMLImageElement[]>> = {};

  if (record.spriteAssetId) {
    const url = await getAssetObjectUrl(record.spriteAssetId);
    if (url) spriteImage = await loadImage(url);
  }

  if (record.iconAssetId) {
    const url = await getAssetObjectUrl(record.iconAssetId);
    if (url) iconImage = await loadImage(url);
  }

  if (record.winIconAssetId) {
    const url = await getAssetObjectUrl(record.winIconAssetId);
    if (url) winIconImage = await loadImage(url);
  }

  if (record.mode === 'sparrow' && record.xmlAssetId) {
    const xmlAsset = await getAsset(record.xmlAssetId);
    if (xmlAsset) {
      try {
        const xmlText = await xmlAsset.blob.text();
        sparrowFrames = parseSparrowXml(xmlText);
      } catch (err) {
        console.warn('Could not parse character XML:', err);
      }
    }
  }

  if (record.mode === 'frames') {
    await Promise.all(
      Object.keys(record.animations).map(async (anim) => {
        const ids = record.animations[anim]?.frameAssetIds || [];
        if (ids.length === 0) return;
        const imgs = await Promise.all(
          ids.map(async (id) => {
            const url = await getAssetObjectUrl(id);
            return url ? loadImage(url) : null;
          })
        );
        const valid = imgs.filter((x): x is HTMLImageElement => Boolean(x));
        if (valid.length > 0) frameImages[anim] = valid;
      })
    );
  }

  return {
    record,
    spriteImage,
    sparrowFrames,
    frameImages,
    iconImage,
    winIconImage,
  };
}

export interface DrawCharacterOptions {
  ctx: CanvasRenderingContext2D;
  assets: LoadedCharacterAssets | null;
  anim: AnimationName;
  animElapsedSec: number;
  x: number; // ground center X
  y: number; // ground baseline Y
  baseScale: number;
  flipX?: boolean;
  beatBounce?: number; // 0..1
  fallbackColor: string;
  label?: string;
  alpha?: number;
  forceLoop?: boolean;
}

export function drawCharacter({
  ctx,
  assets,
  anim,
  animElapsedSec,
  x,
  y,
  baseScale,
  flipX = false,
  beatBounce = 0,
  fallbackColor,
  label,
  alpha = 1,
  forceLoop,
}: DrawCharacterOptions): void {
  if (alpha <= 0.002) return;
  ctx.save();
  ctx.globalAlpha = alpha;

  const scale = baseScale * (assets?.record.scale ?? 1);
  const posX = x + (assets?.record.positionX ?? 0) * baseScale * 0.4;
  const posY = y + (assets?.record.positionY ?? 0) * baseScale * 0.4;
  const finalFlip = Boolean(assets?.record.flipX) !== flipX;

  // Fallback geometric performer silhouette (when no custom sprite sheet is loaded yet)
  if (
    !assets ||
    assets.record.mode === 'none' ||
    (assets.record.mode === 'sparrow' && (!assets.spriteImage || assets.sparrowFrames.length === 0)) ||
    (assets.record.mode === 'grid' && !assets.spriteImage) ||
    (assets.record.mode === 'frames' && Object.keys(assets.frameImages).length === 0)
  ) {
    const fallbackAnimCfg = assets?.record.animations[anim];
    const fallbackOffX = (fallbackAnimCfg?.offsetX || 0) * scale * 0.55;
    const fallbackOffY = (fallbackAnimCfg?.offsetY || 0) * scale * 0.55;
    drawPlaceholderPerformer(
      ctx,
      posX - (finalFlip ? -fallbackOffX : fallbackOffX),
      posY - fallbackOffY,
      scale,
      anim,
      beatBounce,
      fallbackColor,
      finalFlip,
      label
    );
    ctx.restore();
    return;
  }

  const record = assets.record;
  const animCfg = record.animations[anim] || record.animations.idle;
  const fps = Math.max(1, animCfg?.fps || 24);
  const loop = forceLoop !== undefined ? forceLoop : Boolean(animCfg?.loop);
  const holdTimeoutSec = Math.max(0, (animCfg?.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS) / 1000);

  const pickFrameIndex = (frameCount: number): number => {
    if (frameCount <= 1) return 0;
    const clipSec = frameCount / fps;
    if (!loop) {
      return Math.min(frameCount - 1, Math.floor(animElapsedSec * fps));
    }
    if (holdTimeoutSec > 0) {
      const cycleSec = clipSec + holdTimeoutSec;
      const t = animElapsedSec % cycleSec;
      if (t >= clipSec) return frameCount - 1;
      return Math.min(frameCount - 1, Math.floor(t * fps));
    }
    return Math.floor(animElapsedSec * fps) % frameCount;
  };

  ctx.translate(posX, posY);
  if (finalFlip) ctx.scale(-1, 1);

  const squashX = 1 + beatBounce * 0.035;
  const squashY = 1 - beatBounce * 0.045;
  ctx.scale(squashX, squashY);

  const offX = (animCfg?.offsetX || 0) * scale * 0.55;
  const offY = (animCfg?.offsetY || 0) * scale * 0.55;

  if (record.mode === 'sparrow' && assets.spriteImage && assets.sparrowFrames.length > 0) {
    let frames = getCachedFramesForAnimation(assets.sparrowFrames, animCfg);
    if (frames.length === 0) {
      frames = getCachedFramesForAnimation(assets.sparrowFrames, record.animations.idle);
    }
    if (frames.length === 0) {
      frames = assets.sparrowFrames.slice(0, 1);
    }
    const idx = pickFrameIndex(frames.length);
    const f = frames[idx];

    const fw = f.frameWidth || f.width;
    const fh = f.frameHeight || f.height;
    const drawScale = scale * 0.55;

    ctx.save();
    ctx.translate(-offX, -offY);
    if (f.rotated) {
      // Rotated 90deg CCW in TexturePacker / Sparrow atlas
      const destX = (-fw / 2 - f.frameX) * drawScale;
      const destY = (-fh - f.frameY) * drawScale;
      ctx.translate(destX, destY + f.width * drawScale);
      ctx.rotate(-Math.PI / 2);
      ctx.drawImage(
        assets.spriteImage,
        f.x,
        f.y,
        f.width,
        f.height,
        0,
        0,
        f.width * drawScale,
        f.height * drawScale
      );
    } else {
      const destX = (-fw / 2 - f.frameX) * drawScale;
      const destY = (-fh - f.frameY) * drawScale;
      ctx.drawImage(
        assets.spriteImage,
        f.x,
        f.y,
        f.width,
        f.height,
        destX,
        destY,
        f.width * drawScale,
        f.height * drawScale
      );
    }
    ctx.restore();
    ctx.restore();
    return;
  }

  if (record.mode === 'grid' && assets.spriteImage) {
    const cols = Math.max(1, record.gridCols || 1);
    const rows = Math.max(1, record.gridRows || 1);
    const cellW = assets.spriteImage.width / cols;
    const cellH = assets.spriteImage.height / rows;
    const indices =
      animCfg?.gridFrames && animCfg.gridFrames.length > 0
        ? animCfg.gridFrames
        : record.animations.idle?.gridFrames?.length
          ? record.animations.idle.gridFrames
          : [0];
    const frameIdx = indices[pickFrameIndex(indices.length)] || 0;
    const col = frameIdx % cols;
    const row = Math.floor(frameIdx / cols) % rows;

    const targetH = 260 * scale;
    const ratio = cellW / Math.max(1, cellH);
    const drawW = targetH * ratio;

    ctx.drawImage(
      assets.spriteImage,
      col * cellW,
      row * cellH,
      cellW,
      cellH,
      -drawW / 2 - offX,
      -targetH - offY,
      drawW,
      targetH
    );
    ctx.restore();
    return;
  }

  if (record.mode === 'frames') {
    const imgs = assets.frameImages[anim] || assets.frameImages.idle || [];
    if (imgs.length > 0) {
      const img = imgs[pickFrameIndex(imgs.length)];
      const targetH = 260 * scale;
      const ratio = img.width / Math.max(1, img.height);
      const drawW = targetH * ratio;
      ctx.drawImage(img, -drawW / 2 - offX, -targetH - offY, drawW, targetH);
    }
  }

  ctx.restore();
}

function drawPlaceholderPerformer(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  anim: AnimationName,
  beatBounce: number,
  color: string,
  flipX: boolean,
  label?: string
): void {
  const isMiss = anim.endsWith('miss');
  let leanX = 0;
  let liftY = 0;
  let tilt = 0;

  if (anim.startsWith('singLEFT')) {
    leanX = -26 * scale;
    tilt = -0.14;
  } else if (anim.startsWith('singRIGHT')) {
    leanX = 26 * scale;
    tilt = 0.14;
  } else if (anim.startsWith('singUP')) {
    liftY = -22 * scale;
  } else if (anim.startsWith('singDOWN')) {
    liftY = 20 * scale;
  }

  const bounceY = beatBounce * 10 * scale;
  const bodyColor = isMiss ? '#64748b' : color;

  ctx.save();
  ctx.translate(x, y);

  // Subtle floor shadow
  ctx.fillStyle = 'rgba(0,0,0,0.42)';
  ctx.beginPath();
  ctx.ellipse(0, 0, 56 * scale, 12 * scale, 0, 0, Math.PI * 2);
  ctx.fill();

  if (flipX) ctx.scale(-1, 1);

  ctx.translate(leanX, liftY + bounceY);
  ctx.rotate(tilt);

  // Stylized microphone stand / body silhouette
  ctx.fillStyle = '#1b1f2a';
  ctx.strokeStyle = bodyColor;
  ctx.lineWidth = Math.max(2, 3 * scale);

  // Torso
  ctx.beginPath();
  ctx.roundRect(-34 * scale, -138 * scale, 68 * scale, 96 * scale, 18 * scale);
  ctx.fill();
  ctx.stroke();

  // Legs
  ctx.fillStyle = '#151822';
  ctx.beginPath();
  ctx.roundRect(-28 * scale, -44 * scale, 20 * scale, 44 * scale, 8 * scale);
  ctx.roundRect(8 * scale, -44 * scale, 20 * scale, 44 * scale, 8 * scale);
  ctx.fill();

  // Head
  ctx.fillStyle = '#222634';
  ctx.beginPath();
  ctx.arc(0, -172 * scale, 30 * scale, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Visor / eyes
  ctx.fillStyle = bodyColor;
  ctx.beginPath();
  ctx.roundRect(-16 * scale, -178 * scale, 32 * scale, 10 * scale, 5 * scale);
  ctx.fill();

  // Mic accent
  ctx.fillStyle = '#e5e7eb';
  ctx.beginPath();
  ctx.arc(42 * scale, -120 * scale, 8 * scale, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = bodyColor;
  ctx.fillRect(38 * scale, -112 * scale, 8 * scale, 26 * scale);

  ctx.restore();

  if (label) {
    ctx.save();
    ctx.font = `500 ${Math.max(10, 12 * scale)}px "DM Sans", sans-serif`;
    ctx.fillStyle = 'rgba(242,244,248,0.55)';
    ctx.textAlign = 'center';
    ctx.fillText(label, x, y + 22 * scale);
    ctx.restore();
  }
}

export function drawArrowShape(
  ctx: CanvasRenderingContext2D,
  lane: 0 | 1 | 2 | 3,
  cx: number,
  cy: number,
  size: number,
  fill: string,
  stroke: string,
  lineWidth = 2.5
): void {
  const half = size * 0.44;
  ctx.save();
  ctx.translate(cx, cy);

  // Base orientation points RIGHT (lane 3)
  const angles: Record<0 | 1 | 2 | 3, number> = {
    0: Math.PI,
    1: Math.PI / 2,
    2: -Math.PI / 2,
    3: 0,
  };
  ctx.rotate(angles[lane]);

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
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = stroke;
  ctx.lineJoin = 'round';
  ctx.stroke();

  ctx.restore();
}
