import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  DialogueCharacterRecord,
  ModImageRecord,
  SparrowFrame,
} from '../types/fnf';
import { parseSparrowXml } from '../lib/fnfParser';
import { getAsset, getAssetObjectUrl } from '../lib/storage';
import { resolveDialoguePortrait } from '../lib/dialogueHelper';

interface DialogueStageViewProps {
  portraitName: string;
  expression: string;
  text: string;
  boxState?: string;
  boxType?: 'normal' | 'pixel';
  isTalking?: boolean;
  customCharacters?: DialogueCharacterRecord[];
  modImages?: ModImageRecord[];
  stageBgUrl?: string | null;
  showSpeechBubble?: boolean;
  showGuides?: boolean;
  draggablePortrait?: boolean;
  onPortraitPositionChange?: (pos: [number, number]) => void;
  onAdvance?: () => void;
  onSkip?: () => void;
  footerLeft?: React.ReactNode;
  footerRight?: React.ReactNode;
  /** Used in full-screen gameplay overlay so the live stage canvas shows through */
  transparentStage?: boolean;
  /** Optional explicit override record (e.g. while editing unsaved draft in Portrait Editor) */
  overrideCharacter?: DialogueCharacterRecord | null;
  /** Force previewing loop vs idle animation */
  forceLoop?: boolean;
  className?: string;
}

const VIRTUAL_W = 1280;
const VIRTUAL_H = 720;

const ANCHOR_BY_POS: Record<'left' | 'center' | 'right', { x: number; y: number }> = {
  left: { x: 280, y: 410 },
  center: { x: 640, y: 400 },
  right: { x: 1000, y: 410 },
};

function findMatchingFrames(frames: SparrowFrame[], prefix: string): SparrowFrame[] {
  if (!frames.length || !prefix.trim()) return [];
  const lower = prefix.trim().toLowerCase();
  const exactPrefix = frames.filter((f) => f.name.toLowerCase().startsWith(lower));
  if (exactPrefix.length > 0) return exactPrefix;
  const loose = frames.filter((f) => f.name.toLowerCase().includes(lower));
  return loose;
}

export const DialogueStageView: React.FC<DialogueStageViewProps> = ({
  portraitName,
  expression,
  text,
  boxState = 'normal',
  boxType = 'normal',
  isTalking = false,
  customCharacters,
  modImages,
  stageBgUrl,
  showSpeechBubble = true,
  showGuides = false,
  draggablePortrait = false,
  onPortraitPositionChange,
  onAdvance,
  onSkip,
  footerLeft,
  footerRight,
  transparentStage = false,
  overrideCharacter = null,
  forceLoop,
  className = '',
}) => {
  const outerRef = useRef<HTMLDivElement | null>(null);
  const portraitCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{
    startClientX: number;
    startClientY: number;
    origPos: [number, number];
  } | null>(null);

  const [scale, setScale] = useState(0.6);
  const [isCompactPortrait, setIsCompactPortrait] = useState(false);
  const [loadedSheet, setLoadedSheet] = useState<{
    key: string;
    img: HTMLImageElement;
    frames: SparrowFrame[];
  } | null>(null);

  const resolvedChar = useMemo(() => {
    if (overrideCharacter) {
      return {
        ...overrideCharacter,
        accentColor: '#ff4655',
      };
    }
    return resolveDialoguePortrait(portraitName, customCharacters);
  }, [overrideCharacter, portraitName, customCharacters]);

  const effectiveBoxState = boxState === 'center' ? 'center' : boxState === 'angry' ? 'angry' : 'normal';
  const isAngry = effectiveBoxState === 'angry';
  const isPixel = boxType === 'pixel';
  const dialoguePos: 'left' | 'center' | 'right' =
    effectiveBoxState === 'center' && !overrideCharacter
      ? 'center'
      : resolvedChar.dialogue_pos || 'left';

  const activeAnim = useMemo(() => {
    const exprLower = (expression || '').trim().toLowerCase();
    return (
      resolvedChar.animations.find((a) => a.anim.trim().toLowerCase() === exprLower) ||
      resolvedChar.animations[0] || {
        anim: expression || 'talk',
        loop_name: '',
        idle_name: '',
        loop_offsets: [0, 0] as [number, number],
        idle_offsets: [0, 0] as [number, number],
      }
    );
  }, [resolvedChar, expression]);

  const playLoop = forceLoop !== undefined ? forceLoop : isTalking;

  // Match sprite + XML asset IDs either directly from the character record or from modImages
  const assetMatch = useMemo(() => {
    if (resolvedChar.spriteAssetId) {
      return {
        spriteAssetId: resolvedChar.spriteAssetId,
        xmlAssetId: resolvedChar.xmlAssetId,
      };
    }
    if (!modImages || modImages.length === 0) return null;
    const imgKey = (resolvedChar.image || resolvedChar.name || '')
      .toLowerCase()
      .replace(/\\/g, '/')
      .replace(/^images\//, '')
      .replace(/\.(png|jpg|jpeg|webp)$/i, '');
    const stem = imgKey.split('/').pop() || imgKey;
    if (!stem) return null;

    const match = modImages.find((im) => {
      const imStem = im.fileName.replace(/\.[^.]+$/, '').toLowerCase();
      const imPath = im.path.replace(/\\/g, '/').replace(/^images\//, '').replace(/\.[^.]+$/, '').toLowerCase();
      const imName = im.name.toLowerCase();
      return (
        imPath === imgKey ||
        imPath === `dialogue/${stem}` ||
        imPath === `dialogues/${stem}` ||
        imStem === stem ||
        imName === stem ||
        imName === `dialogue/${stem}`
      );
    });
    if (!match) return null;
    return {
      spriteAssetId: match.assetId,
      xmlAssetId: match.xmlAssetId,
    };
  }, [resolvedChar.spriteAssetId, resolvedChar.xmlAssetId, resolvedChar.image, resolvedChar.name, modImages]);

  const sheetKey = `${assetMatch?.spriteAssetId || ''}:${assetMatch?.xmlAssetId || ''}`;

  // Track responsive 16:9 scale
  useEffect(() => {
    const el = outerRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const nextScale = Math.min(rect.width / VIRTUAL_W, rect.height / VIRTUAL_H);
        setScale(nextScale);
        setIsCompactPortrait(nextScale < 0.45);
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Load Sparrow PNG + XML for portrait if available
  useEffect(() => {
    if (!assetMatch?.spriteAssetId) {
      setLoadedSheet(null);
      return;
    }
    let cancelled = false;

    const load = async () => {
      const [imgUrl, xmlAsset] = await Promise.all([
        getAssetObjectUrl(assetMatch.spriteAssetId),
        assetMatch.xmlAssetId ? getAsset(assetMatch.xmlAssetId) : Promise.resolve(undefined),
      ]);
      if (!imgUrl || cancelled) return;
      const img = await new Promise<HTMLImageElement | null>((resolve) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => resolve(null);
        el.src = imgUrl;
      });
      if (!img || cancelled) return;
      let frames: SparrowFrame[] = [];
      if (xmlAsset) {
        try {
          frames = parseSparrowXml(await xmlAsset.blob.text());
        } catch {
          frames = [];
        }
      }
      if (!cancelled) {
        setLoadedSheet({ key: sheetKey, img, frames });
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, [assetMatch?.spriteAssetId, assetMatch?.xmlAssetId, sheetKey]);

  const hasValidSheet = Boolean(loadedSheet && loadedSheet.key === sheetKey);

  // Animate Sparrow frames at 24fps on portrait canvas
  useEffect(() => {
    const canvas = portraitCanvasRef.current;
    if (!canvas || !hasValidSheet || !loadedSheet) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const animPrefix = playLoop
      ? activeAnim.loop_name || activeAnim.idle_name
      : activeAnim.idle_name || activeAnim.loop_name;
    const frames = findMatchingFrames(loadedSheet.frames, animPrefix);

    const drawFrame = (frameIdx: number) => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingEnabled = !resolvedChar.no_antialiasing;

      const anchor = ANCHOR_BY_POS[dialoguePos];
      const off = playLoop ? activeAnim.loop_offsets : activeAnim.idle_offsets;
      const drawX = anchor.x + (resolvedChar.position?.[0] ?? 0) - (off?.[0] ?? 0);
      const drawY = anchor.y + (resolvedChar.position?.[1] ?? 0) - (off?.[1] ?? 0);
      const s = Math.max(0.1, resolvedChar.scale || 1);

      if (frames.length > 0) {
        const f = frames[frameIdx % frames.length];
        const fw = f.frameWidth || f.width;
        const fh = f.frameHeight || f.height;
        const dx = f.rotated ? f.frameX : f.frameX;
        const dy = f.rotated ? f.frameY : f.frameY;

        ctx.save();
        ctx.translate(drawX, drawY);
        ctx.scale(s, s);
        if (f.rotated) {
          ctx.translate(-fw / 2 - dx + f.height / 2, -fh / 2 - dy + f.width / 2);
          ctx.rotate(-Math.PI / 2);
          ctx.drawImage(loadedSheet.img, f.x, f.y, f.width, f.height, -f.width / 2, -f.height / 2, f.width, f.height);
        } else {
          ctx.drawImage(
            loadedSheet.img,
            f.x,
            f.y,
            f.width,
            f.height,
            -fw / 2 - dx,
            -fh + fh * 0.35 - dy,
            f.width,
            f.height
          );
        }
        ctx.restore();
      } else {
        // Draw whole static portrait image scaled to fit ~320px tall
        const fitScale = Math.min(340 / Math.max(1, loadedSheet.img.naturalHeight), 360 / Math.max(1, loadedSheet.img.naturalWidth));
        const dw = loadedSheet.img.naturalWidth * fitScale * s;
        const dh = loadedSheet.img.naturalHeight * fitScale * s;
        ctx.drawImage(loadedSheet.img, drawX - dw / 2, drawY - dh * 0.7, dw, dh);
      }
    };

    if (frames.length <= 1) {
      drawFrame(0);
      return;
    }

    let frame = 0;
    drawFrame(0);
    const interval = window.setInterval(() => {
      if (playLoop) {
        frame = (frame + 1) % frames.length;
      } else {
        frame = Math.min(frame + 1, frames.length - 1);
      }
      drawFrame(frame);
    }, 1000 / 24);

    return () => window.clearInterval(interval);
  }, [
    hasValidSheet,
    loadedSheet,
    playLoop,
    activeAnim,
    resolvedChar.no_antialiasing,
    resolvedChar.position,
    resolvedChar.scale,
    dialoguePos,
  ]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggablePortrait || !onPortraitPositionChange) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      startClientX: e.clientX,
      startClientY: e.clientY,
      origPos: [resolvedChar.position?.[0] ?? 0, resolvedChar.position?.[1] ?? 0],
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current || !onPortraitPositionChange) return;
    const dx = (e.clientX - dragRef.current.startClientX) / Math.max(0.05, scale);
    const dy = (e.clientY - dragRef.current.startClientY) / Math.max(0.05, scale);
    onPortraitPositionChange([
      Math.round(dragRef.current.origPos[0] + dx),
      Math.round(dragRef.current.origPos[1] + dy),
    ]);
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const anchor = ANCHOR_BY_POS[dialoguePos];
  const fallbackX = anchor.x + (resolvedChar.position?.[0] ?? 0);
  const fallbackY = anchor.y + (resolvedChar.position?.[1] ?? 0);

  return (
    <div
      ref={outerRef}
      onClick={onAdvance}
      className={`relative aspect-video w-full overflow-hidden select-none ${
        transparentStage ? '' : 'bg-[#101218]'
      } ${onAdvance ? 'cursor-pointer' : ''} ${className}`}
    >
      {/* Scaled 1280x720 Psych Engine virtual canvas */}
      <div
        className="absolute left-1/2 top-1/2 origin-center"
        style={{
          width: VIRTUAL_W,
          height: VIRTUAL_H,
          transform: `translate(-50%, -50%) scale(${scale})`,
        }}
      >
        {/* Stage backdrop */}
        {!transparentStage && (
          <>
            {stageBgUrl ? (
              <img
                src={stageBgUrl}
                alt="Stage background preview"
                referrerPolicy="no-referrer"
                className="absolute inset-0 w-full h-full object-cover opacity-40"
              />
            ) : (
              <div
                className="absolute inset-0"
                style={{
                  background:
                    'radial-gradient(circle at 50% 35%, #232736 0%, #141720 65%, #0c0e14 100%)',
                }}
              />
            )}
            <div className="absolute inset-0 bg-white/10" />
          </>
        )}

        {/* Psych Engine white fade tint overlay behind dialogue */}
        {transparentStage && <div className="absolute inset-0 bg-white/20" />}

        {/* Optional origin & third guides in Portrait Editor */}
        {showGuides && (
          <div className="absolute inset-0 pointer-events-none">
            <div
              className="absolute inset-0 opacity-20"
              style={{
                backgroundImage:
                  'linear-gradient(to right, rgba(255,255,255,0.25) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.25) 1px, transparent 1px)',
                backgroundSize: '80px 80px',
              }}
            />
            <div
              className="absolute w-0.5 bg-[#06b6d4]/70"
              style={{ left: anchor.x, top: 0, bottom: 0 }}
            />
            <div
              className="absolute h-0.5 bg-[#06b6d4]/70"
              style={{ top: anchor.y, left: 0, right: 0 }}
            />
          </div>
        )}

        {/* Animated Sparrow Portrait Layer */}
        {hasValidSheet && (
          <canvas
            ref={portraitCanvasRef}
            width={VIRTUAL_W}
            height={VIRTUAL_H}
            className="absolute inset-0 w-full h-full pointer-events-none"
            style={{
              imageRendering: resolvedChar.no_antialiasing ? 'pixelated' : 'auto',
            }}
          />
        )}

        {/* Stylish Silhouette Fallback Portrait when no spritesheet PNG is attached */}
        {!hasValidSheet && (
          <div
            className="absolute pointer-events-none flex flex-col items-center justify-end"
            style={{
              left: fallbackX,
              top: fallbackY,
              width: 260,
              height: 320,
              transform: `translate(-50%, -65%) scale(${Math.max(0.25, resolvedChar.scale || 1)})`,
            }}
          >
            <svg
              viewBox="0 0 220 260"
              className={`w-full h-full drop-shadow-[0_12px_24px_rgba(0,0,0,0.45)] ${
                dialoguePos === 'left' ? '-scale-x-100' : ''
              }`}
              aria-hidden="true"
            >
              {/* Stylized bust silhouette */}
              <path
                d="M42 258 C42 185, 68 158, 110 158 C152 158, 178 185, 178 258 Z"
                fill="#1d2230"
                stroke={resolvedChar.accentColor}
                strokeWidth="5"
              />
              <circle
                cx="110"
                cy="104"
                r="54"
                fill="#262c3e"
                stroke={resolvedChar.accentColor}
                strokeWidth="5"
              />
              {/* Expressive cap/hair silhouette hint */}
              {(resolvedChar.name.toLowerCase() === 'bf' || resolvedChar.name.toLowerCase() === 'boyfriend') && (
                <path
                  d="M52 92 C60 44, 152 38, 166 88 L192 98 C176 106, 154 102, 146 92 Z"
                  fill="#ef4444"
                  stroke="#0b0d12"
                  strokeWidth="4"
                />
              )}
              {resolvedChar.name.toLowerCase() === 'dad' && (
                <path
                  d="M64 68 L84 36 L108 58 L128 32 L152 68 C134 62, 84 62, 64 68 Z"
                  fill="#7e22ce"
                  stroke="#0b0d12"
                  strokeWidth="4"
                />
              )}
              {resolvedChar.name.toLowerCase() === 'gf' && (
                <path
                  d="M50 112 C46 58, 174 58, 170 112 L182 178 C158 170, 146 150, 146 122 C130 120, 90 120, 74 122 C74 150, 62 170, 38 178 Z"
                  fill="#991b1b"
                  stroke="#0b0d12"
                  strokeWidth="4"
                />
              )}
              {/* Eyes / expression */}
              <g fill="#f8fafc">
                {isAngry || expression.toLowerCase().includes('angry') || expression.toLowerCase().includes('pissed') ? (
                  <>
                    <path d="M84 98 L102 106 L98 112 L84 106 Z" />
                    <path d="M136 98 L118 106 L122 112 L136 106 Z" />
                  </>
                ) : (
                  <>
                    <ellipse cx="94" cy="104" rx="7" ry="10" />
                    <ellipse cx="126" cy="104" rx="7" ry="10" />
                  </>
                )}
              </g>
              {/* Mouth animating when talking */}
              {playLoop ? (
                <ellipse cx="110" cy="130" rx="14" ry="10" fill="#0b0d12" stroke="#f8fafc" strokeWidth="2.5" />
              ) : (
                <path d="M96 128 Q110 138 124 128" fill="none" stroke="#f8fafc" strokeWidth="4" strokeLinecap="round" />
              )}
            </svg>
            <div className="absolute bottom-6 px-3 py-1 rounded bg-[#0d0e12]/90 border border-[#373c4b] text-[#f2f4f8] text-sm font-mono font-bold tracking-wide">
              {resolvedChar.name} · {activeAnim.anim}
            </div>
          </div>
        )}

        {/* Draggable handle in Portrait Editor */}
        {draggablePortrait && (
          <div
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className="absolute border-2 border-dashed border-[#06b6d4] bg-[#06b6d4]/10 hover:bg-[#06b6d4]/15 cursor-move flex items-start justify-end p-2"
            style={{
              left: fallbackX - 160,
              top: fallbackY - 230,
              width: 320,
              height: 330,
            }}
          >
            <span className="px-2 py-0.5 rounded bg-[#0d0e12]/90 text-[#06b6d4] font-mono text-xs font-semibold">
              Drag [{Math.round(resolvedChar.position?.[0] ?? 0)}, {Math.round(resolvedChar.position?.[1] ?? 0)}]
            </span>
          </div>
        )}

        {/* Authentic Psych Engine Speech Bubble (desktop/tablet/landscape scale) */}
        {showSpeechBubble && !isCompactPortrait && (
          <div
            className={`absolute left-1/2 -translate-x-1/2 bottom-10 w-[1120px] ${
              isAngry ? 'dialogue-angry-shake' : ''
            }`}
          >
            {isPixel ? (
              /* Week 6 Pixel Dialogue Box */
              <div
                className="relative px-12 py-9 bg-[#a4a4e2] border-[10px] border-[#3f2021] shadow-[0_14px_0_rgba(0,0,0,0.45)]"
                style={{ imageRendering: 'pixelated' }}
              >
                <div className="absolute inset-2 border-[4px] border-[#d3d5ff] pointer-events-none" />
                <div className="relative flex flex-col justify-between min-h-[155px]">
                  <div className="text-[36px] font-mono font-bold leading-[1.3] text-[#3f2021] drop-shadow-[3px_3px_0_#d89494] whitespace-pre-wrap break-words">
                    {text || ' '}
                    {isTalking && (
                      <span className="inline-block w-4 h-9 bg-[#3f2021] ml-1.5 align-middle animate-pulse" />
                    )}
                  </div>
                  <div className="mt-4 flex items-center justify-between text-lg font-mono font-bold text-[#3f2021]/80">
                    <span>{footerLeft ?? `${resolvedChar.name} (${activeAnim.anim})`}</span>
                    <span>{footerRight ?? 'Press Enter / Click'}</span>
                  </div>
                </div>
              </div>
            ) : (
              /* Standard Psych Engine Speech Bubble (normal / angry / center) */
              <div className="relative">
                {/* Directional tail */}
                {!isAngry && (
                  <svg
                    viewBox="0 0 90 60"
                    className={`absolute -top-[46px] w-[90px] h-[60px] z-10 pointer-events-none transition-transform duration-150 ${
                      dialoguePos === 'left'
                        ? 'left-[130px]'
                        : dialoguePos === 'right'
                          ? 'right-[130px] -scale-x-100'
                          : 'left-1/2 -translate-x-1/2'
                    }`}
                    aria-hidden="true"
                  >
                    <path d="M12 58 L28 6 L74 58 Z" fill="#ffffff" stroke="#0b0d12" strokeWidth="10" strokeLinejoin="round" />
                    <path d="M2 52 L84 52 L84 62 L2 62 Z" fill="#ffffff" />
                  </svg>
                )}

                {isAngry ? (
                  <div className="relative px-14 py-10 min-h-[210px] flex flex-col justify-between bg-[#fff1f2] border-[10px] border-[#0b0d12] rounded-[28px] shadow-[0_14px_0_#ff4655,0_24px_45px_rgba(0,0,0,0.55)]">
                    {/* Spiky accent corners */}
                    <div
                      className="absolute -top-4 left-12 px-4 py-1 bg-[#ff4655] border-[5px] border-[#0b0d12] text-white font-display text-lg font-extrabold tracking-wide uppercase -rotate-2"
                    >
                      {resolvedChar.name} · Angry
                    </div>
                    <div className="text-[40px] font-display font-extrabold leading-[1.22] text-[#111319] whitespace-pre-wrap break-words tracking-tight">
                      {text || ' '}
                      {isTalking && (
                        <span className="inline-block w-3.5 h-9 bg-[#ff4655] ml-1.5 align-middle animate-pulse" />
                      )}
                    </div>
                    <div className="mt-5 pt-3 border-t-2 border-[#0b0d12]/15 flex items-center justify-between text-lg font-mono font-bold text-[#4b5563]">
                      <span>{footerLeft ?? `${resolvedChar.name} · ${activeAnim.anim}`}</span>
                      <span>{footerRight ?? 'Enter / Click'}</span>
                    </div>
                  </div>
                ) : (
                  <div className="relative px-14 py-10 min-h-[210px] flex flex-col justify-between bg-white border-[10px] border-[#0b0d12] rounded-[36px] shadow-[0_14px_0_rgba(11,13,18,0.85),0_26px_45px_rgba(0,0,0,0.45)]">
                    <div className="text-[38px] font-display font-bold leading-[1.28] text-[#0b0d12] whitespace-pre-wrap break-words">
                      {text || ' '}
                      {isTalking && (
                        <span className="inline-block w-3 h-9 bg-[#0b0d12] ml-1.5 align-middle animate-pulse" />
                      )}
                    </div>
                    <div className="mt-5 pt-3 border-t-2 border-[#0b0d12]/10 flex items-center justify-between text-lg font-mono font-semibold text-[#64748b]">
                      <span>{footerLeft ?? `${resolvedChar.name} · ${activeAnim.anim}`}</span>
                      <span>{footerRight ?? 'Enter / Click'}</span>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Skip button overlay on wider stages */}
        {onSkip && !isCompactPortrait && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSkip();
            }}
            className="absolute top-6 right-6 z-20 min-h-[48px] px-5 py-2.5 rounded-xl bg-[#0d0e12]/90 hover:bg-[#ff4655] border-2 border-white/25 text-white text-xl font-bold tracking-wide transition-colors cursor-pointer"
          >
            Skip (Esc)
          </button>
        )}
      </div>

      {/* Crisp native-resolution mobile portrait Skip button */}
      {onSkip && isCompactPortrait && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSkip();
          }}
          className="absolute top-2.5 right-2.5 z-20 min-h-[44px] px-3.5 rounded-xl bg-[#0d0e12]/90 hover:bg-[#ff4655] border border-white/25 text-white text-xs font-bold tracking-wide transition-colors cursor-pointer"
        >
          Skip
        </button>
      )}

      {/* Readable native-resolution speech bubble for narrow mobile portrait */}
      {showSpeechBubble && isCompactPortrait && (
        <div className="absolute inset-x-2.5 bottom-2.5 z-20 pointer-events-none">
          <div
            className={`px-3.5 py-2.5 rounded-2xl border-[3px] shadow-lg ${
              isPixel
                ? 'bg-[#a4a4e2] border-[#3f2021] text-[#3f2021] rounded-none'
                : isAngry
                  ? 'bg-[#fff1f2] border-[#0b0d12] text-[#111319]'
                  : 'bg-white border-[#0b0d12] text-[#0b0d12]'
            }`}
          >
            <div className="text-[13px] font-display font-bold leading-snug whitespace-pre-wrap break-words">
              {text || ' '}
              {isTalking && (
                <span
                  className={`inline-block w-1.5 h-3.5 ml-1 align-middle animate-pulse ${
                    isPixel ? 'bg-[#3f2021]' : isAngry ? 'bg-[#ff4655]' : 'bg-[#0b0d12]'
                  }`}
                />
              )}
            </div>
            <div className="mt-1.5 pt-1 border-t border-black/10 flex items-center justify-between text-[10px] font-mono opacity-75">
              <span className="truncate">{footerLeft ?? `${resolvedChar.name} · ${activeAnim.anim}`}</span>
              <span className="shrink-0 ml-2">{footerRight ?? 'Tap to advance'}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
