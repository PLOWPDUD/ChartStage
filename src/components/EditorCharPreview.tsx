import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import {
  AnimationName,
  CharacterRecord,
  DEFAULT_HOLD_TIMEOUT_MS,
  FnfSongData,
  NoteLane,
  PerformanceMode,
  TimingPoint,
} from '../types/fnf';
import {
  getBpmAtTime,
  isGfDuetNoteType,
  isGfNoteType,
  isHurtNoteType,
  stepToTime,
  timeToStep,
} from '../lib/fnfParser';
import {
  drawCharacter,
  LoadedCharacterAssets,
  loadCharacterAssets,
} from '../lib/spriteRenderer';
import { getOptimalCanvasDpr } from '../lib/perf';

interface EditorCharPreviewProps {
  chart: FnfSongData;
  timing: TimingPoint[];
  currentMsRef: React.MutableRefObject<number>;
  playerChar?: CharacterRecord;
  opponentChar?: CharacterRecord;
  gfChar?: CharacterRecord;
  performanceMode?: PerformanceMode;
  onClose: () => void;
}

const LANE_SING: Record<NoteLane, AnimationName> = {
  0: 'singLEFT',
  1: 'singDOWN',
  2: 'singUP',
  3: 'singRIGHT',
};

export const EditorCharPreview: React.FC<EditorCharPreviewProps> = ({
  chart,
  timing,
  currentMsRef,
  playerChar,
  opponentChar,
  gfChar,
  performanceMode,
  onClose,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasSizeRef = useRef({ w: 0, h: 0, dpr: getOptimalCanvasDpr(performanceMode) });
  const assetsRef = useRef<{
    player: LoadedCharacterAssets | null;
    opponent: LoadedCharacterAssets | null;
    gf: LoadedCharacterAssets | null;
  }>({ player: null, opponent: null, gf: null });
  const chartRef = useRef(chart);
  const timingRef = useRef(timing);
  chartRef.current = chart;
  timingRef.current = timing;

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      loadCharacterAssets(playerChar),
      loadCharacterAssets(opponentChar),
      loadCharacterAssets(gfChar),
    ]).then(([p, o, g]) => {
      if (!cancelled) {
        assetsRef.current = { player: p, opponent: o, gf: g };
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    playerChar?.id,
    playerChar?.updatedAt,
    opponentChar?.id,
    opponentChar?.updatedAt,
    gfChar?.id,
    gfChar?.updatedAt,
  ]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    let cachedGrad: CanvasGradient | null = null;
    let cachedW = 0;
    let cachedH = 0;

    const syncSize = () => {
      const dpr = getOptimalCanvasDpr(performanceMode);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w > 0 && h > 0) {
        const targetW = Math.round(w * dpr);
        const targetH = Math.round(h * dpr);
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        canvasSizeRef.current = { w, h, dpr };
        cachedGrad = null;
      }
    };

    syncSize();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(syncSize);
      ro.observe(canvas);
    }
    window.addEventListener('resize', syncSize);

    let raf = 0;
    const render = () => {
      const cw = canvas.clientWidth;
      const ch = canvas.clientHeight;
      if (
        cw > 0 &&
        ch > 0 &&
        (cw !== canvasSizeRef.current.w || ch !== canvasSizeRef.current.h)
      ) {
        syncSize();
      }
      const { w, h } = canvasSizeRef.current;
      if (w > 0 && h > 0) {
        const ms = currentMsRef.current;
        const curTiming = timingRef.current;
        const curChart = chartRef.current;
        const bpm = getBpmAtTime(ms, curTiming);
        const stepMs = (60 / Math.max(40, bpm) / 4) * 1000;
        const curStep = timeToStep(ms, curTiming);
        const beatFloat = Math.max(0, curStep / 4);
        const curBeat = Math.floor(beatFloat);
        const beatPhase = beatFloat - curBeat;
        const beatBounce = ms >= 0 ? Math.pow(1 - beatPhase, 3) : 0;
        const beatStartMs = stepToTime(curBeat * 4, curTiming);
        const idleElapsed = Math.max(0, (ms - beatStartMs) / 1000);

        // Background
        if (!cachedGrad || cachedW !== w || cachedH !== h) {
          const grad = ctx.createRadialGradient(w / 2, h * 0.45, 10, w / 2, h * 0.5, w * 0.7);
          grad.addColorStop(0, '#1e2230');
          grad.addColorStop(1, '#0b0c10');
          cachedGrad = grad;
          cachedW = w;
          cachedH = h;
        }
        ctx.fillStyle = cachedGrad;
        ctx.fillRect(0, 0, w, h);

        ctx.strokeStyle = 'rgba(255,255,255,0.08)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, h * 0.86);
        ctx.lineTo(w, h * 0.86);
        ctx.stroke();

        // Find most recent note on each side (plus GF) within sing hold window
        const pHoldBase = Math.max(stepMs * 2.5, (assetsRef.current.player?.record.singDuration || 4) * stepMs);
        const oHoldBase = Math.max(stepMs * 2.5, (assetsRef.current.opponent?.record.singDuration || 4) * stepMs);
        const gfHoldBase = Math.max(stepMs * 2.5, (assetsRef.current.gf?.record.singDuration || 4) * stepMs);

        let pAnim: AnimationName = 'idle';
        let pElapsed = idleElapsed;
        let pLatest = -1;
        let oAnim: AnimationName = 'idle';
        let oElapsed = idleElapsed;
        let oLatest = -1;
        let gfSingAnim: AnimationName | null = null;
        let gfSingElapsed = idleElapsed;
        let gfLatest = -1;

        for (const sec of curChart.notes) {
          for (const n of sec.sectionNotes) {
            const nt = Number(n[0]);
            if (nt > ms || ms - nt > Math.max(pHoldBase, oHoldBase, gfHoldBase) + 800 + (Number(n[2]) || 0)) continue;
            const rawData = Math.floor(Number(n[1]));
            if (rawData < 0 || rawData > 7) continue;
            const noteType = typeof n[3] === 'string' ? n[3] : undefined;
            if (isHurtNoteType(noteType) || /no\s*anim/i.test(noteType || '')) continue;
            const lane = (rawData % 4) as NoteLane;
            const isPlayer = sec.mustHitSection ? rawData < 4 : rawData >= 4;
            const sustainMs = Math.max(0, Number(n[2]) || 0);
            const singName: AnimationName = /hey/i.test(noteType || '')
              ? 'hey'
              : LANE_SING[lane];
            const isGfNote = Boolean(sec.gfSection && rawData < 4) || isGfNoteType(noteType);
            const isDuet = isGfDuetNoteType(noteType);
            let gfTookOver = false;

            if (isGfNote && assetsRef.current.gf) {
              const gfCfg = assetsRef.current.gf.record.animations[singName];
              const dur = Math.max(gfHoldBase, sustainMs + stepMs * 2) + (gfCfg?.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS);
              if (ms - nt <= dur && nt >= gfLatest) {
                gfLatest = nt;
                gfSingAnim = singName;
                gfSingElapsed = Math.max(0, (ms - nt) / 1000);
              }
              if (assetsRef.current.gf.record.mode === 'none' || Boolean(gfCfg?.prefix || gfCfg?.frameAssetIds?.length || gfCfg?.gridFrames?.length)) {
                gfTookOver = true;
              }
            }

            if (gfTookOver && !isDuet) continue;

            if (isPlayer) {
              const cfg = assetsRef.current.player?.record.animations[singName];
              const dur = Math.max(pHoldBase, sustainMs + stepMs * 2) + (cfg?.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS);
              if (ms - nt <= dur && nt >= pLatest) {
                pLatest = nt;
                pAnim = singName;
                pElapsed = Math.max(0, (ms - nt) / 1000);
              }
            } else {
              const cfg = assetsRef.current.opponent?.record.animations[singName];
              const dur = Math.max(oHoldBase, sustainMs + stepMs * 2) + (cfg?.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS);
              if (ms - nt <= dur && nt >= oLatest) {
                oLatest = nt;
                oAnim = singName;
                oElapsed = Math.max(0, (ms - nt) / 1000);
              }
            }
          }
        }

        const baseScale = Math.min(w / 460, h / 250) * 0.92;
        if (assetsRef.current.gf) {
          const gfAnims = assetsRef.current.gf.record.animations;
          const gfAnim: AnimationName =
            gfSingAnim ||
            (gfAnims['danceLeft'] && gfAnims['danceRight']
              ? curBeat % 2 === 0
                ? 'danceLeft'
                : 'danceRight'
              : 'idle');
          drawCharacter({
            ctx,
            assets: assetsRef.current.gf,
            anim: gfAnim,
            animElapsedSec: gfSingAnim ? gfSingElapsed : idleElapsed,
            x: w * 0.5,
            y: h * 0.82,
            baseScale: baseScale * 0.78,
            flipX: false,
            beatBounce,
            fallbackColor: assetsRef.current.gf.record.healthColor || '#ec4899',
            label: 'GF',
          });
        }

        drawCharacter({
          ctx,
          assets: assetsRef.current.opponent,
          anim: oAnim,
          animElapsedSec: oElapsed,
          x: w * 0.25,
          y: h * 0.86,
          baseScale,
          flipX: false,
          beatBounce,
          fallbackColor: opponentChar?.healthColor || '#a855f7',
          label: opponentChar?.name || 'Opp',
        });

        drawCharacter({
          ctx,
          assets: assetsRef.current.player,
          anim: pAnim,
          animElapsedSec: pElapsed,
          x: w * 0.75,
          y: h * 0.86,
          baseScale,
          flipX: true,
          beatBounce,
          fallbackColor: playerChar?.healthColor || '#06b6d4',
          label: playerChar?.name || 'Player',
        });
      }
      raf = requestAnimationFrame(render);
    };

    raf = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener('resize', syncSize);
    };
  }, [currentMsRef, playerChar, opponentChar, gfChar, performanceMode]);

  return (
    <div className="absolute bottom-3 right-3 z-20 w-56 sm:w-72 max-w-[calc(100%-24px)] rounded-xl overflow-hidden border border-[#272b36] bg-[#0b0c10]/96 shadow-2xl">
      <div className="flex items-center justify-between px-2.5 py-1.5 bg-[#15171e] border-b border-[#272b36]">
        <span className="text-[11px] font-semibold text-[#f2f4f8]">Character Preview</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close character preview"
          className="min-h-[32px] min-w-[32px] flex items-center justify-center text-[#939aab] hover:text-white rounded-md"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <canvas ref={canvasRef} className="block w-full h-32 sm:h-40" />
    </div>
  );
};
