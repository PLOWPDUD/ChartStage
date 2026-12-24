import React, { useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  Copy,
  Download,
  Eye,
  FileCode2,
  FolderUp,
  Image as ImageIcon,
  Layers,
  Pause,
  Play,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
} from 'lucide-react';
import { CharacterRecord } from '../types/fnf';
import {
  autoMapSparrowAnimations,
  createEmptyAnimations,
  makeId,
  parseSparrowXml,
} from '../lib/fnfParser';
import { saveAsset } from '../lib/storage';
import { triggerDownload } from '../lib/modArchive';
import {
  AtlasPackSettings,
  DEFAULT_ATLAS_SETTINGS,
  FrameAlignMode,
  GeneratorSourceFrame,
  inferPrefixFromFile,
  loadImageFileToFrameData,
  PackedAtlasResult,
  PackingAlgorithm,
  packSpritesheetAtlas,
} from '../lib/sparrowGenerator';

interface SpritesheetGeneratorProps {
  modId: string;
  characters: CharacterRecord[];
  defaultTargetCharacterId?: string | null;
  onApplyCharacter: (updatedCharacters: CharacterRecord[], selectedCharId: string) => void;
  onToast: (message: string, tone?: 'ok' | 'error') => void;
}

const FNF_PREFIX_PRESETS = [
  'idle',
  'singLEFT',
  'singDOWN',
  'singUP',
  'singRIGHT',
  'singLEFTmiss',
  'singDOWNmiss',
  'singUPmiss',
  'singRIGHTmiss',
  'hey',
  'danceLeft',
  'danceRight',
];

export const SpritesheetGenerator: React.FC<SpritesheetGeneratorProps> = ({
  modId,
  characters,
  defaultTargetCharacterId,
  onApplyCharacter,
  onToast,
}) => {
  const [frames, setFrames] = useState<GeneratorSourceFrame[]>([]);
  const [settings, setSettings] = useState<AtlasPackSettings>(DEFAULT_ATLAS_SETTINGS);
  const [importPrefixMode, setImportPrefixMode] = useState<'auto' | 'custom'>('auto');
  const [customImportPrefix, setCustomImportPrefix] = useState<string>('idle');
  const [activePrefixFilter, setActivePrefixFilter] = useState<string>('__all__');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchRenameValue, setBatchRenameValue] = useState<string>('idle');

  const [previewTab, setPreviewTab] = useState<'sheet' | 'animate' | 'xml'>('sheet');
  const [showOverlayBoxes, setShowOverlayBoxes] = useState(true);
  const [sheetZoom, setSheetZoom] = useState<'fit' | number>('fit');
  const [highlightedFrameId, setHighlightedFrameId] = useState<string | null>(null);

  const [animPrefix, setAnimPrefix] = useState<string>('');
  const [animFps, setAnimFps] = useState<number>(24);
  const [animLoop, setAnimLoop] = useState<boolean>(true);
  const [animPlaying, setAnimPlaying] = useState<boolean>(true);
  const [animCrosshair, setAnimCrosshair] = useState<boolean>(true);

  const [targetCharacterId, setTargetCharacterId] = useState<string>(
    defaultTargetCharacterId || '__new__'
  );
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [copiedXml, setCopiedXml] = useState(false);
  const [busyExport, setBusyExport] = useState(false);

  const filesInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const sheetPreviewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const animPreviewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const animStartRef = useRef<number>(performance.now());
  const objectUrlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (defaultTargetCharacterId) {
      setTargetCharacterId(defaultTargetCharacterId);
    }
  }, [defaultTargetCharacterId]);

  useEffect(() => {
    const urls = objectUrlsRef.current;
    return () => {
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  // Pack atlas whenever frames or pack settings change
  const packedResult: PackedAtlasResult = useMemo(() => {
    return packSpritesheetAtlas(frames, settings);
  }, [frames, settings]);

  // Distinct animation prefixes in order of appearance
  const prefixes = useMemo(() => {
    const list: { name: string; count: number }[] = [];
    const counts = new Map<string, number>();
    for (const f of frames) {
      const p = (f.prefix || 'idle').trim() || 'idle';
      counts.set(p, (counts.get(p) || 0) + 1);
    }
    counts.forEach((count, name) => list.push({ name, count }));
    return list;
  }, [frames]);

  // Keep animPrefix synced to available prefixes
  useEffect(() => {
    if (prefixes.length === 0) {
      setAnimPrefix('');
    } else if (!prefixes.some((p) => p.name === animPrefix)) {
      setAnimPrefix(prefixes[0].name);
      animStartRef.current = performance.now();
    }
  }, [prefixes, animPrefix]);

  const visibleFrames = useMemo(() => {
    if (activePrefixFilter === '__all__') return frames;
    return frames.filter((f) => (f.prefix || 'idle').trim() === activePrefixFilter);
  }, [frames, activePrefixFilter]);

  const handleImportFiles = async (fileList: FileList | File[] | null) => {
    if (!fileList) return;
    const rawFiles = Array.from(fileList).filter((f) =>
      /\.(png|webp|jpe?g|gif|bmp)$/i.test(f.name) || f.type.startsWith('image/')
    );
    if (rawFiles.length === 0) {
      onToast('No supported image files found (PNG, WebP, JPG, GIF).', 'error');
      return;
    }

    const sorted = rawFiles.sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    );

    const added: GeneratorSourceFrame[] = [];
    let failed = 0;

    for (const file of sorted) {
      try {
        const decoded = await loadImageFileToFrameData(file);
        objectUrlsRef.current.add(decoded.objectUrl);
        const prefix =
          importPrefixMode === 'custom' && customImportPrefix.trim()
            ? customImportPrefix.trim()
            : inferPrefixFromFile(file);
        added.push({
          id: makeId('frm'),
          file,
          fileName: file.name,
          objectUrl: decoded.objectUrl,
          prefix,
          index: frames.length + added.length,
          width: decoded.width,
          height: decoded.height,
          canvas: decoded.canvas,
        });
      } catch {
        failed++;
      }
    }

    if (added.length > 0) {
      setFrames((prev) => [...prev, ...added]);
      if (settings.sheetName === 'character' && added[0]) {
        const firstRel = (added[0].file as File & { webkitRelativePath?: string }).webkitRelativePath;
        if (firstRel && firstRel.includes('/')) {
          const root = firstRel.split('/')[0].replace(/[^a-z0-9_-]+/gi, '_');
          if (root) setSettings((s) => ({ ...s, sheetName: root }));
        }
      }
      onToast(
        `Added ${added.length} frame${added.length === 1 ? '' : 's'}${failed > 0 ? ` (${failed} skipped)` : ''}.`
      );
    } else if (failed > 0) {
      onToast('Failed to decode selected images.', 'error');
    }
  };

  // Draw Packed Spritesheet Canvas Preview (checkerboard + packed image + bounds overlay)
  useEffect(() => {
    if (previewTab !== 'sheet') return;
    const canvas = sheetPreviewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (packedResult.width === 0 || packedResult.height === 0) {
      canvas.width = 400;
      canvas.height = 240;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    canvas.width = packedResult.width;
    canvas.height = packedResult.height;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Draw packed PNG
    ctx.drawImage(packedResult.canvas, 0, 0);

    // Optional bounding boxes & names overlay
    if (showOverlayBoxes) {
      const boxFontPx = Math.max(11, Math.round(Math.min(packedResult.width, packedResult.height) * 0.015));
      ctx.font = `600 ${boxFontPx}px "JetBrains Mono", monospace`;
      ctx.textBaseline = 'top';

      for (const f of packedResult.frames) {
        const isHighlighted = highlightedFrameId === f.sourceId || selectedIds.has(f.sourceId);
        ctx.strokeStyle = isHighlighted ? '#ff4655' : 'rgba(6, 182, 212, 0.78)';
        ctx.lineWidth = isHighlighted ? 3 : 1.5;
        ctx.strokeRect(f.x + 0.5, f.y + 0.5, Math.max(1, f.width - 1), Math.max(1, f.height - 1));

        if (isHighlighted || packedResult.frames.length <= 48) {
          const label = f.name;
          const tw = ctx.measureText(label).width;
          ctx.fillStyle = isHighlighted ? 'rgba(255, 70, 85, 0.92)' : 'rgba(13, 14, 18, 0.78)';
          ctx.fillRect(f.x, f.y, Math.min(f.width + 48, tw + 8), boxFontPx + 4);
          ctx.fillStyle = '#f2f4f8';
          ctx.fillText(label, f.x + 4, f.y + 2);
        }
      }
    }
  }, [previewTab, packedResult, showOverlayBoxes, highlightedFrameId, selectedIds]);

  // Live Animation Preview Loop (verifies trimmed frameX/frameY alignment directly!)
  useEffect(() => {
    if (previewTab !== 'animate') return;
    const canvas = animPreviewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let raf = 0;
    let lastDrawnIdx = -1;

    const renderAnim = (now: number) => {
      const w = Math.max(200, canvas.clientWidth || 640);
      const h = Math.max(200, canvas.clientHeight || 380);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      ctx.fillStyle = '#0d0e12';
      ctx.fillRect(0, 0, w, h);

      // Subtle checkerboard grid
      const step = 24;
      ctx.fillStyle = 'rgba(255,255,255,0.025)';
      for (let gy = 0; gy < h; gy += step) {
        for (let gx = (Math.floor(gy / step) % 2) * step; gx < w; gx += step * 2) {
          ctx.fillRect(gx, gy, step, step);
        }
      }

      const groundY = h * 0.86;
      const centerX = w * 0.5;

      if (animCrosshair) {
        ctx.strokeStyle = 'rgba(255,255,255,0.14)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, groundY);
        ctx.lineTo(w, groundY);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(centerX, 0);
        ctx.lineTo(centerX, h);
        ctx.stroke();
      }

      const clipFrames = packedResult.frames.filter((f) => f.prefix === animPrefix);
      if (clipFrames.length > 0 && packedResult.width > 0) {
        const elapsedSec = Math.max(0, (now - animStartRef.current) / 1000);
        const fps = Math.max(1, animFps);
        const idx = animPlaying
          ? animLoop
            ? Math.floor(elapsedSec * fps) % clipFrames.length
            : Math.min(clipFrames.length - 1, Math.floor(elapsedSec * fps))
          : 0;
        lastDrawnIdx = idx;

        const f = clipFrames[idx];
        const fw = Math.max(1, f.frameWidth || f.width);
        const fh = Math.max(1, f.frameHeight || f.height);

        const maxBoxW = w * 0.78;
        const maxBoxH = h * 0.74;
        const drawScale = Math.min(maxBoxW / fw, maxBoxH / fh, 2);

        const destX = centerX + (-fw / 2 - f.frameX) * drawScale;
        const destY = groundY + (-fh - f.frameY) * drawScale;

        ctx.imageSmoothingEnabled = !settings.pixelArt;
        ctx.drawImage(
          packedResult.canvas,
          f.x,
          f.y,
          f.width,
          f.height,
          destX,
          destY,
          f.width * drawScale,
          f.height * drawScale
        );

        if (animCrosshair) {
          ctx.strokeStyle = 'rgba(255, 70, 85, 0.45)';
          ctx.lineWidth = 1;
          ctx.strokeRect(
            centerX - (fw / 2) * drawScale,
            groundY - fh * drawScale,
            fw * drawScale,
            fh * drawScale
          );
        }

        ctx.fillStyle = 'rgba(13, 14, 18, 0.8)';
        ctx.fillRect(12, 12, 230, 26);
        ctx.font = '500 11px "JetBrains Mono", monospace';
        ctx.fillStyle = '#f2f4f8';
        ctx.fillText(
          `${f.name} · ${idx + 1}/${clipFrames.length} · ${f.width}×${f.height}`,
          20,
          29
        );
      } else {
        void lastDrawnIdx;
      }

      raf = requestAnimationFrame(renderAnim);
    };

    raf = requestAnimationFrame(renderAnim);
    return () => cancelAnimationFrame(raf);
  }, [
    previewTab,
    packedResult,
    animPrefix,
    animFps,
    animLoop,
    animPlaying,
    animCrosshair,
    settings.pixelArt,
  ]);

  const toggleSelectFrame = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectVisible = () => {
    if (visibleFrames.every((f) => selectedIds.has(f.id))) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        visibleFrames.forEach((f) => next.delete(f.id));
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        visibleFrames.forEach((f) => next.add(f.id));
        return next;
      });
    }
  };

  const handleBatchRenamePrefix = () => {
    const clean = batchRenameValue.trim();
    if (!clean) return;
    const targets = selectedIds.size > 0 ? selectedIds : new Set(visibleFrames.map((f) => f.id));
    if (targets.size === 0) return;

    setFrames((prev) =>
      prev.map((f) => (targets.has(f.id) ? { ...f, prefix: clean } : f))
    );
    if (activePrefixFilter !== '__all__') {
      setActivePrefixFilter(clean);
    }
    onToast(`Renamed prefix to "${clean}" for ${targets.size} frame${targets.size === 1 ? '' : 's'}.`);
  };

  const handleReverseSelectedOrVisible = () => {
    const targetList =
      selectedIds.size > 1
        ? frames.filter((f) => selectedIds.has(f.id))
        : visibleFrames;
    if (targetList.length < 2) return;
    const targetIds = new Set(targetList.map((f) => f.id));
    const reversed = [...targetList].reverse();
    let ptr = 0;
    setFrames((prev) => prev.map((f) => (targetIds.has(f.id) ? reversed[ptr++] : f)));
    onToast(`Reversed ${targetList.length} frames.`);
  };

  const handleSortNaturally = () => {
    setFrames((prev) =>
      [...prev].sort(
        (a, b) =>
          a.prefix.localeCompare(b.prefix, undefined, { numeric: true }) ||
          a.fileName.localeCompare(b.fileName, undefined, { numeric: true })
      )
    );
    onToast('Sorted frames naturally by animation & filename.');
  };

  const handleMoveFrame = (id: string, dir: -1 | 1) => {
    setFrames((prev) => {
      const idx = prev.findIndex((f) => f.id === id);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  };

  const handleDuplicateFrame = (frame: GeneratorSourceFrame) => {
    const copy: GeneratorSourceFrame = {
      ...frame,
      id: makeId('frm'),
    };
    setFrames((prev) => {
      const idx = prev.findIndex((f) => f.id === frame.id);
      if (idx < 0) return [...prev, copy];
      const next = [...prev];
      next.splice(idx + 1, 0, copy);
      return next;
    });
  };

  const handleDeleteFrame = (id: string) => {
    setFrames((prev) => prev.filter((f) => f.id !== id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const handleDeleteSelected = () => {
    if (selectedIds.size === 0) return;
    const count = selectedIds.size;
    setFrames((prev) => prev.filter((f) => !selectedIds.has(f.id)));
    setSelectedIds(new Set());
    onToast(`Removed ${count} selected frame${count === 1 ? '' : 's'}.`);
  };

  const handleClearAll = () => {
    objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    objectUrlsRef.current.clear();
    setFrames([]);
    setSelectedIds(new Set());
    setActivePrefixFilter('__all__');
  };

  const cleanBaseName =
    (settings.sheetName || 'character')
      .replace(/\.(png|xml)$/i, '')
      .trim() || 'character';

  const exportCanvasToPngBlob = (): Promise<Blob> => {
    return new Promise((resolve, reject) => {
      packedResult.canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode PNG image.'));
      }, 'image/png');
    });
  };

  const handleDownloadPng = async () => {
    if (frames.length === 0) return;
    setBusyExport(true);
    try {
      const blob = await exportCanvasToPngBlob();
      triggerDownload(blob, `${cleanBaseName}.png`);
      onToast(`Downloaded ${cleanBaseName}.png`);
    } catch {
      onToast('Could not export PNG.', 'error');
    } finally {
      setBusyExport(false);
    }
  };

  const handleDownloadXml = () => {
    if (frames.length === 0) return;
    const blob = new Blob([packedResult.xml], { type: 'application/xml;charset=utf-8' });
    triggerDownload(blob, `${cleanBaseName}.xml`);
    onToast(`Downloaded ${cleanBaseName}.xml`);
  };

  const handleDownloadZip = async () => {
    if (frames.length === 0) return;
    setBusyExport(true);
    try {
      const zip = new JSZip();
      const pngBlob = await exportCanvasToPngBlob();
      zip.file(`${cleanBaseName}.png`, pngBlob);
      zip.file(`${cleanBaseName}.xml`, packedResult.xml);
      const out = await zip.generateAsync({ type: 'blob' });
      triggerDownload(out, `${cleanBaseName}-spritesheet.zip`);
      onToast(`Downloaded ${cleanBaseName}-spritesheet.zip`);
    } catch {
      onToast('Failed to build spritesheet ZIP.', 'error');
    } finally {
      setBusyExport(false);
    }
  };

  const handleCopyXml = async () => {
    try {
      await navigator.clipboard.writeText(packedResult.xml);
      setCopiedXml(true);
      onToast('Copied Sparrow XML to clipboard.');
      setTimeout(() => setCopiedXml(false), 1800);
    } catch {
      onToast('Clipboard permission denied.', 'error');
    }
  };

  const handleApplyToCharacter = async () => {
    if (frames.length === 0) return;
    setBusyExport(true);
    try {
      const pngBlob = await exportCanvasToPngBlob();
      const xmlBlob = new Blob([packedResult.xml], { type: 'application/xml;charset=utf-8' });

      const savedPng = await saveAsset(modId, pngBlob, `${cleanBaseName}.png`, 'image/png');
      const savedXml = await saveAsset(modId, xmlBlob, `${cleanBaseName}.xml`, 'application/xml');
      const parsedFrames = parseSparrowXml(packedResult.xml);

      const existing = characters.find((c) => c.id === targetCharacterId);
      let nextCharacters: CharacterRecord[];
      let chosenId: string;

      if (existing) {
        const mapped = autoMapSparrowAnimations(parsedFrames, existing.animations);
        const updated: CharacterRecord = {
          ...existing,
          mode: 'sparrow',
          spriteAssetId: savedPng.id,
          spriteFileName: `${cleanBaseName}.png`,
          xmlAssetId: savedXml.id,
          xmlFileName: `${cleanBaseName}.xml`,
          animations: mapped,
          updatedAt: Date.now(),
        };
        nextCharacters = characters.map((c) => (c.id === existing.id ? updated : c));
        chosenId = existing.id;
        onToast(`Applied generated spritesheet & XML to "${existing.name}".`);
      } else {
        const baseAnims = createEmptyAnimations();
        const mapped = autoMapSparrowAnimations(parsedFrames, baseAnims);
        const newChar: CharacterRecord = {
          id: makeId('char'),
          name: cleanBaseName,
          mode: 'sparrow',
          gridCols: 1,
          gridRows: 1,
          scale: 1,
          flipX: false,
          positionX: 0,
          positionY: 0,
          singDuration: 4,
          idleEveryBeats: 1,
          healthColor: '#ff4655',
          spriteAssetId: savedPng.id,
          spriteFileName: `${cleanBaseName}.png`,
          xmlAssetId: savedXml.id,
          xmlFileName: `${cleanBaseName}.xml`,
          animations: mapped,
          updatedAt: Date.now(),
        };
        nextCharacters = [...characters, newChar];
        chosenId = newChar.id;
        onToast(`Created character "${newChar.name}" with generated spritesheet & XML.`);
      }

      onApplyCharacter(nextCharacters, chosenId);
    } catch {
      onToast('Could not apply generated spritesheet to character.', 'error');
    } finally {
      setBusyExport(false);
    }
  };

  return (
    <div
      className="space-y-5"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDraggingOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setIsDraggingOver(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDraggingOver(false);
        handleImportFiles(e.dataTransfer.files);
      }}
    >
      <input
        ref={filesInputRef}
        type="file"
        multiple
        accept="image/png,image/webp,image/jpeg,image/gif"
        className="hidden"
        onChange={(e) => {
          handleImportFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          handleImportFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-bold tracking-tight flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-[#ff4655]" />
            Spritesheet &amp; Sparrow XML Generator
          </h2>
          <p className="text-sm text-[#939aab] mt-0.5">
            Import image frames or folders, pack them with trimmed transparency bounds, preview playback, and export Adobe Animate Sparrow v2 PNG + XML.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-lg bg-[#15171e] border border-[#272b36] p-1 text-xs">
            <button
              type="button"
              onClick={() => setImportPrefixMode('auto')}
              className={`px-2.5 py-1.5 rounded-md font-medium whitespace-nowrap transition-colors ${
                importPrefixMode === 'auto'
                  ? 'bg-[#1c1f29] text-[#f2f4f8]'
                  : 'text-[#939aab] hover:text-[#f2f4f8]'
              }`}
            >
              Auto Prefix
            </button>
            <button
              type="button"
              onClick={() => setImportPrefixMode('custom')}
              className={`px-2.5 py-1.5 rounded-md font-medium whitespace-nowrap transition-colors ${
                importPrefixMode === 'custom'
                  ? 'bg-[#1c1f29] text-[#f2f4f8]'
                  : 'text-[#939aab] hover:text-[#f2f4f8]'
              }`}
            >
              Assign Prefix
            </button>
          </div>

          {importPrefixMode === 'custom' && (
            <input
              type="text"
              list="fnf-prefix-presets"
              value={customImportPrefix}
              onChange={(e) => setCustomImportPrefix(e.target.value)}
              placeholder="e.g. idle"
              aria-label="Animation prefix for next uploaded images"
              className="min-h-[40px] w-36 px-3 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
            />
          )}
          <datalist id="fnf-prefix-presets">
            {FNF_PREFIX_PRESETS.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>

          <button
            type="button"
            onClick={() => filesInputRef.current?.click()}
            className="min-h-[42px] px-3.5 py-2 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs font-semibold flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Upload className="w-4 h-4" />
            Add Images
          </button>
          <button
            type="button"
            onClick={() => folderInputRef.current?.click()}
            className="min-h-[42px] px-3.5 py-2 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-medium flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <FolderUp className="w-4 h-4" />
            Import Folder
          </button>
        </div>
      </div>

      {/* Main Studio Grid */}
      {frames.length === 0 ? (
        <div
          onClick={() => filesInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') filesInputRef.current?.click();
          }}
          className={`rounded-2xl border-2 border-dashed px-6 py-16 text-center cursor-pointer transition-colors ${
            isDraggingOver
              ? 'border-[#ff4655] bg-[#ff4655]/10'
              : 'border-[#373c4b] bg-[#15171e]/60 hover:border-[#4b5266]'
          }`}
        >
          <Layers className="w-9 h-9 text-[#939aab] mx-auto mb-3" />
          <p className="font-display text-lg font-semibold">
            Drop PNG frame images here or click to browse
          </p>
          <p className="text-sm text-[#939aab] mt-1 max-w-lg mx-auto">
            Upload individual animation frames (like <span className="font-mono text-[#f2f4f8]">idle0000.png</span>,{' '}
            <span className="font-mono text-[#f2f4f8]">singLEFT_01.png</span>) or a folder sorted by pose subfolder.
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2.5" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => filesInputRef.current?.click()}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-sm font-semibold inline-flex items-center gap-2"
            >
              <ImageIcon className="w-4 h-4" />
              Select Frame Images
            </button>
            <button
              type="button"
              onClick={() => folderInputRef.current?.click()}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-sm font-medium inline-flex items-center gap-2"
            >
              <FolderUp className="w-4 h-4" />
              Select Pose Folder
            </button>
          </div>
        </div>
      ) : (
        <div
          className={`grid grid-cols-1 xl:grid-cols-12 gap-5 items-start ${
            isDraggingOver ? 'ring-2 ring-[#ff4655] rounded-2xl p-1' : ''
          }`}
        >
          {/* Left / Main Column: Preview Stage + Frame Sequence Manager */}
          <div className="xl:col-span-8 space-y-5 min-w-0">
            {/* Viewport Card */}
            <div className="rounded-2xl border border-[#272b36] bg-[#15171e] overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-[#272b36]">
                <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[#0d0e12] border border-[#272b36]">
                  {(
                    [
                      { id: 'sheet', label: 'Packed Sheet' },
                      { id: 'animate', label: 'Animation Preview' },
                      { id: 'xml', label: 'Sparrow XML' },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setPreviewTab(t.id)}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                        previewTab === t.id
                          ? 'bg-[#1c1f29] text-[#f2f4f8]'
                          : 'text-[#939aab] hover:text-[#f2f4f8]'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                <div className="text-xs font-mono tabular-nums text-[#939aab]">
                  {packedResult.width} × {packedResult.height} px · {frames.length} frames
                  {packedResult.dedupedCount > 0 ? ` · ${packedResult.dedupedCount} deduped` : ''} ·{' '}
                  {packedResult.areaEfficiencyPct}% fill
                </div>
              </div>

              {previewTab === 'sheet' && (
                <div className="space-y-0">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-[#12141b] border-b border-[#272b36] text-xs">
                    <label className="inline-flex items-center gap-2 cursor-pointer text-[#c2c7d4]">
                      <input
                        type="checkbox"
                        checked={showOverlayBoxes}
                        onChange={(e) => setShowOverlayBoxes(e.target.checked)}
                        className="w-3.5 h-3.5 accent-[#ff4655]"
                      />
                      <Eye className="w-3.5 h-3.5 text-[#06b6d4]" />
                      Show SubTexture Bounds &amp; Names
                    </label>

                    <div className="flex items-center gap-1">
                      {(['fit', 0.5, 1, 2] as const).map((z) => (
                        <button
                          key={String(z)}
                          type="button"
                          onClick={() => setSheetZoom(z)}
                          className={`px-2 py-1 rounded text-[11px] font-mono transition-colors ${
                            sheetZoom === z
                              ? 'bg-[#ff4655] text-white'
                              : 'bg-[#0d0e12] text-[#939aab] hover:text-[#f2f4f8]'
                          }`}
                        >
                          {z === 'fit' ? 'Fit' : `${Math.round(z * 100)}%`}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div
                    className="overflow-auto max-h-[440px] p-4 flex items-center justify-center"
                    style={{
                      backgroundImage:
                        'linear-gradient(45deg, #12141b 25%, transparent 25%), linear-gradient(-45deg, #12141b 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #12141b 75%), linear-gradient(-45deg, transparent 75%, #12141b 75%)',
                      backgroundSize: '20px 20px',
                      backgroundPosition: '0 0, 0 10px, 10px -10px, -10px 0px',
                      backgroundColor: '#0b0c10',
                    }}
                  >
                    <canvas
                      ref={sheetPreviewCanvasRef}
                      style={
                        sheetZoom === 'fit'
                          ? { maxWidth: '100%', maxHeight: '390px', width: 'auto', height: 'auto' }
                          : {
                              width: `${Math.round(packedResult.width * sheetZoom)}px`,
                              height: `${Math.round(packedResult.height * sheetZoom)}px`,
                              imageRendering: settings.pixelArt ? 'pixelated' : 'auto',
                            }
                      }
                      className="rounded border border-[#272b36]"
                    />
                  </div>
                </div>
              )}

              {previewTab === 'animate' && (
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-[#12141b] border-b border-[#272b36] text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={animPrefix}
                        onChange={(e) => {
                          setAnimPrefix(e.target.value);
                          animStartRef.current = performance.now();
                        }}
                        aria-label="Preview animation prefix"
                        className="min-h-[34px] px-2.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
                      >
                        {prefixes.map((p) => (
                          <option key={p.name} value={p.name}>
                            {p.name} ({p.count})
                          </option>
                        ))}
                      </select>

                      <button
                        type="button"
                        onClick={() => {
                          setAnimPlaying((p) => !p);
                          animStartRef.current = performance.now();
                        }}
                        className="min-h-[34px] px-3 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] inline-flex items-center gap-1.5 font-medium"
                      >
                        {animPlaying ? (
                          <>
                            <Pause className="w-3.5 h-3.5" /> Pause
                          </>
                        ) : (
                          <>
                            <Play className="w-3.5 h-3.5 fill-current" /> Play
                          </>
                        )}
                      </button>

                      <label className="inline-flex items-center gap-1.5 text-[#939aab]">
                        <span>FPS</span>
                        <input
                          type="number"
                          min={1}
                          max={60}
                          value={animFps}
                          onChange={(e) =>
                            setAnimFps(Math.max(1, Math.min(60, Number(e.target.value) || 24)))
                          }
                          className="w-16 px-2 py-1 rounded bg-[#0d0e12] border border-[#272b36] font-mono tabular-nums text-[#f2f4f8]"
                        />
                      </label>
                    </div>

                    <div className="flex items-center gap-3">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer text-[#c2c7d4]">
                        <input
                          type="checkbox"
                          checked={animLoop}
                          onChange={(e) => setAnimLoop(e.target.checked)}
                          className="w-3.5 h-3.5 accent-[#ff4655]"
                        />
                        Loop
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer text-[#c2c7d4]">
                        <input
                          type="checkbox"
                          checked={animCrosshair}
                          onChange={(e) => setAnimCrosshair(e.target.checked)}
                          className="w-3.5 h-3.5 accent-[#ff4655]"
                        />
                        Anchor Bounds
                      </label>
                    </div>
                  </div>
                  <canvas ref={animPreviewCanvasRef} className="w-full h-[380px] block" />
                </div>
              )}

              {previewTab === 'xml' && (
                <div>
                  <div className="flex items-center justify-between px-4 py-2 bg-[#12141b] border-b border-[#272b36] text-xs">
                    <span className="font-mono text-[#939aab]">{cleanBaseName}.xml</span>
                    <button
                      type="button"
                      onClick={handleCopyXml}
                      className="min-h-[32px] px-3 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] inline-flex items-center gap-1.5 font-medium text-[#f2f4f8]"
                    >
                      {copiedXml ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[#22c55e]" /> Copied
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" /> Copy XML
                        </>
                      )}
                    </button>
                  </div>
                  <pre className="p-4 max-h-[380px] overflow-auto text-[11px] leading-relaxed font-mono text-[#c2c7d4] bg-[#0b0c10] select-all">
                    {packedResult.xml}
                  </pre>
                </div>
              )}

              {packedResult.warnings.length > 0 && (
                <div className="px-4 py-2.5 bg-[#f59e0b]/10 border-t border-[#f59e0b]/30 text-xs text-[#fcd34d]">
                  {packedResult.warnings.join(' ')}
                </div>
              )}
            </div>

            {/* Animation Groups & Frame Order List */}
            <div className="rounded-2xl border border-[#272b36] bg-[#15171e] p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setActivePrefixFilter('__all__')}
                    className={`min-h-[34px] px-3 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                      activePrefixFilter === '__all__'
                        ? 'bg-[#ff4655] text-white'
                        : 'bg-[#0d0e12] border border-[#272b36] text-[#939aab] hover:text-[#f2f4f8]'
                    }`}
                  >
                    All ({frames.length})
                  </button>
                  {prefixes.map((p) => (
                    <button
                      key={p.name}
                      type="button"
                      onClick={() => {
                        setActivePrefixFilter(p.name);
                        setBatchRenameValue(p.name);
                        setAnimPrefix(p.name);
                      }}
                      className={`min-h-[34px] px-3 rounded-lg text-xs font-mono whitespace-nowrap transition-colors ${
                        activePrefixFilter === p.name
                          ? 'bg-[#1c1f29] border border-[#ff4655] text-[#f2f4f8]'
                          : 'bg-[#0d0e12] border border-[#272b36] text-[#939aab] hover:text-[#f2f4f8]'
                      }`}
                    >
                      {p.name} ({p.count})
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleSortNaturally}
                    className="min-h-[34px] px-2.5 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs text-[#c2c7d4] inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <ArrowUpDown className="w-3.5 h-3.5" />
                    Natural Sort
                  </button>
                  <button
                    type="button"
                    onClick={handleReverseSelectedOrVisible}
                    className="min-h-[34px] px-2.5 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs text-[#c2c7d4] whitespace-nowrap"
                  >
                    Reverse Order
                  </button>
                  <button
                    type="button"
                    onClick={handleClearAll}
                    className="min-h-[34px] px-2.5 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs text-[#f43f5e] whitespace-nowrap"
                  >
                    Clear All
                  </button>
                </div>
              </div>

              {/* Batch Prefix Rename & Selection Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#272b36]">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSelectVisible}
                    className="min-h-[36px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs text-[#c2c7d4] whitespace-nowrap"
                  >
                    {visibleFrames.length > 0 && visibleFrames.every((f) => selectedIds.has(f.id))
                      ? 'Unselect Shown'
                      : `Select Shown (${visibleFrames.length})`}
                  </button>
                  {selectedIds.size > 0 && (
                    <button
                      type="button"
                      onClick={handleDeleteSelected}
                      className="min-h-[36px] px-3 rounded-lg bg-[#f43f5e]/15 hover:bg-[#f43f5e]/25 border border-[#f43f5e]/40 text-xs text-[#f43f5e] inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete ({selectedIds.size})
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    list="fnf-prefix-presets"
                    value={batchRenameValue}
                    onChange={(e) => setBatchRenameValue(e.target.value)}
                    placeholder="Animation prefix..."
                    aria-label="Target prefix for batch rename"
                    className="min-h-[36px] w-40 px-2.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
                  />
                  <button
                    type="button"
                    onClick={handleBatchRenamePrefix}
                    className="min-h-[36px] px-3 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-medium whitespace-nowrap"
                  >
                    {selectedIds.size > 0
                      ? `Set Prefix on ${selectedIds.size} Selected`
                      : `Set Prefix on Shown (${visibleFrames.length})`}
                  </button>
                </div>
              </div>

              {/* Frame Cards Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-[420px] overflow-y-auto pr-1">
                {visibleFrames.map((frame) => {
                  const sub = packedResult.frames.find((pf) => pf.sourceId === frame.id);
                  const isSelected = selectedIds.has(frame.id);
                  return (
                    <div
                      key={frame.id}
                      onMouseEnter={() => setHighlightedFrameId(frame.id)}
                      onMouseLeave={() => setHighlightedFrameId(null)}
                      className={`rounded-xl border p-2.5 flex items-center gap-2.5 transition-colors ${
                        isSelected
                          ? 'bg-[#ff4655]/10 border-[#ff4655]/70'
                          : 'bg-[#0d0e12] border-[#272b36] hover:border-[#373c4b]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelectFrame(frame.id)}
                        aria-label={`Select ${frame.fileName}`}
                        className="w-4 h-4 accent-[#ff4655] shrink-0"
                      />

                      <img
                        src={frame.objectUrl}
                        alt={frame.fileName}
                        className="w-12 h-12 rounded-lg object-contain bg-[#15171e] border border-[#272b36] shrink-0"
                      />

                      <div className="min-w-0 flex-1 space-y-1">
                        <input
                          type="text"
                          value={frame.prefix}
                          onChange={(e) => {
                            const val = e.target.value;
                            setFrames((prev) =>
                              prev.map((item) =>
                                item.id === frame.id ? { ...item, prefix: val } : item
                              )
                            );
                          }}
                          aria-label={`Prefix for ${frame.fileName}`}
                          className="w-full px-2 py-0.5 rounded bg-[#15171e] border border-[#272b36] text-xs font-mono text-[#f2f4f8] focus:border-[#ff4655] focus:outline-none"
                        />
                        <div className="text-[10px] font-mono text-[#939aab] truncate">
                          {sub ? sub.name : frame.fileName} · {frame.width}×{frame.height}
                          {sub?.deduplicatedFrom ? ` (reuses ${sub.deduplicatedFrom})` : ''}
                        </div>
                      </div>

                      <div className="flex flex-col gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleMoveFrame(frame.id, -1)}
                          aria-label="Move frame up"
                          className="p-1 rounded text-[#939aab] hover:text-white hover:bg-[#1c1f29]"
                        >
                          <ArrowUp className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleMoveFrame(frame.id, 1)}
                          aria-label="Move frame down"
                          className="p-1 rounded text-[#939aab] hover:text-white hover:bg-[#1c1f29]"
                        >
                          <ArrowDown className="w-3 h-3" />
                        </button>
                      </div>

                      <div className="flex flex-col gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleDuplicateFrame(frame)}
                          aria-label="Duplicate frame"
                          title="Duplicate frame"
                          className="p-1 rounded text-[#939aab] hover:text-[#06b6d4] hover:bg-[#1c1f29]"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteFrame(frame.id)}
                          aria-label={`Delete ${frame.fileName}`}
                          className="p-1 rounded text-[#939aab] hover:text-[#f43f5e] hover:bg-[#1c1f29]"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Right Inspector: Atlas Settings + Export + Apply to Character */}
          <div className="xl:col-span-4 space-y-5">
            <div className="rounded-2xl border border-[#272b36] bg-[#15171e] p-5 space-y-4">
              <h3 className="font-display text-base font-semibold">Atlas Settings</h3>

              <div className="space-y-3">
                <label className="block">
                  <span className="text-xs text-[#939aab]">Spritesheet Name</span>
                  <input
                    type="text"
                    value={settings.sheetName}
                    onChange={(e) => setSettings({ ...settings, sheetName: e.target.value })}
                    placeholder="character"
                    className="mt-1 w-full px-3 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono"
                  />
                </label>

                <div className="grid grid-cols-2 gap-3">
                  <label className="block">
                    <span className="text-xs text-[#939aab]">Packing Layout</span>
                    <select
                      value={settings.algorithm}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          algorithm: e.target.value as PackingAlgorithm,
                        })
                      }
                      className="mt-1 w-full px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs"
                    >
                      <option value="maxrects">MaxRects (Compact)</option>
                      <option value="prefix-rows">Row per Animation</option>
                      <option value="shelf">Shelf Rows</option>
                      <option value="grid">Uniform Grid</option>
                    </select>
                  </label>

                  <label className="block">
                    <span className="text-xs text-[#939aab]">Max Width</span>
                    <select
                      value={settings.maxWidth}
                      onChange={(e) =>
                        setSettings({ ...settings, maxWidth: Number(e.target.value) })
                      }
                      className="mt-1 w-full px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono"
                    >
                      <option value={0}>Auto Square</option>
                      <option value={1024}>1024 px</option>
                      <option value={2048}>2048 px</option>
                      <option value={4096}>4096 px</option>
                      <option value={8192}>8192 px</option>
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  <label className="block">
                    <span className="text-xs text-[#939aab]">Padding (px)</span>
                    <input
                      type="number"
                      min={0}
                      max={32}
                      value={settings.padding}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          padding: Math.max(0, Math.min(32, Number(e.target.value) || 0)),
                        })
                      }
                      className="mt-1 w-full px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono tabular-nums"
                    />
                  </label>

                  <label className="block">
                    <span className="text-xs text-[#939aab]">Scale</span>
                    <select
                      value={settings.scale}
                      onChange={(e) =>
                        setSettings({ ...settings, scale: Number(e.target.value) || 1 })
                      }
                      className="mt-1 w-full px-2 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono"
                    >
                      <option value={0.25}>25%</option>
                      <option value={0.5}>50%</option>
                      <option value={0.75}>75%</option>
                      <option value={1}>100%</option>
                      <option value={1.5}>150%</option>
                      <option value={2}>200%</option>
                    </select>
                  </label>

                  <label className="block">
                    <span className="text-xs text-[#939aab]">Zero Pad</span>
                    <select
                      value={settings.zeroPadDigits}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          zeroPadDigits: Number(e.target.value),
                        })
                      }
                      className="mt-1 w-full px-2 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono"
                    >
                      <option value={4}>0000</option>
                      <option value={3}>000</option>
                      <option value={2}>00</option>
                      <option value={0}>0</option>
                    </select>
                  </label>
                </div>

                <label className="block">
                  <span className="text-xs text-[#939aab]">Mixed-Size Canvas Alignment</span>
                  <select
                    value={settings.alignMode}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        alignMode: e.target.value as FrameAlignMode,
                      })
                    }
                    className="mt-1 w-full px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs"
                  >
                    <option value="preserve">Preserve Original Frame Bounds</option>
                    <option value="bottom-center">Align Bottom-Center (Stage Baseline)</option>
                    <option value="center">Align Center</option>
                  </select>
                </label>

                <div className="space-y-2 pt-2 border-t border-[#272b36] text-xs">
                  <label className="flex items-center justify-between cursor-pointer">
                    <span>Trim transparent borders (Adobe Animate style)</span>
                    <input
                      type="checkbox"
                      checked={settings.trim}
                      onChange={(e) => setSettings({ ...settings, trim: e.target.checked })}
                      className="w-4 h-4 accent-[#ff4655]"
                    />
                  </label>
                  <label className="flex items-center justify-between cursor-pointer">
                    <span>Deduplicate identical frames</span>
                    <input
                      type="checkbox"
                      checked={settings.deduplicate}
                      onChange={(e) => setSettings({ ...settings, deduplicate: e.target.checked })}
                      className="w-4 h-4 accent-[#ff4655]"
                    />
                  </label>
                  <label className="flex items-center justify-between cursor-pointer">
                    <span>Power-of-two texture dimensions</span>
                    <input
                      type="checkbox"
                      checked={settings.powerOfTwo}
                      onChange={(e) => setSettings({ ...settings, powerOfTwo: e.target.checked })}
                      className="w-4 h-4 accent-[#ff4655]"
                    />
                  </label>
                  <label className="flex items-center justify-between cursor-pointer">
                    <span>Nearest-neighbor scaling (Pixel art)</span>
                    <input
                      type="checkbox"
                      checked={settings.pixelArt}
                      onChange={(e) => setSettings({ ...settings, pixelArt: e.target.checked })}
                      className="w-4 h-4 accent-[#ff4655]"
                    />
                  </label>
                </div>
              </div>
            </div>

            {/* Export & Character Apply Card */}
            <div className="rounded-2xl border border-[#272b36] bg-[#15171e] p-5 space-y-4">
              <h3 className="font-display text-base font-semibold">Export &amp; Use in Mod</h3>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={busyExport}
                  onClick={handleDownloadPng}
                  className="min-h-[42px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                >
                  <ImageIcon className="w-4 h-4 text-[#06b6d4]" />
                  Download PNG
                </button>
                <button
                  type="button"
                  disabled={busyExport}
                  onClick={handleDownloadXml}
                  className="min-h-[42px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                >
                  <FileCode2 className="w-4 h-4 text-[#d946ef]" />
                  Download XML
                </button>
              </div>

              <button
                type="button"
                disabled={busyExport}
                onClick={handleDownloadZip}
                className="w-full min-h-[42px] px-4 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-semibold flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-50"
              >
                <Download className="w-4 h-4" />
                Download PNG + XML (.zip)
              </button>

              <div className="pt-3 border-t border-[#272b36] space-y-2.5">
                <label className="block">
                  <span className="text-xs text-[#939aab]">Apply Directly to Character</span>
                  <select
                    value={targetCharacterId}
                    onChange={(e) => setTargetCharacterId(e.target.value)}
                    className="mt-1 w-full px-3 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs text-[#f2f4f8]"
                  >
                    <option value="__new__">+ Create New Character ({cleanBaseName})</option>
                    {characters.map((c) => (
                      <option key={c.id} value={c.id}>
                        Update: {c.name}
                      </option>
                    ))}
                  </select>
                </label>

                <button
                  type="button"
                  disabled={busyExport}
                  onClick={handleApplyToCharacter}
                  className="w-full min-h-[44px] px-4 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs font-semibold flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-50"
                >
                  <UserPlus className="w-4 h-4" />
                  Apply Spritesheet &amp; XML to Character
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
