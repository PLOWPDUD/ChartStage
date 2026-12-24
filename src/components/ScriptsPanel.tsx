import React, { useEffect, useRef, useState } from 'react';
import {
  FileCode2,
  FolderOpen,
  Trash2,
  Upload,
  Download,
  Plus,
  Save,
  Power,
} from 'lucide-react';
import { ScriptRecord, ScriptScope } from '../types/fnf';
import { isScriptFilePath, parseScriptFile, slugifySimple } from '../lib/scriptParser';
import { getAsset, saveAsset } from '../lib/storage';
import { importScriptsFromFolder, triggerDownload } from '../lib/modArchive';

interface ScriptsPanelProps {
  modId: string;
  scripts: ScriptRecord[];
  onSaveScripts: (next: ScriptRecord[]) => void;
  onToast: (message: string, tone?: 'ok' | 'error') => void;
}

const SCOPE_LABELS: Record<ScriptRecord['scope'], string> = {
  global: 'Global',
  song: 'Song',
  event: 'Custom Event',
  notetype: 'Note Type',
  stage: 'Stage',
  custom: 'Script',
};

const STARTER_LUA_GLOBAL = `-- Psych Engine Lua 5.3 Script
function onCreate()
  -- Runs before gameplay starts
end

function onBeatHit()
  -- Runs every beat (curBeat)
  if curBeat % 4 == 0 then
    triggerEvent('Add Camera Zoom', '0.02', '0.03')
  end
end
`;

const STARTER_LUA_EVENT = `-- Custom Event Lua 5.3 Script
function onEvent(name, value1, value2)
  if name == eventName or name == scriptName then
    cameraFlash('camHUD', 'FFFFFF', 0.35)
  end
end
`;

export const ScriptsPanel: React.FC<ScriptsPanelProps> = ({
  modId,
  scripts,
  onSaveScripts,
  onToast,
}) => {
  const [filter, setFilter] = useState<'all' | 'global' | 'song' | 'event' | 'file' | 'chart'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(scripts[0]?.id || null);
  const [sourceText, setSourceText] = useState<string | null>(null);
  const [draftText, setDraftText] = useState<string>('');
  const [loadingText, setLoadingText] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  const [showNewForm, setShowNewForm] = useState(false);
  const [newFileName, setNewFileName] = useState('modchart.lua');
  const [newScope, setNewScope] = useState<ScriptScope>('global');
  const [newSongName, setNewSongName] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const filtered = scripts.filter((sc) => {
    if (filter === 'global') return sc.scope === 'global';
    if (filter === 'song') return sc.scope === 'song';
    if (filter === 'event') return sc.scope === 'event' || sc.scope === 'notetype';
    if (filter === 'file') return sc.source !== 'chart';
    if (filter === 'chart') return sc.source === 'chart';
    return true;
  });

  useEffect(() => {
    if (!selectedId && filtered.length > 0) {
      setSelectedId(filtered[0].id);
    } else if (selectedId && !scripts.some((s) => s.id === selectedId)) {
      setSelectedId(filtered[0]?.id || null);
    }
  }, [scripts, filtered, selectedId]);

  const selected = scripts.find((s) => s.id === selectedId) || null;

  useEffect(() => {
    let cancelled = false;
    if (!selected?.assetId) {
      setSourceText(null);
      setDraftText('');
      return;
    }
    setLoadingText(true);
    getAsset(selected.assetId)
      .then(async (asset) => {
        if (cancelled) return;
        const txt = asset ? await asset.blob.text() : null;
        setSourceText(txt);
        setDraftText(txt ?? '');
      })
      .catch(() => {
        if (!cancelled) {
          setSourceText(null);
          setDraftText('');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingText(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected?.id, selected?.assetId]);

  const handleUploadScripts = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const added: ScriptRecord[] = [];
    for (const file of Array.from(fileList)) {
      if (!isScriptFilePath(file.name)) continue;
      const text = await file.text();
      const saved = await saveAsset(
        modId,
        new Blob([text], { type: 'text/plain' }),
        file.name,
        'text/plain'
      );
      added.push(parseScriptFile(`scripts/${file.name}`, text, saved.id));
    }
    if (added.length === 0) {
      onToast('Select a .lua, .hx, .hxs, .hxc, or .hscript file.', 'error');
      return;
    }
    const next = [...added, ...scripts];
    onSaveScripts(next);
    setSelectedId(added[0].id);
    onToast(`Imported ${added.length} script file${added.length === 1 ? '' : 's'}.`);
  };

  const handleImportFolder = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    try {
      const { nextScripts, addedCount, updatedCount } = await importScriptsFromFolder(
        modId,
        fileList,
        scripts
      );
      if (addedCount === 0 && updatedCount === 0) {
        onToast('No .lua or .hx script files found in that folder.', 'error');
        return;
      }
      onSaveScripts(nextScripts);
      if (nextScripts.length > 0 && !selectedId) {
        setSelectedId(nextScripts[0].id);
      }
      const parts: string[] = [];
      if (addedCount > 0) parts.push(`${addedCount} added`);
      if (updatedCount > 0) parts.push(`${updatedCount} updated`);
      onToast(`Scanned folder: ${parts.join(', ')}.`);
    } catch {
      onToast('Could not scan script folder.', 'error');
    }
  };

  const handleCreateNewScript = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanBase = (newFileName.trim() || 'custom_script.lua').replace(/^\/+/, '');
    const withExt = /\.(lua|hx|hxs|hxc|hscript)$/i.test(cleanBase)
      ? cleanBase
      : `${cleanBase}.lua`;
    let fullPath = withExt;
    if (!withExt.includes('/')) {
      if (newScope === 'event') fullPath = `custom_events/${withExt}`;
      else if (newScope === 'notetype') fullPath = `custom_notetypes/${withExt}`;
      else if (newScope === 'stage') fullPath = `stages/${withExt}`;
      else if (newScope === 'song') {
        const sSlug = slugifySimple(newSongName.trim() || 'song');
        fullPath = `data/${sSlug}/${withExt}`;
      } else {
        fullPath = `scripts/${withExt}`;
      }
    }
    const starter =
      newScope === 'event'
        ? STARTER_LUA_EVENT.replace(
            'eventName',
            JSON.stringify(withExt.replace(/\.[^.]+$/, ''))
          )
        : STARTER_LUA_GLOBAL;
    const saved = await saveAsset(
      modId,
      new Blob([starter], { type: 'text/plain' }),
      withExt.split('/').pop() || withExt,
      'text/plain'
    );
    const created = parseScriptFile(fullPath, starter, saved.id);
    const next = [created, ...scripts];
    onSaveScripts(next);
    setSelectedId(created.id);
    setShowNewForm(false);
    setNewFileName('modchart.lua');
    onToast(`Created ${created.fileName}.`);
  };

  const handleSaveSource = async () => {
    if (!selected) return;
    setSavingEdit(true);
    try {
      const saved = await saveAsset(
        modId,
        new Blob([draftText], { type: 'text/plain' }),
        selected.fileName,
        'text/plain'
      );
      const reparsed = parseScriptFile(selected.path, draftText, saved.id);
      const updatedRecord: ScriptRecord = {
        ...reparsed,
        id: selected.id,
        scope: selected.scope,
        songSlug: selected.songSlug,
        disabled: selected.disabled,
        updatedAt: Date.now(),
      };
      onSaveScripts(scripts.map((s) => (s.id === selected.id ? updatedRecord : s)));
      setSourceText(draftText);
      onToast(`Saved ${selected.fileName}.`);
    } catch {
      onToast('Could not save script.', 'error');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleToggleDisabled = (id: string) => {
    onSaveScripts(
      scripts.map((s) =>
        s.id === id ? { ...s, disabled: !s.disabled, updatedAt: Date.now() } : s
      )
    );
  };

  const handleDelete = (id: string) => {
    onSaveScripts(scripts.filter((s) => s.id !== id));
    onToast('Removed script entry.');
  };

  const globalCount = scripts.filter((s) => s.scope === 'global').length;
  const songCount = scripts.filter((s) => s.scope === 'song').length;
  const eventCount = scripts.filter((s) => s.scope === 'event' || s.scope === 'notetype').length;
  const fileCount = scripts.filter((s) => s.source !== 'chart').length;
  const chartCount = scripts.filter((s) => s.source === 'chart').length;
  const hasUnsavedChanges = sourceText !== null && draftText !== sourceText;

  return (
    <div className="space-y-5">
      <input
        ref={fileInputRef}
        type="file"
        accept=".lua,.hx,.hxs,.hxc,.hscript"
        multiple
        className="hidden"
        onChange={(e) => {
          handleUploadScripts(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        className="hidden"
        {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
        onChange={(e) => {
          handleImportFolder(e.target.files);
          e.target.value = '';
        }}
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold tracking-tight">Scripts</h2>
          <p className="text-sm text-[#939aab] mt-0.5">
            Runs Psych Engine <span className="font-mono text-xs text-[#f2f4f8]">.lua</span> scripts
            live during gameplay from <span className="font-mono text-xs text-[#f2f4f8]">scripts/</span>,{' '}
            <span className="font-mono text-xs text-[#f2f4f8]">data/&lt;song&gt;/</span>,{' '}
            <span className="font-mono text-xs text-[#f2f4f8]">stages/</span>, and{' '}
            <span className="font-mono text-xs text-[#f2f4f8]">custom_events/</span>.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            onClick={() => setShowNewForm((v) => !v)}
            className="min-h-[44px] px-4 py-2 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-[#f2f4f8] text-sm font-medium flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            New Lua Script
          </button>
          <button
            onClick={() => folderInputRef.current?.click()}
            className="min-h-[44px] px-4 py-2 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-[#f2f4f8] text-sm font-medium flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <FolderOpen className="w-4 h-4" />
            Scan Folder
          </button>
          <button
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[44px] px-4 py-2 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-sm font-semibold flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Upload className="w-4 h-4" />
            Import Script
          </button>
        </div>
      </div>

      {showNewForm && (
        <form
          onSubmit={handleCreateNewScript}
          className="rounded-2xl border border-[#272b36] bg-[#15171e] p-4 grid grid-cols-1 sm:grid-cols-12 gap-3 items-end"
        >
          <div className="sm:col-span-4 space-y-1">
            <label className="text-xs font-medium text-[#939aab]">Script Filename</label>
            <input
              type="text"
              value={newFileName}
              onChange={(e) => setNewFileName(e.target.value)}
              placeholder="modchart.lua"
              className="w-full min-h-[40px] px-3 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono text-[#f2f4f8] focus:outline-none focus:border-[#ff4655]"
            />
          </div>
          <div className="sm:col-span-3 space-y-1">
            <label className="text-xs font-medium text-[#939aab]">Scope</label>
            <select
              value={newScope}
              onChange={(e) => setNewScope(e.target.value as ScriptScope)}
              className="w-full min-h-[40px] px-3 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm text-[#f2f4f8] focus:outline-none focus:border-[#ff4655]"
            >
              <option value="global">Global (scripts/)</option>
              <option value="song">Song (data/&lt;song&gt;/)</option>
              <option value="event">Custom Event (custom_events/)</option>
              <option value="notetype">Note Type (custom_notetypes/)</option>
              <option value="stage">Stage (stages/)</option>
            </select>
          </div>
          {newScope === 'song' && (
            <div className="sm:col-span-3 space-y-1">
              <label className="text-xs font-medium text-[#939aab]">Song Folder Name</label>
              <input
                type="text"
                value={newSongName}
                onChange={(e) => setNewSongName(e.target.value)}
                placeholder="bopeebo"
                className="w-full min-h-[40px] px-3 rounded-lg bg-[#0d0e12] border border-[#272b36] text-sm font-mono text-[#f2f4f8] focus:outline-none focus:border-[#ff4655]"
              />
            </div>
          )}
          <div className={`${newScope === 'song' ? 'sm:col-span-2' : 'sm:col-span-5'} flex items-center justify-end gap-2`}>
            <button
              type="button"
              onClick={() => setShowNewForm(false)}
              className="min-h-[40px] px-3 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-medium text-[#939aab] hover:text-[#f2f4f8]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="min-h-[40px] px-4 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs font-semibold whitespace-nowrap"
            >
              Create Script
            </button>
          </div>
        </form>
      )}

      {scripts.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#373c4b] bg-[#15171e]/60 px-6 py-14 text-center">
          <p className="font-display text-lg font-semibold">No scripts detected yet</p>
          <p className="text-sm text-[#939aab] mt-1 max-w-md mx-auto">
            Create a Lua script here, scan your mod&apos;s <span className="font-mono text-[#f2f4f8]">scripts/</span> or{' '}
            <span className="font-mono text-[#f2f4f8]">data/&lt;song&gt;/</span> folder, or import individual Lua files.
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2.5">
            <button
              onClick={() => setShowNewForm(true)}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-sm font-semibold inline-flex items-center gap-2"
            >
              <Plus className="w-4 h-4" />
              Create Lua Script
            </button>
            <button
              onClick={() => folderInputRef.current?.click()}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-sm font-medium inline-flex items-center gap-2"
            >
              <FolderOpen className="w-4 h-4" />
              Scan Scripts / Data Folder
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[#15171e] border border-[#272b36]">
            {(
              [
                { id: 'all', label: `All (${scripts.length})` },
                { id: 'global', label: `Global (${globalCount})` },
                { id: 'song', label: `Song (${songCount})` },
                { id: 'event', label: `Events/Types (${eventCount})` },
                { id: 'file', label: `Files (${fileCount})` },
                { id: 'chart', label: `From Charts (${chartCount})` },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                onClick={() => setFilter(item.id)}
                className={`min-h-[34px] px-3 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                  filter === item.id
                    ? 'bg-[#1c1f29] text-[#f2f4f8]'
                    : 'text-[#939aab] hover:text-[#f2f4f8]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-4 space-y-2 max-h-[580px] overflow-y-auto pr-1">
              {filtered.map((sc) => (
                <div
                  key={sc.id}
                  onClick={() => setSelectedId(sc.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') setSelectedId(sc.id);
                  }}
                  className={`p-3 rounded-xl border transition-colors cursor-pointer flex items-start justify-between gap-2 ${
                    sc.disabled ? 'opacity-55' : ''
                  } ${
                    selectedId === sc.id
                      ? 'bg-[#1c1f29] border-[#ff4655]'
                      : 'bg-[#15171e] border-[#272b36] hover:border-[#373c4b]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-sm font-semibold truncate">
                      <FileCode2
                        className={`w-3.5 h-3.5 shrink-0 ${
                          sc.disabled
                            ? 'text-[#687082]'
                            : sc.source === 'chart'
                              ? 'text-[#f59e0b]'
                              : 'text-[#06b6d4]'
                        }`}
                      />
                      <span className="truncate">{sc.fileName}</span>
                    </div>
                    <div className="text-[11px] text-[#939aab] font-mono mt-0.5 truncate">
                      {SCOPE_LABELS[sc.scope]}
                      {sc.songSlug ? ` · ${sc.songSlug}` : ''} ·{' '}
                      {sc.kind === 'chart-ref' ? 'Chart Ref' : sc.kind.toUpperCase()}
                      {sc.disabled ? ' · Off' : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {sc.kind === 'lua' && sc.source !== 'chart' && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleDisabled(sc.id);
                        }}
                        title={sc.disabled ? 'Enable script' : 'Disable script'}
                        aria-label={sc.disabled ? `Enable ${sc.fileName}` : `Disable ${sc.fileName}`}
                        className={`min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg transition-colors ${
                          sc.disabled
                            ? 'text-[#687082] hover:text-[#22c55e] hover:bg-[#0d0e12]'
                            : 'text-[#22c55e] hover:bg-[#0d0e12]'
                        }`}
                      >
                        <Power className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDelete(sc.id);
                      }}
                      aria-label={`Delete ${sc.fileName}`}
                      className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg text-[#939aab] hover:text-[#f43f5e] hover:bg-[#0d0e12]"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {selected && (
              <div className="lg:col-span-8 rounded-2xl border border-[#272b36] bg-[#15171e] p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#272b36] pb-3">
                  <div className="min-w-0">
                    <h3 className="font-display text-base font-bold truncate">{selected.fileName}</h3>
                    <p className="text-xs font-mono text-[#939aab] truncate mt-0.5">
                      {selected.path} ·{' '}
                      {selected.kind === 'lua' && selected.source !== 'chart'
                        ? selected.disabled
                          ? 'Lua 5.3 Runtime Disabled'
                          : 'Lua 5.3 Runtime Active'
                        : selected.kind === 'hscript'
                          ? 'HScript (hooks scanned)'
                          : 'Chart Reference'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {selected.kind === 'lua' && selected.source !== 'chart' && (
                      <button
                        onClick={() => handleToggleDisabled(selected.id)}
                        className={`min-h-[38px] px-3 rounded-lg border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap ${
                          selected.disabled
                            ? 'bg-[#0d0e12] border-[#272b36] text-[#939aab] hover:text-[#f2f4f8]'
                            : 'bg-[#10261a] border-[#22c55e]/40 text-[#4ade80] hover:bg-[#143322]'
                        }`}
                      >
                        <Power className="w-3.5 h-3.5" />
                        {selected.disabled ? 'Enable Script' : 'Enabled'}
                      </button>
                    )}
                    {selected.assetId && sourceText !== null && (
                      <>
                        <button
                          onClick={handleSaveSource}
                          disabled={savingEdit || !hasUnsavedChanges}
                          className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                            hasUnsavedChanges
                              ? 'bg-[#ff4655] hover:bg-[#ff5b69] text-white'
                              : 'bg-[#0d0e12] border border-[#272b36] text-[#687082]'
                          }`}
                        >
                          <Save className="w-3.5 h-3.5" />
                          {savingEdit ? 'Saving...' : hasUnsavedChanges ? 'Save Changes' : 'Saved'}
                        </button>
                        <button
                          onClick={() =>
                            triggerDownload(
                              new Blob([draftText], { type: 'text/plain' }),
                              selected.fileName
                            )
                          }
                          className="min-h-[38px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Download
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="rounded-xl bg-[#0d0e12] border border-[#272b36] p-3 space-y-1.5">
                    <div className="font-semibold text-[#f2f4f8]">Detected Hooks</div>
                    <p className="font-mono text-[#939aab] leading-relaxed">
                      {selected.detectedHooks.length > 0
                        ? selected.detectedHooks.join(', ')
                        : 'None detected'}
                    </p>
                  </div>
                  <div className="rounded-xl bg-[#0d0e12] border border-[#272b36] p-3 space-y-1.5">
                    <div className="font-semibold text-[#f2f4f8]">Detected Effects</div>
                    <p className="font-mono text-[#939aab] leading-relaxed">
                      {selected.detectedEffects.length > 0
                        ? selected.detectedEffects.join(', ')
                        : selected.source === 'chart'
                          ? 'Referenced by chart (attach script file to run)'
                          : 'None detected'}
                    </p>
                  </div>
                  {selected.detectedEvents.length > 0 && (
                    <div className="rounded-xl bg-[#0d0e12] border border-[#272b36] p-3 space-y-1.5">
                      <div className="font-semibold text-[#f59e0b]">Linked Events</div>
                      <p className="font-mono text-[#939aab] leading-relaxed">
                        {selected.detectedEvents.join(', ')}
                      </p>
                    </div>
                  )}
                  {selected.detectedNoteTypes.length > 0 && (
                    <div className="rounded-xl bg-[#0d0e12] border border-[#272b36] p-3 space-y-1.5">
                      <div className="font-semibold text-[#06b6d4]">Linked Note Types</div>
                      <p className="font-mono text-[#939aab] leading-relaxed">
                        {selected.detectedNoteTypes.join(', ')}
                      </p>
                    </div>
                  )}
                </div>

                {selected.assetId ? (
                  <div className="rounded-xl bg-[#0d0e12] border border-[#272b36] overflow-hidden">
                    <div className="px-3 py-2 border-b border-[#272b36] flex items-center justify-between text-[11px] font-mono text-[#939aab]">
                      <span>
                        {selected.kind === 'lua'
                          ? 'Lua 5.3 Psych Runtime · Live Editable Source'
                          : 'HScript Source · Editable'}
                      </span>
                      <span>{draftText.split('\n').length} lines</span>
                    </div>
                    {loadingText ? (
                      <div className="p-4 text-xs font-mono text-[#939aab]">
                        Loading script source...
                      </div>
                    ) : (
                      <textarea
                        value={draftText}
                        onChange={(e) => setDraftText(e.target.value)}
                        spellCheck={false}
                        className="w-full h-80 p-3 bg-[#0d0e12] text-xs font-mono text-[#d8deea] leading-relaxed resize-y focus:outline-none"
                      />
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-[#939aab]">
                    This script was detected from a chart file reference. Import or create the matching{' '}
                    <span className="font-mono text-[#f2f4f8]">{selected.fileName}</span> file to run and edit its code.
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
