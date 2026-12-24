import React, { useEffect, useRef } from 'react';
import { SparrowFrame } from '../types/fnf';

interface SparrowFrameThumbProps {
  image: HTMLImageElement | null;
  frame: SparrowFrame;
  size?: number;
  className?: string;
}

/**
 * Renders a single cropped SubTexture frame directly from a loaded Sparrow spritesheet PNG.
 */
export const SparrowFrameThumb: React.FC<SparrowFrameThumbProps> = ({
  image,
  frame,
  size = 56,
  className = '',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);

    if (!image || frame.width <= 0 || frame.height <= 0) return;

    const pad = 4;
    const avail = size - pad * 2;
    const natW = frame.rotated ? frame.height : frame.width;
    const natH = frame.rotated ? frame.width : frame.height;
    const scale = Math.min(avail / Math.max(1, natW), avail / Math.max(1, natH));
    const drawW = natW * scale;
    const drawH = natH * scale;
    const ox = (size - drawW) / 2;
    const oy = (size - drawH) / 2;

    ctx.save();
    if (frame.rotated) {
      ctx.translate(ox, oy + drawH);
      ctx.rotate(-Math.PI / 2);
      ctx.drawImage(
        image,
        frame.x,
        frame.y,
        frame.width,
        frame.height,
        0,
        0,
        frame.width * scale,
        frame.height * scale
      );
    } else {
      ctx.drawImage(
        image,
        frame.x,
        frame.y,
        frame.width,
        frame.height,
        ox,
        oy,
        drawW,
        drawH
      );
    }
    ctx.restore();
  }, [image, frame, size]);

  return (
    <canvas
      ref={canvasRef}
      style={{ width: size, height: size }}
      className={`block shrink-0 ${className}`}
    />
  );
};
