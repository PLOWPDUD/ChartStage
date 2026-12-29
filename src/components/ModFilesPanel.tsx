import React, { useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FileImage,
  FileJson,
  FileMusic,
  FileText,
  FileVideo,
  Folder,
  FolderOpen,
  FolderPlus,
  MessageSquare,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import {
  CharacterRecord,
  DialogueCharacterRecord,
  DialogueConfig,
  ModFileRecord,
  ModImageRecord,
  ModRecord,
  ModVideoRecord,
  ScriptRecord,
  SongRecord,
  StageRecord,
} from '../types/fnf';
import {
  createBlankChart,
  createEmptyAnimations,
  exportFnfChartJson,
  exportPsychCharacterJson,
  formatBytes,
  makeId,
} from '../lib/fnfParser';
import { parseScriptFile, slugifySimple } from '../lib/scriptParser';
import { normalizeFolderPath, triggerDownload } from '../lib/modArchive';
import { buildStageTemplateJson, buildStageTemplateLua } from '../lib/stageTemplate';
import {
  parsePsychDialogueCharJson,
  parsePsychDialogueJson,
  serializePsychDialogueCharJson,
  serializePsychDialogueJson,
} from '../lib/dialogueHelper';
import { getAsset, getAssetObjectUrl, saveAsset } from '../lib/storage';

type JumpTarget =
  | { tab: 'songs' | 'characters' | 'stages' | 'scripts' | 'images' | 'videos' | 'dialogue' }
  | { editSong: SongRecord };

interface ModFilesPanelProps {
  mod: ModRecord;
  onUpdateMod: (updated: ModRecord) => void;
  onJump: (target: JumpTarget) => void;
  onToast: (message: string, tone?: 'ok' | 'error') => void;
}

type VirtualEntryKind =
  | 'song'
  | 'character'
  | 'stage'
  | 'dialogue'
  | 'portrait'
  | 'script'
  | 'image'
  | 'video'
  | 'extra';

interface VirtualFileEntry {
  id: string;
  kind: VirtualEntryKind;
  itemId: string;
  name: string;
  folder: string; // "" for root
  path: string;
  label: string;
  meta: string;
  assetId?: string;
  textContent?: () => string;
  canMove: boolean;
  canDelete: boolean;
}

type CreateKind = 'folder' | 'character' | 'stage' | 'dialogue' | 'portrait' | 'song' | 'script' | null;

const STANDARD_FOLDERS = [
  'characters',
  'stages',
  'data',
  'songs',
  'scripts',
  'images',
  'images/characters',
  'images/stages',
  'images/dialogue',
  'videos',
  'weeks',
  'custom_events',
  'sounds',
];

function getParentDir(path: string): string {
  const clean = normalizeFolderPath(path);
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(0, idx) : '';
}

function getFileName(path: string): string {
  const clean = normalizeFolderPath(path);
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

function addAncestors(folderSet: Set<string>, folderPath: string) {
  const clean = normalizeFolderPath(folderPath);
  if (!clean) return;
  const parts = clean.split('/');
  let cur = '';
  for (const p of parts) {
    cur = cur ? `${cur}/${p}` : p;
    folderSet.add(cur);
  }
}

export const ModFilesPanel: React.FC<ModFilesPanelProps> = ({
  mod,
  onUpdateMod,
  onJump,
  onToast,
}) => {
  const [selectedFolder, setSelectedFolder] = useState<string>('');
  const [viewAll, setViewAll] = useState<boolean>(false);
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(['data', 'images', 'songs', 'characters', 'stages', 'scripts', 'videos'])
  );
  const [search, setSearch] = useState('');
  const [createKind, setCreateKind] = useState<CreateKind>(null);
  const [draftName, setDraftName] = useState('');
  const [draftSongId, setDraftSongId] = useState(mod.songs[0]?.id || '');
  const [previewFile, setPreviewFile] = useState<{
    title: string;
    path: string;
    type: 'text' | 'image' | 'video' | 'audio' | 'binary';
    text?: string;
    url?: string;
    size?: number;
  } | null>(null);

  const uploadRef = useRef<HTMLInputElement | null>(null);

  // Build unified virtual file entries reflecting every live record in the mod
  const entries: VirtualFileEntry[] = useMemo(() => {
    const list: VirtualFileEntry[] = [];

    for (const song of mod.songs) {
      const sSlug = slugifySimple(song.title);
      const dSlug = slugifySimple(song.difficulty || 'normal');
      const dir = normalizeFolderPath(song.targetFolder) || `data/${sSlug}`;
      const fName = dSlug === 'normal' ? `${sSlug}.json` : `${sSlug}-${dSlug}.json`;
      list.push({
        id: `song-${song.id}`,
        kind: 'song',
        itemId: song.id,
        name: fName,
        folder: dir,
        path: `${dir}/${fName}`,
        label: 'Chart',
        meta: `${song.title} · ${song.difficulty} · ${song.bpm} BPM`,
        textContent: () => exportFnfChartJson(song.chart),
        canMove: true,
        canDelete: true,
      });
    }

    for (const ch of mod.characters) {
      const cSlug = slugifySimple(ch.name);
      const dir = normalizeFolderPath(ch.targetFolder) || 'characters';
      const fName = `${cSlug}.json`;
      list.push({
        id: `char-${ch.id}`,
        kind: 'character',
        itemId: ch.id,
        name: fName,
        folder: dir,
        path: `${dir}/${fName}`,
        label: 'Character',
        meta: `${ch.name} · ${ch.mode}`,
        textContent: () => exportPsychCharacterJson(ch),
        canMove: true,
        canDelete: true,
      });
    }

    for (const st of mod.stages) {
      const stSlug = slugifySimple(st.name);
      const dir = normalizeFolderPath(st.sourceDir) || 'stages';
      const fName = `${stSlug}.json`;
      list.push({
        id: `stage-${st.id}`,
        kind: 'stage',
        itemId: st.id,
        name: fName,
        folder: dir,
        path: `${dir}/${fName}`,
        label: 'Stage',
        meta: `${st.name} · zoom ${st.cameraZoom}`,
        textContent: () => buildStageTemplateJson(st, null),
        canMove: true,
        canDelete: true,
      });
    }

    for (const dlg of mod.dialogues || []) {
      const songRec = mod.songs.find((s) => s.id === dlg.songId);
      const sSlug = songRec ? slugifySimple(songRec.title) : dlg.songSlug || 'song';
      const dir = normalizeFolderPath(dlg.targetFolder) || `data/${sSlug}`;
      const fName = dlg.fileName || 'dialogue.json';
      list.push({
        id: `dlg-${dlg.id}`,
        kind: 'dialogue',
        itemId: dlg.id,
        name: fName,
        folder: dir,
        path: `${dir}/${fName}`,
        label: 'Dialogue',
        meta: `${dlg.lines.length} line${dlg.lines.length === 1 ? '' : 's'} · ${dlg.boxType}`,
        textContent: () => JSON.stringify(serializePsychDialogueJson(dlg), null, 2),
        canMove: true,
        canDelete: true,
      });
    }

    for (const dc of mod.dialogueCharacters || []) {
      const safeName = (dc.name || 'character').replace(/[^a-zA-Z0-9_-]/g, '_');
      const dir = normalizeFolderPath(dc.targetFolder) || 'images/dialogue';
      const fName = `${safeName}.json`;
      list.push({
        id: `portrait-${dc.id}`,
        kind: 'portrait',
        itemId: dc.id,
        name: fName,
        folder: dir,
        path: `${dir}/${fName}`,
        label: 'Portrait',
        meta: `${dc.name} · ${dc.dialogue_pos}`,
        textContent: () => JSON.stringify(serializePsychDialogueCharJson(dc), null, 2),
        canMove: true,
        canDelete: true,
      });
    }

    for (const sc of mod.scripts || []) {
      if (sc.source === 'chart') continue;
      const p = normalizeFolderPath(sc.path) || `scripts/${sc.fileName}`;
      list.push({
        id: `script-${sc.id}`,
        kind: 'script',
        itemId: sc.id,
        name: getFileName(p),
        folder: getParentDir(p),
        path: p,
        label: sc.scope === 'stage' ? 'Stage Lua' : 'Script',
        meta: `${sc.kind.toUpperCase()} · ${sc.scope}`,
        assetId: sc.assetId,
        canMove: true,
        canDelete: true,
      });
    }

    for (const im of mod.images || []) {
      const p = normalizeFolderPath(im.path) || `images/${im.fileName}`;
      list.push({
        id: `img-${im.id}`,
        kind: 'image',
        itemId: im.id,
        name: getFileName(p),
        folder: getParentDir(p),
        path: p,
        label: 'Image',
        meta: im.xmlAssetId ? 'PNG + XML' : 'Image',
        assetId: im.assetId,
        canMove: true,
        canDelete: true,
      });
    }

    for (const vd of mod.videos || []) {
      const p = normalizeFolderPath(vd.path) || `videos/${vd.fileName}`;
      list.push({
        id: `vid-${vd.id}`,
        kind: 'video',
        itemId: vd.id,
        name: getFileName(p),
        folder: getParentDir(p),
        path: p,
        label: 'Video',
        meta: 'Cutscene video',
        assetId: vd.assetId,
        canMove: true,
        canDelete: true,
      });
    }

    for (const ef of mod.extraFiles || []) {
      const p = normalizeFolderPath(ef.path) || ef.name;
      list.push({
        id: `extra-${ef.id}`,
        kind: 'extra',
        itemId: ef.id,
        name: getFileName(p),
        folder: getParentDir(p),
        path: p,
        label: 'File',
        meta: formatBytes(ef.size || 0),
        assetId: ef.assetId,
        canMove: true,
        canDelete: true,
      });
    }

    return list.sort((a, b) => a.path.localeCompare(b.path));
  }, [mod]);

  // All known folders sorted alphabetically
  const allFolders = useMemo(() => {
    const set = new Set<string>();
    for (const f of mod.folders || []) addAncestors(set, f);
    for (const e of entries) addAncestors(set, e.folder);
    for (const s of STANDARD_FOLDERS) {
      if (mod.folders && mod.folders.length > 0) break;
      addAncestors(set, s);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [mod.folders, entries]);

  // Recursive file counts per folder
  const folderCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const f of allFolders) map.set(f, 0);
    for (const e of entries) {
      if (!e.folder) continue;
      const parts = e.folder.split('/');
      let cur = '';
      for (const p of parts) {
        cur = cur ? `${cur}/${p}` : p;
        map.set(cur, (map.get(cur) || 0) + 1);
      }
    }
    return map;
  }, [allFolders, entries]);

  // Immediate child folders of a parent folder
  const getChildFolders = (parent: string) => {
    const prefix = parent ? `${parent}/` : '';
    const children = new Set<string>();
    for (const f of allFolders) {
      if (!f.startsWith(prefix)) continue;
      const rest = f.slice(prefix.length);
      if (rest && !rest.includes('/')) children.add(f);
    }
    return Array.from(children).sort((a, b) => a.localeCompare(b));
  };

  const toggleExpand = (folder: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(folder)) next.delete(folder);
      else next.add(folder);
      return next;
    });
  };

  const persistFolders = (extraFolders: string[]) => {
    const set = new Set<string>(mod.folders || []);
    for (const f of extraFolders) addAncestors(set, f);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  };

  const selectFolder = (folder: string) => {
    setViewAll(false);
    setSelectedFolder(folder);
    setCreateKind(null);
    if (folder) {
      setExpanded((prev) => {
        const next = new Set(prev);
        let cur = '';
        for (const p of folder.split('/')) {
          cur = cur ? `${cur}/${p}` : p;
          next.add(cur);
        }
        return next;
      });
    }
  };

  const handleConfirmCreate = async () => {
    const cleanName = draftName.trim();
    if (!createKind) return;
    if (createKind !== 'dialogue' && !cleanName) {
      onToast('Enter a name first.', 'error');
      return;
    }

    const folder = normalizeFolderPath(selectedFolder);

    if (createKind === 'folder') {
      const raw = normalizeFolderPath(cleanName);
      if (!raw) {
        onToast('Enter a valid folder name.', 'error');
        return;
      }
      const nextPath = folder ? `${folder}/${raw}` : raw;
      const nextFolders = persistFolders([nextPath]);
      onUpdateMod({ ...mod, folders: nextFolders, updatedAt: Date.now() });
      selectFolder(nextPath);
      setDraftName('');
      setCreateKind(null);
      onToast(`Created folder "${nextPath}/"`);
      return;
    }

    if (createKind === 'character') {
      const destFolder = folder || 'characters';
      const newChar: CharacterRecord = {
        id: makeId('char'),
        name: cleanName,
        mode: 'none',
        targetFolder: destFolder,
        gridCols: 4,
        gridRows: 2,
        scale: 1,
        flipX: false,
        positionX: 0,
        positionY: 0,
        singDuration: 4,
        healthColor: '#ff4655',
        animations: createEmptyAnimations(),
        updatedAt: Date.now(),
      };
      onUpdateMod({
        ...mod,
        characters: [...mod.characters, newChar],
        folders: persistFolders([destFolder]),
        updatedAt: Date.now(),
      });
      setDraftName('');
      setCreateKind(null);
      onToast(`Saved character "${cleanName}" into ${destFolder}/`);
      return;
    }

    if (createKind === 'stage') {
      const destFolder = folder || 'stages';
      const slug = slugifySimple(cleanName);
      const luaCode = buildStageTemplateLua(
        {
          id: 'tmp',
          name: cleanName,
          sourceDir: destFolder,
          cameraZoom: 0.9,
          bgTint: '#12151f',
          scrimOpacity: 0.2,
          floorYRatio: 0.84,
          playerXRatio: 0.72,
          playerYRatio: 0.84,
          opponentXRatio: 0.28,
          opponentYRatio: 0.84,
          gfXRatio: 0.5,
          gfYRatio: 0.78,
          updatedAt: Date.now(),
        },
        null
      );
      const luaAsset = await saveAsset(
        mod.id,
        new Blob([luaCode], { type: 'text/plain' }),
        `${slug}.lua`,
        'text/plain'
      );
      const scriptRec = parseScriptFile(`${destFolder}/${slug}.lua`, luaCode, luaAsset.id);
      const newStage: StageRecord = {
        id: makeId('stage'),
        name: cleanName,
        sourceDir: destFolder,
        jsonFileName: `${slug}.json`,
        luaFileName: `${slug}.lua`,
        luaScriptId: scriptRec.id,
        cameraZoom: 0.9,
        bgTint: '#12151f',
        scrimOpacity: 0.2,
        floorYRatio: 0.84,
        playerXRatio: 0.72,
        playerYRatio: 0.84,
        opponentXRatio: 0.28,
        opponentYRatio: 0.84,
        gfXRatio: 0.5,
        gfYRatio: 0.78,
        updatedAt: Date.now(),
      };
      onUpdateMod({
        ...mod,
        stages: [...mod.stages, newStage],
        scripts: [...(mod.scripts || []), scriptRec],
        folders: persistFolders([destFolder]),
        updatedAt: Date.now(),
      });
      setDraftName('');
      setCreateKind(null);
      onToast(`Saved stage "${cleanName}" into ${destFolder}/`);
      return;
    }

    if (createKind === 'dialogue') {
      const targetSong = mod.songs.find((s) => s.id === draftSongId) || mod.songs[0];
      const slug = cleanName ? slugifySimple(cleanName) : targetSong ? slugifySimple(targetSong.title) : 'dialogue';
      const destFolder = folder || `data/${slug}`;
      const newDlg: DialogueConfig = {
        id: makeId('dlg'),
        songId: targetSong?.id || '',
        songSlug: slug,
        enabled: true,
        boxType: 'normal',
        fileName: 'dialogue.json',
        targetFolder: destFolder,
        lines: [
          {
            id: makeId('line'),
            portrait: 'dad',
            expression: 'talk',
            text: 'Ready for a rhythm battle?',
            boxState: 'normal',
            speed: 0.05,
            sound: '',
          },
          {
            id: makeId('line'),
            portrait: 'bf',
            expression: 'excited',
            text: 'Beep boop!',
            boxState: 'normal',
            speed: 0.05,
            sound: '',
          },
        ],
        updatedAt: Date.now(),
      };
      onUpdateMod({
        ...mod,
        dialogues: [...(mod.dialogues || []), newDlg],
        folders: persistFolders([destFolder]),
        updatedAt: Date.now(),
      });
      setDraftName('');
      setCreateKind(null);
      onToast(`Saved dialogue.json into ${destFolder}/`);
      return;
    }

    if (createKind === 'portrait') {
      const destFolder = folder || 'images/dialogue';
      const newPortrait: DialogueCharacterRecord = {
        id: makeId('dlgchar'),
        name: slugifySimple(cleanName),
        dialogue_pos: 'left',
        no_antialiasing: false,
        image: cleanName,
        position: [0, 0],
        scale: 1,
        targetFolder: destFolder,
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
      onUpdateMod({
        ...mod,
        dialogueCharacters: [...(mod.dialogueCharacters || []), newPortrait],
        folders: persistFolders([destFolder]),
        updatedAt: Date.now(),
      });
      setDraftName('');
      setCreateKind(null);
      onToast(`Saved portrait "${newPortrait.name}.json" into ${destFolder}/`);
      return;
    }

    if (createKind === 'song') {
      const slug = slugifySimple(cleanName);
      const destFolder = folder || `data/${slug}`;
      const blank = createBlankChart(cleanName, 120, 2);
      const newSong: SongRecord = {
        id: makeId('song'),
        title: cleanName,
        difficulty: 'Normal',
        bpm: 120,
        speed: 2,
        durationMs: 32000,
        needsVoices: true,
        targetFolder: destFolder,
        chart: blank,
        updatedAt: Date.now(),
      };
      onUpdateMod({
        ...mod,
        songs: [...mod.songs, newSong],
        folders: persistFolders([destFolder]),
        updatedAt: Date.now(),
      });
      setDraftName('');
      setCreateKind(null);
      onToast(`Saved song "${cleanName}" into ${destFolder}/`);
      return;
    }

    if (createKind === 'script') {
      const destFolder = folder || 'scripts';
      const fileName = cleanName.toLowerCase().endsWith('.lua') ? cleanName : `${cleanName}.lua`;
      const template = `-- ${fileName}\nfunction onCreate()\n    -- Add setup logic here\nend\n\nfunction onBeatHit()\n    -- Runs every beat\nend\n`;
      const saved = await saveAsset(
        mod.id,
        new Blob([template], { type: 'text/plain' }),
        fileName,
        'text/plain'
      );
      const rec = parseScriptFile(`${destFolder}/${fileName}`, template, saved.id);
      onUpdateMod({
        ...mod,
        scripts: [...(mod.scripts || []), rec],
        folders: persistFolders([destFolder]),
        updatedAt: Date.now(),
      });
      setDraftName('');
      setCreateKind(null);
      onToast(`Saved script "${fileName}" into ${destFolder}/`);
    }
  };

  // Upload any arbitrary files directly into the selected folder (auto-registers known types)
  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const destFolder = normalizeFolderPath(selectedFolder);

    let nextScripts = [...(mod.scripts || [])];
    let nextImages = [...(mod.images || [])];
    let nextVideos = [...(mod.videos || [])];
    let nextDialogues = [...(mod.dialogues || [])];
    let nextPortraits = [...(mod.dialogueCharacters || [])];
    let nextExtras = [...(mod.extraFiles || [])];
    let added = 0;

    for (const file of Array.from(fileList)) {
      const lower = file.name.toLowerCase();
      const targetPath = destFolder ? `${destFolder}/${file.name}` : file.name;

      try {
        if (/\.(lua|hx|hxs|hxc)$/i.test(lower)) {
          const text = await file.text();
          const saved = await saveAsset(
            mod.id,
            new Blob([text], { type: 'text/plain' }),
            file.name,
            'text/plain'
          );
          nextScripts.push(parseScriptFile(targetPath, text, saved.id));
          added += 1;
        } else if (/\.(png|jpg|jpeg|webp|gif)$/i.test(lower)) {
          const saved = await saveAsset(mod.id, file, file.name, file.type || 'image/png');
          nextImages.push({
            id: makeId('img'),
            name: file.name.replace(/\.[^.]+$/, ''),
            fileName: file.name,
            path: targetPath,
            assetId: saved.id,
            updatedAt: Date.now(),
          });
          added += 1;
        } else if (/\.(mp4|m4v|webm|mov)$/i.test(lower)) {
          const saved = await saveAsset(mod.id, file, file.name, file.type || 'video/mp4');
          nextVideos.push({
            id: makeId('vid'),
            name: file.name.replace(/\.[^.]+$/, ''),
            fileName: file.name,
            path: targetPath,
            assetId: saved.id,
            updatedAt: Date.now(),
          });
          added += 1;
        } else if (lower === 'dialogue.json') {
          const text = await file.text();
          const parsed = parsePsychDialogueJson(text);
          const slug = destFolder.split('/').pop() || 'song';
          const matchedSong = mod.songs.find((s) => slugifySimple(s.title) === slugifySimple(slug));
          nextDialogues.push({
            id: makeId('dlg'),
            songId: matchedSong?.id || '',
            songSlug: slug,
            enabled: true,
            boxType: parsed.boxType,
            lines: parsed.lines,
            fileName: file.name,
            targetFolder: destFolder || `data/${slug}`,
            updatedAt: Date.now(),
          });
          added += 1;
        } else if (/\.json$/i.test(lower) && /dialogue/i.test(destFolder)) {
          const text = await file.text();
          const stem = file.name.replace(/\.json$/i, '');
          const parsed = parsePsychDialogueCharJson(text, stem);
          parsed.targetFolder = destFolder;
          nextPortraits.push(parsed);
          added += 1;
        } else {
          const saved = await saveAsset(
            mod.id,
            file,
            file.name,
            file.type || 'application/octet-stream'
          );
          nextExtras.push({
            id: makeId('file'),
            name: file.name,
            path: targetPath,
            assetId: saved.id,
            mimeType: saved.mimeType,
            size: file.size,
            updatedAt: Date.now(),
          });
          added += 1;
        }
      } catch {
        onToast(`Failed to upload ${file.name}`, 'error');
      }
    }

    onUpdateMod({
      ...mod,
      scripts: nextScripts,
      images: nextImages,
      videos: nextVideos,
      dialogues: nextDialogues,
      dialogueCharacters: nextPortraits,
      extraFiles: nextExtras,
      folders: destFolder ? persistFolders([destFolder]) : mod.folders,
      updatedAt: Date.now(),
    });
    if (added > 0) {
      onToast(`Saved ${added} file${added === 1 ? '' : 's'} into ${destFolder || 'root'}/`);
    }
  };

  // Move any item to a different folder
  const handleMoveEntry = (entry: VirtualFileEntry, destFolderRaw: string) => {
    const destFolder = normalizeFolderPath(destFolderRaw);
    const nextPath = destFolder ? `${destFolder}/${entry.name}` : entry.name;
    const nextFolders = persistFolders(destFolder ? [destFolder] : []);

    if (entry.kind === 'song') {
      onUpdateMod({
        ...mod,
        songs: mod.songs.map((s) =>
          s.id === entry.itemId ? { ...s, targetFolder: destFolder, updatedAt: Date.now() } : s
        ),
        folders: nextFolders,
        updatedAt: Date.now(),
      });
    } else if (entry.kind === 'character') {
      onUpdateMod({
        ...mod,
        characters: mod.characters.map((c) =>
          c.id === entry.itemId ? { ...c, targetFolder: destFolder, updatedAt: Date.now() } : c
        ),
        folders: nextFolders,
        updatedAt: Date.now(),
      });
    } else if (entry.kind === 'stage') {
      onUpdateMod({
        ...mod,
        stages: mod.stages.map((st) =>
          st.id === entry.itemId ? { ...st, sourceDir: destFolder, updatedAt: Date.now() } : st
        ),
        folders: nextFolders,
        updatedAt: Date.now(),
      });
    } else if (entry.kind === 'dialogue') {
      onUpdateMod({
        ...mod,
        dialogues: (mod.dialogues || []).map((d) =>
          d.id === entry.itemId ? { ...d, targetFolder: destFolder, updatedAt: Date.now() } : d
        ),
        folders: nextFolders,
        updatedAt: Date.now(),
      });
    } else if (entry.kind === 'portrait') {
      onUpdateMod({
        ...mod,
        dialogueCharacters: (mod.dialogueCharacters || []).map((dc) =>
          dc.id === entry.itemId ? { ...dc, targetFolder: destFolder, updatedAt: Date.now() } : dc
        ),
        folders: nextFolders,
        updatedAt: Date.now(),
      });
    } else if (entry.kind === 'script') {
      onUpdateMod({
        ...mod,
        scripts: (mod.scripts || []).map((sc) =>
          sc.id === entry.itemId ? { ...sc, path: nextPath, updatedAt: Date.now() } : sc
        ),
        folders: nextFolders,
        updatedAt: Date.now(),
      });
    } else if (entry.kind === 'image') {
      onUpdateMod({
        ...mod,
        images: (mod.images || []).map((im) =>
          im.id === entry.itemId ? { ...im, path: nextPath, updatedAt: Date.now() } : im
        ),
        folders: nextFolders,
        updatedAt: Date.now(),
      });
    } else if (entry.kind === 'video') {
      onUpdateMod({
        ...mod,
        videos: (mod.videos || []).map((vd) =>
          vd.id === entry.itemId ? { ...vd, path: nextPath, updatedAt: Date.now() } : vd
        ),
        folders: nextFolders,
        updatedAt: Date.now(),
      });
    } else if (entry.kind === 'extra') {
      onUpdateMod({
        ...mod,
        extraFiles: (mod.extraFiles || []).map((ef) =>
          ef.id === entry.itemId ? { ...ef, path: nextPath, updatedAt: Date.now() } : ef
        ),
        folders: nextFolders,
        updatedAt: Date.now(),
      });
    }
    onToast(`Moved ${entry.name} to ${destFolder || 'root'}/`);
  };

  const handleDeleteEntry = (entry: VirtualFileEntry) => {
    if (entry.kind === 'song') {
      onUpdateMod({ ...mod, songs: mod.songs.filter((s) => s.id !== entry.itemId), updatedAt: Date.now() });
    } else if (entry.kind === 'character') {
      onUpdateMod({ ...mod, characters: mod.characters.filter((c) => c.id !== entry.itemId), updatedAt: Date.now() });
    } else if (entry.kind === 'stage') {
      onUpdateMod({ ...mod, stages: mod.stages.filter((st) => st.id !== entry.itemId), updatedAt: Date.now() });
    } else if (entry.kind === 'dialogue') {
      onUpdateMod({ ...mod, dialogues: (mod.dialogues || []).filter((d) => d.id !== entry.itemId), updatedAt: Date.now() });
    } else if (entry.kind === 'portrait') {
      onUpdateMod({
        ...mod,
        dialogueCharacters: (mod.dialogueCharacters || []).filter((dc) => dc.id !== entry.itemId),
        updatedAt: Date.now(),
      });
    } else if (entry.kind === 'script') {
      onUpdateMod({ ...mod, scripts: (mod.scripts || []).filter((sc) => sc.id !== entry.itemId), updatedAt: Date.now() });
    } else if (entry.kind === 'image') {
      onUpdateMod({ ...mod, images: (mod.images || []).filter((im) => im.id !== entry.itemId), updatedAt: Date.now() });
    } else if (entry.kind === 'video') {
      onUpdateMod({ ...mod, videos: (mod.videos || []).filter((vd) => vd.id !== entry.itemId), updatedAt: Date.now() });
    } else if (entry.kind === 'extra') {
      onUpdateMod({
        ...mod,
        extraFiles: (mod.extraFiles || []).filter((ef) => ef.id !== entry.itemId),
        updatedAt: Date.now(),
      });
    }
    onToast(`Removed ${entry.name}`);
  };

  const handleDeleteEmptyFolder = (folder: string) => {
    const hasFiles = (folderCounts.get(folder) || 0) > 0;
    if (hasFiles) {
      onToast('Move or delete files inside this folder first.', 'error');
      return;
    }
    const nextFolders = (mod.folders || []).filter(
      (f) => f !== folder && !f.startsWith(`${folder}/`)
    );
    onUpdateMod({ ...mod, folders: nextFolders, updatedAt: Date.now() });
    if (selectedFolder === folder || selectedFolder.startsWith(`${folder}/`)) {
      setSelectedFolder(getParentDir(folder));
    }
    onToast(`Removed empty folder "${folder}/"`);
  };

  const handleOpenEntry = (entry: VirtualFileEntry) => {
    if (entry.kind === 'song') {
      const song = mod.songs.find((s) => s.id === entry.itemId);
      if (song) onJump({ editSong: song });
      return;
    }
    if (entry.kind === 'character') onJump({ tab: 'characters' });
    else if (entry.kind === 'stage') onJump({ tab: 'stages' });
    else if (entry.kind === 'dialogue' || entry.kind === 'portrait') onJump({ tab: 'dialogue' });
    else if (entry.kind === 'script') onJump({ tab: 'scripts' });
    else if (entry.kind === 'image') onJump({ tab: 'images' });
    else if (entry.kind === 'video') onJump({ tab: 'videos' });
    else handlePreviewEntry(entry);
  };

  const handlePreviewEntry = async (entry: VirtualFileEntry) => {
    if (entry.textContent) {
      setPreviewFile({
        title: entry.name,
        path: entry.path,
        type: 'text',
        text: entry.textContent(),
      });
      return;
    }
    if (!entry.assetId) return;
    const lower = entry.name.toLowerCase();
    if (/\.(png|jpg|jpeg|webp|gif)$/i.test(lower)) {
      const url = await getAssetObjectUrl(entry.assetId);
      setPreviewFile({ title: entry.name, path: entry.path, type: 'image', url: url || undefined });
      return;
    }
    if (/\.(mp4|m4v|webm|mov)$/i.test(lower)) {
      const url = await getAssetObjectUrl(entry.assetId);
      setPreviewFile({ title: entry.name, path: entry.path, type: 'video', url: url || undefined });
      return;
    }
    if (/\.(ogg|mp3|wav|m4a)$/i.test(lower)) {
      const url = await getAssetObjectUrl(entry.assetId);
      setPreviewFile({ title: entry.name, path: entry.path, type: 'audio', url: url || undefined });
      return;
    }
    const asset = await getAsset(entry.assetId);
    if (!asset) return;
    if (/\.(json|lua|hx|hxs|hxc|xml|txt|md|cfg|ini|csv)$/i.test(lower) || asset.mimeType.startsWith('text/')) {
      const text = await asset.blob.text();
      setPreviewFile({ title: entry.name, path: entry.path, type: 'text', text, size: asset.size });
    } else {
      setPreviewFile({ title: entry.name, path: entry.path, type: 'binary', size: asset.size });
    }
  };

  const handleDownloadEntry = async (entry: VirtualFileEntry) => {
    if (entry.textContent) {
      triggerDownload(new Blob([entry.textContent()], { type: 'application/json' }), entry.name);
      return;
    }
    if (!entry.assetId) return;
    const asset = await getAsset(entry.assetId);
    if (asset) triggerDownload(asset.blob, entry.name);
  };

  // Filtered view entries
  const q = search.trim().toLowerCase();
  const visibleEntries = useMemo(() => {
    if (q) {
      return entries.filter(
        (e) =>
          e.name.toLowerCase().includes(q) ||
          e.path.toLowerCase().includes(q) ||
          e.label.toLowerCase().includes(q) ||
          e.meta.toLowerCase().includes(q)
      );
    }
    if (viewAll) return entries;
    return entries.filter((e) => e.folder === selectedFolder);
  }, [entries, q, viewAll, selectedFolder]);

  const directSubfolders = q || viewAll ? [] : getChildFolders(selectedFolder);
  const breadcrumbs = selectedFolder ? selectedFolder.split('/') : [];

  const renderIcon = (kind: VirtualEntryKind) => {
    switch (kind) {
      case 'song':
        return <FileMusic className="w-4 h-4 text-[#ff4655] shrink-0" />;
      case 'character':
        return <User className="w-4 h-4 text-[#38bdf8] shrink-0" />;
      case 'stage':
        return <Sparkles className="w-4 h-4 text-[#a855f7] shrink-0" />;
      case 'dialogue':
      case 'portrait':
        return <MessageSquare className="w-4 h-4 text-[#ec4899] shrink-0" />;
      case 'script':
        return <FileCode2 className="w-4 h-4 text-[#22c55e] shrink-0" />;
      case 'image':
        return <FileImage className="w-4 h-4 text-[#06b6d4] shrink-0" />;
      case 'video':
        return <FileVideo className="w-4 h-4 text-[#f59e0b] shrink-0" />;
      default:
        return <FileText className="w-4 h-4 text-[#939aab] shrink-0" />;
    }
  };

  const renderTree = (parent: string, depth = 0): React.ReactNode => {
    const kids = getChildFolders(parent);
    return kids.map((folderPath) => {
      const seg = getFileName(folderPath);
      const isExp = expanded.has(folderPath);
      const hasKids = getChildFolders(folderPath).length > 0;
      const isSelected = !viewAll && selectedFolder === folderPath;
      const count = folderCounts.get(folderPath) || 0;

      return (
        <div key={folderPath}>
          <div
            onClick={() => selectFolder(folderPath)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') selectFolder(folderPath);
            }}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            className={`group flex items-center justify-between gap-1.5 pr-2 py-1.5 rounded-lg text-xs cursor-pointer transition-colors ${
              isSelected
                ? 'bg-[#1c1f29] text-[#f2f4f8] font-semibold'
                : 'text-[#939aab] hover:bg-[#1c1f29]/60 hover:text-[#f2f4f8]'
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleExpand(folderPath);
                }}
                className={`p-0.5 rounded hover:bg-[#252936] shrink-0 ${hasKids ? '' : 'invisible'}`}
                aria-label={isExp ? 'Collapse folder' : 'Expand folder'}
              >
                {isExp ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
              </button>
              {isSelected ? (
                <FolderOpen className="w-3.5 h-3.5 text-[#ff4655] shrink-0" />
              ) : (
                <Folder className="w-3.5 h-3.5 text-[#687082] shrink-0" />
              )}
              <span className="truncate">{seg}</span>
            </div>
            <span className="text-[11px] font-mono tabular-nums text-[#687082] shrink-0">
              {count}
            </span>
          </div>
          {hasKids && isExp && <div>{renderTree(folderPath, depth + 1)}</div>}
        </div>
      );
    });
  };

  return (
    <div className="space-y-5">
      <input
        ref={uploadRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          handleUploadFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold tracking-tight">Mod Folders &amp; Files</h2>
          <p className="text-sm text-[#939aab] mt-0.5">
            Browse every folder from your imported mod and save new characters, stages, dialogues, scripts, or assets directly into them.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <div className="relative flex-1 sm:flex-initial min-w-[160px]">
            <Search className="w-3.5 h-3.5 text-[#687082] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search files..."
              className="pl-8 pr-3 py-2 rounded-lg bg-[#15171e] border border-[#272b36] text-xs text-[#f2f4f8] w-full sm:w-48 min-h-[40px]"
            />
          </div>
          <button
            type="button"
            onClick={() => {
              setCreateKind('folder');
              setDraftName('');
            }}
            className="min-h-[40px] px-3 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
          >
            <FolderPlus className="w-3.5 h-3.5 text-[#06b6d4]" />
            New Folder
          </button>
          <button
            type="button"
            onClick={() => uploadRef.current?.click()}
            className="min-h-[40px] px-3.5 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            Upload Here
          </button>
        </div>
      </div>

      {/* Main Split Browser */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Folder Tree */}
        <aside className="lg:col-span-4 xl:col-span-3 rounded-xl border border-[#272b36] bg-[#15171e] p-3 space-y-1 max-h-56 lg:max-h-[680px] overflow-y-auto">
          <button
            type="button"
            onClick={() => selectFolder('')}
            className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-xs transition-colors ${
              !viewAll && selectedFolder === ''
                ? 'bg-[#1c1f29] text-[#f2f4f8] font-semibold'
                : 'text-[#939aab] hover:bg-[#1c1f29]/60 hover:text-[#f2f4f8]'
            }`}
          >
            <span className="flex items-center gap-2 truncate">
              <FolderOpen className="w-3.5 h-3.5 text-[#ff4655] shrink-0" />
              Mod Root (/)
            </span>
            <span className="text-[11px] font-mono tabular-nums text-[#687082]">
              {entries.filter((e) => e.folder === '').length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setViewAll(true);
              setCreateKind(null);
            }}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
              viewAll
                ? 'bg-[#1c1f29] text-[#f2f4f8] font-semibold'
                : 'text-[#939aab] hover:bg-[#1c1f29]/60 hover:text-[#f2f4f8]'
            }`}
          >
            <span className="flex items-center gap-2 truncate">
              <FileJson className="w-3.5 h-3.5 text-[#06b6d4] shrink-0" />
              All Files
            </span>
            <span className="text-[11px] font-mono tabular-nums text-[#687082]">{entries.length}</span>
          </button>

          <div className="pt-2 mt-2 border-t border-[#272b36] space-y-0.5">{renderTree('')}</div>
        </aside>

        {/* Right: Current Folder Contents & Quick Save Actions */}
        <div className="lg:col-span-8 xl:col-span-9 rounded-xl border border-[#272b36] bg-[#15171e] overflow-hidden">
          {/* Breadcrumbs */}
          <div className="px-4 py-3 border-b border-[#272b36] bg-[#11131a] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 text-xs font-mono min-w-0 flex-wrap">
              <button
                type="button"
                onClick={() => selectFolder('')}
                className="text-[#939aab] hover:text-[#f2f4f8]"
              >
                {mod.name}
              </button>
              {viewAll ? (
                <>
                  <span className="text-[#687082]">/</span>
                  <span className="text-[#f2f4f8] font-semibold">All Files</span>
                </>
              ) : (
                breadcrumbs.map((seg, i) => {
                  const full = breadcrumbs.slice(0, i + 1).join('/');
                  return (
                    <React.Fragment key={full}>
                      <span className="text-[#687082]">/</span>
                      <button
                        type="button"
                        onClick={() => selectFolder(full)}
                        className={
                          i === breadcrumbs.length - 1
                            ? 'text-[#f2f4f8] font-semibold'
                            : 'text-[#939aab] hover:text-[#f2f4f8]'
                        }
                      >
                        {seg}
                      </button>
                    </React.Fragment>
                  );
                })
              )}
            </div>
            <span className="text-[11px] text-[#687082] font-mono tabular-nums">
              {visibleEntries.length} file{visibleEntries.length === 1 ? '' : 's'}
            </span>
          </div>

          {/* Save New Into This Folder Bar */}
          {!viewAll && !q && (
            <div className="px-4 py-3 border-b border-[#272b36] bg-[#12141c] space-y-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-medium text-[#939aab] mr-1">
                  Save new into <span className="font-mono text-[#f2f4f8]">{selectedFolder || '/'}</span>:
                </span>
                {(
                  [
                    { id: 'character', label: 'Character' },
                    { id: 'stage', label: 'Stage' },
                    { id: 'dialogue', label: 'Dialogue' },
                    { id: 'portrait', label: 'Portrait' },
                    { id: 'song', label: 'Song' },
                    { id: 'script', label: 'Lua Script' },
                    { id: 'folder', label: 'Subfolder' },
                  ] as Array<{ id: Exclude<CreateKind, null>; label: string }>
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setCreateKind(createKind === item.id ? null : item.id);
                      setDraftName('');
                    }}
                    className={`min-h-[36px] px-2.5 py-1 rounded-md text-xs font-medium border transition-colors flex items-center gap-1 whitespace-nowrap ${
                      createKind === item.id
                        ? 'bg-[#ff4655] border-[#ff4655] text-white'
                        : 'bg-[#1c1f29] border-[#272b36] text-[#f2f4f8] hover:border-[#373c4b]'
                    }`}
                  >
                    <Plus className="w-3 h-3" />
                    {item.label}
                  </button>
                ))}
              </div>

              {createKind && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {createKind === 'dialogue' && mod.songs.length > 0 && (
                    <select
                      value={draftSongId}
                      onChange={(e) => setDraftSongId(e.target.value)}
                      className="min-h-[40px] px-2.5 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs text-[#f2f4f8]"
                    >
                      {mod.songs.map((s) => (
                        <option key={s.id} value={s.id}>
                          Link to: {s.title}
                        </option>
                      ))}
                    </select>
                  )}
                  <input
                    type="text"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleConfirmCreate();
                      if (e.key === 'Escape') setCreateKind(null);
                    }}
                    autoFocus
                    placeholder={
                      createKind === 'folder'
                        ? 'Folder name (e.g. week2 or custom)'
                        : createKind === 'dialogue'
                          ? 'Optional slug (leave blank for song title)'
                          : `New ${createKind} name...`
                    }
                    className="w-full sm:flex-1 sm:min-w-[180px] min-h-[40px] px-3 py-2 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs text-[#f2f4f8]"
                  />
                  <button
                    type="button"
                    onClick={handleConfirmCreate}
                    className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs font-semibold whitespace-nowrap"
                  >
                    Save to Folder
                  </button>
                  <button
                    type="button"
                    onClick={() => setCreateKind(null)}
                    className="min-h-[40px] px-2.5 py-2 rounded-lg text-xs text-[#939aab] hover:text-[#f2f4f8]"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Subfolders Grid */}
          {directSubfolders.length > 0 && (
            <div className="p-4 border-b border-[#272b36] grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5">
              {directSubfolders.map((sub) => {
                const count = folderCounts.get(sub) || 0;
                return (
                  <div
                    key={sub}
                    onClick={() => selectFolder(sub)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') selectFolder(sub);
                    }}
                    className="group p-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] flex items-center justify-between gap-2 cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Folder className="w-4 h-4 text-[#06b6d4] shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[#f2f4f8] truncate">
                          {getFileName(sub)}
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-[#687082]">
                          {count} item{count === 1 ? '' : 's'}
                        </div>
                      </div>
                    </div>
                    {count === 0 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteEmptyFolder(sub);
                        }}
                        title="Delete empty folder"
                        aria-label={`Delete empty folder ${getFileName(sub)}`}
                        className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded text-[#687082] hover:text-[#f43f5e] opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* File Rows */}
          {visibleEntries.length === 0 ? (
            <div className="px-6 py-14 text-center space-y-2">
              <p className="font-display text-base font-semibold text-[#f2f4f8]">
                {q ? 'No matching files' : 'This folder is empty'}
              </p>
              <p className="text-xs text-[#939aab]">
                {q
                  ? 'Try another search term.'
                  : 'Use the toolbar above to save a new character, stage, dialogue, script, or upload files here.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#272b36]">
              {visibleEntries.map((entry) => (
                <div
                  key={entry.id}
                  className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-[#1c1f29]/45 transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    {renderIcon(entry.kind)}
                    <div className="min-w-0">
                      <div className="text-xs font-mono font-semibold text-[#f2f4f8] truncate">
                        {entry.name}
                      </div>
                      <div className="text-[11px] text-[#939aab] flex flex-wrap items-center gap-1.5 mt-0.5">
                        <span>{entry.label}</span>
                        <span aria-hidden="true">·</span>
                        <span className="truncate">{entry.meta}</span>
                        {(viewAll || q) && entry.folder && (
                          <>
                            <span aria-hidden="true">·</span>
                            <button
                              type="button"
                              onClick={() => selectFolder(entry.folder)}
                              className="font-mono text-[#06b6d4] hover:underline truncate"
                            >
                              {entry.folder}/
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {entry.canMove && (
                      <select
                        value={entry.folder}
                        onChange={(e) => handleMoveEntry(entry, e.target.value)}
                        title="Move to folder"
                        className="px-2 py-1 rounded bg-[#0d0e12] border border-[#272b36] text-[11px] font-mono text-[#939aab] max-w-[140px]"
                      >
                        <option value="">/ (root)</option>
                        {allFolders.map((f) => (
                          <option key={f} value={f}>
                            {f}/
                          </option>
                        ))}
                      </select>
                    )}

                    <button
                      type="button"
                      onClick={() => handlePreviewEntry(entry)}
                      title="Preview file"
                      className="p-1.5 rounded bg-[#0d0e12] border border-[#272b36] text-[#939aab] hover:text-[#f2f4f8]"
                    >
                      <Eye className="w-3.5 h-3.5" />
                    </button>

                    {entry.kind !== 'extra' && (
                      <button
                        type="button"
                        onClick={() => handleOpenEntry(entry)}
                        title="Open in studio"
                        className="p-1.5 rounded bg-[#0d0e12] border border-[#272b36] text-[#939aab] hover:text-[#06b6d4]"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleDownloadEntry(entry)}
                      title="Download file"
                      className="p-1.5 rounded bg-[#0d0e12] border border-[#272b36] text-[#939aab] hover:text-[#f2f4f8]"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>

                    {entry.canDelete && (
                      <button
                        type="button"
                        onClick={() => handleDeleteEntry(entry)}
                        title="Delete file"
                        className="p-1.5 rounded bg-[#0d0e12] border border-[#272b36] text-[#939aab] hover:text-[#f43f5e]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Inline Preview Modal */}
      {previewFile && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setPreviewFile(null)}
        >
          <div
            className="w-full max-w-3xl max-h-[85vh] flex flex-col rounded-2xl border border-[#272b36] bg-[#15171e] overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-[#272b36] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-mono text-sm font-semibold text-[#f2f4f8] truncate">
                  {previewFile.title}
                </div>
                <div className="text-[11px] font-mono text-[#687082] truncate">
                  {previewFile.path}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewFile(null)}
                className="p-1.5 rounded-lg hover:bg-[#1c1f29] text-[#939aab] hover:text-[#f2f4f8]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-auto flex-1 bg-[#0d0e12]">
              {previewFile.type === 'text' && (
                <pre className="text-xs font-mono text-[#d1d5db] whitespace-pre-wrap break-words leading-relaxed">
                  {previewFile.text}
                </pre>
              )}
              {previewFile.type === 'image' && previewFile.url && (
                <img
                  src={previewFile.url}
                  alt={previewFile.title}
                  referrerPolicy="no-referrer"
                  className="max-h-[60vh] mx-auto rounded-lg"
                />
              )}
              {previewFile.type === 'video' && previewFile.url && (
                <video
                  src={previewFile.url}
                  controls
                  className="max-h-[60vh] w-full rounded-lg bg-black"
                />
              )}
              {previewFile.type === 'audio' && previewFile.url && (
                <div className="py-10 flex flex-col items-center gap-4">
                  <FileMusic className="w-10 h-10 text-[#ff4655]" />
                  <audio src={previewFile.url} controls className="w-full max-w-md" />
                </div>
              )}
              {previewFile.type === 'binary' && (
                <div className="py-10 text-center text-sm text-[#939aab]">
                  Binary file ({formatBytes(previewFile.size || 0)}). Click Download to inspect it locally.
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
