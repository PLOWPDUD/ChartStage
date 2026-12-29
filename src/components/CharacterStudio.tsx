import React, { useEffect, useRef, useState } from 'react';
import {
  Plus,
  Trash2,
  Upload,
  Download,
  Image as ImageIcon,
  FileCode2,
  Layers,
  Save,
  Sparkles,
} from 'lucide-react';
import {
  ANIMATION_LABELS,
  ANIMATION_NAMES,
  AnimationName,
  CharacterRecord,
  CharacterSourceMode,
  DEFAULT_HOLD_TIMEOUT_MS,
  SparrowFrame,
} from '../types/fnf';
import {
  autoMapSparrowAnimations,
  createEmptyAnimations,
  detectSparrowPrefixes,
  exportPsychCharacterJson,
  getFramesForAnimation,
  makeId,
  parsePsychCharacterJson,
  parseSparrowXml,
} from '../lib/fnfParser';
import {
  drawCharacter,
  LoadedCharacterAssets,
  loadCharacterAssets,
} from '../lib/spriteRenderer';
import { saveAsset } from '../lib/storage';
import { triggerDownload } from '../lib/modArchive';
import { getOptimalCanvasDpr } from '../lib/perf';
import { SparrowFrameThumb } from './SparrowFrameThumb';

interface CharacterStudioProps {
  modId: string;
  characters: CharacterRecord[];
  selectedCharacterId?: string | null;
  onOpenSpritesheetGenerator?: (characterId?: string | null) => void;
  onSaveCharacters: (next: CharacterRecord[]) => void;
  onToast: (message: string, tone?: 'ok' | 'error') => void;
}

const SignedNumberInput: React.FC<{
  value: number;
  step?: number;
  onCommit: (next: number) => void;
  className?: string;
}> = ({ value, step = 1, onCommit, className }) => {
  const [text, setText] = useState(String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setText(String(value));
    }
  }, [value, focused]);

  return (
    <input
      type="text"
      inputMode="numeric"
      value={focused ? text : String(value)}
      onFocus={() => {
        setFocused(true);
        setText(String(value));
      }}
      onBlur={() => {
        setFocused(false);
        const parsed = parseFloat(text);
        if (Number.isFinite(parsed)) {
          onCommit(parsed);
          setText(String(parsed));
        } else {
          setText(String(value));
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const delta = (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 5 : 1);
          const next = (Number.isFinite(parseFloat(text)) ? parseFloat(text) : value) + delta;
          setText(String(next));
          onCommit(next);
        } else if (e.key === 'Enter') {
          (e.currentTarget as HTMLInputElement).blur();
        }
      }}
      onChange={(e) => {
        const raw = e.target.value;
        if (!/^-?\d*\.?\d*$/.test(raw)) return;
        setText(raw);
        if (raw !== '' && raw !== '-' && raw !== '.' && raw !== '-.') {
          const parsed = parseFloat(raw);
          if (Number.isFinite(parsed)) onCommit(parsed);
        }
      }}
      className={className}
    />
  );
};

export const CharacterStudio: React.FC<CharacterStudioProps> = ({
  modId,
  characters,
  selectedCharacterId,
  onOpenSpritesheetGenerator,
  onSaveCharacters,
  onToast,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(
    selectedCharacterId || characters[0]?.id || null
  );
  const [draft, setDraft] = useState<CharacterRecord | null>(
    characters.find((c) => c.id === selectedCharacterId) || characters[0] || null
  );
  const [activeAnim, setActiveAnim] = useState<AnimationName>('idle');
  const [onionSkin, setOnionSkin] = useState(true);
  const [beatBop, setBeatBop] = useState(true);
  const [detectedPrefixes, setDetectedPrefixes] = useState<string[]>([]);
  const [sparrowFrames, setSparrowFrames] = useState<SparrowFrame[]>([]);
  const [spriteImg, setSpriteImg] = useState<HTMLImageElement | null>(null);
  const [pickerPrefix, setPickerPrefix] = useState<string>('__all__');
  const [pickerSearch, setPickerSearch] = useState<string>('');
  const [addingAnim, setAddingAnim] = useState(false);
  const [newAnimName, setNewAnimName] = useState('');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const animStartRef = useRef<number>(performance.now());
  const assetsRef = useRef<LoadedCharacterAssets | null>(null);
  const draftRef = useRef<CharacterRecord | null>(draft);
  const rafRef = useRef<number>(0);
  const dragRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
    mode: 'position' | 'offset';
  } | null>(null);
  const [dragTarget, setDragTarget] = useState<'position' | 'offset'>('position');

  draftRef.current = draft;

  const spriteInputRef = useRef<HTMLInputElement | null>(null);
  const xmlInputRef = useRef<HTMLInputElement | null>(null);
  const framesInputRef = useRef<HTMLInputElement | null>(null);
  const iconInputRef = useRef<HTMLInputElement | null>(null);
  const winIconInputRef = useRef<HTMLInputElement | null>(null);
  const jsonInputRef = useRef<HTMLInputElement | null>(null);

  const lastExternalSelectedIdRef = useRef<string | null | undefined>(selectedCharacterId);

  useEffect(() => {
    if (selectedCharacterId && selectedCharacterId !== lastExternalSelectedIdRef.current) {
      lastExternalSelectedIdRef.current = selectedCharacterId;
      const hit = characters.find((c) => c.id === selectedCharacterId);
      if (hit) {
        setSelectedId(hit.id);
        setDraft(hit);
        return;
      }
    }
    if (!selectedCharacterId) {
      lastExternalSelectedIdRef.current = selectedCharacterId;
    }
    if (!selectedId && characters.length > 0) {
      setSelectedId(characters[0].id);
      setDraft(characters[0]);
    } else if (selectedId && !characters.some((c) => c.id === selectedId)) {
      const next = characters[0] || null;
      setSelectedId(next?.id || null);
      setDraft(next);
    }
  }, [characters, selectedId, selectedCharacterId]);

  // Only reload binary assets when asset IDs or source mode actually change
  const assetKey = draft
    ? [
        draft.id,
        draft.mode,
        draft.spriteAssetId || '',
        draft.xmlAssetId || '',
        draft.iconAssetId || '',
        draft.winIconAssetId || '',
        Object.keys(draft.animations)
          .map((a) => `${a}:${(draft.animations[a]?.frameAssetIds || []).join(',')}`)
          .join('|'),
      ].join('::')
    : '';

  useEffect(() => {
    let cancelled = false;
    const current = draftRef.current;
    if (!current) {
      assetsRef.current = null;
      setDetectedPrefixes([]);
      setSparrowFrames([]);
      setSpriteImg(null);
      return;
    }
    loadCharacterAssets(current).then((loaded) => {
      if (cancelled) return;
      assetsRef.current = loaded
        ? { ...loaded, record: draftRef.current || loaded.record }
        : null;
      setSpriteImg(loaded?.spriteImage || null);
      if (loaded?.sparrowFrames.length) {
        setSparrowFrames(loaded.sparrowFrames);
        setDetectedPrefixes(detectSparrowPrefixes(loaded.sparrowFrames));
      } else {
        setSparrowFrames([]);
        setDetectedPrefixes([]);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [assetKey]);

  // Keep loaded assets record in sync instantaneously whenever X/Y/offset/scale/flip changes
  useEffect(() => {
    if (draft && assetsRef.current && assetsRef.current.record.id === draft.id) {
      assetsRef.current = { ...assetsRef.current, record: draft };
    }
  }, [draft]);

  // Reset Sparrow atlas browser filters when switching characters or XML files
  useEffect(() => {
    setPickerPrefix('__all__');
    setPickerSearch('');
  }, [selectedId, draft?.xmlAssetId]);

  // Live 60fps canvas animation preview loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
    if (!ctx) return;

    const syncCanvasSize = () => {
      const dpr = getOptimalCanvasDpr();
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w > 0 && h > 0) {
        const tw = Math.round(w * dpr);
        const th = Math.round(h * dpr);
        if (canvas.width !== tw || canvas.height !== th) {
          canvas.width = tw;
          canvas.height = th;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        canvasSizeRef.current = { w, h };
      }
    };

    syncCanvasSize();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(syncCanvasSize);
      ro.observe(canvas);
    }

    const render = (now: number) => {
      const currentDraft = draftRef.current;
      const { w, h } = canvasSizeRef.current;
      if (currentDraft && w > 0 && h > 0) {
        // Background studio grid
        ctx.fillStyle = '#0d0e12';
        ctx.fillRect(0, 0, w, h);

        const step = 32;
        ctx.strokeStyle = 'rgba(255,255,255,0.04)';
        ctx.lineWidth = 1;
        for (let x = 0; x < w; x += step) {
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, h);
          ctx.stroke();
        }
        for (let y = 0; y < h; y += step) {
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(w, y);
          ctx.stroke();
        }

        const groundY = h * 0.84;
        const centerX = w * 0.5;
        ctx.strokeStyle = 'rgba(255,255,255,0.16)';
        ctx.beginPath();
        ctx.moveTo(0, groundY);
        ctx.lineTo(w, groundY);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(centerX, 0);
        ctx.lineTo(centerX, h);
        ctx.stroke();

        const beatPhase = ((now / 1000) * (120 / 60)) % 1;
        const bounce = beatBop ? Math.pow(1 - beatPhase, 3) : 0;

        // Always feed the live draft record into renderer
        const liveAssets: LoadedCharacterAssets = assetsRef.current && assetsRef.current.record.id === currentDraft.id
          ? { ...assetsRef.current, record: currentDraft }
          : {
              record: currentDraft,
              spriteImage: null,
              sparrowFrames: [],
              frameImages: {},
              iconImage: null,
              winIconImage: null,
            };

        if (onionSkin && activeAnim !== 'idle') {
          drawCharacter({
            ctx,
            assets: liveAssets,
            anim: 'idle',
            animElapsedSec: 0,
            x: centerX,
            y: groundY,
            baseScale: Math.min(w, h) / 420,
            beatBounce: 0,
            fallbackColor: currentDraft.healthColor,
            alpha: 0.25,
          });
        }

        drawCharacter({
          ctx,
          assets: liveAssets,
          anim: activeAnim,
          animElapsedSec: Math.max(0, (now - animStartRef.current) / 1000),
          x: centerX,
          y: groundY,
          baseScale: Math.min(w, h) / 420,
          beatBounce: bounce,
          fallbackColor: currentDraft.healthColor,
          label: currentDraft.name,
          forceLoop: activeAnim === 'idle',
        });
      }
      rafRef.current = requestAnimationFrame(render);
    };

    rafRef.current = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(rafRef.current);
      ro?.disconnect();
    };
  }, [Boolean(draft), activeAnim, onionSkin, beatBop]);

  const createCharacter = () => {
    const newChar: CharacterRecord = {
      id: makeId('char'),
      name: `Character ${characters.length + 1}`,
      mode: 'none',
      gridCols: 4,
      gridRows: 2,
      scale: 1,
      flipX: false,
      positionX: 0,
      positionY: 0,
      singDuration: 4,
      healthColor: '#06b6d4',
      animations: createEmptyAnimations(),
      updatedAt: Date.now(),
    };
    const next = [...characters, newChar];
    onSaveCharacters(next);
    setSelectedId(newChar.id);
    setDraft(newChar);
    onToast(`Created ${newChar.name}`);
  };

  const commitDraft = (next: CharacterRecord) => {
    draftRef.current = next;
    setDraft(next);
    const updated = characters.map((c) => (c.id === next.id ? { ...next, updatedAt: Date.now() } : c));
    onSaveCharacters(updated);
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const current = draftRef.current;
    if (!current) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    if (dragTarget === 'position') {
      dragRef.current = {
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        originX: current.positionX,
        originY: current.positionY,
        mode: 'position',
      };
    } else {
      const cfg = current.animations[activeAnim];
      dragRef.current = {
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        originX: cfg.offsetX,
        originY: cfg.offsetY,
        mode: 'offset',
      };
    }
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    const current = draftRef.current;
    const canvas = canvasRef.current;
    if (!drag || !current || !canvas || drag.pointerId !== e.pointerId) return;

    const w = Math.max(1, canvasSizeRef.current.w || canvas.clientWidth);
    const h = Math.max(1, canvasSizeRef.current.h || canvas.clientHeight);
    const baseScale = Math.min(w, h) / 420;
    const dxPx = e.clientX - drag.startClientX;
    const dyPx = e.clientY - drag.startClientY;

    if (drag.mode === 'position') {
      const factor = Math.max(0.05, baseScale * 0.4);
      commitDraft({
        ...current,
        positionX: Math.round(drag.originX + dxPx / factor),
        positionY: Math.round(drag.originY + dyPx / factor),
      });
    } else {
      const factor = Math.max(0.05, baseScale * current.scale * 0.55);
      const flipMult = current.flipX ? -1 : 1;
      const cfg = current.animations[activeAnim];
      commitDraft({
        ...current,
        animations: {
          ...current.animations,
          [activeAnim]: {
            ...cfg,
            offsetX: Math.round(drag.originX - (dxPx / factor) * flipMult),
            offsetY: Math.round(drag.originY - dyPx / factor),
          },
        },
      });
    }
  };

  const handleCanvasPointerUp = () => {
    dragRef.current = null;
  };

  const deleteCharacter = (id: string) => {
    const next = characters.filter((c) => c.id !== id);
    onSaveCharacters(next);
    const fallback = next[0] || null;
    setSelectedId(fallback?.id || null);
    setDraft(fallback);
    onToast('Character deleted.');
  };

  const triggerAnim = (anim: AnimationName) => {
    setActiveAnim(anim);
    animStartRef.current = performance.now();
  };

  const handleSpriteUpload = async (file?: File) => {
    if (!file || !draft) return;
    const saved = await saveAsset(modId, file, file.name, file.type || 'image/png');
    const isSparrow = Boolean(draft.xmlAssetId && draft.mode === 'sparrow');
    const nextMode: CharacterSourceMode = isSparrow
      ? 'sparrow'
      : draft.mode === 'none' || draft.mode === 'frames'
        ? 'grid'
        : draft.mode;
    commitDraft({
      ...draft,
      mode: nextMode,
      gridCols: draft.mode === 'none' ? 1 : draft.gridCols,
      gridRows: draft.mode === 'none' ? 1 : draft.gridRows,
      spriteAssetId: saved.id,
      spriteFileName: file.name,
    });
    onToast(`Imported spritesheet: ${file.name}`);
  };

  const handleXmlUpload = async (file?: File) => {
    if (!file || !draft) return;
    try {
      const text = await file.text();
      const frames = parseSparrowXml(text);
      const saved = await saveAsset(modId, new Blob([text], { type: 'application/xml' }), file.name, 'application/xml');
      const mapped = autoMapSparrowAnimations(frames, draft.animations);
      setDetectedPrefixes(detectSparrowPrefixes(frames));
      commitDraft({
        ...draft,
        mode: 'sparrow',
        xmlAssetId: saved.id,
        xmlFileName: file.name,
        animations: mapped,
      });
      onToast(`Parsed ${frames.length} Sparrow atlas frames.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Invalid Sparrow XML.', 'error');
    }
  };

  const handleFramesUpload = async (files?: FileList | null) => {
    if (!files || files.length === 0 || !draft) return;
    const sorted = Array.from(files).sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true })
    );
    const addedIds: string[] = [];
    for (const f of sorted) {
      const saved = await saveAsset(modId, f, f.name, f.type || 'image/png');
      addedIds.push(saved.id);
    }
    const existingIds = draft.animations[activeAnim]?.frameAssetIds || [];
    commitDraft({
      ...draft,
      mode: 'frames',
      animations: {
        ...draft.animations,
        [activeAnim]: {
          ...draft.animations[activeAnim],
          frameAssetIds: [...existingIds, ...addedIds],
        },
      },
    });
    onToast(`Added ${addedIds.length} sprite${addedIds.length === 1 ? '' : 's'} to ${animLabel(activeAnim)}.`);
  };

  const handleRemoveFrame = (assetId: string) => {
    if (!draft) return;
    const existing = draft.animations[activeAnim]?.frameAssetIds || [];
    commitDraft({
      ...draft,
      animations: {
        ...draft.animations,
        [activeAnim]: {
          ...draft.animations[activeAnim],
          frameAssetIds: existing.filter((id) => id !== assetId),
        },
      },
    });
  };

  const handleClearFrames = () => {
    if (!draft) return;
    commitDraft({
      ...draft,
      animations: {
        ...draft.animations,
        [activeAnim]: {
          ...draft.animations[activeAnim],
          frameAssetIds: [],
        },
      },
    });
    onToast(`Cleared sprites for ${animLabel(activeAnim)}.`);
  };

  const handleIconUpload = async (file?: File) => {
    if (!file || !draft) return;
    const saved = await saveAsset(modId, file, file.name, file.type || 'image/png');
    if (file.name.toLowerCase().startsWith('win-')) {
      commitDraft({ ...draft, winIconAssetId: saved.id, winIconFileName: file.name });
      onToast(`Detected & imported winning icon: ${file.name}`);
      return;
    }
    commitDraft({ ...draft, iconAssetId: saved.id, iconFileName: file.name });
    onToast(`Imported health icon: ${file.name}`);
  };

  const handleWinIconUpload = async (file?: File) => {
    if (!file || !draft) return;
    const saved = await saveAsset(modId, file, file.name, file.type || 'image/png');
    commitDraft({ ...draft, winIconAssetId: saved.id, winIconFileName: file.name });
    onToast(`Imported winning icon: ${file.name}`);
  };

  const handleImportCharJson = async (file?: File) => {
    if (!file || !draft) return;
    try {
      const text = await file.text();
      const patch = parsePsychCharacterJson(text);
      commitDraft({
        ...draft,
        ...patch,
        animations: patch.animations || draft.animations,
      });
      onToast('Imported Psych Engine character JSON.');
    } catch {
      onToast('Invalid character JSON file.', 'error');
    }
  };

  const handleExportCharJson = () => {
    if (!draft) return;
    const json = exportPsychCharacterJson(draft);
    const safe = draft.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'character';
    triggerDownload(new Blob([json], { type: 'application/json' }), `${safe}.json`);
    onToast('Exported Psych Engine character JSON.');
  };

  const animLabel = (name: string) => ANIMATION_LABELS[name] || name;

  const builtInSet = new Set<string>(ANIMATION_NAMES);
  const orderedAnimNames = draft
    ? [
        ...ANIMATION_NAMES.filter((a) => draft.animations[a]),
        ...Object.keys(draft.animations).filter((a) => !builtInSet.has(a)),
      ]
    : [...ANIMATION_NAMES];

  const handleAddCustomAnim = () => {
    if (!draft) return;
    const clean = newAnimName.trim();
    if (!clean) return;
    if (draft.animations[clean]) {
      setActiveAnim(clean);
      setAddingAnim(false);
      setNewAnimName('');
      onToast(`Switched to existing animation "${clean}".`);
      return;
    }
    const nextDraft: CharacterRecord = {
      ...draft,
      animations: {
        ...draft.animations,
        [clean]: {
          anim: clean,
          prefix: clean,
          fps: 24,
          loop: false,
          offsetX: 0,
          offsetY: 0,
          holdTimeoutMs: DEFAULT_HOLD_TIMEOUT_MS,
          indices: [],
          gridFrames: [0],
          frameAssetIds: [],
        },
      },
    };
    commitDraft(nextDraft);
    setActiveAnim(clean);
    animStartRef.current = performance.now();
    setAddingAnim(false);
    setNewAnimName('');
    onToast(`Added animation "${clean}".`);
  };

  const handleDeleteCustomAnim = (name: string) => {
    if (!draft || builtInSet.has(name)) return;
    const nextAnims = { ...draft.animations };
    delete nextAnims[name];
    commitDraft({ ...draft, animations: nextAnims });
    if (activeAnim === name) {
      setActiveAnim('idle');
      animStartRef.current = performance.now();
    }
    onToast(`Removed animation "${name}".`);
  };

  const activeCfg = draft?.animations[activeAnim] || draft?.animations.idle;

  const updateActiveAnim = (patch: Partial<NonNullable<typeof activeCfg>>) => {
    if (!draft || !activeCfg) return;
    commitDraft({
      ...draft,
      animations: {
        ...draft.animations,
        [activeAnim]: { ...activeCfg, ...patch },
      },
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold tracking-tight">Characters</h2>
          <p className="text-sm text-[#939aab] mt-0.5">
            Import FNF Sparrow XML atlases, grid sprite sheets, or multi-image frame sequences.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onOpenSpritesheetGenerator && (
            <button
              type="button"
              onClick={() => onOpenSpritesheetGenerator(draft?.id || null)}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-medium flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-4 h-4 text-[#ff4655]" />
              Spritesheet &amp; XML Generator
            </button>
          )}
          <button
            onClick={createCharacter}
            className="min-h-[44px] px-4 py-2 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-sm font-semibold flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            New Character
          </button>
        </div>
      </div>

      {characters.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#373c4b] bg-[#15171e]/60 px-6 py-14 text-center">
          <p className="font-display text-lg font-semibold">No characters yet</p>
          <p className="text-sm text-[#939aab] mt-1 max-w-md mx-auto">
            Songs still play with minimal silhouette performers until you add custom sprites or build a Sparrow atlas from images.
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2.5">
            <button
              onClick={createCharacter}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-sm font-medium inline-flex items-center gap-2"
            >
              <Plus className="w-4 h-4" />
              Create First Character
            </button>
            {onOpenSpritesheetGenerator && (
              <button
                type="button"
                onClick={() => onOpenSpritesheetGenerator(null)}
                className="min-h-[44px] px-4 py-2 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-sm font-semibold inline-flex items-center gap-2"
              >
                <Sparkles className="w-4 h-4" />
                Build Sheet + XML from Images
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Character Selector List */}
          <div className="lg:col-span-3 space-y-2">
            {characters.map((c) => (
              <div
                key={c.id}
                onClick={() => {
                  setSelectedId(c.id);
                  setDraft(c);
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    setSelectedId(c.id);
                    setDraft(c);
                  }
                }}
                className={`p-3.5 rounded-xl border transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                  selectedId === c.id
                    ? 'bg-[#1c1f29] border-[#ff4655]'
                    : 'bg-[#15171e] border-[#272b36] hover:border-[#373c4b]'
                }`}
              >
                <div className="min-w-0">
                  <div className="text-sm font-semibold truncate">{c.name}</div>
                  <div className="text-xs text-[#939aab] mt-0.5 flex items-center gap-1 flex-wrap">
                    <span>
                      {c.mode === 'none'
                        ? 'Silhouette'
                        : c.mode === 'sparrow'
                          ? 'Sparrow XML'
                          : c.mode === 'grid'
                            ? 'Grid Sheet'
                            : 'Frame Sequence'}
                    </span>
                    {c.jsonFileName && (
                      <span
                        className="font-mono text-[10px] text-[#06b6d4]"
                        title={c.jsonFileName}
                      >
                        · JSON
                      </span>
                    )}
                  </div>
                </div>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    deleteCharacter(c.id);
                  }}
                  aria-label={`Delete ${c.name}`}
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-[#939aab] hover:text-[#f43f5e] hover:bg-[#0d0e12]"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>

          {/* Preview & Editor */}
          {draft && (
            <div className="lg:col-span-9 space-y-6">
              {/* Live 60fps Preview Stage */}
              <div className="rounded-2xl border border-[#272b36] bg-[#15171e] overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-[#272b36]">
                  <div className="flex items-center gap-3 text-xs text-[#939aab]">
                    <span className="font-semibold text-[#f2f4f8]">Animation Preview</span>
                    <span>·</span>
                    <span>{animLabel(activeAnim)}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <div className="inline-flex items-center p-0.5 rounded-lg bg-[#0d0e12] border border-[#272b36]">
                      <button
                        type="button"
                        onClick={() => setDragTarget('position')}
                        className={`min-h-[36px] px-3 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                          dragTarget === 'position'
                            ? 'bg-[#1c1f29] text-[#f2f4f8]'
                            : 'text-[#939aab] hover:text-[#f2f4f8]'
                        }`}
                      >
                        Drag Pos
                      </button>
                      <button
                        type="button"
                        onClick={() => setDragTarget('offset')}
                        className={`min-h-[36px] px-3 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                          dragTarget === 'offset'
                            ? 'bg-[#1c1f29] text-[#f2f4f8]'
                            : 'text-[#939aab] hover:text-[#f2f4f8]'
                        }`}
                      >
                        Drag Offset
                      </button>
                    </div>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={onionSkin}
                        onChange={(e) => setOnionSkin(e.target.checked)}
                        className="w-3.5 h-3.5 accent-[#ff4655]"
                      />
                      Onion Skin
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={beatBop}
                        onChange={(e) => setBeatBop(e.target.checked)}
                        className="w-3.5 h-3.5 accent-[#ff4655]"
                      />
                      Beat Bob
                    </label>
                  </div>
                </div>

                <div className="relative h-72 sm:h-80 w-full">
                  <canvas
                    ref={canvasRef}
                    onPointerDown={handleCanvasPointerDown}
                    onPointerMove={handleCanvasPointerMove}
                    onPointerUp={handleCanvasPointerUp}
                    onPointerCancel={handleCanvasPointerUp}
                    className="block w-full h-full touch-canvas cursor-grab active:cursor-grabbing"
                  />
                  <div className="pointer-events-none absolute bottom-2 right-3 text-[11px] font-mono text-[#939aab]/80 bg-[#0d0e12]/70 px-2 py-1 rounded-md tabular-nums">
                    {dragTarget === 'position'
                      ? `Pos (${draft.positionX}, ${draft.positionY})`
                      : `Offset (${activeCfg?.offsetX ?? 0}, ${activeCfg?.offsetY ?? 0})`}
                  </div>
                </div>

                <div className="p-3 border-t border-[#272b36] space-y-2 bg-[#111319]">
                  <div className="flex flex-wrap gap-1.5">
                    {orderedAnimNames.map((anim) => {
                      const isCustom = !builtInSet.has(anim);
                      return (
                        <button
                          key={anim}
                          onClick={() => triggerAnim(anim)}
                          className={`min-h-[38px] px-3 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                            activeAnim === anim
                              ? 'bg-[#ff4655] text-white'
                              : isCustom
                                ? 'bg-[#1c1f29] border border-[#06b6d4]/40 text-[#e2f8ff] hover:text-white'
                                : 'bg-[#1c1f29] text-[#939aab] hover:text-[#f2f4f8]'
                          }`}
                        >
                          {animLabel(anim)}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => setAddingAnim((v) => !v)}
                      className="min-h-[38px] px-3 rounded-lg border border-dashed border-[#373c4b] hover:border-[#ff4655] text-xs font-medium text-[#f2f4f8] inline-flex items-center gap-1 whitespace-nowrap transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5 text-[#ff4655]" />
                      Add Animation
                    </button>
                  </div>

                  {addingAnim && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleAddCustomAnim();
                      }}
                      className="flex flex-wrap items-center gap-2 pt-1"
                    >
                      <input
                        type="text"
                        autoFocus
                        placeholder="Animation name (e.g. hey, attack, singLEFT-alt)"
                        value={newAnimName}
                        onChange={(e) => setNewAnimName(e.target.value)}
                        className="flex-1 min-w-[200px] min-h-[36px] px-3 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono text-[#f2f4f8] placeholder:text-[#687082]"
                      />
                      <button
                        type="submit"
                        disabled={!newAnimName.trim()}
                        className="min-h-[36px] px-3 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs font-semibold disabled:opacity-40 whitespace-nowrap"
                      >
                        Add
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAddingAnim(false);
                          setNewAnimName('');
                        }}
                        className="min-h-[36px] px-2.5 rounded-lg bg-[#1c1f29] text-xs text-[#939aab] hover:text-white whitespace-nowrap"
                      >
                        Cancel
                      </button>
                    </form>
                  )}
                </div>
              </div>

              {/* Hidden File Inputs */}
              <input
                ref={spriteInputRef}
                type="file"
                accept="image/png,image/webp,image/jpeg"
                className="hidden"
                onChange={(e) => {
                  handleSpriteUpload(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <input
                ref={xmlInputRef}
                type="file"
                accept=".xml,application/xml,text/xml"
                className="hidden"
                onChange={(e) => {
                  handleXmlUpload(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <input
                ref={framesInputRef}
                type="file"
                accept="image/png,image/webp,image/jpeg"
                multiple
                className="hidden"
                onChange={(e) => {
                  handleFramesUpload(e.target.files);
                  e.target.value = '';
                }}
              />
              <input
                ref={iconInputRef}
                type="file"
                accept="image/png,image/webp,image/jpeg"
                className="hidden"
                onChange={(e) => {
                  handleIconUpload(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <input
                ref={winIconInputRef}
                type="file"
                accept="image/png,image/webp,image/jpeg"
                className="hidden"
                onChange={(e) => {
                  handleWinIconUpload(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <input
                ref={jsonInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  handleImportCharJson(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />

              {/* Settings & Importer Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* Identity & Assets */}
                <div className="rounded-2xl border border-[#272b36] bg-[#15171e] p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="font-display text-base font-semibold">Character Assets</h3>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => jsonInputRef.current?.click()}
                        className="min-h-[34px] px-2.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs flex items-center gap-1 whitespace-nowrap"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        JSON
                      </button>
                      <button
                        onClick={handleExportCharJson}
                        className="min-h-[34px] px-2.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs flex items-center gap-1 whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" />
                        JSON
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <label className="col-span-2 block">
                      <span className="text-xs text-[#939aab]">Name</span>
                      <input
                        type="text"
                        value={draft.name}
                        onChange={(e) => commitDraft({ ...draft, name: e.target.value })}
                        className="mt-1 w-full px-3 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm"
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs text-[#939aab]">Source Mode</span>
                      <select
                        value={draft.mode}
                        onChange={(e) =>
                          commitDraft({ ...draft, mode: e.target.value as CharacterSourceMode })
                        }
                        className="mt-1 w-full px-3 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm"
                      >
                        <option value="none">Silhouette</option>
                        <option value="sparrow">Sparrow XML Atlas</option>
                        <option value="grid">Grid Sprite Sheet</option>
                        <option value="frames">Frame Sequence</option>
                      </select>
                    </label>
                    <label className="block">
                      <span className="text-xs text-[#939aab]">Health Bar Color</span>
                      <div className="mt-1 flex items-center gap-2">
                        <input
                          type="color"
                          value={draft.healthColor}
                          onChange={(e) => commitDraft({ ...draft, healthColor: e.target.value })}
                          className="w-10 h-9 rounded bg-transparent border border-[#272b36] cursor-pointer"
                        />
                        <span className="font-mono text-xs text-[#939aab]">{draft.healthColor}</span>
                      </div>
                    </label>
                  </div>

                  <div className="space-y-2 pt-2">
                    <button
                      onClick={() => spriteInputRef.current?.click()}
                      className="w-full min-h-[44px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <ImageIcon className="w-4 h-4 text-[#06b6d4] shrink-0" />
                        <span className="truncate">
                          {draft.spriteFileName || 'Import Spritesheet PNG'}
                        </span>
                      </span>
                      <span className="text-[#939aab] shrink-0">PNG</span>
                    </button>

                    <button
                      onClick={() => xmlInputRef.current?.click()}
                      className="w-full min-h-[44px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <FileCode2 className="w-4 h-4 text-[#d946ef] shrink-0" />
                        <span className="truncate">
                          {draft.xmlFileName || 'Import Sparrow Atlas XML'}
                        </span>
                      </span>
                      <span className="text-[#939aab] shrink-0">XML</span>
                    </button>

                    {onOpenSpritesheetGenerator && (
                      <button
                        type="button"
                        onClick={() => onOpenSpritesheetGenerator(draft.id)}
                        className="w-full min-h-[42px] px-3 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#373c4b] flex items-center justify-between gap-2 text-xs text-[#f2f4f8]"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <Sparkles className="w-4 h-4 text-[#ff4655] shrink-0" />
                          <span className="truncate">Build Sheet + XML from Images</span>
                        </span>
                        <span className="text-[#939aab] shrink-0">Generator</span>
                      </button>
                    )}

                    <button
                      onClick={() => iconInputRef.current?.click()}
                      className="w-full min-h-[44px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <ImageIcon className="w-4 h-4 text-[#22c55e] shrink-0" />
                        <span className="truncate">
                          {draft.iconFileName || 'Import Health Icon PNG (optional)'}
                        </span>
                      </span>
                      <span className="text-[#939aab] shrink-0">Icon</span>
                    </button>

                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => winIconInputRef.current?.click()}
                        className="flex-1 min-h-[44px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] flex items-center justify-between gap-2 text-xs min-w-0"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <ImageIcon className="w-4 h-4 text-[#f59e0b] shrink-0" />
                          <span className="truncate">
                            {draft.winIconFileName || 'Import Winning Icon PNG (win-...)'}
                          </span>
                        </span>
                        <span className="text-[#939aab] shrink-0">Win</span>
                      </button>
                      {draft.winIconAssetId && (
                        <button
                          type="button"
                          onClick={() =>
                            commitDraft({
                              ...draft,
                              winIconAssetId: undefined,
                              winIconFileName: undefined,
                            })
                          }
                          aria-label="Remove winning icon"
                          className="min-h-[44px] min-w-[40px] rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-[#939aab] hover:text-[#f43f5e] flex items-center justify-center"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  </div>

                  {draft.mode === 'grid' && (
                    <div className="grid grid-cols-2 gap-3 pt-2 border-t border-[#272b36]">
                      <label className="block">
                        <span className="text-xs text-[#939aab]">Grid Columns</span>
                        <input
                          type="number"
                          min={1}
                          max={32}
                          value={draft.gridCols}
                          onChange={(e) =>
                            commitDraft({ ...draft, gridCols: Math.max(1, Number(e.target.value) || 1) })
                          }
                          className="mt-1 w-full px-3 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono tabular-nums"
                        />
                      </label>
                      <label className="block">
                        <span className="text-xs text-[#939aab]">Grid Rows</span>
                        <input
                          type="number"
                          min={1}
                          max={32}
                          value={draft.gridRows}
                          onChange={(e) =>
                            commitDraft({ ...draft, gridRows: Math.max(1, Number(e.target.value) || 1) })
                          }
                          className="mt-1 w-full px-3 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono tabular-nums"
                        />
                      </label>
                    </div>
                  )}

                  <div className="space-y-3 pt-2 border-t border-[#272b36]">
                    <div className="grid grid-cols-3 gap-3">
                      <label className="block">
                        <span className="text-xs text-[#939aab]">Scale</span>
                        <input
                          type="number"
                          step={0.05}
                          min={0.2}
                          max={4}
                          value={draft.scale}
                          onChange={(e) => {
                            const v = parseFloat(e.target.value);
                            if (Number.isFinite(v) && v >= 0.1) {
                              commitDraft({ ...draft, scale: v });
                            }
                          }}
                          className="mt-1 w-full px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono tabular-nums"
                        />
                      </label>
                      <label className="block">
                        <span className="text-xs text-[#939aab]">Pos X</span>
                        <SignedNumberInput
                          value={Number.isFinite(draft.positionX) ? draft.positionX : 0}
                          step={10}
                          onCommit={(v) => commitDraft({ ...draft, positionX: v })}
                          className="mt-1 w-full px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono tabular-nums"
                        />
                      </label>
                      <label className="block">
                        <span className="text-xs text-[#939aab]">Pos Y</span>
                        <SignedNumberInput
                          value={Number.isFinite(draft.positionY) ? draft.positionY : 0}
                          step={10}
                          onCommit={(v) => commitDraft({ ...draft, positionY: v })}
                          className="mt-1 w-full px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono tabular-nums"
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <label className="block">
                        <span className="text-[11px] text-[#939aab] flex justify-between">
                          <span>Move X</span>
                          <span className="font-mono tabular-nums">{draft.positionX}</span>
                        </span>
                        <input
                          type="range"
                          min={-600}
                          max={600}
                          step={5}
                          value={Math.max(-600, Math.min(600, draft.positionX))}
                          onChange={(e) =>
                            commitDraft({ ...draft, positionX: Number(e.target.value) })
                          }
                          className="mt-1.5 w-full accent-[#ff4655]"
                        />
                      </label>
                      <label className="block">
                        <span className="text-[11px] text-[#939aab] flex justify-between">
                          <span>Move Y</span>
                          <span className="font-mono tabular-nums">{draft.positionY}</span>
                        </span>
                        <input
                          type="range"
                          min={-400}
                          max={400}
                          step={5}
                          value={Math.max(-400, Math.min(400, draft.positionY))}
                          onChange={(e) =>
                            commitDraft({ ...draft, positionY: Number(e.target.value) })
                          }
                          className="mt-1.5 w-full accent-[#ff4655]"
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-2 gap-3 pt-1">
                      <label className="block">
                        <span className="text-xs text-[#939aab]">Sing Hold (steps)</span>
                        <input
                          type="number"
                          min={1}
                          max={16}
                          step={0.5}
                          value={draft.singDuration ?? 4}
                          onChange={(e) => {
                            const v = parseFloat(e.target.value);
                            if (Number.isFinite(v) && v >= 0.5) {
                              commitDraft({ ...draft, singDuration: Math.min(16, v) });
                            }
                          }}
                          className="mt-1 w-full px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono tabular-nums"
                        />
                      </label>
                      <label className="block">
                        <span className="text-xs text-[#939aab]">Idle Every (beats)</span>
                        <input
                          type="number"
                          min={1}
                          max={8}
                          step={1}
                          value={draft.idleEveryBeats ?? 1}
                          onChange={(e) => {
                            const v = Math.round(Number(e.target.value) || 1);
                            commitDraft({ ...draft, idleEveryBeats: Math.max(1, Math.min(8, v)) });
                          }}
                          className="mt-1 w-full px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono tabular-nums"
                        />
                      </label>
                    </div>
                  </div>

                  <div className="space-y-2 pt-1">
                    <label className="flex items-center justify-between text-xs cursor-pointer">
                      <span>Flip character horizontally</span>
                      <input
                        type="checkbox"
                        checked={draft.flipX}
                        onChange={(e) => commitDraft({ ...draft, flipX: e.target.checked })}
                        className="w-4 h-4 accent-[#ff4655]"
                      />
                    </label>
                    <label className="flex items-center justify-between text-xs cursor-pointer">
                      <span>Flip health icon</span>
                      <input
                        type="checkbox"
                        checked={Boolean(draft.iconFlipX)}
                        onChange={(e) => commitDraft({ ...draft, iconFlipX: e.target.checked })}
                        className="w-4 h-4 accent-[#ff4655]"
                      />
                    </label>
                  </div>
                </div>

                {/* Selected Animation Controls */}
                {activeCfg && (
                  <div className="rounded-2xl border border-[#272b36] bg-[#15171e] p-5 space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-display text-base font-semibold truncate">
                        Pose: {animLabel(activeAnim)}
                      </h3>
                      {!builtInSet.has(activeAnim) && (
                        <button
                          type="button"
                          onClick={() => handleDeleteCustomAnim(activeAnim)}
                          className="text-xs text-[#f43f5e] hover:underline whitespace-nowrap shrink-0"
                        >
                          Remove
                        </button>
                      )}
                    </div>

                    {draft.mode === 'sparrow' && (
                      <div className="space-y-3">
                        <label className="block">
                          <span className="text-xs text-[#939aab]">XML Prefix</span>
                          {detectedPrefixes.length > 0 ? (
                            <select
                              value={activeCfg.prefix}
                              onChange={(e) =>
                                updateActiveAnim({
                                  prefix: e.target.value,
                                  sparrowFrameNames: undefined,
                                })
                              }
                              className="mt-1 w-full px-3 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono"
                            >
                              <option value="">(None)</option>
                              {detectedPrefixes.map((p) => (
                                <option key={p} value={p}>
                                  {p}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              type="text"
                              value={activeCfg.prefix}
                              onChange={(e) =>
                                updateActiveAnim({
                                  prefix: e.target.value,
                                  sparrowFrameNames: undefined,
                                })
                              }
                              className="mt-1 w-full px-3 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono"
                            />
                          )}
                        </label>

                        {activeCfg.sparrowFrameNames && activeCfg.sparrowFrameNames.length > 0 ? (
                          <div className="flex items-center justify-between text-xs text-[#939aab]">
                            <span className="font-mono">
                              Using {activeCfg.sparrowFrameNames.length} picked Sparrow frame
                              {activeCfg.sparrowFrameNames.length === 1 ? '' : 's'}
                            </span>
                            <button
                              type="button"
                              onClick={() => updateActiveAnim({ sparrowFrameNames: undefined })}
                              className="text-[#ff4655] hover:text-[#ff5b69] font-medium whitespace-nowrap"
                            >
                              Reset to Prefix
                            </button>
                          </div>
                        ) : (
                          sparrowFrames.length > 0 && (
                            <div className="flex items-center justify-between text-xs text-[#939aab]">
                              <span className="font-mono">
                                {getFramesForAnimation(sparrowFrames, activeCfg).length} frames from prefix
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  const matched = getFramesForAnimation(sparrowFrames, activeCfg);
                                  updateActiveAnim({
                                    sparrowFrameNames: matched.map((f) => f.name),
                                  });
                                }}
                                className="text-[#06b6d4] hover:underline font-medium whitespace-nowrap"
                              >
                                Customize Frames
                              </button>
                            </div>
                          )
                        )}
                      </div>
                    )}

                    {draft.mode === 'grid' && (
                      <label className="block">
                        <span className="text-xs text-[#939aab]">
                          Frame Indices (comma-separated, e.g. 0,1,2)
                        </span>
                        <input
                          type="text"
                          value={(activeCfg.gridFrames || []).join(',')}
                          onChange={(e) => {
                            const nums = e.target.value
                              .split(',')
                              .map((s) => parseInt(s.trim(), 10))
                              .filter((n) => Number.isFinite(n) && n >= 0);
                            updateActiveAnim({ gridFrames: nums });
                          }}
                          className="mt-1 w-full px-3 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono"
                        />
                      </label>
                    )}

                    {draft.mode === 'frames' && (
                      <div className="space-y-2.5">
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => framesInputRef.current?.click()}
                            className="flex-1 min-h-[44px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] flex items-center justify-between text-xs"
                          >
                            <span className="flex items-center gap-2">
                              <Layers className="w-4 h-4 text-[#ff4655]" />
                              Add PNG Frames to {animLabel(activeAnim)}
                            </span>
                            <span className="font-mono text-[#939aab]">
                              {activeCfg.frameAssetIds?.length || 0} frames
                            </span>
                          </button>
                          {(activeCfg.frameAssetIds?.length || 0) > 0 && (
                            <button
                              onClick={handleClearFrames}
                              className="min-h-[44px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs text-[#f43f5e] whitespace-nowrap"
                            >
                              Clear
                            </button>
                          )}
                        </div>

                        {(activeCfg.frameAssetIds?.length || 0) > 0 && (
                          <div className="flex flex-wrap gap-2">
                            {(activeCfg.frameAssetIds || []).map((id, idx) => (
                              <div
                                key={`${id}_${idx}`}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-[11px] font-mono text-[#939aab]"
                              >
                                <span>Frame {idx + 1}</span>
                                <button
                                  type="button"
                                  onClick={() => handleRemoveFrame(id)}
                                  aria-label={`Remove frame ${idx + 1}`}
                                  className="text-[#939aab] hover:text-[#f43f5e] ml-0.5"
                                >
                                  ×
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    <div className="space-y-3">
                      <div className="grid grid-cols-3 gap-3">
                        <label className="block">
                          <span className="text-xs text-[#939aab]">Offset X</span>
                          <SignedNumberInput
                            value={activeCfg.offsetX}
                            step={5}
                            onCommit={(v) => updateActiveAnim({ offsetX: v })}
                            className="mt-1 w-full px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono tabular-nums"
                          />
                        </label>
                        <label className="block">
                          <span className="text-xs text-[#939aab]">Offset Y</span>
                          <SignedNumberInput
                            value={activeCfg.offsetY}
                            step={5}
                            onCommit={(v) => updateActiveAnim({ offsetY: v })}
                            className="mt-1 w-full px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono tabular-nums"
                          />
                        </label>
                        <label className="block">
                          <span className="text-xs text-[#939aab]">FPS</span>
                          <input
                            type="number"
                            min={1}
                            max={60}
                            value={activeCfg.fps}
                            onChange={(e) =>
                              updateActiveAnim({
                                fps: Math.max(1, Math.min(60, Number(e.target.value) || 24)),
                              })
                            }
                            className="mt-1 w-full px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono tabular-nums"
                          />
                        </label>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <label className="block">
                          <span className="text-[11px] text-[#939aab] flex justify-between">
                            <span>Offset X Slider</span>
                            <span className="font-mono tabular-nums">{activeCfg.offsetX}</span>
                          </span>
                          <input
                            type="range"
                            min={-300}
                            max={300}
                            step={2}
                            value={Math.max(-300, Math.min(300, activeCfg.offsetX))}
                            onChange={(e) => updateActiveAnim({ offsetX: Number(e.target.value) })}
                            className="mt-1.5 w-full accent-[#ff4655]"
                          />
                        </label>
                        <label className="block">
                          <span className="text-[11px] text-[#939aab] flex justify-between">
                            <span>Offset Y Slider</span>
                            <span className="font-mono tabular-nums">{activeCfg.offsetY}</span>
                          </span>
                          <input
                            type="range"
                            min={-300}
                            max={300}
                            step={2}
                            value={Math.max(-300, Math.min(300, activeCfg.offsetY))}
                            onChange={(e) => updateActiveAnim({ offsetY: Number(e.target.value) })}
                            className="mt-1.5 w-full accent-[#ff4655]"
                          />
                        </label>
                      </div>
                    </div>

                    <label className="flex items-center justify-between gap-3 text-xs pt-1">
                      <div className="min-w-0">
                        <div className="text-[#f2f4f8]">Frame Timeout (ms)</div>
                        <div className="text-[11px] text-[#939aab]">
                          Hold last frame before returning or restarting
                        </div>
                      </div>
                      <input
                        type="number"
                        min={0}
                        max={5000}
                        step={50}
                        value={activeCfg.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS}
                        onChange={(e) => {
                          const v = Math.round(Number(e.target.value) || 0);
                          updateActiveAnim({ holdTimeoutMs: Math.max(0, Math.min(5000, v)) });
                        }}
                        className="w-24 px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono tabular-nums text-right shrink-0"
                      />
                    </label>

                    <label className="flex items-center justify-between text-xs cursor-pointer">
                      <span>Loop animation</span>
                      <input
                        type="checkbox"
                        checked={activeCfg.loop}
                        onChange={(e) => updateActiveAnim({ loop: e.target.checked })}
                        className="w-4 h-4 accent-[#ff4655]"
                      />
                    </label>

                    <div className="pt-2 border-t border-[#272b36] flex items-center justify-between text-xs text-[#939aab]">
                      <span>All changes save automatically.</span>
                      <span className="inline-flex items-center gap-1 text-[#22c55e]">
                        <Save className="w-3.5 h-3.5" />
                        Saved
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* Sparrow Atlas Frame Picker: pick & order sprites straight from the loaded XML sheet */}
              {draft.mode === 'sparrow' && sparrowFrames.length > 0 && activeCfg && (() => {
                const activeSequence = getFramesForAnimation(sparrowFrames, activeCfg);
                const byName = new Map(sparrowFrames.map((f) => [f.name, f]));
                const searchLower = pickerSearch.trim().toLowerCase();
                const filteredFrames = sparrowFrames.filter((f) => {
                  if (pickerPrefix !== '__all__') {
                    const p = f.name.replace(/\d+$/, '').trim();
                    if (p !== pickerPrefix) return false;
                  }
                  if (searchLower && !f.name.toLowerCase().includes(searchLower)) return false;
                  return true;
                });

                const appendSparrowFrame = (frameName: string) => {
                  const baseNames =
                    activeCfg.sparrowFrameNames && activeCfg.sparrowFrameNames.length > 0
                      ? activeCfg.sparrowFrameNames
                      : activeSequence.map((f) => f.name);
                  updateActiveAnim({ sparrowFrameNames: [...baseNames, frameName] });
                };

                const addAllFiltered = () => {
                  const baseNames =
                    activeCfg.sparrowFrameNames && activeCfg.sparrowFrameNames.length > 0
                      ? activeCfg.sparrowFrameNames
                      : activeSequence.map((f) => f.name);
                  const names = filteredFrames.map((f) => f.name);
                  updateActiveAnim({ sparrowFrameNames: [...baseNames, ...names] });
                  onToast(`Added ${names.length} frames to ${animLabel(activeAnim)}.`);
                };

                const removeAt = (idx: number) => {
                  const baseNames =
                    activeCfg.sparrowFrameNames && activeCfg.sparrowFrameNames.length > 0
                      ? activeCfg.sparrowFrameNames
                      : activeSequence.map((f) => f.name);
                  updateActiveAnim({
                    sparrowFrameNames: baseNames.filter((_, i) => i !== idx),
                  });
                };

                const moveFrame = (idx: number, dir: -1 | 1) => {
                  const baseNames =
                    activeCfg.sparrowFrameNames && activeCfg.sparrowFrameNames.length > 0
                      ? [...activeCfg.sparrowFrameNames]
                      : activeSequence.map((f) => f.name);
                  const target = idx + dir;
                  if (target < 0 || target >= baseNames.length) return;
                  [baseNames[idx], baseNames[target]] = [baseNames[target], baseNames[idx]];
                  updateActiveAnim({ sparrowFrameNames: baseNames });
                };

                return (
                  <div className="rounded-2xl border border-[#272b36] bg-[#15171e] p-5 space-y-5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div>
                        <h3 className="font-display text-base font-semibold">
                          Pick Sprites from Sparrow Atlas
                        </h3>
                        <p className="text-xs text-[#939aab] mt-0.5">
                          Click any frame below to add it directly to{' '}
                          <span className="text-[#f2f4f8] font-medium">
                            {animLabel(activeAnim)}
                          </span>
                          .
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={pickerPrefix}
                          onChange={(e) => setPickerPrefix(e.target.value)}
                          aria-label="Filter by XML prefix"
                          className="min-h-[38px] px-2.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
                        >
                          <option value="__all__">All Prefixes ({sparrowFrames.length})</option>
                          {detectedPrefixes.map((p) => (
                            <option key={p} value={p}>
                              {p}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          placeholder="Search frame..."
                          value={pickerSearch}
                          onChange={(e) => setPickerSearch(e.target.value)}
                          className="min-h-[38px] w-40 px-2.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs text-[#f2f4f8] placeholder:text-[#687082]"
                        />
                        <button
                          type="button"
                          onClick={addAllFiltered}
                          disabled={filteredFrames.length === 0}
                          className="min-h-[38px] px-3 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs font-semibold whitespace-nowrap disabled:opacity-40"
                        >
                          Add All Shown ({filteredFrames.length})
                        </button>
                      </div>
                    </div>

                    {/* Current Active Pose Ordered Sequence Strip */}
                    <div className="space-y-2 pt-3 border-t border-[#272b36]">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-[#f2f4f8]">
                          {animLabel(activeAnim)} Sequence ({activeSequence.length})
                        </span>
                        {activeCfg.sparrowFrameNames && activeCfg.sparrowFrameNames.length > 0 && (
                          <button
                            type="button"
                            onClick={() => updateActiveAnim({ sparrowFrameNames: undefined })}
                            className="text-xs text-[#f43f5e] hover:underline"
                          >
                            Reset to Prefix
                          </button>
                        )}
                      </div>

                      {activeSequence.length === 0 ? (
                        <p className="text-xs text-[#687082] py-2">
                          No frames selected for this pose yet. Click frames below to add them.
                        </p>
                      ) : (
                        <div className="flex items-center gap-2 overflow-x-auto pb-2">
                          {activeSequence.map((frame, idx) => (
                            <div
                              key={`${frame.name}_${idx}`}
                              className="shrink-0 w-[86px] rounded-xl bg-[#0d0e12] border border-[#272b36] p-1.5 space-y-1"
                            >
                              <div className="flex justify-center bg-[#15171e] rounded-lg p-0.5">
                                <SparrowFrameThumb image={spriteImg} frame={frame} size={56} />
                              </div>
                              <div
                                className="text-[10px] font-mono text-[#939aab] truncate text-center"
                                title={frame.name}
                              >
                                {frame.name}
                              </div>
                              <div className="flex items-center justify-between gap-1 text-[10px]">
                                <button
                                  type="button"
                                  onClick={() => moveFrame(idx, -1)}
                                  disabled={idx === 0}
                                  className="px-1.5 py-0.5 rounded bg-[#1c1f29] text-[#939aab] hover:text-white disabled:opacity-30"
                                  aria-label="Move frame left"
                                >
                                  ‹
                                </button>
                                <button
                                  type="button"
                                  onClick={() => removeAt(idx)}
                                  className="px-1.5 py-0.5 rounded bg-[#1c1f29] text-[#f43f5e] hover:bg-[#2a1216]"
                                  aria-label={`Remove ${frame.name}`}
                                >
                                  ×
                                </button>
                                <button
                                  type="button"
                                  onClick={() => moveFrame(idx, 1)}
                                  disabled={idx === activeSequence.length - 1}
                                  className="px-1.5 py-0.5 rounded bg-[#1c1f29] text-[#939aab] hover:text-white disabled:opacity-30"
                                  aria-label="Move frame right"
                                >
                                  ›
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Atlas Browser Grid */}
                    <div className="pt-3 border-t border-[#272b36] max-h-72 overflow-y-auto">
                      <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 gap-2">
                        {filteredFrames.slice(0, 120).map((frame) => {
                          const realFrame = byName.get(frame.name) || frame;
                          const inPose = activeSequence.some((sf) => sf.name === frame.name);
                          return (
                            <button
                              key={frame.name}
                              type="button"
                              onClick={() => appendSparrowFrame(frame.name)}
                              title={`Add ${frame.name} to ${animLabel(activeAnim)}`}
                              className={`group rounded-xl p-1.5 border text-left transition-colors ${
                                inPose
                                  ? 'bg-[#ff4655]/10 border-[#ff4655]/60 hover:border-[#ff4655]'
                                  : 'bg-[#0d0e12] border-[#272b36] hover:border-[#ff4655]'
                              }`}
                            >
                              <div className="flex justify-center bg-[#15171e] rounded-lg p-0.5">
                                <SparrowFrameThumb
                                  image={spriteImg}
                                  frame={realFrame}
                                  size={54}
                                />
                              </div>
                              <div className="mt-1 text-[10px] font-mono text-[#939aab] group-hover:text-[#f2f4f8] truncate text-center">
                                {frame.name}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                      {filteredFrames.length > 120 && (
                        <p className="text-[11px] text-[#687082] text-center mt-3">
                          Showing first 120 of {filteredFrames.length} frames — use the prefix filter or search to narrow down.
                        </p>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
