import { StageRecord } from '../types/fnf';

export interface ImageDimensions {
  width: number;
  height: number;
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

  // Gently pull back camera zoom on extra-wide panoramas; keep standard 16:9 / narrower art crisp at 1.0x
  let cameraZoom = 1;
  if (aspect > 2.2) {
    cameraZoom = 0.9;
  } else if (aspect < 1.2) {
    cameraZoom = 1.05;
  }

  // Fit character spread nicely inside the stage width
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
 * Generates a Psych Engine compatible stage `.json` fitted to the stage image dimensions and character positions.
 */
export function buildStageTemplateJson(
  stage: StageRecord,
  dims: ImageDimensions | null
): string {
  const w = dims?.width || 1280;
  const h = dims?.height || 720;

  // Target Psych stage world canvas scaled to cover at least 1280×720 cleanly
  const fitScale = Math.max(1280 / Math.max(1, w), 720 / Math.max(1, h));
  const worldW = Math.round(w * fitScale);
  const worldH = Math.round(h * fitScale);

  const gfX = Math.round((stage.gfXRatio ?? 0.5) * worldW - 200);
  const gfY = Math.round((stage.gfYRatio ?? 0.78) * worldH - 520);
  const oppX = Math.round(stage.opponentXRatio * worldW - 180);
  const oppY = Math.round(stage.opponentYRatio * worldH - 560);
  const bfX = Math.round(stage.playerXRatio * worldW - 180);
  const bfY = Math.round(stage.playerYRatio * worldH - 460);

  const payload = {
    directory: '',
    defaultZoom: Number((stage.cameraZoom || 1).toFixed(2)),
    isPixelStage: false,
    boyfriend: [bfX, bfY],
    girlfriend: [gfX, gfY],
    opponent: [oppX, oppY],
    hide_girlfriend: false,
    camera_boyfriend: [0, 0],
    camera_opponent: [0, 0],
    camera_girlfriend: [0, 0],
    camera_speed: 1,
  };

  return JSON.stringify(payload, null, 2);
}

/**
 * Generates a Psych Engine compatible stage `.lua` that scales the background image to cleanly fit the camera view.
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

  // Compute scale factor so the background sprite covers a 1280×720 stage with slight bleed for camera zoom/shake
  const baseScale = Math.max(1280 / Math.max(1, w), 720 / Math.max(1, h));
  const paddedScale = Number((baseScale * 1.12).toFixed(3));
  const worldW = w * paddedScale;
  const worldH = h * paddedScale;
  const posX = Math.round((1280 - worldW) / 2);
  const posY = Math.round((720 - worldH) / 2);
  const zoom = Number((stage.cameraZoom || 1).toFixed(2));

  return `-- Auto-generated stage template for "${stage.name}" (${w}x${h})
function onCreate()
\tsetProperty('defaultCamZoom', ${zoom})

\tmakeLuaSprite('stageBg', 'stages/${imgStem}', ${posX}, ${posY})
\tsetScrollFactor('stageBg', 1.0, 1.0)
\tscaleObject('stageBg', ${paddedScale}, ${paddedScale})
\taddLuaSprite('stageBg', false)
end
`;
}
