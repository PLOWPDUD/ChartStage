import JSZip from 'jszip';
import {
  CharacterRecord,
  DialogueCharacterRecord,
  DialogueConfig,
  FnfEvent,
  ModFileRecord,
  ModImageRecord,
  ModRecord,
  ModVideoRecord,
  ScriptRecord,
  SongRecord,
  StageRecord,
} from '../types/fnf';
import {
  autoMapSparrowAnimations,
  buildTimingMap,
  createEmptyAnimations,
  detectChartGfPart,
  exportFnfChartJson,
  exportPsychCharacterJson,
  isBpmEventName,
  makeId,
  mergeEvents,
  parseFnfChartJson,
  parseFnfEventsJson,
  parsePsychCharacterJson,
  parseSparrowXml,
  stepToTime,
} from './fnfParser';
import {
  parsePsychDialogueCharJson,
  parsePsychDialogueJson,
  serializePsychDialogueCharJson,
  serializePsychDialogueJson,
} from './dialogueHelper';
import {
  buildChartRefScripts,
  isScriptFilePath,
  parseScriptFile,
} from './scriptParser';
import { getAsset, saveAsset, saveMod } from './storage';
import {
  buildStageTemplateJson,
  buildStageTemplateLua,
  computeStageLayoutFromImage,
  measureImageBlob,
  syncStageSettingsToLua,
} from './stageTemplate';

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'item'
  );
}

export function normalizeFolderPath(raw?: string): string {
  if (!raw) return '';
  return raw
    .replace(/\\/g, '/')
    .split('/')
    .map((seg) => seg.trim())
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .join('/');
}

function collectParentFolders(paths: string[]): string[] {
  const set = new Set<string>();
  for (const raw of paths) {
    const clean = normalizeFolderPath(raw);
    if (!clean) continue;
    const parts = clean.split('/');
    parts.pop(); // drop filename
    let cur = '';
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      set.add(cur);
    }
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

function findSharedTopRoot(paths: string[]): string {
  const valid = paths.map((p) => normalizeFolderPath(p)).filter(Boolean);
  if (valid.length === 0) return '';
  const standardTop = new Set([
    'assets', 'data', 'songs', 'characters', 'stages', 'scripts',
    'images', 'videos', 'sounds', 'music', 'fonts', 'weeks',
    'custom_events', 'custom_notetypes', 'custom_characters',
  ]);
  const firstParts = valid.map((p) => p.split('/')[0]);
  const candidate = firstParts[0];
  if (!candidate || standardTop.has(candidate.toLowerCase())) return '';
  if (valid.every((p) => p.includes('/') && p.split('/')[0] === candidate)) {
    return candidate;
  }
  return '';
}

function getExt(fileName?: string, fallback = 'bin'): string {
  if (!fileName) return fallback;
  const idx = fileName.lastIndexOf('.');
  if (idx === -1) return fallback;
  return fileName.slice(idx + 1).toLowerCase() || fallback;
}

function mimeFromExt(path: string): string {
  const ext = getExt(path);
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'xml') return 'application/xml';
  if (ext === 'json') return 'application/json';
  if (ext === 'ogg') return 'audio/ogg';
  if (ext === 'mp3') return 'audio/mpeg';
  if (ext === 'wav') return 'audio/wav';
  if (ext === 'm4a') return 'audio/mp4';
  if (ext === 'mp4' || ext === 'm4v') return 'video/mp4';
  if (ext === 'webm') return 'video/webm';
  if (ext === 'mov') return 'video/quicktime';
  return 'application/octet-stream';
}

function normalizeIconKey(fileStem: string): { isWin: boolean; key: string } {
  const lower = fileStem.toLowerCase().trim();
  if (lower.startsWith('win-')) {
    const rest = lower.slice(4).replace(/^icon-/, '');
    return { isWin: true, key: slugify(rest) };
  }
  const rest = lower.replace(/^icon-/, '');
  return { isWin: false, key: slugify(rest) };
}

interface ModArchiveSource {
  paths: string[];
  readBlob: (path: string) => Promise<Blob>;
  readText: (path: string) => Promise<string>;
}

/**
 * Exports a mod as an FNF/Psych Engine compatible .zip pack
 * (includes chartstage-mod.json manifest for lossless round-trip re-import).
 */
export async function exportModToZip(mod: ModRecord): Promise<Blob> {
  const zip = new JSZip();

  zip.file(
    'pack.json',
    JSON.stringify(
      {
        name: mod.name,
        description: mod.description || 'Created with ChartStage',
        restart: false,
        color: [255, 70, 85],
        runsGlobally: false,
      },
      null,
      2
    )
  );

  const assetRefs: Record<string, string> = {};

  for (const song of mod.songs) {
    const songSlug = slugify(song.title);
    const diffSlug = slugify(song.difficulty || 'normal');
    const customDir = normalizeFolderPath(song.targetFolder);
    const dataDir = customDir || `data/${songSlug}`;
    const chartPath =
      diffSlug === 'normal'
        ? `${dataDir}/${songSlug}.json`
        : `${dataDir}/${songSlug}-${diffSlug}.json`;
    zip.file(chartPath, exportFnfChartJson(song.chart));

    if (song.instAssetId) {
      const asset = await getAsset(song.instAssetId);
      if (asset) {
        const path = `songs/${songSlug}/Inst.${getExt(song.instFileName, 'ogg')}`;
        zip.file(path, asset.blob);
        assetRefs[song.instAssetId] = path;
      }
    }
    if (song.voicesAssetId) {
      const asset = await getAsset(song.voicesAssetId);
      if (asset) {
        const path = `songs/${songSlug}/Voices.${getExt(song.voicesFileName, 'ogg')}`;
        zip.file(path, asset.blob);
        assetRefs[song.voicesAssetId] = path;
      }
    }
  }

  for (const char of mod.characters) {
    const charSlug = slugify(char.name);
    const charDir = normalizeFolderPath(char.targetFolder) || 'characters';
    zip.file(`${charDir}/${charSlug}.json`, exportPsychCharacterJson(char));

    if (char.spriteAssetId) {
      const asset = await getAsset(char.spriteAssetId);
      if (asset) {
        const path = `images/characters/${charSlug}.${getExt(char.spriteFileName, 'png')}`;
        zip.file(path, asset.blob);
        assetRefs[char.spriteAssetId] = path;
      }
    }
    if (char.xmlAssetId) {
      const asset = await getAsset(char.xmlAssetId);
      if (asset) {
        const path = `images/characters/${charSlug}.xml`;
        zip.file(path, asset.blob);
        assetRefs[char.xmlAssetId] = path;
      }
    }
    if (char.iconAssetId) {
      const asset = await getAsset(char.iconAssetId);
      if (asset) {
        const path = `images/icons/icon-${charSlug}.${getExt(char.iconFileName, 'png')}`;
        zip.file(path, asset.blob);
        assetRefs[char.iconAssetId] = path;
      }
    }
    if (char.winIconAssetId) {
      const asset = await getAsset(char.winIconAssetId);
      if (asset) {
        const path = `images/icons/win-${charSlug}.${getExt(char.winIconFileName, 'png')}`;
        zip.file(path, asset.blob);
        assetRefs[char.winIconAssetId] = path;
      }
    }
    for (const anim of Object.keys(char.animations)) {
      const ids = char.animations[anim]?.frameAssetIds || [];
      for (let i = 0; i < ids.length; i++) {
        const asset = await getAsset(ids[i]);
        if (asset) {
          const path = `images/characters/${charSlug}_frames/${anim}/${String(i).padStart(4, '0')}.${getExt(asset.name, 'png')}`;
          zip.file(path, asset.blob);
          assetRefs[ids[i]] = path;
        }
      }
    }
  }

  const exportedScriptIds = new Set<string>();
  const exportedPathsLower = new Set<string>();

  for (const stage of mod.stages) {
    const stageSlug = slugify(stage.name);
    let imgDims: { width: number; height: number } | null = null;
    if (stage.bgAssetId) {
      const asset = await getAsset(stage.bgAssetId);
      if (asset) {
        const path = `images/stages/${stageSlug}.${getExt(stage.bgFileName, 'png')}`;
        zip.file(path, asset.blob);
        assetRefs[stage.bgAssetId] = path;
        imgDims = await measureImageBlob(asset.blob);
      }
    }
    const stageForExport: StageRecord = {
      ...stage,
      bgFileName: `${stageSlug}.${getExt(stage.bgFileName, 'png')}`,
    };
    const linkedScript =
      (stage.luaScriptId
        ? (mod.scripts || []).find((sc) => sc.id === stage.luaScriptId)
        : undefined) ||
      (mod.scripts || []).find(
        (sc) =>
          sc.scope === 'stage' &&
          sc.kind === 'lua' &&
          (sc.name.toLowerCase() === stage.name.toLowerCase() ||
            (stage.luaFileName && sc.fileName.toLowerCase() === stage.luaFileName.toLowerCase()))
      );
    let existingLuaText: string | undefined;
    if (linkedScript?.assetId) {
      const luaAsset = await getAsset(linkedScript.assetId);
      if (luaAsset) {
        existingLuaText = await luaAsset.blob.text();
      }
      exportedScriptIds.add(linkedScript.id);
    }
    const stageDir = normalizeFolderPath(stage.sourceDir) || 'stages';
    const jsonPath = `${stageDir}/${stageSlug}.json`;
    const luaPath =
      linkedScript?.path && !linkedScript.path.startsWith('/')
        ? linkedScript.path
        : `${stageDir}/${stageSlug}.lua`;
    exportedPathsLower.add(luaPath.toLowerCase());
    zip.file(jsonPath, buildStageTemplateJson(stageForExport, imgDims));
    zip.file(luaPath, syncStageSettingsToLua(existingLuaText, stageForExport, imgDims));
  }

  for (const script of mod.scripts || []) {
    if (!script.assetId || exportedScriptIds.has(script.id)) continue;
    const asset = await getAsset(script.assetId);
    if (asset) {
      const targetPath = script.path && !script.path.startsWith('/') ? script.path : `scripts/${script.fileName}`;
      if (exportedPathsLower.has(targetPath.toLowerCase())) continue;
      zip.file(targetPath, asset.blob);
      assetRefs[script.assetId] = targetPath;
    }
  }

  for (const dlg of mod.dialogues || []) {
    if (!dlg.enabled || dlg.lines.length === 0) continue;
    const songRec = mod.songs.find((s) => s.id === dlg.songId);
    const sSlug = songRec ? slugify(songRec.title) : dlg.songSlug || 'song';
    const dlgDir = normalizeFolderPath(dlg.targetFolder) || `data/${sSlug}`;
    const payload = serializePsychDialogueJson(dlg);
    zip.file(`${dlgDir}/${dlg.fileName || 'dialogue.json'}`, JSON.stringify(payload, null, 2));
  }

  for (const dc of mod.dialogueCharacters || []) {
    const safeName = (dc.name || 'character').replace(/[^a-zA-Z0-9_-]/g, '_');
    const dcDir = normalizeFolderPath(dc.targetFolder) || 'images/dialogue';
    const payload = serializePsychDialogueCharJson(dc);
    zip.file(`${dcDir}/${safeName}.json`, JSON.stringify(payload, null, 2));
    if (dc.spriteAssetId) {
      const spriteAsset = await getAsset(dc.spriteAssetId);
      if (spriteAsset) {
        const sFile = dc.spriteFileName || `${dc.image || safeName}.png`;
        zip.file(`${dcDir}/${sFile}`, spriteAsset.blob);
        assetRefs[dc.spriteAssetId] = `${dcDir}/${sFile}`;
      }
    }
    if (dc.xmlAssetId) {
      const xmlAsset = await getAsset(dc.xmlAssetId);
      if (xmlAsset) {
        const xFile = dc.xmlFileName || `${dc.image || safeName}.xml`;
        zip.file(`${dcDir}/${xFile}`, xmlAsset.blob);
        assetRefs[dc.xmlAssetId] = `${dcDir}/${xFile}`;
      }
    }
  }

  for (const img of mod.images || []) {
    if (!img.assetId) continue;
    const asset = await getAsset(img.assetId);
    if (asset) {
      const targetPath = img.path && !img.path.startsWith('/') ? img.path : `images/${img.fileName}`;
      zip.file(targetPath, asset.blob);
      assetRefs[img.assetId] = targetPath;
    }
  }

  for (const vid of mod.videos || []) {
    if (!vid.assetId) continue;
    const asset = await getAsset(vid.assetId);
    if (asset) {
      const targetPath = vid.path && !vid.path.startsWith('/') ? vid.path : `videos/${vid.fileName}`;
      zip.file(targetPath, asset.blob);
      assetRefs[vid.assetId] = targetPath;
    }
  }

  for (const extra of mod.extraFiles || []) {
    if (!extra.assetId) continue;
    const asset = await getAsset(extra.assetId);
    if (asset) {
      const targetPath = normalizeFolderPath(extra.path) || extra.name;
      if (targetPath && !zip.file(targetPath)) {
        zip.file(targetPath, asset.blob);
        assetRefs[extra.assetId] = targetPath;
      }
    }
  }

  // Ensure any empty custom or imported folders are preserved in the zip
  for (const folder of mod.folders || []) {
    const clean = normalizeFolderPath(folder);
    if (clean) zip.folder(clean);
  }

  zip.file('chartstage-mod.json', JSON.stringify({ mod, assetRefs }, null, 2));

  return zip.generateAsync({ type: 'blob' });
}

/**
 * Shared importer supporting both ChartStage lossless manifests AND standard FNF/Psych Engine mod packs.
 */
async function importModFromSource(
  source: ModArchiveSource,
  fallbackModName: string
): Promise<ModRecord> {
  const allPaths = source.paths.map((p) => p.replace(/\\/g, '/'));
  const pathLookup = new Map<string, string>();
  for (let i = 0; i < allPaths.length; i++) {
    pathLookup.set(allPaths[i], source.paths[i]);
  }
  const readBlob = (normPath: string) => source.readBlob(pathLookup.get(normPath) || normPath);
  const readText = (normPath: string) => source.readText(pathLookup.get(normPath) || normPath);

  // Path 1: Lossless ChartStage manifest
  const manifestPath = allPaths.find((p) => p.endsWith('chartstage-mod.json'));
  if (manifestPath) {
    const text = await readText(manifestPath);
    const prefix = manifestPath.slice(0, manifestPath.length - 'chartstage-mod.json'.length);
    const { mod: sourceMod, assetRefs } = JSON.parse(text) as {
      mod: ModRecord;
      assetRefs: Record<string, string>;
    };

    const newModId = makeId('mod');
    const idMap = new Map<string, string>();

    for (const [oldAssetId, relPath] of Object.entries(assetRefs || {})) {
      const normRel = relPath.replace(/\\/g, '/');
      const fullPath = `${prefix}${normRel}`;
      const targetPath = allPaths.includes(fullPath)
        ? fullPath
        : allPaths.includes(normRel)
          ? normRel
          : null;
      if (!targetPath) continue;
      const blob = await readBlob(targetPath);
      const name = normRel.split('/').pop() || 'asset';
      const saved = await saveAsset(newModId, blob, name, mimeFromExt(normRel));
      idMap.set(oldAssetId, saved.id);
    }

    const remap = (id?: string) => (id ? idMap.get(id) : undefined);

    const charIdMap = new Map<string, string>();
    const characters = (sourceMod.characters || []).map((c) => {
      const newCharId = makeId('char');
      charIdMap.set(c.id, newCharId);
      const anims = { ...c.animations };
      for (const key of Object.keys(anims)) {
        if (anims[key]?.frameAssetIds) {
          anims[key] = {
            ...anims[key],
            frameAssetIds: anims[key].frameAssetIds
              .map((id) => remap(id))
              .filter((x): x is string => Boolean(x)),
          };
        }
      }
      return {
        ...c,
        id: newCharId,
        spriteAssetId: remap(c.spriteAssetId),
        xmlAssetId: remap(c.xmlAssetId),
        iconAssetId: remap(c.iconAssetId),
        winIconAssetId: remap(c.winIconAssetId),
        animations: anims,
      };
    });

    const stageIdMap = new Map<string, string>();
    const stages = (sourceMod.stages || []).map((st) => {
      const newStageId = makeId('stage');
      stageIdMap.set(st.id, newStageId);
      return {
        ...st,
        id: newStageId,
        bgAssetId: remap(st.bgAssetId),
      };
    });

    const songs = (sourceMod.songs || []).map((s) => ({
      ...s,
      id: makeId('song'),
      playerId: s.playerId ? charIdMap.get(s.playerId) || s.playerId : undefined,
      opponentId: s.opponentId ? charIdMap.get(s.opponentId) || s.opponentId : undefined,
      gfId:
        s.gfId === '__none__'
          ? '__none__'
          : s.gfId
            ? charIdMap.get(s.gfId) || s.gfId
            : undefined,
      stageId:
        s.stageId === '__none__'
          ? '__none__'
          : s.stageId
            ? stageIdMap.get(s.stageId) || s.stageId
            : undefined,
      instAssetId: remap(s.instAssetId),
      voicesAssetId: remap(s.voicesAssetId),
    }));

    const scripts: ScriptRecord[] = (sourceMod.scripts || []).map((sc) => ({
      ...sc,
      id: makeId('script'),
      assetId: remap(sc.assetId),
    }));

    // Also detect any script files in scripts/, data/<song>/, songs/<song>/, custom_events/, etc.
    // that weren't listed in the manifest (e.g. added manually to the ZIP/folder later)
    const knownScriptPaths = new Set(scripts.map((sc) => sc.path.replace(/\\/g, '/').toLowerCase()));
    for (const scriptPath of allPaths) {
      if (!isScriptFilePath(scriptPath)) continue;
      const norm = scriptPath.replace(/\\/g, '/');
      const relNorm = prefix && norm.startsWith(prefix) ? norm.slice(prefix.length) : norm;
      if (
        knownScriptPaths.has(norm.toLowerCase()) ||
        knownScriptPaths.has(relNorm.toLowerCase())
      ) {
        continue;
      }
      try {
        const text = await readText(scriptPath);
        const fileName = relNorm.split('/').pop() || 'script.lua';
        const saved = await saveAsset(
          newModId,
          new Blob([text], { type: 'text/plain' }),
          fileName,
          'text/plain'
        );
        scripts.push(parseScriptFile(relNorm, text, saved.id));
        knownScriptPaths.add(relNorm.toLowerCase());
      } catch {
        // skip unreadable script file
      }
    }

    const videos: ModVideoRecord[] = [];
    for (const v of sourceMod.videos || []) {
      const mapped = remap(v.assetId);
      if (mapped) {
        videos.push({ ...v, id: makeId('vid'), assetId: mapped });
      }
    }
    const knownVideoPaths = new Set(videos.map((v) => v.path.replace(/\\/g, '/').toLowerCase()));
    for (const vidPath of allPaths) {
      if (!/\.(mp4|m4v|webm|mov)$/i.test(vidPath)) continue;
      if (!/(^|\/)(videos|data|songs)\//i.test(vidPath)) continue;
      const norm = vidPath.replace(/\\/g, '/');
      const relNorm = prefix && norm.startsWith(prefix) ? norm.slice(prefix.length) : norm;
      if (knownVideoPaths.has(norm.toLowerCase()) || knownVideoPaths.has(relNorm.toLowerCase())) {
        continue;
      }
      try {
        const blob = await readBlob(vidPath);
        const fileName = relNorm.split('/').pop() || 'cutscene.mp4';
        const idx = relNorm.toLowerCase().lastIndexOf('videos/');
        const relFromVideos = idx >= 0 ? relNorm.slice(idx + 'videos/'.length) : fileName;
        const nameNoExt = relFromVideos.replace(/\.(mp4|m4v|webm|mov)$/i, '');
        const saved = await saveAsset(newModId, blob, fileName, mimeFromExt(vidPath));
        videos.push({
          id: makeId('vid'),
          name: nameNoExt,
          fileName,
          path: idx >= 0 ? `videos/${relFromVideos}` : `videos/${fileName}`,
          assetId: saved.id,
          updatedAt: Date.now(),
        });
        knownVideoPaths.add(relNorm.toLowerCase());
      } catch {
        // skip unreadable video
      }
    }

    const extraFiles: ModFileRecord[] = [];
    for (const ef of sourceMod.extraFiles || []) {
      const mapped = remap(ef.assetId);
      if (mapped) {
        extraFiles.push({ ...ef, id: makeId('file'), assetId: mapped });
      }
    }
    const relPathsForFolders = allPaths.map((p) => {
      const norm = p.replace(/\\/g, '/');
      return prefix && norm.startsWith(prefix) ? norm.slice(prefix.length) : norm;
    });
    const mergedFolders = Array.from(
      new Set([
        ...(sourceMod.folders || []).map((f) => normalizeFolderPath(f)).filter(Boolean),
        ...collectParentFolders(relPathsForFolders),
      ])
    ).sort((a, b) => a.localeCompare(b));

    const importedMod: ModRecord = {
      ...sourceMod,
      id: newModId,
      songs,
      characters,
      stages,
      scripts,
      videos,
      extraFiles,
      folders: mergedFolders,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    await saveMod(importedMod);
    return importedMod;
  }

  // Path 2: Generic FNF / Psych Engine mod archive or folder auto-importer
  const newModId = makeId('mod');
  let modName = fallbackModName || 'Imported FNF Mod';
  let modDesc = '';

  const packPath = allPaths.find((p) => /(^|\/)pack\.json$/i.test(p));
  if (packPath) {
    try {
      const pack = JSON.parse(await readText(packPath));
      if (typeof pack.name === 'string' && pack.name.trim()) modName = pack.name.trim();
      if (typeof pack.description === 'string') modDesc = pack.description;
    } catch {
      // ignore invalid pack.json
    }
  }

  // Index audio stems under songs/<name>/{Inst,Voices}.*
  const audioMap = new Map<string, { inst?: string; voices?: string }>();
  for (const p of allPaths) {
    const match = p.match(/(?:^|\/)songs\/([^/]+)\/(inst|voices)\.(ogg|mp3|wav|m4a)$/i);
    if (match) {
      const songKey = slugify(match[1]);
      const entry = audioMap.get(songKey) || {};
      if (match[2].toLowerCase() === 'inst') entry.inst = p;
      else entry.voices = p;
      audioMap.set(songKey, entry);
    }
  }

  // Index standalone Psych Engine events.json files per song folder
  const songEventsMap = new Map<string, FnfEvent[]>();
  for (const p of allPaths) {
    const evMatch = p.match(/(?:^|\/)data\/([^/]+)\/events\.json$/i);
    if (!evMatch) continue;
    try {
      const text = await readText(p);
      const parsed = parseFnfEventsJson(text);
      if (parsed.length > 0) {
        const key = slugify(evMatch[1]);
        songEventsMap.set(key, mergeEvents(songEventsMap.get(key), parsed));
      }
    } catch {
      // ignore malformed events.json
    }
  }

  // Index charts under data/<song>/*.json (and support root-level *.json charts for flat song folders)
  const chartPaths = allPaths.filter(
    (p) =>
      /(^|\/)data\/[^/]+\/[^/]+\.json$/i.test(p) &&
      !/(^|\/)(events|dialogue|intro|credits|meta|weeks?)\.json$/i.test(p)
  );
  const songs: SongRecord[] = [];
  for (const p of chartPaths) {
    try {
      const text = await readText(p);
      const { chart, estimatedDurationMs } = parseFnfChartJson(text);
      const parts = p.split('/');
      const folderSlug = slugify(parts[parts.length - 2] || chart.song);
      const fileStem = parts[parts.length - 1].replace(/\.json$/i, '');
      const diffMatch = fileStem.match(/-(easy|normal|hard|erect|nightmare|alt|remix)$/i);
      const difficulty = diffMatch
        ? diffMatch[1].charAt(0).toUpperCase() + diffMatch[1].slice(1)
        : 'Normal';

      // Merge any standalone events.json from the same song folder
      const folderEvents =
        songEventsMap.get(folderSlug) || songEventsMap.get(slugify(chart.song)) || [];
      if (folderEvents.length > 0) {
        const merged = mergeEvents(chart.events, folderEvents);
        chart.events = merged;
        const startBpmEv = merged.find(
          (ev) => ev.timeMs <= 1 && isBpmEventName(ev.name) && Number(ev.value1) > 0
        );
        if (startBpmEv) chart.bpm = Number(startBpmEv.value1);
      }

      const timing = buildTimingMap(chart.bpm, chart.notes, chart.events);
      const totalSteps = chart.notes.reduce((sum, s) => sum + (s.lengthInSteps || 16), 0);
      const durationMs = Math.max(estimatedDurationMs, stepToTime(totalSteps, timing));

      const audioPair = audioMap.get(folderSlug) || audioMap.get(slugify(chart.song));
      let instAssetId: string | undefined;
      let instFileName: string | undefined;
      let voicesAssetId: string | undefined;
      let voicesFileName: string | undefined;

      if (audioPair?.inst) {
        const blob = await readBlob(audioPair.inst);
        instFileName = audioPair.inst.split('/').pop();
        const saved = await saveAsset(
          newModId,
          blob,
          instFileName || 'Inst.ogg',
          mimeFromExt(audioPair.inst)
        );
        instAssetId = saved.id;
      }
      if (audioPair?.voices) {
        const blob = await readBlob(audioPair.voices);
        voicesFileName = audioPair.voices.split('/').pop();
        const saved = await saveAsset(
          newModId,
          blob,
          voicesFileName || 'Voices.ogg',
          mimeFromExt(audioPair.voices)
        );
        voicesAssetId = saved.id;
      }

      songs.push({
        id: makeId('song'),
        title: chart.song,
        difficulty,
        bpm: chart.bpm,
        speed: chart.speed,
        durationMs,
        needsVoices: chart.needsVoices,
        instAssetId,
        instFileName,
        voicesAssetId,
        voicesFileName,
        chart,
        updatedAt: Date.now(),
      });
    } catch {
      // skip non-chart JSON files
    }
  }

  // Index normal and winning ("win-*") health icons from images/icons/
  const normalIconPaths = new Map<string, string>();
  const winIconPaths = new Map<string, string>();
  for (const p of allPaths) {
    if (!/(^|\/)(images\/)?icons\/[^/]+\.(png|jpg|jpeg|webp)$/i.test(p)) continue;
    const fileName = p.split('/').pop()!;
    const stem = fileName.replace(/\.(png|jpg|jpeg|webp)$/i, '');
    const { isWin, key } = normalizeIconKey(stem);
    if (!key) continue;
    if (isWin) {
      if (!winIconPaths.has(key)) winIconPaths.set(key, p);
    } else {
      if (!normalIconPaths.has(key)) normalIconPaths.set(key, p);
    }
  }

  // Cache saved icon asset IDs so shared icons aren't duplicated in IndexedDB
  const savedIconAssets = new Map<string, { id: string; fileName: string }>();
  const saveIconOnce = async (path: string) => {
    const cached = savedIconAssets.get(path);
    if (cached) return cached;
    const fileName = path.split('/').pop()!;
    const blob = await readBlob(path);
    const saved = await saveAsset(newModId, blob, fileName, mimeFromExt(path));
    const info = { id: saved.id, fileName };
    savedIconAssets.set(path, info);
    return info;
  };

  // Import characters from characters/ or character/ JSON definitions first,
  // then fall back to any unclaimed images/characters/*.png|webp spritesheets.
  const characters: CharacterRecord[] = [];
  const claimedCharPngs = new Set<string>();
  const allCharImgPaths = allPaths.filter((p) => /\.(png|jpg|jpeg|webp)$/i.test(p));
  const allCharXmlPaths = allPaths.filter((p) => /\.xml$/i.test(p));

  const savedSpriteCache = new Map<string, { id: string; fileName: string }>();
  const savedXmlCache = new Map<
    string,
    { id: string; fileName: string; frames: ReturnType<typeof parseSparrowXml> | null }
  >();

  const saveSpriteOnce = async (path: string) => {
    const cached = savedSpriteCache.get(path);
    if (cached) return cached;
    const fileName = path.split('/').pop()!;
    const blob = await readBlob(path);
    const saved = await saveAsset(newModId, blob, fileName, mimeFromExt(path));
    const info = { id: saved.id, fileName };
    savedSpriteCache.set(path, info);
    return info;
  };

  const saveXmlOnce = async (path: string) => {
    const cached = savedXmlCache.get(path);
    if (cached) return cached;
    const fileName = path.split('/').pop()!;
    const xmlText = await readText(path);
    const saved = await saveAsset(
      newModId,
      new Blob([xmlText], { type: 'application/xml' }),
      fileName,
      'application/xml'
    );
    let frames: ReturnType<typeof parseSparrowXml> | null = null;
    try {
      frames = parseSparrowXml(xmlText);
    } catch {
      frames = null;
    }
    const info = { id: saved.id, fileName, frames };
    savedXmlCache.set(path, info);
    return info;
  };

  const resolveCharImagePath = (rawImageRef: string | undefined, charStem: string): string | undefined => {
    const refs: string[] = [];
    if (typeof rawImageRef === 'string' && rawImageRef.trim()) {
      // Psych Engine supports comma-separated multi-atlas image fields
      for (const part of rawImageRef.split(',')) {
        const trimmed = part.trim();
        if (trimmed) refs.push(trimmed);
      }
    }
    refs.push(`characters/${charStem}`, charStem);

    for (const ref of refs) {
      const clean = ref
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .replace(/\.(png|jpg|jpeg|webp)$/i, '');
      const cleanLower = clean.toLowerCase();
      const candidateEnds = [
        `images/${cleanLower}`,
        `images/characters/${cleanLower}`,
        `images/character/${cleanLower}`,
        cleanLower,
      ];
      for (const end of candidateEnds) {
        const hit = allCharImgPaths.find((p) => {
          const noExt = p.toLowerCase().replace(/\.(png|jpg|jpeg|webp)$/i, '');
          return noExt === end || noExt.endsWith(`/${end}`);
        });
        if (hit) return hit;
      }

      // Fallback: match basename inside images/characters/ or images/character/
      const base = cleanLower.split('/').pop();
      if (base) {
        const hit = allCharImgPaths.find((p) => {
          if (!/(^|\/)images\/characters?\//i.test(p)) return false;
          const fileStem = p.split('/').pop()!.toLowerCase().replace(/\.(png|jpg|jpeg|webp)$/i, '');
          return fileStem === base;
        });
        if (hit) return hit;
      }
    }
    return undefined;
  };

  const isCharacterJsonObject = (obj: unknown): obj is Record<string, unknown> => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    const rec = obj as Record<string, unknown>;
    return (
      Array.isArray(rec.animations) ||
      typeof rec.image === 'string' ||
      typeof rec.healthicon === 'string' ||
      Array.isArray(rec.position) ||
      typeof rec.flip_x === 'boolean' ||
      typeof rec.sing_duration === 'number' ||
      Array.isArray(rec.healthbar_colors)
    );
  };

  const attachIcons = async (char: CharacterRecord, keys: string[]) => {
    const uniqueKeys = Array.from(new Set(keys.filter(Boolean)));
    const matchedNormalIcon = uniqueKeys
      .map((k) => normalIconPaths.get(k))
      .find((x): x is string => Boolean(x));
    const matchedWinIcon = uniqueKeys
      .map((k) => winIconPaths.get(k))
      .find((x): x is string => Boolean(x));
    if (matchedNormalIcon) {
      const savedIcon = await saveIconOnce(matchedNormalIcon);
      char.iconAssetId = savedIcon.id;
      char.iconFileName = savedIcon.fileName;
    }
    if (matchedWinIcon) {
      const savedWin = await saveIconOnce(matchedWinIcon);
      char.winIconAssetId = savedWin.id;
      char.winIconFileName = savedWin.fileName;
    }
  };

  // Pass 1: Detect all character JSON files in characters/ or character/ (including nested subfolders)
  const charJsonPaths = allPaths.filter((p) => {
    if (/(^|\/)images\/characters?\//i.test(p)) return false;
    if (!/(^|\/)characters?\/.+\.json$/i.test(p)) return false;
    const fileName = p.split('/').pop()!.toLowerCase();
    if (/^(spritemap\d*|animation|metadata|pack|chartstage-mod)\.json$/i.test(fileName)) {
      return false;
    }
    return true;
  });

  for (const jsonPath of charJsonPaths) {
    try {
      const rawCharJson = await readText(jsonPath);
      const parsedRaw = JSON.parse(rawCharJson);
      if (!isCharacterJsonObject(parsedRaw)) continue;

      const jsonFileName = jsonPath.split('/').pop()!;
      const charName = jsonFileName.replace(/\.json$/i, '');
      const patch = parsePsychCharacterJson(rawCharJson);
      const definedAnimNames = new Set<string>(
        Array.isArray(parsedRaw.animations)
          ? parsedRaw.animations
              .map((a) =>
                a && typeof a === 'object' && typeof (a as { anim?: unknown }).anim === 'string'
                  ? (a as { anim: string }).anim.trim()
                  : ''
              )
              .filter(Boolean)
          : []
      );

      const pngPath = resolveCharImagePath(
        typeof parsedRaw.image === 'string' ? parsedRaw.image : undefined,
        charName
      );
      let spriteAssetId: string | undefined;
      let spriteFileName: string | undefined;
      let xmlAssetId: string | undefined;
      let xmlFileName: string | undefined;
      let mode: CharacterRecord['mode'] = 'none';
      let anims = createEmptyAnimations();

      if (pngPath) {
        claimedCharPngs.add(pngPath);
        const savedSprite = await saveSpriteOnce(pngPath);
        spriteAssetId = savedSprite.id;
        spriteFileName = savedSprite.fileName;
        mode = 'grid';

        const sameStemXml = pngPath.replace(/\.(png|jpg|jpeg|webp)$/i, '.xml').toLowerCase();
        const xmlPath =
          allCharXmlPaths.find((p) => p.toLowerCase() === sameStemXml) ||
          allCharXmlPaths.find((p) => {
            if (!/(^|\/)images\/characters?\//i.test(p)) return false;
            const stem = p.split('/').pop()!.replace(/\.xml$/i, '').toLowerCase();
            return stem === charName.toLowerCase();
          });

        if (xmlPath) {
          const savedXml = await saveXmlOnce(xmlPath);
          xmlAssetId = savedXml.id;
          xmlFileName = savedXml.fileName;
          mode = 'sparrow';
          if (savedXml.frames) {
            anims = autoMapSparrowAnimations(savedXml.frames, anims);
          }
        }
      }

      // Overlay JSON animations (preserving auto-mapped XML prefixes for any omitted built-in anims)
      if (patch.animations) {
        for (const [animKey, cfg] of Object.entries(patch.animations)) {
          if (definedAnimNames.has(animKey) || !anims[animKey]) {
            anims[animKey] = cfg;
          }
        }
      }

      const healthIconKey =
        typeof parsedRaw.healthicon === 'string' && parsedRaw.healthicon.trim()
          ? slugify(parsedRaw.healthicon.trim())
          : '';
      const pngStemKey = pngPath
        ? slugify(pngPath.split('/').pop()!.replace(/\.(png|jpg|jpeg|webp)$/i, ''))
        : '';

      const char: CharacterRecord = {
        id: makeId('char'),
        name: charName,
        mode,
        spriteAssetId,
        spriteFileName,
        xmlAssetId,
        xmlFileName,
        jsonFileName,
        gridCols: 1,
        gridRows: 1,
        scale: patch.scale ?? 1,
        flipX: patch.flipX ?? false,
        positionX: patch.positionX ?? 0,
        positionY: patch.positionY ?? 0,
        singDuration: patch.singDuration ?? 4,
        healthColor: patch.healthColor || '#ff4655',
        animations: anims,
        updatedAt: Date.now(),
      };

      await attachIcons(char, [healthIconKey, slugify(charName), pngStemKey]);
      characters.push(char);
    } catch {
      // skip invalid or non-character JSON files
    }
  }

  // Pass 2: Fallback import for unclaimed images/characters/*.png|webp spritesheets
  const charPngs = allPaths.filter(
    (p) =>
      /(^|\/)images\/characters?\/[^/]+\.(png|webp)$/i.test(p) && !claimedCharPngs.has(p)
  );
  for (const pngPath of charPngs) {
    const fileName = pngPath.split('/').pop()!;
    const baseName = fileName.replace(/\.(png|webp)$/i, '');
    const xmlPath = allCharXmlPaths.find(
      (p) => p.toLowerCase() === pngPath.replace(/\.(png|webp)$/i, '.xml').toLowerCase()
    );

    const savedSprite = await saveSpriteOnce(pngPath);
    let xmlAssetId: string | undefined;
    let xmlFileName: string | undefined;
    let anims = createEmptyAnimations();
    let mode: CharacterRecord['mode'] = 'grid';

    if (xmlPath) {
      const savedXml = await saveXmlOnce(xmlPath);
      xmlAssetId = savedXml.id;
      xmlFileName = savedXml.fileName;
      mode = 'sparrow';
      if (savedXml.frames) {
        anims = autoMapSparrowAnimations(savedXml.frames, anims);
      }
    }

    const char: CharacterRecord = {
      id: makeId('char'),
      name: baseName,
      mode,
      spriteAssetId: savedSprite.id,
      spriteFileName: savedSprite.fileName,
      xmlAssetId,
      xmlFileName,
      gridCols: 1,
      gridRows: 1,
      scale: 1,
      flipX: false,
      positionX: 0,
      positionY: 0,
      singDuration: 4,
      healthColor: '#ff4655',
      animations: anims,
      updatedAt: Date.now(),
    };

    await attachIcons(char, [slugify(baseName)]);
    characters.push(char);
  }

  // Import stages from stages/ folder (paired .json + .lua with the same name)
  const stages: StageRecord[] = [];
  const claimedStageImgs = new Set<string>();

  const stageDefMap = new Map<
    string,
    { displayName: string; jsonPath?: string; luaPath?: string }
  >();
  for (const p of allPaths) {
    // Match stages/<name>.json or stages/<name>.lua (excluding images/stages/*)
    if (/(^|\/)images\/stages\//i.test(p)) continue;
    const match = p.match(/(?:^|\/)stages\/([^/]+)\.(json|lua|hx|hxs|hxc)$/i);
    if (!match) continue;
    const stem = match[1];
    const ext = match[2].toLowerCase();
    const key = slugify(stem);
    const entry = stageDefMap.get(key) || { displayName: stem };
    if (ext === 'json') entry.jsonPath = p;
    else if (ext === 'lua' || !entry.luaPath) entry.luaPath = p;
    stageDefMap.set(key, entry);
  }

  const allImgPaths = allPaths.filter((p) => /\.(png|jpg|jpeg|webp)$/i.test(p));
  const resolveStageImage = (
    rawImgRef: string,
    stageName: string,
    directory?: string
  ): string | undefined => {
    const clean = rawImgRef.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\.(png|jpg|jpeg|webp)$/i, '');
    const cleanLower = clean.toLowerCase();
    const dirClean = (directory || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase();
    const stageLower = stageName.toLowerCase();

    const candidateEnds = [
      dirClean ? `${dirClean}/images/${cleanLower}` : '',
      `images/${cleanLower}`,
      `images/stages/${cleanLower}`,
      `images/stages/${stageLower}/${cleanLower}`,
      cleanLower,
    ].filter(Boolean);

    for (const end of candidateEnds) {
      const hit = allImgPaths.find((p) => {
        const noExt = p.toLowerCase().replace(/\.(png|jpg|jpeg|webp)$/i, '');
        return noExt === end || noExt.endsWith(`/${end}`);
      });
      if (hit) return hit;
    }

    // Fallback: match by basename only inside images/
    const base = cleanLower.split('/').pop();
    if (base) {
      return allImgPaths.find((p) => {
        if (!/(^|\/)images\//i.test(p)) return false;
        const fileStem = p.split('/').pop()!.toLowerCase().replace(/\.(png|jpg|jpeg|webp)$/i, '');
        return fileStem === base;
      });
    }
    return undefined;
  };

  for (const [, entry] of stageDefMap.entries()) {
    let cameraZoom = 1;
    let cameraSpeed = 1;
    let cameraX = 0;
    let cameraY = 0;
    let cameraPlayer: [number, number] | undefined;
    let cameraOpponent: [number, number] | undefined;
    let cameraGf: [number, number] | undefined;
    let sourceDir: string | undefined;
    let playerXRatio = 0.72;
    let playerYRatio = 0.82;
    let opponentXRatio = 0.28;
    let opponentYRatio = 0.82;
    let gfXRatio = 0.5;
    let gfYRatio = 0.78;
    let bgPath: string | undefined;

    if (entry.jsonPath) {
      try {
        const data = JSON.parse(await readText(entry.jsonPath)) as Record<string, unknown>;
        if (typeof data.defaultZoom === 'number' && Number.isFinite(data.defaultZoom)) {
          cameraZoom = Math.max(0.45, Math.min(2.5, data.defaultZoom));
        }
        if (typeof data.camera_speed === 'number' && Number.isFinite(data.camera_speed)) {
          cameraSpeed = Math.max(0.2, Math.min(4, data.camera_speed));
        }
        const readCamPair = (raw: unknown): [number, number] | undefined => {
          if (!Array.isArray(raw) || raw.length < 2) return undefined;
          const x = Number(raw[0]);
          const y = Number(raw[1]);
          if (Number.isFinite(x) && Number.isFinite(y)) return [x, y];
          return undefined;
        };
        cameraPlayer = readCamPair(data.camera_boyfriend);
        cameraOpponent = readCamPair(data.camera_opponent);
        cameraGf = readCamPair(data.camera_girlfriend);

        if (typeof data.directory === 'string' && data.directory.trim()) {
          sourceDir = data.directory.trim();
        }
        // Softly map Psych Engine world coordinates when available
        if (Array.isArray(data.boyfriend) && data.boyfriend.length >= 2) {
          const bx = Number(data.boyfriend[0]);
          if (Number.isFinite(bx)) {
            playerXRatio = Math.max(0.52, Math.min(0.88, bx / 1200 + 0.1));
          }
        }
        if (Array.isArray(data.opponent) && data.opponent.length >= 2) {
          const ox = Number(data.opponent[0]);
          if (Number.isFinite(ox)) {
            opponentXRatio = Math.max(0.12, Math.min(0.48, ox / 1200 + 0.16));
          }
        }
        if (Array.isArray(data.girlfriend) && data.girlfriend.length >= 2) {
          const gx = Number(data.girlfriend[0]);
          if (Number.isFinite(gx)) {
            gfXRatio = Math.max(0.25, Math.min(0.75, gx / 1200 + 0.18));
          }
        }
      } catch {
        // ignore invalid stage JSON
      }
    }

    if (entry.luaPath) {
      try {
        const luaText = await readText(entry.luaPath);
        const zoomMatch = luaText.match(/setProperty\(\s*['"]defaultCamZoom['"]\s*,\s*([-+\d.]+)\s*\)/i);
        if (zoomMatch && (!entry.jsonPath || cameraZoom === 1)) {
          const z = parseFloat(zoomMatch[1]);
          if (Number.isFinite(z)) cameraZoom = Math.max(0.45, Math.min(2.5, z));
        }
        const spdMatch = luaText.match(/setProperty\(\s*['"]cameraSpeed['"]\s*,\s*([-+\d.]+)\s*\)/i);
        if (spdMatch) {
          const spd = parseFloat(spdMatch[1]);
          if (Number.isFinite(spd)) cameraSpeed = Math.max(0.2, Math.min(4, spd));
        }
        const cxMatch = luaText.match(/setProperty\(\s*['"]stageCameraX['"]\s*,\s*([-+\d.]+)\s*\)/i);
        if (cxMatch) {
          const cx = parseFloat(cxMatch[1]);
          if (Number.isFinite(cx)) cameraX = cx;
        }
        const cyMatch = luaText.match(/setProperty\(\s*['"]stageCameraY['"]\s*,\s*([-+\d.]+)\s*\)/i);
        if (cyMatch) {
          const cy = parseFloat(cyMatch[1]);
          if (Number.isFinite(cy)) cameraY = cy;
        }
        // Extract ALL image paths from makeLuaSprite / makeAnimatedLuaSprite / loadGraphic
        const spriteRegex =
          /(?:make(?:Animated)?LuaSprite|loadGraphic)\(\s*['"][^'"]+['"]\s*,\s*['"]([^'"]+)['"]/gi;
        let m: RegExpExecArray | null;
        while ((m = spriteRegex.exec(luaText)) !== null) {
          const resolved = resolveStageImage(m[1], entry.displayName, sourceDir);
          if (resolved) {
            if (!bgPath) bgPath = resolved;
            claimedStageImgs.add(resolved);
          }
        }
      } catch {
        // ignore unreadable stage script
      }
    }

    // Fallback: look for an image matching the stage's own name under images/stages/ or images/
    if (!bgPath) {
      const fallback = resolveStageImage(entry.displayName, entry.displayName, sourceDir);
      if (fallback) {
        bgPath = fallback;
        claimedStageImgs.add(fallback);
      }
    }

    let bgAssetId: string | undefined;
    let bgFileName: string | undefined;
    if (bgPath) {
      bgFileName = bgPath.split('/').pop()!;
      const blob = await readBlob(bgPath);
      const saved = await saveAsset(newModId, blob, bgFileName, mimeFromExt(bgPath));
      bgAssetId = saved.id;
    }

    stages.push({
      id: makeId('stage'),
      name: entry.displayName,
      bgAssetId,
      bgFileName,
      jsonFileName: entry.jsonPath?.split('/').pop(),
      luaFileName: entry.luaPath?.split('/').pop(),
      sourceDir,
      cameraZoom,
      cameraX,
      cameraY,
      cameraPlayer,
      cameraOpponent,
      cameraGf,
      cameraSpeed,
      bgTint: '#0d0e12',
      scrimOpacity: 0.28,
      floorYRatio: 0.82,
      playerXRatio,
      playerYRatio,
      opponentXRatio,
      opponentYRatio,
      gfXRatio,
      gfYRatio,
      updatedAt: Date.now(),
    });
  }

  // Fallback: import unclaimed standalone top-level images in images/stages/ as stages (skip subfolder layers of existing stages)
  const importedStageSlugs = new Set(stages.map((s) => slugify(s.name)));
  const stageImgs = allPaths.filter((p) => {
    if (!/(^|\/)images\/stages\/.+\.(png|jpg|jpeg|webp)$/i.test(p)) return false;
    if (claimedStageImgs.has(p)) return false;
    const subMatch = p.match(/(?:^|\/)images\/stages\/([^/]+)\//i);
    if (subMatch && importedStageSlugs.has(slugify(subMatch[1]))) {
      return false;
    }
    return true;
  });
  for (const imgPath of stageImgs) {
    const fileName = imgPath.split('/').pop()!;
    const name = fileName.replace(/\.(png|jpg|jpeg|webp)$/i, '');
    const stageSlug = slugify(name);
    claimedStageImgs.add(imgPath);
    const blob = await readBlob(imgPath);
    const saved = await saveAsset(newModId, blob, fileName, mimeFromExt(imgPath));
    const dims = await measureImageBlob(blob);
    const layout = computeStageLayoutFromImage(dims);
    stages.push({
      id: makeId('stage'),
      name,
      bgAssetId: saved.id,
      bgFileName: fileName,
      jsonFileName: `${stageSlug}.json`,
      luaFileName: `${stageSlug}.lua`,
      cameraZoom: layout.cameraZoom,
      bgTint: '#0d0e12',
      scrimOpacity: 0.28,
      floorYRatio: layout.floorYRatio,
      playerXRatio: layout.playerXRatio,
      playerYRatio: layout.playerYRatio,
      opponentXRatio: layout.opponentXRatio,
      opponentYRatio: layout.opponentYRatio,
      gfXRatio: layout.gfXRatio,
      gfYRatio: layout.gfYRatio,
      updatedAt: Date.now(),
    });
  }

  // Auto-link matching stage and characters onto imported songs
  const findCharByName = (name?: string) => {
    if (!name) return undefined;
    const key = slugify(name);
    return (
      characters.find((c) => slugify(c.name) === key) ||
      characters.find((c) => slugify(c.name).includes(key))
    );
  };
  const findStageByName = (name?: string) => {
    if (!name) return undefined;
    const key = slugify(name);
    return (
      stages.find((st) => slugify(st.name) === key) ||
      stages.find((st) => slugify(st.name).includes(key))
    );
  };

  const findGfChar = (
    gfVersion: string | undefined,
    oppId?: string,
    plyId?: string,
    forceDetect?: boolean
  ) => {
    const raw = (gfVersion || '').trim();
    const lower = raw.toLowerCase();
    if (!forceDetect && (lower === 'none' || lower === 'nogf' || lower === 'no-gf' || lower === 'no_gf')) {
      return undefined;
    }
    if (raw && !['none', 'nogf', 'no-gf', 'no_gf'].includes(lower)) {
      const exactOrPartial = findCharByName(raw);
      if (exactOrPartial && exactOrPartial.id !== oppId && exactOrPartial.id !== plyId) {
        return exactOrPartial;
      }
      if (exactOrPartial) return exactOrPartial;
    }
    return characters.find(
      (c) =>
        c.id !== oppId &&
        c.id !== plyId &&
        /(^|[^a-z])(gf|girlfriend)([^a-z]|$)/i.test(c.name)
    );
  };

  const linkedSongs = songs.map((s) => {
    const oppId = s.opponentId || findCharByName(s.chart.player2)?.id || characters[0]?.id;
    const plyId =
      s.playerId ||
      findCharByName(s.chart.player1)?.id ||
      characters.find((c) => c.id !== oppId && !/(^|[^a-z])(gf|girlfriend)([^a-z]|$)/i.test(c.name))?.id ||
      characters[1]?.id ||
      characters[0]?.id;
    const gfPart = detectChartGfPart(s.chart);
    const gfId =
      s.gfId === '__none__'
        ? '__none__'
        : s.gfId || findGfChar(s.chart.gfVersion, oppId, plyId, gfPart.hasGfPart)?.id;
    return {
      ...s,
      stageId: s.stageId || findStageByName(s.chart.stage)?.id || stages[0]?.id,
      opponentId: oppId,
      playerId: plyId,
      gfId,
    };
  });

  // Detect and statically analyze script files (.lua, .hx, .hxs, .hxc) anywhere in the mod
  const fileScripts: ScriptRecord[] = [];
  const scriptPaths = allPaths.filter((p) => isScriptFilePath(p));
  for (const scriptPath of scriptPaths) {
    try {
      const text = await readText(scriptPath);
      const fileName = scriptPath.split('/').pop() || 'script.lua';
      const saved = await saveAsset(
        newModId,
        new Blob([text], { type: 'text/plain' }),
        fileName,
        'text/plain'
      );
      fileScripts.push(parseScriptFile(scriptPath, text, saved.id));
    } catch {
      // skip unreadable script file
    }
  }

  // Also detect custom_events/*.txt definitions (Psych Engine custom event descriptions)
  const existingEvNames = new Set(
    fileScripts.flatMap((s) => [s.name.toLowerCase(), ...s.detectedEvents.map((e) => e.toLowerCase())])
  );
  const customEventTxts = allPaths.filter((p) => /(^|\/)custom_events\/[^/]+\.txt$/i.test(p));
  for (const txtPath of customEventTxts) {
    const fileName = txtPath.split('/').pop()!;
    const evName = fileName.replace(/\.txt$/i, '');
    if (existingEvNames.has(evName.toLowerCase())) continue;
    existingEvNames.add(evName.toLowerCase());
    fileScripts.push({
      id: makeId('script'),
      name: evName,
      fileName,
      path: txtPath,
      kind: 'chart-ref',
      scope: 'event',
      source: 'file',
      detectedHooks: ['onEvent'],
      detectedEffects: [],
      detectedEvents: [evName],
      detectedNoteTypes: [],
      updatedAt: Date.now(),
    });
  }

  // Link existing stage Lua scripts back to each StageRecord, normalize/sync them with measured dims, and generate template Lua for image-only stages
  for (const st of stages) {
    const stSlug = slugify(st.name);
    const matchedScript = fileScripts.find(
      (sc) =>
        sc.scope === 'stage' &&
        sc.kind === 'lua' &&
        (sc.name.toLowerCase() === st.name.toLowerCase() ||
          slugify(sc.name) === stSlug ||
          (st.luaFileName && sc.fileName.toLowerCase() === st.luaFileName.toLowerCase()))
    );
    if (matchedScript && matchedScript.assetId) {
      st.luaScriptId = matchedScript.id;
      try {
        const asset = await getAsset(matchedScript.assetId);
        if (asset) {
          const origText = await asset.blob.text();
          const imgAsset = st.bgAssetId ? await getAsset(st.bgAssetId) : undefined;
          const dims = imgAsset ? await measureImageBlob(imgAsset.blob) : null;
          const syncedText = syncStageSettingsToLua(origText, st, dims);
          const savedSynced = await saveAsset(
            newModId,
            new Blob([syncedText], { type: 'text/plain' }),
            matchedScript.fileName,
            'text/plain'
          );
          matchedScript.assetId = savedSynced.id;
          const parsedSynced = parseScriptFile(matchedScript.path, syncedText, savedSynced.id);
          matchedScript.detectedHooks = parsedSynced.detectedHooks;
          matchedScript.detectedEffects = parsedSynced.detectedEffects;
        }
      } catch {
        // ignore normalization failure
      }
    } else if (st.luaFileName && !fileScripts.some((sc) => sc.fileName.toLowerCase() === st.luaFileName!.toLowerCase())) {
      const imgAsset = st.bgAssetId ? await getAsset(st.bgAssetId) : undefined;
      const dims = imgAsset ? await measureImageBlob(imgAsset.blob) : null;
      const luaCode = buildStageTemplateLua(st, dims);
      const luaFileName = st.luaFileName || `${stSlug}.lua`;
      const savedLua = await saveAsset(
        newModId,
        new Blob([luaCode], { type: 'text/plain' }),
        luaFileName,
        'text/plain'
      );
      const parsedLua = parseScriptFile(`stages/${luaFileName}`, luaCode, savedLua.id);
      fileScripts.push(parsedLua);
      st.luaScriptId = parsedLua.id;
    }
  }

  // Also add script/custom-event/custom-notetype references detected inside chart files
  const chartRefScripts: ScriptRecord[] = [];
  for (const s of linkedSongs) {
    if (!s.chart.scriptRefs || s.chart.scriptRefs.length === 0) continue;
    const refs = buildChartRefScripts(s.title, s.chart.scriptRefs, [...fileScripts, ...chartRefScripts]);
    chartRefScripts.push(...refs);
  }
  const scripts = [...fileScripts, ...chartRefScripts];

  // Detect images in images/ folder (popups, events, multi-layer stage sprites in images/stages/, overlays, etc.)
  const images: ModImageRecord[] = [];
  const generalImagePaths = allPaths.filter((p) => {
    if (!/\.(png|jpg|jpeg|webp|gif)$/i.test(p)) return false;
    if (!/(^|\/)images\//i.test(p)) return false;
    if (claimedCharPngs.has(p)) return false;
    if (/(^|\/)images\/(characters?|icons)\//i.test(p)) return false;
    if (/^note_?assets\.|^notesplashes\.|^hurtnote_?assets\./i.test(p.split('/').pop() || '')) {
      return false;
    }
    return true;
  });

  const allPathMapLower = new Map<string, string>();
  for (const p of allPaths) allPathMapLower.set(p.toLowerCase(), p);

  for (const imgPath of generalImagePaths) {
    try {
      const blob = await readBlob(imgPath);
      const fileName = imgPath.split('/').pop() || 'image.png';
      const idx = imgPath.toLowerCase().lastIndexOf('images/');
      const relFromImages = idx >= 0 ? imgPath.slice(idx + 'images/'.length) : fileName;
      const nameNoExt = relFromImages.replace(/\.(png|jpg|jpeg|webp|gif)$/i, '');
      const saved = await saveAsset(newModId, blob, fileName, mimeFromExt(imgPath));
      const siblingXmlPath = allPathMapLower.get(
        imgPath.replace(/\.(png|jpg|jpeg|webp|gif)$/i, '.xml').toLowerCase()
      );
      let xmlAssetId: string | undefined;
      if (siblingXmlPath) {
        try {
          const xmlBlob = await readBlob(siblingXmlPath);
          const xmlName = siblingXmlPath.split('/').pop() || `${nameNoExt}.xml`;
          const savedXml = await saveAsset(newModId, xmlBlob, xmlName, 'application/xml');
          xmlAssetId = savedXml.id;
        } catch {
          // ignore unreadable companion xml
        }
      }
      images.push({
        id: makeId('img'),
        name: nameNoExt,
        fileName,
        path: idx >= 0 ? `images/${relFromImages}` : `images/${fileName}`,
        assetId: saved.id,
        xmlAssetId,
        updatedAt: Date.now(),
      });
    } catch {
      // skip unreadable image
    }
  }

  // Detect cutscene videos in videos/ folder (and fallback song data/songs .mp4 files)
  const videos: ModVideoRecord[] = [];
  const videoPaths = allPaths.filter((p) => {
    if (!/\.(mp4|m4v|webm|mov)$/i.test(p)) return false;
    return /(^|\/)(videos|data|songs)\//i.test(p);
  });

  for (const vidPath of videoPaths) {
    try {
      const blob = await readBlob(vidPath);
      const fileName = vidPath.split('/').pop() || 'cutscene.mp4';
      const idx = vidPath.toLowerCase().lastIndexOf('videos/');
      const relFromVideos = idx >= 0 ? vidPath.slice(idx + 'videos/'.length) : fileName;
      const nameNoExt = relFromVideos.replace(/\.(mp4|m4v|webm|mov)$/i, '');
      const saved = await saveAsset(newModId, blob, fileName, mimeFromExt(vidPath));
      videos.push({
        id: makeId('vid'),
        name: nameNoExt,
        fileName,
        path: idx >= 0 ? `videos/${relFromVideos}` : `videos/${fileName}`,
        assetId: saved.id,
        updatedAt: Date.now(),
      });
    } catch {
      // skip unreadable video
    }
  }

  // Detect Psych Engine song dialogues under data/<song>/dialogue.json
  const dialogues: DialogueConfig[] = [];
  const dialoguePaths = allPaths.filter((p) => /(^|\/)data\/([^/]+)\/dialogue\.json$/i.test(p));
  for (const dlgPath of dialoguePaths) {
    try {
      const m = dlgPath.match(/(^|\/)data\/([^/]+)\/dialogue\.json$/i);
      const folderSlug = slugify(m?.[2] || 'song');
      const text = await readText(dlgPath);
      const { lines, boxType } = parsePsychDialogueJson(text);
      if (lines.length === 0) continue;
      const matchedSong = linkedSongs.find((s) => slugify(s.title) === folderSlug);
      dialogues.push({
        id: makeId('dlg'),
        songId: matchedSong?.id || '',
        songSlug: folderSlug,
        enabled: true,
        boxType,
        lines,
        fileName: 'dialogue.json',
        updatedAt: Date.now(),
      });
    } catch {
      // skip malformed dialogue.json
    }
  }

  // Detect Psych Engine dialogue portrait definitions under images/dialogue(s)/*.json
  const dialogueCharacters: DialogueCharacterRecord[] = [];
  const dlgCharPaths = allPaths.filter((p) => /(^|\/)(images\/)?dialogues?\/[^/]+\.json$/i.test(p));
  for (const dcPath of dlgCharPaths) {
    try {
      const fileName = dcPath.split('/').pop() || 'character.json';
      const stem = fileName.replace(/\.json$/i, '');
      const text = await readText(dcPath);
      const parsed = parsePsychDialogueCharJson(text, stem);
      const matchImg = images.find((im) => {
        const imStem = im.fileName.replace(/\.[^.]+$/, '').toLowerCase();
        return imStem === parsed.image.toLowerCase() || imStem === stem.toLowerCase();
      });
      if (matchImg) {
        parsed.spriteAssetId = matchImg.assetId;
        parsed.spriteFileName = matchImg.fileName;
        parsed.xmlAssetId = matchImg.xmlAssetId;
        if (matchImg.xmlAssetId) {
          parsed.xmlFileName = `${matchImg.fileName.replace(/\.[^.]+$/, '')}.xml`;
        }
      }
      dialogueCharacters.push(parsed);
    } catch {
      // skip malformed portrait JSON
    }
  }

  // Collect full imported folder hierarchy + store any remaining unmapped files (weeks, pack.json, sounds, fonts, etc.)
  const sharedRoot = findSharedTopRoot(allPaths);
  const stripRoot = (p: string) => {
    const clean = normalizeFolderPath(p);
    return sharedRoot && clean.startsWith(`${sharedRoot}/`)
      ? clean.slice(sharedRoot.length + 1)
      : clean;
  };
  const importedFolders = collectParentFolders(allPaths.map(stripRoot));

  const claimedPathsLower = new Set<string>();
  const claimPath = (p?: string) => {
    if (!p) return;
    claimedPathsLower.add(normalizeFolderPath(p).toLowerCase());
  };
  for (const sc of scripts) claimPath(sc.path);
  for (const im of images) {
    claimPath(im.path);
    if (im.xmlAssetId) {
      claimPath(im.path.replace(/\.[^.]+$/, '.xml'));
    }
  }
  for (const vd of videos) claimPath(vd.path);

  const extraFiles: ModFileRecord[] = [];
  for (const rawP of allPaths) {
    const rel = stripRoot(rawP);
    if (!rel) continue;
    const relLower = rel.toLowerCase();
    // Skip files already tracked in structured sections
    if (claimedPathsLower.has(relLower)) continue;
    if (/(^|\/)chartstage-mod\.json$/i.test(relLower)) continue;
    if (/(^|\/)data\/[^/]+\/[^/]+\.json$/i.test(relLower)) continue;
    if (/(^|\/)songs\/[^/]+\/(inst|voices)\.(ogg|mp3|wav|m4a)$/i.test(relLower)) continue;
    if (/(^|\/)(custom_)?characters\/[^/]+\.json$/i.test(relLower)) continue;
    if (/(^|\/)stages\/[^/]+\.(json|lua)$/i.test(relLower)) continue;
    if (/(^|\/)images\/characters\/[^/]+\.(png|jpg|jpeg|webp|xml)$/i.test(relLower)) continue;
    if (/(^|\/)images\/icons\/[^/]+\.(png|jpg|jpeg|webp)$/i.test(relLower)) continue;
    if (/(^|\/)images\/stages\/[^/]+\.(png|jpg|jpeg|webp)$/i.test(relLower)) continue;
    if (/(^|\/)(images\/)?dialogues?\/[^/]+\.json$/i.test(relLower)) continue;
    if (/\.(mp4|m4v|webm|mov)$/i.test(relLower) && /(^|\/)(videos|data|songs)\//i.test(relLower)) continue;
    if (isScriptFilePath(rel)) continue;

    // Limit individual extra blob size to keep IndexedDB fast (skip huge >25MB binaries)
    try {
      const blob = await readBlob(rawP);
      if (blob.size > 25 * 1024 * 1024) continue;
      const fileName = rel.split('/').pop() || rel;
      const saved = await saveAsset(newModId, blob, fileName, mimeFromExt(rel));
      extraFiles.push({
        id: makeId('file'),
        name: fileName,
        path: rel,
        assetId: saved.id,
        mimeType: saved.mimeType,
        size: blob.size,
        updatedAt: Date.now(),
      });
    } catch {
      // skip unreadable extra file
    }
  }

  const importedMod: ModRecord = {
    id: newModId,
    name: modName,
    author: 'Imported',
    description: modDesc,
    version: '1.0.0',
    accentColor: '#ff4655',
    songs: linkedSongs,
    characters,
    stages,
    scripts,
    images,
    videos,
    dialogues,
    dialogueCharacters,
    folders: importedFolders,
    extraFiles,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  await saveMod(importedMod);
  return importedMod;
}

/**
 * Imports either a ChartStage mod .zip OR a standard FNF / Psych Engine mod folder .zip!
 */
export async function importModFromZip(file: File): Promise<ModRecord> {
  const zip = await JSZip.loadAsync(file);
  const paths = Object.keys(zip.files).filter((p) => !zip.files[p].dir);
  return importModFromSource(
    {
      paths,
      readBlob: (p) => zip.files[p].async('blob'),
      readText: (p) => zip.files[p].async('string'),
    },
    file.name.replace(/\.zip$/i, '') || 'Imported FNF Mod'
  );
}

/**
 * Imports a local mod folder selected via `<input type="file" webkitdirectory multiple />`.
 */
export async function importModFromFolder(fileList: FileList | File[]): Promise<ModRecord> {
  const files = Array.from(fileList);
  if (files.length === 0) {
    throw new Error('The selected folder is empty.');
  }

  // Detect shared top-level folder name from webkitRelativePath
  const rawPaths = files.map((f) => {
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    return rel.replace(/\\/g, '/');
  });

  const KNOWN_FNF_ROOTS = new Set([
    'scripts',
    'data',
    'songs',
    'characters',
    'character',
    'stages',
    'images',
    'videos',
    'custom_events',
    'custom_notetypes',
  ]);
  const firstSegs = rawPaths.map((p) => p.split('/')[0]).filter(Boolean);
  const sharedRoot =
    firstSegs.length > 0 && firstSegs.every((s) => s === firstSegs[0]) ? firstSegs[0] : '';
  const rootName = sharedRoot || 'Imported Mod Folder';
  const keepSharedRoot = sharedRoot ? KNOWN_FNF_ROOTS.has(sharedRoot.toLowerCase()) : false;

  const fileByPath = new Map<string, File>();
  for (let i = 0; i < files.length; i++) {
    const full = rawPaths[i];
    const stripped =
      sharedRoot && !keepSharedRoot && full.startsWith(`${sharedRoot}/`)
        ? full.slice(sharedRoot.length + 1)
        : full;
    if (stripped) fileByPath.set(stripped, files[i]);
  }

  return importModFromSource(
    {
      paths: Array.from(fileByPath.keys()),
      readBlob: async (p) => fileByPath.get(p)!,
      readText: async (p) => fileByPath.get(p)!.text(),
    },
    rootName
  );
}

/**
 * Scans a selected local folder (e.g. a mod root, `scripts/`, `data/`, or a single song folder)
 * and imports/updates all `.lua`, `.hx`, `.hxs`, `.hxc`, `.hscript` scripts and `custom_events/*.txt` definitions.
 */
export async function importScriptsFromFolder(
  modId: string,
  fileList: FileList | File[],
  existingScripts: ScriptRecord[]
): Promise<{ nextScripts: ScriptRecord[]; addedCount: number; updatedCount: number }> {
  const files = Array.from(fileList);
  const KNOWN_FNF_ROOTS = new Set([
    'scripts',
    'data',
    'songs',
    'stages',
    'custom_events',
    'custom_notetypes',
  ]);

  const rawPaths = files.map((f) => {
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    return rel.replace(/\\/g, '/');
  });
  const firstSegs = rawPaths.map((p) => p.split('/')[0]).filter(Boolean);
  const sharedRoot =
    firstSegs.length > 0 && firstSegs.every((s) => s === firstSegs[0]) ? firstSegs[0] : '';
  const keepSharedRoot = sharedRoot ? KNOWN_FNF_ROOTS.has(sharedRoot.toLowerCase()) : false;

  const byPath = new Map<string, ScriptRecord>();
  for (const sc of existingScripts) {
    byPath.set(sc.path.replace(/\\/g, '/').toLowerCase(), sc);
  }

  let addedCount = 0;
  let updatedCount = 0;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const full = rawPaths[i];
    const relPath =
      sharedRoot && !keepSharedRoot && full.startsWith(`${sharedRoot}/`)
        ? full.slice(sharedRoot.length + 1)
        : full;
    if (!relPath) continue;

    if (isScriptFilePath(relPath)) {
      const text = await file.text();
      const fileName = relPath.split('/').pop() || file.name;
      const saved = await saveAsset(
        modId,
        new Blob([text], { type: 'text/plain' }),
        fileName,
        'text/plain'
      );
      const parsed = parseScriptFile(relPath, text, saved.id);
      const key = relPath.toLowerCase();
      if (byPath.has(key)) {
        updatedCount += 1;
      } else {
        addedCount += 1;
      }
      byPath.set(key, parsed);
    } else if (/(^|\/)custom_events\/[^/]+\.txt$/i.test(relPath)) {
      const fileName = relPath.split('/').pop()!;
      const evName = fileName.replace(/\.txt$/i, '');
      const key = relPath.toLowerCase();
      if (!byPath.has(key)) {
        byPath.set(key, {
          id: makeId('script'),
          name: evName,
          fileName,
          path: relPath,
          kind: 'chart-ref',
          scope: 'event',
          source: 'file',
          detectedHooks: ['onEvent'],
          detectedEffects: [],
          detectedEvents: [evName],
          detectedNoteTypes: [],
          updatedAt: Date.now(),
        });
        addedCount += 1;
      }
    }
  }

  return {
    nextScripts: Array.from(byPath.values()),
    addedCount,
    updatedCount,
  };
}

/**
 * Scans a selected folder (e.g. a mod root or `images/` folder) and imports all PNG/JPG/WebP/GIF images
 * (excluding character spritesheets, health icons, and stage backgrounds unless placed directly in a subfolder).
 */
export async function importImagesFromFolder(
  modId: string,
  fileList: FileList | File[],
  existingImages: ModImageRecord[]
): Promise<{ nextImages: ModImageRecord[]; addedCount: number; updatedCount: number }> {
  const files = Array.from(fileList);
  const rawPaths = files.map((f) => {
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    return rel.replace(/\\/g, '/');
  });
  const firstSegs = rawPaths.map((p) => p.split('/')[0]).filter(Boolean);
  const sharedRoot =
    firstSegs.length > 0 && firstSegs.every((s) => s === firstSegs[0]) ? firstSegs[0] : '';
  const keepSharedRoot = sharedRoot ? sharedRoot.toLowerCase() === 'images' : false;

  const byKey = new Map<string, ModImageRecord>();
  for (const img of existingImages) {
    byKey.set(img.name.toLowerCase(), img);
  }

  let addedCount = 0;
  let updatedCount = 0;

  const xmlFileByPathLower = new Map<string, File>();
  for (let i = 0; i < files.length; i++) {
    const p = rawPaths[i].toLowerCase();
    if (p.endsWith('.xml')) xmlFileByPathLower.set(p, files[i]);
  }

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const full = rawPaths[i];
    if (!/\.(png|jpg|jpeg|webp|gif)$/i.test(full)) continue;
    // If user selected a whole mod root, prefer images inside images/ (excluding characters/icons/stages)
    const hasImagesFolder = rawPaths.some((p) => /(^|\/)images\//i.test(p));
    if (hasImagesFolder && !/(^|\/)images\//i.test(full)) continue;
    if (/(^|\/)images\/(characters?|icons|stages)\//i.test(full)) continue;

    let relPath =
      sharedRoot && !keepSharedRoot && full.startsWith(`${sharedRoot}/`)
        ? full.slice(sharedRoot.length + 1)
        : full;
    const imgIdx = relPath.toLowerCase().lastIndexOf('images/');
    const relFromImages = imgIdx >= 0 ? relPath.slice(imgIdx + 'images/'.length) : relPath;
    const fileName = relFromImages.split('/').pop() || file.name;
    const nameNoExt = relFromImages.replace(/\.(png|jpg|jpeg|webp|gif)$/i, '');
    const saved = await saveAsset(modId, file, fileName, file.type || mimeFromExt(fileName));

    const siblingXmlFile = xmlFileByPathLower.get(
      full.replace(/\.(png|jpg|jpeg|webp|gif)$/i, '.xml').toLowerCase()
    );
    let xmlAssetId: string | undefined = byKey.get(nameNoExt.toLowerCase())?.xmlAssetId;
    if (siblingXmlFile) {
      const savedXml = await saveAsset(modId, siblingXmlFile, siblingXmlFile.name, 'application/xml');
      xmlAssetId = savedXml.id;
    }

    const key = nameNoExt.toLowerCase();
    if (byKey.has(key)) updatedCount += 1;
    else addedCount += 1;

    byKey.set(key, {
      id: byKey.get(key)?.id || makeId('img'),
      name: nameNoExt,
      fileName,
      path: `images/${relFromImages}`,
      assetId: saved.id,
      xmlAssetId,
      updatedAt: Date.now(),
    });
  }

  return {
    nextImages: Array.from(byKey.values()),
    addedCount,
    updatedCount,
  };
}

/**
 * Scans a selected folder (e.g. a mod root or `videos/` folder) and imports all MP4/WebM/MOV cutscene videos.
 */
export async function importVideosFromFolder(
  modId: string,
  fileList: FileList | File[],
  existingVideos: ModVideoRecord[]
): Promise<{ nextVideos: ModVideoRecord[]; addedCount: number; updatedCount: number }> {
  const files = Array.from(fileList);
  const rawPaths = files.map((f) => {
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    return rel.replace(/\\/g, '/');
  });
  const firstSegs = rawPaths.map((p) => p.split('/')[0]).filter(Boolean);
  const sharedRoot =
    firstSegs.length > 0 && firstSegs.every((s) => s === firstSegs[0]) ? firstSegs[0] : '';
  const keepSharedRoot = sharedRoot ? sharedRoot.toLowerCase() === 'videos' : false;

  const byKey = new Map<string, ModVideoRecord>();
  for (const vid of existingVideos) {
    byKey.set(vid.name.toLowerCase(), vid);
  }

  let addedCount = 0;
  let updatedCount = 0;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const full = rawPaths[i];
    if (!/\.(mp4|m4v|webm|mov)$/i.test(full)) continue;
    const hasVideosFolder = rawPaths.some((p) => /(^|\/)videos\//i.test(p));
    if (hasVideosFolder && !/(^|\/)(videos|data|songs)\//i.test(full)) continue;

    const relPath =
      sharedRoot && !keepSharedRoot && full.startsWith(`${sharedRoot}/`)
        ? full.slice(sharedRoot.length + 1)
        : full;
    const vidIdx = relPath.toLowerCase().lastIndexOf('videos/');
    const relFromVideos = vidIdx >= 0 ? relPath.slice(vidIdx + 'videos/'.length) : relPath;
    const fileName = relFromVideos.split('/').pop() || file.name;
    const nameNoExt = relFromVideos.replace(/\.(mp4|m4v|webm|mov)$/i, '');
    const saved = await saveAsset(modId, file, fileName, file.type || mimeFromExt(fileName));

    const key = nameNoExt.toLowerCase();
    if (byKey.has(key)) updatedCount += 1;
    else addedCount += 1;

    byKey.set(key, {
      id: byKey.get(key)?.id || makeId('vid'),
      name: nameNoExt,
      fileName,
      path: `videos/${relFromVideos}`,
      assetId: saved.id,
      updatedAt: Date.now(),
    });
  }

  return {
    nextVideos: Array.from(byKey.values()),
    addedCount,
    updatedCount,
  };
}

export function triggerDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
