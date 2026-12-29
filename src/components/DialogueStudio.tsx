import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Image as ImageIcon,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
  UserPlus,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  DialogueCharacterRecord,
  DialogueConfig,
  DialogueLine,
  DialoguePortraitAnim,
  ModImageRecord,
  SongRecord,
  StageRecord,
} from '../types/fnf';
import { makeId, parseSparrowXml } from '../lib/fnfParser';
import { slugifySimple } from '../lib/scriptParser';
import { triggerDownload } from '../lib/modArchive';
import { getAsset, getAssetObjectUrl, saveAsset } from '../lib/storage';
import {
  BUILT_IN_DIALOGUE_CHARS,
  DIALOGUE_SOUND_PRESETS,
  extractUniqueXmlPrefixes,
  getDialogueCharOptions,
  parsePsychDialogueCharJson,
  parsePsychDialogueJson,
  playDialogueBlip,
  resolveDialoguePortrait,
  serializePsychDialogueCharJson,
  serializePsychDialogueJson,
} from '../lib/dialogueHelper';
import { DialogueStageView } from './DialogueStageView';

interface DialogueStudioProps {
  modId: string;
  songs: SongRecord[];
  stages?: StageRecord[];
  images?: ModImageRecord[];
  dialogues: DialogueConfig[];
  dialogueCharacters?: DialogueCharacterRecord[];
  onSaveDialogues: (next: DialogueConfig[]) => void;
  onSaveDialogueCharacters: (next: DialogueCharacterRecord[]) => void;
  onToast: (message: string, tone?: 'ok' | 'error') => void;
}

type StudioMode = 'dialogue' | 'portrait';
type DialogueInspectorTab = 'line' | 'script' | 'json';
type PortraitInspectorTab = 'character' | 'animations' | 'json';

const createDefaultLines = (): DialogueLine[] => [
  {
    id: makeId('line'),
    portrait: 'dad',
    expression: 'talk',
    text: 'So, you think you can beat me in a rhythm battle?',
    boxState: 'normal',
    speed: 0.05,
    sound: '',
  },
  {
    id: makeId('line'),
    portrait: 'bf',
    expression: 'excited',
    text: 'Beep bop boop!',
    boxState: 'normal',
    speed: 0.05,
    sound: '',
  },
];

export const DialogueStudio: React.FC<DialogueStudioProps> = ({
  modId,
  songs,
  stages = [],
  images = [],
  dialogues,
  dialogueCharacters = [],
  onSaveDialogues,
  onSaveDialogueCharacters,
  onToast,
}) => {
  const [mode, setMode] = useState<StudioMode>('dialogue');
  const [inspectorTab, setInspectorTab] = useState<DialogueInspectorTab>('line');
  const [portraitTab, setPortraitTab] = useState<PortraitInspectorTab>('character');

  // Dialogue Editor state
  const [selectedSongId, setSelectedSongId] = useState<string>(songs[0]?.id || '');
  const [lineIdx, setLineIdx] = useState<number>(0);
  const [typedText, setTypedText] = useState<string>('');
  const [isTyping, setIsTyping] = useState<boolean>(false);
  const [replayNonce, setReplayNonce] = useState<number>(0);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [stageBgUrl, setStageBgUrl] = useState<string | null>(null);

  // Portrait Editor state
  const [selectedCharId, setSelectedCharId] = useState<string>(dialogueCharacters[0]?.id || '');
  const [selectedAnimIdx, setSelectedAnimIdx] = useState<number>(0);
  const [portraitPreviewLoop, setPortraitPreviewLoop] = useState<boolean>(true);
  const [showPortraitBubble, setShowPortraitBubble] = useState<boolean>(true);
  const [showPortraitGuides, setShowPortraitGuides] = useState<boolean>(true);
  const [xmlPrefixes, setXmlPrefixes] = useState<string[]>([]);

  const dialogueImportRef = useRef<HTMLInputElement | null>(null);
  const charImportRef = useRef<HTMLInputElement | null>(null);
  const charPngRef = useRef<HTMLInputElement | null>(null);
  const charXmlRef = useRef<HTMLInputElement | null>(null);

  const activeSong = songs.find((s) => s.id === selectedSongId) || songs[0] || null;
  const songSlug = activeSong ? slugifySimple(activeSong.title) : 'song';

  const activeDialogue: DialogueConfig = useMemo(() => {
    const found = dialogues.find((d) => d.songId === activeSong?.id);
    if (found) return found;
    return {
      id: makeId('dlg'),
      songId: activeSong?.id || '',
      songSlug,
      enabled: false,
      boxType: 'normal',
      lines: createDefaultLines(),
      updatedAt: Date.now(),
    };
  }, [dialogues, activeSong?.id, songSlug]);

  const safeLineIdx = Math.max(0, Math.min(lineIdx, Math.max(0, activeDialogue.lines.length - 1)));
  const currentLine: DialogueLine | null = activeDialogue.lines[safeLineIdx] || null;

  const charOptions = useMemo(
    () => getDialogueCharOptions(dialogueCharacters),
    [dialogueCharacters]
  );

  const activePortraitRecord = useMemo(() => {
    if (!currentLine) return resolveDialoguePortrait('dad', dialogueCharacters);
    return resolveDialoguePortrait(currentLine.portrait, dialogueCharacters);
  }, [currentLine, dialogueCharacters]);

  const activeEditingChar: DialogueCharacterRecord | null = useMemo(() => {
    return dialogueCharacters.find((c) => c.id === selectedCharId) || dialogueCharacters[0] || null;
  }, [dialogueCharacters, selectedCharId]);

  const safeAnimIdx = Math.max(
    0,
    Math.min(selectedAnimIdx, Math.max(0, (activeEditingChar?.animations.length || 1) - 1))
  );
  const activeEditingAnim: DialoguePortraitAnim | null =
    activeEditingChar?.animations[safeAnimIdx] || null;

  // Load stage background preview for the active song
  useEffect(() => {
    let cancelled = false;
    const targetStage =
      stages.find((st) => st.id === activeSong?.stageId) || stages[0] || null;
    if (!targetStage?.bgAssetId) {
      setStageBgUrl(null);
      return;
    }
    getAssetObjectUrl(targetStage.bgAssetId).then((url) => {
      if (!cancelled) setStageBgUrl(url || null);
    });
    return () => {
      cancelled = true;
    };
  }, [activeSong?.stageId, stages]);

  // Load XML animation prefixes for the active character in Portrait Editor
  useEffect(() => {
    let cancelled = false;
    const xmlId = activeEditingChar?.xmlAssetId;
    if (!xmlId) {
      setXmlPrefixes([]);
      return;
    }
    getAsset(xmlId).then(async (asset) => {
      if (!asset || cancelled) return;
      try {
        const frames = parseSparrowXml(await asset.blob.text());
        if (!cancelled) setXmlPrefixes(extractUniqueXmlPrefixes(frames));
      } catch {
        if (!cancelled) setXmlPrefixes([]);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeEditingChar?.xmlAssetId]);

  // Reset line index cleanly when switching songs
  useEffect(() => {
    setLineIdx(0);
    setReplayNonce((n) => n + 1);
  }, [selectedSongId]);

  // Typewriter preview matching Psych Engine speed (seconds per character)
  useEffect(() => {
    if (mode !== 'dialogue' || !currentLine) {
      setTypedText('');
      setIsTyping(false);
      return;
    }
    const fullText = currentLine.text || '';
    const speedSec =
      typeof currentLine.speed === 'number' && Number.isFinite(currentLine.speed)
        ? Math.max(0, currentLine.speed)
        : 0.05;

    if (speedSec === 0 || fullText.length === 0) {
      setTypedText(fullText);
      setIsTyping(false);
      return;
    }

    let i = 0;
    setTypedText('');
    setIsTyping(true);
    const intervalMs = Math.max(8, Math.round(speedSec * 1000));
    let lastBlipAt = 0;

    const timer = window.setInterval(() => {
      i += 1;
      const next = fullText.slice(0, i);
      setTypedText(next);
      const ch = fullText[i - 1];
      if (soundEnabled && ch && !/\s/.test(ch)) {
        const now = performance.now();
        if (now - lastBlipAt >= 36) {
          lastBlipAt = now;
          playDialogueBlip({
            sound: currentLine.sound,
            boxType: activeDialogue.boxType,
            boxState: currentLine.boxState,
            portrait: currentLine.portrait,
          });
        }
      }
      if (i >= fullText.length) {
        window.clearInterval(timer);
        setIsTyping(false);
      }
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [
    mode,
    currentLine?.id,
    currentLine?.text,
    currentLine?.speed,
    currentLine?.sound,
    currentLine?.boxState,
    currentLine?.portrait,
    activeDialogue.boxType,
    replayNonce,
    soundEnabled,
  ]);

  const updateActiveDialogue = useCallback(
    (patch: Partial<DialogueConfig>) => {
      if (!activeSong) return;
      const nextDlg: DialogueConfig = {
        ...activeDialogue,
        ...patch,
        songId: activeSong.id,
        songSlug,
        updatedAt: Date.now(),
      };
      const exists = dialogues.some((d) => d.songId === activeSong.id);
      const nextList = exists
        ? dialogues.map((d) => (d.songId === activeSong.id ? nextDlg : d))
        : [...dialogues, nextDlg];
      onSaveDialogues(nextList);
    },
    [activeSong, activeDialogue, songSlug, dialogues, onSaveDialogues]
  );

  const updateLine = (targetId: string, patch: Partial<DialogueLine>) => {
    const nextLines = activeDialogue.lines.map((l) => (l.id === targetId ? { ...l, ...patch } : l));
    updateActiveDialogue({ lines: nextLines, enabled: true });
  };

  const addLineAfter = () => {
    const base = currentLine || {
      portrait: 'dad',
      expression: 'talk',
      boxState: 'normal',
      speed: 0.05,
      sound: '',
    };
    const nextPortrait = base.portrait === 'dad' ? 'bf' : base.portrait === 'bf' ? 'dad' : base.portrait;
    const newLine: DialogueLine = {
      id: makeId('line'),
      portrait: nextPortrait,
      expression: 'talk',
      text: 'New dialogue line...',
      boxState: 'normal',
      speed: base.speed ?? 0.05,
      sound: base.sound ?? '',
    };
    const insertAt = activeDialogue.lines.length === 0 ? 0 : safeLineIdx + 1;
    const nextLines = [...activeDialogue.lines];
    nextLines.splice(insertAt, 0, newLine);
    updateActiveDialogue({ lines: nextLines, enabled: true });
    setLineIdx(insertAt);
    setReplayNonce((n) => n + 1);
  };

  const duplicateCurrentLine = () => {
    if (!currentLine) return;
    const copy: DialogueLine = { ...currentLine, id: makeId('line') };
    const nextLines = [...activeDialogue.lines];
    nextLines.splice(safeLineIdx + 1, 0, copy);
    updateActiveDialogue({ lines: nextLines, enabled: true });
    setLineIdx(safeLineIdx + 1);
    onToast('Duplicated dialogue line.');
  };

  const removeLine = (targetId: string) => {
    const nextLines = activeDialogue.lines.filter((l) => l.id !== targetId);
    updateActiveDialogue({ lines: nextLines });
    setLineIdx((prev) => Math.max(0, Math.min(prev, nextLines.length - 1)));
    setReplayNonce((n) => n + 1);
  };

  const moveLine = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= activeDialogue.lines.length) return;
    const nextLines = [...activeDialogue.lines];
    const tmp = nextLines[index];
    nextLines[index] = nextLines[target];
    nextLines[target] = tmp;
    updateActiveDialogue({ lines: nextLines });
    setLineIdx(target);
  };

  const handleExportDialogue = () => {
    if (!activeSong) return;
    const payload = serializePsychDialogueJson(activeDialogue);
    const json = JSON.stringify(payload, null, 2);
    triggerDownload(new Blob([json], { type: 'application/json' }), 'dialogue.json');
    onToast(`Exported dialogue.json for ${activeSong.title} (put in data/${songSlug}/)`);
  };

  const handleImportDialogue = async (file?: File | null) => {
    if (!file || !activeSong) return;
    try {
      const text = await file.text();
      const { lines, boxType } = parsePsychDialogueJson(text);
      if (lines.length === 0) {
        onToast('No dialogue lines found in that JSON file.', 'error');
        return;
      }
      updateActiveDialogue({
        lines,
        boxType,
        enabled: true,
        fileName: file.name,
      });
      setLineIdx(0);
      setReplayNonce((n) => n + 1);
      onToast(`Imported ${lines.length} dialogue lines from ${file.name}`);
    } catch {
      onToast('Could not parse dialogue JSON file.', 'error');
    }
  };

  // Portrait Editor helpers
  const updateEditingChar = (patch: Partial<DialogueCharacterRecord>) => {
    if (!activeEditingChar) return;
    const nextList = dialogueCharacters.map((c) =>
      c.id === activeEditingChar.id ? { ...c, ...patch, updatedAt: Date.now() } : c
    );
    onSaveDialogueCharacters(nextList);
  };

  const createNewPortrait = (seedName?: string) => {
    const builtIn = seedName
      ? BUILT_IN_DIALOGUE_CHARS.find((b) => b.name === seedName)
      : undefined;
    const baseName = seedName || `portrait${dialogueCharacters.length + 1}`;
    const uniqueName = dialogueCharacters.some((c) => c.name.toLowerCase() === baseName.toLowerCase())
      ? `${baseName}-${dialogueCharacters.length + 1}`
      : baseName;

    const record: DialogueCharacterRecord = builtIn
      ? {
          id: makeId('dlgchar'),
          name: builtIn.name,
          dialogue_pos: builtIn.dialogue_pos,
          no_antialiasing: builtIn.no_antialiasing,
          image: builtIn.image,
          position: [...builtIn.position] as [number, number],
          scale: builtIn.scale,
          animations: builtIn.animations.map((a) => ({
            ...a,
            loop_offsets: [...a.loop_offsets] as [number, number],
            idle_offsets: [...a.idle_offsets] as [number, number],
          })),
          updatedAt: Date.now(),
        }
      : {
          id: makeId('dlgchar'),
          name: uniqueName,
          dialogue_pos: 'left',
          no_antialiasing: false,
          image: uniqueName,
          position: [0, 0],
          scale: 1,
          animations: [
            {
              anim: 'talk',
              loop_name: '',
              idle_name: '',
              loop_offsets: [0, 0],
              idle_offsets: [0, 0],
            },
          ],
          updatedAt: Date.now(),
        };

    const existing = seedName
      ? dialogueCharacters.find((c) => c.name.toLowerCase() === seedName.toLowerCase())
      : undefined;
    if (existing) {
      setSelectedCharId(existing.id);
      setSelectedAnimIdx(0);
      return;
    }

    onSaveDialogueCharacters([...dialogueCharacters, record]);
    setSelectedCharId(record.id);
    setSelectedAnimIdx(0);
    onToast(`Created dialogue portrait "${record.name}"`);
  };

  const deleteEditingChar = () => {
    if (!activeEditingChar) return;
    const nextList = dialogueCharacters.filter((c) => c.id !== activeEditingChar.id);
    onSaveDialogueCharacters(nextList);
    setSelectedCharId(nextList[0]?.id || '');
    setSelectedAnimIdx(0);
    onToast(`Deleted portrait "${activeEditingChar.name}"`);
  };

  const handleImportCharJson = async (file?: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const stem = file.name.replace(/\.json$/i, '').trim() || 'character';
      const parsed = parsePsychDialogueCharJson(text, stem);
      // Try matching PNG/XML already in mod images
      const matchImg = images.find((im) => {
        const imStem = im.fileName.replace(/\.[^.]+$/, '').toLowerCase();
        return imStem === parsed.image.toLowerCase() || imStem === stem.toLowerCase();
      });
      if (matchImg) {
        parsed.spriteAssetId = matchImg.assetId;
        parsed.spriteFileName = matchImg.fileName;
        parsed.xmlAssetId = matchImg.xmlAssetId;
      }
      const existsIdx = dialogueCharacters.findIndex(
        (c) => c.name.toLowerCase() === parsed.name.toLowerCase()
      );
      const nextList =
        existsIdx >= 0
          ? dialogueCharacters.map((c, i) => (i === existsIdx ? { ...parsed, id: c.id } : c))
          : [...dialogueCharacters, parsed];
      onSaveDialogueCharacters(nextList);
      setSelectedCharId(existsIdx >= 0 ? dialogueCharacters[existsIdx].id : parsed.id);
      setSelectedAnimIdx(0);
      onToast(`Imported dialogue portrait "${parsed.name}"`);
    } catch {
      onToast('Could not parse dialogue character JSON.', 'error');
    }
  };

  const handleExportCharJson = () => {
    if (!activeEditingChar) return;
    const payload = serializePsychDialogueCharJson(activeEditingChar);
    const fileName = `${activeEditingChar.name || 'character'}.json`;
    triggerDownload(
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
      fileName
    );
    onToast(`Exported ${fileName} (put in images/dialogue/)`);
  };

  const handleUploadCharPng = async (file?: File | null) => {
    if (!file || !activeEditingChar) return;
    const saved = await saveAsset(modId, file, file.name, file.type || 'image/png');
    const stem = file.name.replace(/\.[^.]+$/, '');
    updateEditingChar({
      spriteAssetId: saved.id,
      spriteFileName: file.name,
      image: stem,
    });
    onToast(`Attached portrait spritesheet ${file.name}`);
  };

  const handleUploadCharXml = async (file?: File | null) => {
    if (!file || !activeEditingChar) return;
    const text = await file.text();
    const saved = await saveAsset(modId, new Blob([text], { type: 'text/xml' }), file.name, 'text/xml');
    const prefixes = extractUniqueXmlPrefixes(parseSparrowXml(text));
    setXmlPrefixes(prefixes);
    const patch: Partial<DialogueCharacterRecord> = {
      xmlAssetId: saved.id,
      xmlFileName: file.name,
    };
    // Auto-fill first animation if blank
    if (prefixes.length > 0 && activeEditingChar.animations.length > 0) {
      const first = activeEditingChar.animations[0];
      if (!first.loop_name && !first.idle_name) {
        patch.animations = activeEditingChar.animations.map((a, i) =>
          i === 0 ? { ...a, loop_name: prefixes[0], idle_name: prefixes[1] || prefixes[0] } : a
        );
      }
    }
    updateEditingChar(patch);
    onToast(`Attached Sparrow XML (${prefixes.length} animation prefixes found)`);
  };

  const handlePickExistingImage = (imgId: string) => {
    const img = images.find((i) => i.id === imgId);
    if (!img || !activeEditingChar) return;
    updateEditingChar({
      spriteAssetId: img.assetId,
      spriteFileName: img.fileName,
      xmlAssetId: img.xmlAssetId,
      xmlFileName: img.xmlAssetId ? `${img.fileName.replace(/\.[^.]+$/, '')}.xml` : undefined,
      image: img.fileName.replace(/\.[^.]+$/, ''),
    });
    onToast(`Linked image ${img.fileName}`);
  };

  const updateEditingAnim = (patch: Partial<DialoguePortraitAnim>) => {
    if (!activeEditingChar) return;
    const nextAnims = activeEditingChar.animations.map((a, i) =>
      i === safeAnimIdx ? { ...a, ...patch } : a
    );
    updateEditingChar({ animations: nextAnims });
  };

  const addPortraitAnim = () => {
    if (!activeEditingChar) return;
    const nextAnim: DialoguePortraitAnim = {
      anim: `expr${activeEditingChar.animations.length + 1}`,
      loop_name: xmlPrefixes[0] || '',
      idle_name: xmlPrefixes[0] || '',
      loop_offsets: [0, 0],
      idle_offsets: [0, 0],
    };
    const nextAnims = [...activeEditingChar.animations, nextAnim];
    updateEditingChar({ animations: nextAnims });
    setSelectedAnimIdx(nextAnims.length - 1);
  };

  const deletePortraitAnim = (idx: number) => {
    if (!activeEditingChar || activeEditingChar.animations.length <= 1) {
      onToast('Keep at least one animation on a portrait.', 'error');
      return;
    }
    const nextAnims = activeEditingChar.animations.filter((_, i) => i !== idx);
    updateEditingChar({ animations: nextAnims });
    setSelectedAnimIdx((p) => Math.max(0, Math.min(p, nextAnims.length - 1)));
  };

  // Psych Engine keyboard shortcuts (ignored when typing inside inputs/textareas/selects)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isFormField =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (mode === 'dialogue') handleExportDialogue();
        else handleExportCharJson();
        return;
      }

      if (isFormField) return;

      if (mode === 'dialogue') {
        if (e.key === 'a' || e.key === 'A' || e.key === 'ArrowLeft') {
          e.preventDefault();
          setLineIdx((p) => Math.max(0, p - 1));
        } else if (e.key === 'd' || e.key === 'D' || e.key === 'ArrowRight') {
          e.preventDefault();
          setLineIdx((p) => Math.min(Math.max(0, activeDialogue.lines.length - 1), p + 1));
        } else if (e.key === 'r' || e.key === 'R') {
          e.preventDefault();
          setReplayNonce((n) => n + 1);
        } else if (e.shiftKey && e.key === 'Enter') {
          e.preventDefault();
          addLineAfter();
        }
      } else if (mode === 'portrait' && activeEditingChar) {
        if (e.code === 'Space') {
          e.preventDefault();
          setPortraitPreviewLoop((v) => !v);
          return;
        }
        const step = e.shiftKey ? 10 : 1;
        const [px, py] = activeEditingChar.position || [0, 0];
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          updateEditingChar({ position: [px - step, py] });
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          updateEditingChar({ position: [px + step, py] });
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          updateEditingChar({ position: [px, py - step] });
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          updateEditingChar({ position: [px, py + step] });
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const liveDialogueJson = useMemo(
    () => JSON.stringify(serializePsychDialogueJson(activeDialogue), null, 2),
    [activeDialogue]
  );

  const liveCharJson = useMemo(
    () =>
      activeEditingChar
        ? JSON.stringify(serializePsychDialogueCharJson(activeEditingChar), null, 2)
        : '',
    [activeEditingChar]
  );

  const handleCopyJson = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast(`Copied ${label} JSON to clipboard.`);
    } catch {
      onToast('Clipboard copy failed.', 'error');
    }
  };

  return (
    <div className="space-y-5">
      {/* Hidden file inputs */}
      <input
        ref={dialogueImportRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => {
          handleImportDialogue(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <input
        ref={charImportRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => {
          handleImportCharJson(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <input
        ref={charPngRef}
        type="file"
        accept="image/png,image/webp,image/jpeg"
        className="hidden"
        onChange={(e) => {
          handleUploadCharPng(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <input
        ref={charXmlRef}
        type="file"
        accept=".xml,text/xml,application/xml"
        className="hidden"
        onChange={(e) => {
          handleUploadCharXml(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4">
          <div>
            <h2 className="font-display text-xl font-bold tracking-tight">Dialogue Editor</h2>
            <p className="text-xs text-[#939aab] mt-0.5">
              Psych Engine compatible · <span className="font-mono">data/{songSlug}/dialogue.json</span>
            </p>
          </div>

          {/* Mode Segmented Switch (Dialogue Editor vs Portrait Editor) */}
          <div className="flex items-center gap-1 p-1 rounded-lg bg-[#15171e] border border-[#272b36]">
            <button
              type="button"
              onClick={() => setMode('dialogue')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                mode === 'dialogue'
                  ? 'bg-[#ff4655] text-white'
                  : 'text-[#939aab] hover:text-[#f2f4f8]'
              }`}
            >
              Dialogue Lines
            </button>
            <button
              type="button"
              onClick={() => setMode('portrait')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                mode === 'portrait'
                  ? 'bg-[#ff4655] text-white'
                  : 'text-[#939aab] hover:text-[#f2f4f8]'
              }`}
            >
              Portrait Editor ({dialogueCharacters.length})
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {mode === 'dialogue' ? (
            <>
              <button
                type="button"
                onClick={() => dialogueImportRef.current?.click()}
                disabled={!activeSong}
                className="min-h-[38px] px-3 rounded-lg bg-[#15171e] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap disabled:opacity-40"
              >
                <Upload className="w-3.5 h-3.5 text-[#939aab]" />
                Import JSON
              </button>
              <button
                type="button"
                onClick={handleExportDialogue}
                disabled={!activeSong}
                className="min-h-[38px] px-3.5 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap disabled:opacity-40"
              >
                <Download className="w-3.5 h-3.5 text-[#06b6d4]" />
                Export dialogue.json
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => charImportRef.current?.click()}
                className="min-h-[38px] px-3 rounded-lg bg-[#15171e] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5 text-[#939aab]" />
                Import Portrait JSON
              </button>
              <button
                type="button"
                onClick={handleExportCharJson}
                disabled={!activeEditingChar}
                className="min-h-[38px] px-3.5 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap disabled:opacity-40"
              >
                <Download className="w-3.5 h-3.5 text-[#06b6d4]" />
                Export {activeEditingChar ? `${activeEditingChar.name}.json` : 'JSON'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* ============================ DIALOGUE EDITOR MODE ============================ */}
      {mode === 'dialogue' && (
        <>
          {songs.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#373c4b] bg-[#15171e]/60 px-6 py-14 text-center">
              <p className="font-display text-lg font-semibold">No songs yet</p>
              <p className="text-sm text-[#939aab] mt-1">
                Add a song to your mod first to attach dialogue before it starts.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
              {/* Main 16:9 Live Psych Engine Preview + Transport */}
              <div className="xl:col-span-8 space-y-3">
                {/* Song bar */}
                <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-[#15171e] border border-[#272b36]">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="text-xs font-medium text-[#939aab] shrink-0">Song</span>
                    <select
                      value={activeSong?.id || ''}
                      onChange={(e) => setSelectedSongId(e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-semibold text-[#f2f4f8] max-w-[220px]"
                    >
                      {songs.map((s) => {
                        const hasDlg = dialogues.some((d) => d.songId === s.id && d.enabled && d.lines.length > 0);
                        return (
                          <option key={s.id} value={s.id}>
                            {s.title} ({s.difficulty}){hasDlg ? ' · Active' : ''}
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  <div className="flex items-center gap-3">
                    <label className="flex items-center gap-2 cursor-pointer text-xs text-[#f2f4f8] whitespace-nowrap">
                      <input
                        type="checkbox"
                        checked={activeDialogue.enabled}
                        onChange={(e) => updateActiveDialogue({ enabled: e.target.checked })}
                        className="w-4 h-4 accent-[#ff4655]"
                      />
                      Play before song
                    </label>
                    <button
                      type="button"
                      onClick={() => setSoundEnabled((v) => !v)}
                      title={soundEnabled ? 'Mute preview typing blips' : 'Unmute preview typing blips'}
                      className="p-1.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-[#939aab] hover:text-[#f2f4f8]"
                    >
                      {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {/* 16:9 Stage Canvas Preview */}
                <div className="rounded-xl overflow-hidden border border-[#272b36] shadow-2xl">
                  <DialogueStageView
                    portraitName={currentLine?.portrait || 'dad'}
                    expression={currentLine?.expression || 'talk'}
                    text={currentLine ? typedText : 'Press "New Line" to add your first dialogue line.'}
                    boxState={currentLine?.boxState || 'normal'}
                    boxType={activeDialogue.boxType}
                    isTalking={isTyping}
                    customCharacters={dialogueCharacters}
                    modImages={images}
                    stageBgUrl={stageBgUrl}
                    footerLeft={
                      currentLine
                        ? `${currentLine.portrait} · ${currentLine.expression} · ${(currentLine.speed ?? 0.05).toFixed(2)}s`
                        : 'Empty dialogue'
                    }
                    footerRight={`Line ${activeDialogue.lines.length > 0 ? safeLineIdx + 1 : 0} / ${activeDialogue.lines.length}`}
                    onAdvance={() => {
                      if (!currentLine) return;
                      if (isTyping) {
                        setTypedText(currentLine.text);
                        setIsTyping(false);
                      } else if (activeDialogue.lines.length > 1) {
                        setLineIdx((p) => (p + 1) % activeDialogue.lines.length);
                      } else {
                        setReplayNonce((n) => n + 1);
                      }
                    }}
                  />
                </div>

                {/* Transport & Line Controls */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-[#15171e] border border-[#272b36]">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setLineIdx((p) => Math.max(0, p - 1))}
                      disabled={safeLineIdx <= 0}
                      className="min-h-[34px] px-2.5 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium flex items-center gap-1 disabled:opacity-35 whitespace-nowrap"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      Prev
                    </button>
                    <span className="px-2.5 text-xs font-mono tabular-nums text-[#f2f4f8]">
                      Line {activeDialogue.lines.length > 0 ? safeLineIdx + 1 : 0} / {activeDialogue.lines.length}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setLineIdx((p) => Math.min(Math.max(0, activeDialogue.lines.length - 1), p + 1))
                      }
                      disabled={safeLineIdx >= activeDialogue.lines.length - 1}
                      className="min-h-[34px] px-2.5 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium flex items-center gap-1 disabled:opacity-35 whitespace-nowrap"
                    >
                      Next
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setReplayNonce((n) => n + 1)}
                      disabled={!currentLine}
                      className="min-h-[34px] px-2.5 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium flex items-center gap-1 disabled:opacity-35 whitespace-nowrap"
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-[#06b6d4]" />
                      Replay
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={addLineAfter}
                      className="min-h-[34px] px-3 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs font-semibold flex items-center gap-1 whitespace-nowrap"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      New Line
                    </button>
                    <button
                      type="button"
                      onClick={duplicateCurrentLine}
                      disabled={!currentLine}
                      title="Duplicate current line"
                      className="min-h-[34px] px-2.5 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium disabled:opacity-35"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => currentLine && removeLine(currentLine.id)}
                      disabled={!currentLine}
                      title="Delete current line"
                      className="min-h-[34px] px-2.5 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium text-[#f43f5e] disabled:opacity-35"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <p className="text-[11px] text-[#687082] px-1">
                  Shortcuts: A / D or Left / Right switch line · R replays typing · Shift+Enter inserts a line · Ctrl+S exports dialogue.json
                </p>
              </div>

              {/* Right-hand Psych Engine Inspector Panel */}
              <div className="xl:col-span-4 rounded-xl border border-[#272b36] bg-[#15171e] overflow-hidden">
                {/* FlxUITabMenu-style tabs */}
                <div className="grid grid-cols-3 border-b border-[#272b36] bg-[#11131a]">
                  {(
                    [
                      { id: 'line', label: 'Line' },
                      { id: 'script', label: `Script (${activeDialogue.lines.length})` },
                      { id: 'json', label: 'JSON' },
                    ] as Array<{ id: DialogueInspectorTab; label: string }>
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setInspectorTab(t.id)}
                      className={`py-2.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                        inspectorTab === t.id
                          ? 'bg-[#15171e] text-[#f2f4f8] border-b-2 border-[#ff4655]'
                          : 'text-[#939aab] hover:text-[#f2f4f8]'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                <div className="p-4 space-y-4">
                  {inspectorTab === 'line' && (
                    <>
                      {!currentLine ? (
                        <div className="py-8 text-center space-y-3">
                          <p className="text-sm text-[#939aab]">No lines in this dialogue yet.</p>
                          <button
                            type="button"
                            onClick={addLineAfter}
                            className="px-4 py-2 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs font-semibold"
                          >
                            Add First Line
                          </button>
                        </div>
                      ) : (
                        <>
                          {/* Character (portrait) */}
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between">
                              <label className="text-xs font-medium text-[#939aab]">Character (portrait)</label>
                              <button
                                type="button"
                                onClick={() => setMode('portrait')}
                                className="text-[11px] font-medium text-[#06b6d4] hover:underline flex items-center gap-1"
                              >
                                <UserPlus className="w-3 h-3" />
                                Edit portraits
                              </button>
                            </div>
                            <select
                              value={charOptions.some((o) => o.name === currentLine.portrait) ? currentLine.portrait : '__custom__'}
                              onChange={(e) => {
                                if (e.target.value !== '__custom__') {
                                  updateLine(currentLine.id, { portrait: e.target.value });
                                }
                              }}
                              className="w-full px-3 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-medium text-[#f2f4f8]"
                            >
                              {charOptions.map((o) => (
                                <option key={o.name} value={o.name}>
                                  {o.label}
                                </option>
                              ))}
                              {!charOptions.some((o) => o.name === currentLine.portrait) && (
                                <option value="__custom__">{currentLine.portrait} (custom)</option>
                              )}
                            </select>
                            <input
                              type="text"
                              value={currentLine.portrait}
                              onChange={(e) => updateLine(currentLine.id, { portrait: e.target.value })}
                              placeholder="Custom portrait ID (e.g. pico)"
                              className="w-full px-3 py-1.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
                            />
                          </div>

                          {/* Expression */}
                          <div className="space-y-1.5">
                            <label className="text-xs font-medium text-[#939aab]">Expression (expression)</label>
                            <div className="flex gap-2">
                              <select
                                value={
                                  activePortraitRecord.animations.some((a) => a.anim === currentLine.expression)
                                    ? currentLine.expression
                                    : ''
                                }
                                onChange={(e) => {
                                  if (e.target.value) updateLine(currentLine.id, { expression: e.target.value });
                                }}
                                className="flex-1 px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs text-[#f2f4f8]"
                              >
                                <option value="">Presets...</option>
                                {activePortraitRecord.animations.map((a) => (
                                  <option key={a.anim} value={a.anim}>
                                    {a.anim}
                                  </option>
                                ))}
                              </select>
                              <input
                                type="text"
                                value={currentLine.expression}
                                onChange={(e) => updateLine(currentLine.id, { expression: e.target.value })}
                                placeholder="talk"
                                className="w-32 px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
                              />
                            </div>
                          </div>

                          {/* Bubble State & Box Style */}
                          <div className="grid grid-cols-2 gap-3">
                            <div className="space-y-1.5">
                              <label className="text-xs font-medium text-[#939aab]">Bubble State</label>
                              <select
                                value={currentLine.boxState || 'normal'}
                                onChange={(e) => updateLine(currentLine.id, { boxState: e.target.value })}
                                className="w-full px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs text-[#f2f4f8]"
                              >
                                <option value="normal">normal</option>
                                <option value="angry">angry</option>
                                <option value="center">center</option>
                              </select>
                            </div>
                            <div className="space-y-1.5">
                              <label className="text-xs font-medium text-[#939aab]">Box Style</label>
                              <select
                                value={activeDialogue.boxType}
                                onChange={(e) =>
                                  updateActiveDialogue({ boxType: e.target.value as 'normal' | 'pixel' })
                                }
                                className="w-full px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs text-[#f2f4f8]"
                              >
                                <option value="normal">Standard</option>
                                <option value="pixel">Pixel (Week 6)</option>
                              </select>
                            </div>
                          </div>

                          {/* Typing Speed (Psych Engine seconds/char) */}
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between">
                              <label className="text-xs font-medium text-[#939aab]">Text Speed (speed)</label>
                              <span className="text-[11px] font-mono tabular-nums text-[#f2f4f8]">
                                {(currentLine.speed ?? 0.05).toFixed(2)}s / char
                              </span>
                            </div>
                            <div className="flex items-center gap-2.5">
                              <input
                                type="range"
                                min={0}
                                max={0.18}
                                step={0.005}
                                value={currentLine.speed ?? 0.05}
                                onChange={(e) =>
                                  updateLine(currentLine.id, { speed: Number(e.target.value) })
                                }
                                className="flex-1 accent-[#ff4655]"
                              />
                              <input
                                type="number"
                                min={0}
                                max={0.5}
                                step={0.01}
                                value={currentLine.speed ?? 0.05}
                                onChange={(e) =>
                                  updateLine(currentLine.id, {
                                    speed: Math.max(0, Math.min(0.5, Number(e.target.value) || 0)),
                                  })
                                }
                                className="w-20 px-2 py-1 rounded bg-[#0d0e12] border border-[#272b36] text-xs font-mono tabular-nums text-[#f2f4f8]"
                              />
                            </div>
                            <p className="text-[11px] text-[#687082]">
                              Lower is faster (0.05 default, 0 instant).
                            </p>
                          </div>

                          {/* Sound effect name */}
                          <div className="space-y-1.5">
                            <label className="text-xs font-medium text-[#939aab]">Sound Effect (sound)</label>
                            <div className="flex gap-2">
                              <select
                                value={
                                  DIALOGUE_SOUND_PRESETS.some((p) => p.value === (currentLine.sound || ''))
                                    ? currentLine.sound || ''
                                    : '__custom__'
                                }
                                onChange={(e) => {
                                  if (e.target.value !== '__custom__') {
                                    updateLine(currentLine.id, { sound: e.target.value });
                                  }
                                }}
                                className="w-36 px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs text-[#f2f4f8]"
                              >
                                {DIALOGUE_SOUND_PRESETS.map((p) => (
                                  <option key={p.label} value={p.value}>
                                    {p.label}
                                  </option>
                                ))}
                                {!DIALOGUE_SOUND_PRESETS.some((p) => p.value === (currentLine.sound || '')) && (
                                  <option value="__custom__">Custom</option>
                                )}
                              </select>
                              <input
                                type="text"
                                value={currentLine.sound || ''}
                                onChange={(e) => updateLine(currentLine.id, { sound: e.target.value })}
                                placeholder="e.g. angry, clickText"
                                className="flex-1 px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
                              />
                            </div>
                          </div>

                          {/* Dialogue Text */}
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between">
                              <label className="text-xs font-medium text-[#939aab]">Dialogue Text (text)</label>
                              <button
                                type="button"
                                onClick={() => setReplayNonce((n) => n + 1)}
                                className="text-[11px] font-medium text-[#ff4655] hover:underline flex items-center gap-1"
                              >
                                <Play className="w-3 h-3" />
                                Test line
                              </button>
                            </div>
                            <textarea
                              value={currentLine.text}
                              onChange={(e) => updateLine(currentLine.id, { text: e.target.value })}
                              rows={4}
                              placeholder="Type what this character says..."
                              className="w-full rounded-lg bg-[#0d0e12] border border-[#272b36] p-3 text-sm text-[#f2f4f8] leading-relaxed"
                            />
                          </div>
                        </>
                      )}
                    </>
                  )}

                  {inspectorTab === 'script' && (
                    <div className="space-y-2 max-h-[520px] overflow-y-auto pr-1">
                      {activeDialogue.lines.map((l, idx) => (
                        <div
                          key={l.id}
                          onClick={() => {
                            setLineIdx(idx);
                            setInspectorTab('line');
                          }}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              setLineIdx(idx);
                              setInspectorTab('line');
                            }
                          }}
                          className={`p-3 rounded-lg border cursor-pointer transition-colors ${
                            idx === safeLineIdx
                              ? 'bg-[#1c1f29] border-[#ff4655]'
                              : 'bg-[#0d0e12] border-[#272b36] hover:border-[#373c4b]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-mono font-semibold text-[#f2f4f8] truncate">
                              #{idx + 1} · {l.portrait} ({l.expression})
                            </span>
                            <div className="flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                              <button
                                type="button"
                                onClick={() => moveLine(idx, -1)}
                                disabled={idx === 0}
                                className="p-1 rounded hover:bg-[#252936] text-[#939aab] disabled:opacity-25"
                                aria-label="Move line up"
                              >
                                <ArrowUp className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => moveLine(idx, 1)}
                                disabled={idx === activeDialogue.lines.length - 1}
                                className="p-1 rounded hover:bg-[#252936] text-[#939aab] disabled:opacity-25"
                                aria-label="Move line down"
                              >
                                <ArrowDown className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => removeLine(l.id)}
                                className="p-1 rounded hover:bg-[#252936] text-[#f43f5e]"
                                aria-label="Delete line"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                          <p className="text-xs text-[#939aab] mt-1 line-clamp-2">{l.text || '(empty)'}</p>
                        </div>
                      ))}
                      <button
                        type="button"
                        onClick={addLineAfter}
                        className="w-full py-2.5 rounded-lg border border-dashed border-[#373c4b] hover:border-[#ff4655] text-xs font-semibold text-[#939aab] hover:text-[#f2f4f8] flex items-center justify-center gap-1.5"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add Line
                      </button>
                    </div>
                  )}

                  {inspectorTab === 'json' && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-mono text-[#939aab]">data/{songSlug}/dialogue.json</span>
                        <button
                          type="button"
                          onClick={() => handleCopyJson(liveDialogueJson, 'dialogue.json')}
                          className="px-2.5 py-1 rounded bg-[#0d0e12] border border-[#272b36] hover:border-[#373c4b] text-[11px] font-medium flex items-center gap-1"
                        >
                          <Copy className="w-3 h-3" />
                          Copy
                        </button>
                      </div>
                      <pre className="max-h-[440px] overflow-auto rounded-lg bg-[#0d0e12] border border-[#272b36] p-3 text-[11px] font-mono text-[#d1d5db] leading-relaxed">
                        {liveDialogueJson}
                      </pre>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* ============================ PORTRAIT EDITOR MODE ============================ */}
      {mode === 'portrait' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Left: Portrait Character List + 16:9 Draggable Stage */}
          <div className="xl:col-span-8 space-y-3">
            {/* Character picker bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-[#15171e] border border-[#272b36]">
              <div className="flex flex-wrap items-center gap-2">
                {dialogueCharacters.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setSelectedCharId(c.id);
                      setSelectedAnimIdx(0);
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap ${
                      activeEditingChar?.id === c.id
                        ? 'bg-[#ff4655] border-[#ff4655] text-white'
                        : 'bg-[#0d0e12] border-[#272b36] text-[#939aab] hover:text-[#f2f4f8]'
                    }`}
                  >
                    {c.name}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => createNewPortrait()}
                  className="px-3 py-1.5 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-semibold flex items-center gap-1 whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5 text-[#ff4655]" />
                  New Portrait
                </button>
              </div>

              {activeEditingChar && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPortraitPreviewLoop((v) => !v)}
                    className="px-2.5 py-1.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
                  >
                    {portraitPreviewLoop ? (
                      <>
                        <Pause className="w-3.5 h-3.5 text-[#22c55e]" />
                        Loop (Talking)
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5 text-[#06b6d4]" />
                        Idle
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPortraitBubble((v) => !v)}
                    className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap ${
                      showPortraitBubble
                        ? 'bg-[#1c1f29] border-[#373c4b] text-[#f2f4f8]'
                        : 'bg-[#0d0e12] border-[#272b36] text-[#939aab]'
                    }`}
                  >
                    Bubble
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPortraitGuides((v) => !v)}
                    className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap ${
                      showPortraitGuides
                        ? 'bg-[#1c1f29] border-[#373c4b] text-[#f2f4f8]'
                        : 'bg-[#0d0e12] border-[#272b36] text-[#939aab]'
                    }`}
                  >
                    Guides
                  </button>
                </div>
              )}
            </div>

            {!activeEditingChar ? (
              <div className="rounded-2xl border border-dashed border-[#373c4b] bg-[#15171e]/60 px-6 py-14 text-center space-y-4">
                <div>
                  <p className="font-display text-lg font-semibold">Create or customize a dialogue portrait</p>
                  <p className="text-sm text-[#939aab] mt-1">
                    Match Psych Engine&apos;s <span className="font-mono">images/dialogue/[name].json</span> format with Sparrow XML animations.
                  </p>
                </div>
                <div className="flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => createNewPortrait()}
                    className="px-4 py-2 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs font-semibold flex items-center gap-1.5"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Blank Portrait
                  </button>
                  {BUILT_IN_DIALOGUE_CHARS.map((b) => (
                    <button
                      key={b.name}
                      type="button"
                      onClick={() => createNewPortrait(b.name)}
                      className="px-3 py-2 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-medium"
                    >
                      Customize {b.name}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <>
                <div className="rounded-xl overflow-hidden border border-[#272b36] shadow-2xl">
                  <DialogueStageView
                    portraitName={activeEditingChar.name}
                    expression={activeEditingAnim?.anim || 'talk'}
                    text="This is a preview of how your dialogue portrait aligns with the speech bubble."
                    boxState="normal"
                    boxType={activeDialogue.boxType}
                    overrideCharacter={activeEditingChar}
                    forceLoop={portraitPreviewLoop}
                    showSpeechBubble={showPortraitBubble}
                    showGuides={showPortraitGuides}
                    draggablePortrait
                    onPortraitPositionChange={(pos) => updateEditingChar({ position: pos })}
                    modImages={images}
                    stageBgUrl={stageBgUrl}
                    footerLeft={`${activeEditingChar.name} · ${activeEditingAnim?.anim || 'talk'} · ${portraitPreviewLoop ? 'loop' : 'idle'}`}
                    footerRight={`pos [${activeEditingChar.position[0]}, ${activeEditingChar.position[1]}] · scale ${activeEditingChar.scale.toFixed(2)}`}
                  />
                </div>
                <p className="text-[11px] text-[#687082] px-1">
                  Drag the portrait on the stage or use Arrow keys (Shift = 10px) · Space toggles Loop / Idle · Ctrl+S exports {activeEditingChar.name}.json
                </p>
              </>
            )}
          </div>

          {/* Right: Psych Engine Dialogue Character Inspector */}
          <div className="xl:col-span-4 rounded-xl border border-[#272b36] bg-[#15171e] overflow-hidden">
            <div className="grid grid-cols-3 border-b border-[#272b36] bg-[#11131a]">
              {(
                [
                  { id: 'character', label: 'Character' },
                  { id: 'animations', label: `Anims (${activeEditingChar?.animations.length || 0})` },
                  { id: 'json', label: 'JSON' },
                ] as Array<{ id: PortraitInspectorTab; label: string }>
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setPortraitTab(t.id)}
                  className={`py-2.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                    portraitTab === t.id
                      ? 'bg-[#15171e] text-[#f2f4f8] border-b-2 border-[#ff4655]'
                      : 'text-[#939aab] hover:text-[#f2f4f8]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {!activeEditingChar ? (
              <div className="p-6 text-center text-xs text-[#939aab]">
                Select or create a portrait on the left to edit its properties.
              </div>
            ) : (
              <div className="p-4 space-y-4">
                {portraitTab === 'character' && (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex-1 space-y-1">
                        <label className="text-xs font-medium text-[#939aab]">Portrait Name (ID)</label>
                        <input
                          type="text"
                          value={activeEditingChar.name}
                          onChange={(e) => updateEditingChar({ name: e.target.value })}
                          className="w-full px-3 py-1.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={deleteEditingChar}
                        title="Delete portrait"
                        className="mt-5 p-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-[#f43f5e] hover:bg-[#1c1f29]"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    {/* dialogue_pos */}
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-[#939aab]">Position (dialogue_pos)</label>
                      <div className="grid grid-cols-3 gap-1.5 p-1 rounded-lg bg-[#0d0e12] border border-[#272b36]">
                        {(['left', 'center', 'right'] as const).map((pos) => (
                          <button
                            key={pos}
                            type="button"
                            onClick={() => updateEditingChar({ dialogue_pos: pos })}
                            className={`py-1.5 rounded-md text-xs font-semibold capitalize transition-colors ${
                              activeEditingChar.dialogue_pos === pos
                                ? 'bg-[#ff4655] text-white'
                                : 'text-[#939aab] hover:text-[#f2f4f8]'
                            }`}
                          >
                            {pos}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Spritesheet PNG + Sparrow XML */}
                    <div className="space-y-2">
                      <label className="text-xs font-medium text-[#939aab]">Spritesheet &amp; XML</label>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => charPngRef.current?.click()}
                          className="min-h-[38px] px-2.5 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium flex items-center justify-center gap-1.5 truncate"
                        >
                          <ImageIcon className="w-3.5 h-3.5 text-[#ff4655] shrink-0" />
                          <span className="truncate">{activeEditingChar.spriteFileName || 'Upload PNG'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => charXmlRef.current?.click()}
                          className="min-h-[38px] px-2.5 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium flex items-center justify-center gap-1.5 truncate"
                        >
                          <Upload className="w-3.5 h-3.5 text-[#06b6d4] shrink-0" />
                          <span className="truncate">{activeEditingChar.xmlFileName || 'Upload XML'}</span>
                        </button>
                      </div>

                      {images.length > 0 && (
                        <select
                          value=""
                          onChange={(e) => {
                            if (e.target.value) handlePickExistingImage(e.target.value);
                          }}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs text-[#939aab]"
                        >
                          <option value="">Or pick from mod images...</option>
                          {images.map((im) => (
                            <option key={im.id} value={im.id}>
                              {im.path}
                              {im.xmlAssetId ? ' (PNG+XML)' : ''}
                            </option>
                          ))}
                        </select>
                      )}

                      <input
                        type="text"
                        value={activeEditingChar.image}
                        onChange={(e) => updateEditingChar({ image: e.target.value })}
                        placeholder="Image name in JSON (e.g. BF_Dialogue)"
                        className="w-full px-3 py-1.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
                      />
                    </div>

                    {/* Position [X, Y] */}
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-[#939aab]">Offset Position [X, Y]</label>
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="number"
                          value={activeEditingChar.position[0]}
                          onChange={(e) =>
                            updateEditingChar({
                              position: [Number(e.target.value) || 0, activeEditingChar.position[1]],
                            })
                          }
                          className="px-2.5 py-1.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono tabular-nums text-[#f2f4f8]"
                        />
                        <input
                          type="number"
                          value={activeEditingChar.position[1]}
                          onChange={(e) =>
                            updateEditingChar({
                              position: [activeEditingChar.position[0], Number(e.target.value) || 0],
                            })
                          }
                          className="px-2.5 py-1.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono tabular-nums text-[#f2f4f8]"
                        />
                      </div>
                    </div>

                    {/* Scale */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-medium text-[#939aab]">Scale</label>
                        <span className="text-xs font-mono tabular-nums">{activeEditingChar.scale.toFixed(2)}</span>
                      </div>
                      <input
                        type="range"
                        min={0.2}
                        max={2.5}
                        step={0.05}
                        value={activeEditingChar.scale}
                        onChange={(e) => updateEditingChar({ scale: Number(e.target.value) })}
                        className="w-full accent-[#ff4655]"
                      />
                    </div>

                    {/* No Antialiasing */}
                    <label className="flex items-center justify-between cursor-pointer py-1">
                      <span className="text-xs font-medium text-[#f2f4f8]">
                        No Antialiasing (pixel crisp)
                      </span>
                      <input
                        type="checkbox"
                        checked={activeEditingChar.no_antialiasing}
                        onChange={(e) => updateEditingChar({ no_antialiasing: e.target.checked })}
                        className="w-4 h-4 accent-[#ff4655]"
                      />
                    </label>
                  </>
                )}

                {portraitTab === 'animations' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-[#939aab]">Expressions</span>
                      <button
                        type="button"
                        onClick={addPortraitAnim}
                        className="text-xs font-semibold text-[#ff4655] flex items-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add
                      </button>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {activeEditingChar.animations.map((a, idx) => (
                        <button
                          key={`${a.anim}-${idx}`}
                          type="button"
                          onClick={() => setSelectedAnimIdx(idx)}
                          className={`px-2.5 py-1 rounded-md text-xs font-mono border transition-colors ${
                            idx === safeAnimIdx
                              ? 'bg-[#1c1f29] border-[#ff4655] text-[#f2f4f8]'
                              : 'bg-[#0d0e12] border-[#272b36] text-[#939aab] hover:text-[#f2f4f8]'
                          }`}
                        >
                          {a.anim}
                        </button>
                      ))}
                    </div>

                    {activeEditingAnim && (
                      <div className="pt-2 border-t border-[#272b36] space-y-3">
                        <div className="flex items-end gap-2">
                          <div className="flex-1 space-y-1">
                            <label className="text-xs font-medium text-[#939aab]">Animation Name (anim)</label>
                            <input
                              type="text"
                              value={activeEditingAnim.anim}
                              onChange={(e) => updateEditingAnim({ anim: e.target.value })}
                              className="w-full px-2.5 py-1.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => deletePortraitAnim(safeAnimIdx)}
                            className="p-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-[#f43f5e]"
                            title="Delete animation"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <div className="space-y-1">
                          <label className="text-xs font-medium text-[#939aab]">Loop XML Name (loop_name)</label>
                          {xmlPrefixes.length > 0 && (
                            <select
                              value={xmlPrefixes.includes(activeEditingAnim.loop_name) ? activeEditingAnim.loop_name : ''}
                              onChange={(e) => {
                                if (e.target.value) updateEditingAnim({ loop_name: e.target.value });
                              }}
                              className="w-full px-2.5 py-1.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs text-[#939aab]"
                            >
                              <option value="">Pick from XML...</option>
                              {xmlPrefixes.map((p) => (
                                <option key={p} value={p}>{p}</option>
                              ))}
                            </select>
                          )}
                          <input
                            type="text"
                            value={activeEditingAnim.loop_name}
                            onChange={(e) => updateEditingAnim({ loop_name: e.target.value })}
                            placeholder="e.g. BF talk"
                            className="w-full px-2.5 py-1.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="text-xs font-medium text-[#939aab]">Idle XML Name (idle_name)</label>
                          {xmlPrefixes.length > 0 && (
                            <select
                              value={xmlPrefixes.includes(activeEditingAnim.idle_name) ? activeEditingAnim.idle_name : ''}
                              onChange={(e) => {
                                if (e.target.value) updateEditingAnim({ idle_name: e.target.value });
                              }}
                              className="w-full px-2.5 py-1.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs text-[#939aab]"
                            >
                              <option value="">Pick from XML...</option>
                              {xmlPrefixes.map((p) => (
                                <option key={p} value={p}>{p}</option>
                              ))}
                            </select>
                          )}
                          <input
                            type="text"
                            value={activeEditingAnim.idle_name}
                            onChange={(e) => updateEditingAnim({ idle_name: e.target.value })}
                            placeholder="e.g. BF idle"
                            className="w-full px-2.5 py-1.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-mono text-[#f2f4f8]"
                          />
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-[#939aab]">Loop Offsets [X, Y]</label>
                            <div className="grid grid-cols-2 gap-1.5">
                              <input
                                type="number"
                                value={activeEditingAnim.loop_offsets[0]}
                                onChange={(e) =>
                                  updateEditingAnim({
                                    loop_offsets: [Number(e.target.value) || 0, activeEditingAnim.loop_offsets[1]],
                                  })
                                }
                                className="px-2 py-1 rounded bg-[#0d0e12] border border-[#272b36] text-xs font-mono tabular-nums"
                              />
                              <input
                                type="number"
                                value={activeEditingAnim.loop_offsets[1]}
                                onChange={(e) =>
                                  updateEditingAnim({
                                    loop_offsets: [activeEditingAnim.loop_offsets[0], Number(e.target.value) || 0],
                                  })
                                }
                                className="px-2 py-1 rounded bg-[#0d0e12] border border-[#272b36] text-xs font-mono tabular-nums"
                              />
                            </div>
                          </div>

                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-[#939aab]">Idle Offsets [X, Y]</label>
                            <div className="grid grid-cols-2 gap-1.5">
                              <input
                                type="number"
                                value={activeEditingAnim.idle_offsets[0]}
                                onChange={(e) =>
                                  updateEditingAnim({
                                    idle_offsets: [Number(e.target.value) || 0, activeEditingAnim.idle_offsets[1]],
                                  })
                                }
                                className="px-2 py-1 rounded bg-[#0d0e12] border border-[#272b36] text-xs font-mono tabular-nums"
                              />
                              <input
                                type="number"
                                value={activeEditingAnim.idle_offsets[1]}
                                onChange={(e) =>
                                  updateEditingAnim({
                                    idle_offsets: [activeEditingAnim.idle_offsets[0], Number(e.target.value) || 0],
                                  })
                                }
                                className="px-2 py-1 rounded bg-[#0d0e12] border border-[#272b36] text-xs font-mono tabular-nums"
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {portraitTab === 'json' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-mono text-[#939aab]">
                        images/dialogue/{activeEditingChar.name}.json
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopyJson(liveCharJson, `${activeEditingChar.name}.json`)}
                        className="px-2.5 py-1 rounded bg-[#0d0e12] border border-[#272b36] hover:border-[#373c4b] text-[11px] font-medium flex items-center gap-1"
                      >
                        <Copy className="w-3 h-3" />
                        Copy
                      </button>
                    </div>
                    <pre className="max-h-[440px] overflow-auto rounded-lg bg-[#0d0e12] border border-[#272b36] p-3 text-[11px] font-mono text-[#d1d5db] leading-relaxed">
                      {liveCharJson}
                    </pre>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
