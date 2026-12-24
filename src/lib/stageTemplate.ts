import { StageRecord } from '../types/fnf';

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface StageBgRect {
  drawX: number;
  drawY: number;
  drawW: number;
  drawH: number;
  scaleXFromImg: number;
  scaleYFromImg: number;
}

export function slugifyStageName(value: string): string {
  return (
    value
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'stage'
  );
}

/**
 * Measures the natural pixel width & height of an image Blob in the browser.
 */
export async function measureImageBlob(blob: Blob): Promise<ImageDimensions | null> {
  if (typeof Image === 'undefined' || typeof URL === 'undefined') return null;
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise<ImageDimensions | null>((resolve) => {
      const img = new Image();
      img.onload = () => {
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          resolve({ width: img.naturalWidth, height: img.naturalHeight });
        } else {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Computes exact draw rectangle & image scale multipliers for a stage background
 * inside a target viewport (`viewW` x `viewH`), ensuring strict aspect ratio preservation (no stretching).
 */
export function computeStageBgRect(
  dims: ImageDimensions | null | undefined,
  viewW: number,
  viewH: number,
  stage?: Partial<StageRecord> | null
): StageBgRect {
  const imgW = Math.max(1, dims?.width || 1280);
  const imgH = Math.max(1, dims?.height || 720);
  const safeViewW = Math.max(1, viewW);
  const safeViewH = Math.max(1, viewH);

  const imgAspect = imgW / imgH;
  const viewAspect = safeViewW / safeViewH;
  const fitMode = stage?.bgFitMode || 'cover';

  let baseW = safeViewW;
  let baseH = safeViewH;
  if (fitMode === 'stretch') {
    baseW = safeViewW;
    baseH = safeViewH;
  } else if (fitMode === 'contain') {
    if (viewAspect > imgAspect) {
      baseH = safeViewH;
      baseW = safeViewH * imgAspect;
    } else {
      baseW = safeViewW;
      baseH = safeViewW / imgAspect;
    }
  } else {
    // 'cover' (default) - fill viewport while preserving aspect ratio
    if (viewAspect > imgAspect) {
      baseW = safeViewW;
      baseH = safeViewW / imgAspect;
    } else {
      baseH = safeViewH;
      baseW = safeViewH * imgAspect;
    }
  }

  // Strictly uniform scale to prevent any non-uniform distortion or stretching
  const userScale = Number.isFinite(stage?.bgScaleX)
    ? Math.max(0.15, Math.min(5, stage!.bgScaleX!))
    : Number.isFinite(stage?.bgScaleY)
      ? Math.max(0.15, Math.min(5, stage!.bgScaleY!))
      : 1;

  const drawW = baseW * userScale;
  const drawH = fitMode === 'stretch' ? baseH * (Number.isFinite(stage?.bgScaleY) ? stage!.bgScaleY! : userScale) : baseH * userScale;

  const offX = (Number.isFinite(stage?.bgOffsetX) ? stage!.bgOffsetX! : 0) * (safeViewW / 1280);
  const offY = (Number.isFinite(stage?.bgOffsetY) ? stage!.bgOffsetY! : 0) * (safeViewH / 720);
  const drawX = (safeViewW - drawW) / 2 + offX;
  const drawY = (safeViewH - drawH) / 2 + offY;

  const finalScale = drawW / imgW;

  return {
    drawX,
    drawY,
    drawW,
    drawH,
    scaleXFromImg: finalScale,
    scaleYFromImg: fitMode === 'stretch' ? drawH / imgH : finalScale,
  };
}

/**
 * Computes balanced ChartStage framing ratios tailored to an image's aspect ratio.
 */
export function computeStageLayoutFromImage(dims: ImageDimensions | null): {
  cameraZoom: number;
  floorYRatio: number;
  playerXRatio: number;
  playerYRatio: number;
  opponentXRatio: number;
  opponentYRatio: number;
  gfXRatio: number;
  gfYRatio: number;
} {
  const aspect = dims && dims.height > 0 ? dims.width / dims.height : 16 / 9;

  let cameraZoom = 1;
  if (aspect > 2.2) {
    cameraZoom = 0.9;
  } else if (aspect < 1.2) {
    cameraZoom = 1.05;
  }

  const spread = aspect > 2.0 ? 0.24 : aspect < 1.3 ? 0.2 : 0.22;
  const floorYRatio = aspect < 1.2 ? 0.8 : 0.84;

  return {
    cameraZoom,
    floorYRatio,
    opponentXRatio: Number((0.5 - spread).toFixed(3)),
    opponentYRatio: floorYRatio,
    playerXRatio: Number((0.5 + spread).toFixed(3)),
    playerYRatio: floorYRatio,
    gfXRatio: 0.5,
    gfYRatio: Number((floorYRatio - 0.06).toFixed(3)),
  };
}

/**
 * Generates a Psych Engine compatible stage `.json` fitted to stage dimensions and camera settings.
 */
export function buildStageTemplateJson(
  stage: StageRecord,
  dims: ImageDimensions | null
): string {
  const rect = computeStageBgRect(dims, 1280, 720, stage);
  const worldW = Math.round(rect.drawW);
  const worldH = Math.round(rect.drawH);

  const gfX = Math.round((stage.gfXRatio ?? 0.5) * 1280 - 200);
  const gfY = Math.round((stage.gfYRatio ?? 0.78) * 720 - 520);
  const oppX = Math.round(stage.opponentXRatio * 1280 - 180);
  const oppY = Math.round(stage.opponentYRatio * 720 - 560);
  const bfX = Math.round(stage.playerXRatio * 1280 - 180);
  const bfY = Math.round(stage.playerYRatio * 720 - 460);

  const camBf = stage.cameraPlayer || [0, 0];
  const camOpp = stage.cameraOpponent || [0, 0];
  const camGf = stage.cameraGf || [0, 0];
  const camSpeed = Number.isFinite(stage.cameraSpeed) ? Number(stage.cameraSpeed!.toFixed(2)) : 1;

  const payload = {
    directory: '',
    defaultZoom: Number((stage.cameraZoom || 1).toFixed(2)),
    isPixelStage: false,
    stageSize: [worldW, worldH],
    boyfriend: [bfX, bfY],
    girlfriend: [gfX, gfY],
    opponent: [oppX, oppY],
    hide_girlfriend: false,
    camera_boyfriend: [Math.round(camBf[0]), Math.round(camBf[1])],
    camera_opponent: [Math.round(camOpp[0]), Math.round(camOpp[1])],
    camera_girlfriend: [Math.round(camGf[0]), Math.round(camGf[1])],
    camera_speed: camSpeed,
  };

  return JSON.stringify(payload, null, 2);
}

/**
 * Generates a Psych Engine compatible stage `.lua` with correct aspect-ratio preserving scale and camera settings.
 */
export function buildStageTemplateLua(
  stage: StageRecord,
  dims: ImageDimensions | null
): string {
  const stageSlug = slugifyStageName(stage.name);
  const rawFile = stage.bgFileName || `${stageSlug}.png`;
  const imgStem = rawFile.replace(/\.(png|jpg|jpeg|webp)$/i, '');
  const w = dims?.width || 1280;
  const h = dims?.height || 720;

  const rect = computeStageBgRect({ width: w, height: h }, 1280, 720, stage);
  const posX = Math.round(rect.drawX);
  const posY = Math.round(rect.drawY);
  const scaleVal = Number(rect.scaleXFromImg.toFixed(3));
  const zoom = Number((stage.cameraZoom || 1).toFixed(2));
  const camSpeed = Number((stage.cameraSpeed ?? 1).toFixed(2));
  const camX = Math.round(stage.cameraX ?? 0);
  const camY = Math.round(stage.cameraY ?? 0);
  const camBf = stage.cameraPlayer || [0, 0];
  const camOpp = stage.cameraOpponent || [0, 0];
  const camGf = stage.cameraGf || [0, 0];

  return `-- ChartStage Stage: "${stage.name}" (${w}x${h})
function onCreate()
\tsetProperty('defaultCamZoom', ${zoom})
\tsetProperty('cameraSpeed', ${camSpeed})
\tsetProperty('stageCameraX', ${camX})
\tsetProperty('stageCameraY', ${camY})
\tsetProperty('boyfriendCameraOffset[0]', ${Math.round(camBf[0])})
\tsetProperty('boyfriendCameraOffset[1]', ${Math.round(camBf[1])})
\tsetProperty('opponentCameraOffset[0]', ${Math.round(camOpp[0])})
\tsetProperty('opponentCameraOffset[1]', ${Math.round(camOpp[1])})
\tsetProperty('girlfriendCameraOffset[0]', ${Math.round(camGf[0])})
\tsetProperty('girlfriendCameraOffset[1]', ${Math.round(camGf[1])})

\tmakeLuaSprite('stageBg', 'stages/${imgStem}', ${posX}, ${posY})
\tsetScrollFactor('stageBg', 1.0, 1.0)
\tscaleObject('stageBg', ${scaleVal}, ${scaleVal})
\taddLuaSprite('stageBg', false)
end
`;
}

const STAGE_CONFIG_START = '-- [ChartStage Stage Config]';
const STAGE_CONFIG_END = '-- [/ChartStage Stage Config]';

/**
 * Syncs stage scale, offset, and camera changes into an existing or newly generated stage `.lua` script.
 */
export function syncStageSettingsToLua(
  existingLua: string | undefined,
  stage: StageRecord,
  dims: ImageDimensions | null
): string {
  const trimmed = (existingLua || '').trim();
  if (
    !trimmed ||
    /^--\s*(Auto-generated stage template|ChartStage Stage)/m.test(trimmed)
  ) {
    return buildStageTemplateLua(stage, dims);
  }

  const w = dims?.width || 1280;
  const h = dims?.height || 720;
  const rect = computeStageBgRect({ width: w, height: h }, 1280, 720, stage);
  const posX = Math.round(rect.drawX);
  const posY = Math.round(rect.drawY);
  const scaleVal = Number(rect.scaleXFromImg.toFixed(3));
  const zoom = Number((stage.cameraZoom || 1).toFixed(2));
  const camSpeed = Number((stage.cameraSpeed ?? 1).toFixed(2));
  const camX = Math.round(stage.cameraX ?? 0);
  const camY = Math.round(stage.cameraY ?? 0);
  const camBf = stage.cameraPlayer || [0, 0];
  const camOpp = stage.cameraOpponent || [0, 0];
  const camGf = stage.cameraGf || [0, 0];

  let next = trimmed.replace(
    /\n?function onCreatePost\(\)\s*\n?\s*-- \[ChartStage Stage Config\][\s\S]*?-- \[\/ChartStage Stage Config\]\s*\n?end\s*/g,
    '\n'
  );
  next = next.replace(
    /\n?\s*-- \[ChartStage Stage Config\][\s\S]*?-- \[\/ChartStage Stage Config\]\s*/g,
    '\n'
  );

  if (/setProperty\(\s*['"]defaultCamZoom['"]\s*,\s*[-+\d.]+\s*\)/i.test(next)) {
    next = next.replace(
      /setProperty\(\s*(['"])defaultCamZoom\1\s*,\s*[-+\d.]+\s*\)/i,
      `setProperty('defaultCamZoom', ${zoom})`
    );
  }

  const stageSlug = slugifyStageName(stage.name);
  const imgStem = (stage.bgFileName || `${stageSlug}.png`)
    .replace(/\.(png|jpg|jpeg|webp)$/i, '')
    .toLowerCase();
  let matchedBgTag: string | null = null;
  const spriteMatches = Array.from(
    next.matchAll(/make(?:Animated)?LuaSprite\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]/gi)
  );
  for (const m of spriteMatches) {
    const tag = m[1];
    const pathLower = m[2].toLowerCase();
    if (
      tag.toLowerCase() === 'stagebg' ||
      (imgStem && (pathLower.endsWith(`/${imgStem}`) || pathLower === imgStem))
    ) {
      matchedBgTag = tag;
      break;
    }
  }
  if (!matchedBgTag && spriteMatches.length > 0) {
    matchedBgTag = spriteMatches[0][1];
  }

  const hasCustomTransform =
    Math.abs((stage.bgScaleX ?? 1) - 1) > 0.005 ||
    Math.abs(stage.bgOffsetX ?? 0) > 0.5 ||
    Math.abs(stage.bgOffsetY ?? 0) > 0.5 ||
    (stage.bgFitMode && stage.bgFitMode !== 'cover');

  if (matchedBgTag && matchedBgTag.toLowerCase() === 'stagebg') {
    next = next.replace(
      /makeLuaSprite\(\s*(['"])stageBg\1\s*,\s*(['"][^'"]+['"])\s*,\s*[-+\d.]+\s*,\s*[-+\d.]+\s*\)/i,
      `makeLuaSprite('stageBg', $2, ${posX}, ${posY})`
    );
    next = next.replace(
      /scaleObject\(\s*(['"])stageBg\1\s*,\s*[-+\d.]+\s*,\s*[-+\d.]+\s*\)/i,
      `scaleObject('stageBg', ${scaleVal}, ${scaleVal})`
    );
  }

  const lines = [
    STAGE_CONFIG_START,
    `\tsetProperty('defaultCamZoom', ${zoom})`,
    `\tsetProperty('cameraSpeed', ${camSpeed})`,
    `\tsetProperty('stageCameraX', ${camX})`,
    `\tsetProperty('stageCameraY', ${camY})`,
    `\tsetProperty('boyfriendCameraOffset[0]', ${Math.round(camBf[0])})`,
    `\tsetProperty('boyfriendCameraOffset[1]', ${Math.round(camBf[1])})`,
    `\tsetProperty('opponentCameraOffset[0]', ${Math.round(camOpp[0])})`,
    `\tsetProperty('opponentCameraOffset[1]', ${Math.round(camOpp[1])})`,
    `\tsetProperty('girlfriendCameraOffset[0]', ${Math.round(camGf[0])})`,
    `\tsetProperty('girlfriendCameraOffset[1]', ${Math.round(camGf[1])})`,
  ];

  if (hasCustomTransform && matchedBgTag && matchedBgTag.toLowerCase() !== 'stagebg') {
    lines.push(
      `\tsetProperty('${matchedBgTag}.x', ${posX})`,
      `\tsetProperty('${matchedBgTag}.y', ${posY})`,
      `\tscaleObject('${matchedBgTag}', ${scaleVal}, ${scaleVal})`
    );
  }

  lines.push(STAGE_CONFIG_END);
  const block = lines.join('\n');

  if (/function\s+onCreatePost\s*\(/i.test(next)) {
    next = next.replace(/(function\s+onCreatePost\s*\([^)]*\)\s*\n?)/i, `$1${block}\n`);
  } else {
    next = `${next.trimEnd()}\n\nfunction onCreatePost()\n${block}\nend\n`;
  }

  return next;
}
