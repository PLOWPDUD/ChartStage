import React, { useEffect, useRef, useState } from 'react';
import { FileCode2, Trash2, Upload, Download } from 'lucide-react';
import { ScriptRecord } from '../types/fnf';
import { parseScriptFile } from '../lib/scriptParser';
import { getAsset, saveAsset } from '../lib/storage';
import { triggerDownload } from '../lib/modArchive';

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

export const ScriptsPanel: React.FC<ScriptsPanelProps> = ({
  modId,
  scripts,
  onSaveScripts,
  onToast,
}) => {
  const [filter, setFilter] = useState<'all' | 'file' | 'chart'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(scripts[0]?.id || null);
  const [sourceText, setSourceText] = useState<string | null>(null);
  const [loadingText, setLoadingText] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const filtered = scripts.filter((sc) => {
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
      return;
    }
    setLoadingText(true);
    getAsset(selected.assetId)
      .then(async (asset) => {
        if (cancelled) return;
        setSourceText(asset ? await asset.blob.text() : null);
      })
      .catch(() => {
        if (!cancelled) setSourceText(null);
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
      if (!/\.(lua|hx|hxs|hxc)$/i.test(file.name)) continue;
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
      onToast('Select a .lua, .hx, .hxs, or .hxc script file.', 'error');
      return;
    }
    const next = [...added, ...scripts];
    onSaveScripts(next);
    setSelectedId(added[0].id);
    onToast(`Imported ${added.length} script file${added.length === 1 ? '' : 's'}.`);
  };

  const handleDelete = (id: string) => {
    onSaveScripts(scripts.filter((s) => s.id !== id));
    onToast('Removed script entry.');
  };

  const fileCount = scripts.filter((s) => s.source !== 'chart').length;
  const chartCount = scripts.filter((s) => s.source === 'chart').length;

  return (
    <div className="space-y-5">
      <input
        ref={fileInputRef}
        type="file"
        accept=".lua,.hx,.hxs,.hxc"
        multiple
        className="hidden"
        onChange={(e) => {
          handleUploadScripts(e.target.files);
          e.target.value = '';
        }}
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold tracking-tight">Scripts</h2>
          <p className="text-sm text-[#939aab] mt-0.5">
            Automatically detects `.lua` / `.hx` script files and script references inside chart JSONs.
          </p>
        </div>
        <button
          onClick={() => fileInputRef.current?.click()}
          className="min-h-[44px] px-4 py-2 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-sm font-semibold flex items-center gap-2 whitespace-nowrap shrink-0"
        >
          <Upload className="w-4 h-4" />
          Import Script
        </button>
      </div>

      {scripts.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#373c4b] bg-[#15171e]/60 px-6 py-14 text-center">
          <p className="font-display text-lg font-semibold">No scripts detected yet</p>
          <p className="text-sm text-[#939aab] mt-1 max-w-md mx-auto">
            Import a mod folder/ZIP containing Lua or HScript files, or add a script file directly to inspect its hooks, events, and note types.
          </p>
          <button
            onClick={() => fileInputRef.current?.click()}
            className="mt-5 min-h-[44px] px-4 py-2 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-sm font-medium inline-flex items-center gap-2"
          >
            <Upload className="w-4 h-4" />
            Import Script File
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#15171e] border border-[#272b36]">
            {(
              [
                { id: 'all', label: `All (${scripts.length})` },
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
            <div className="lg:col-span-4 space-y-2 max-h-[520px] overflow-y-auto pr-1">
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
                    selectedId === sc.id
                      ? 'bg-[#1c1f29] border-[#ff4655]'
                      : 'bg-[#15171e] border-[#272b36] hover:border-[#373c4b]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-sm font-semibold truncate">
                      <FileCode2
                        className={`w-3.5 h-3.5 shrink-0 ${
                          sc.source === 'chart' ? 'text-[#f59e0b]' : 'text-[#06b6d4]'
                        }`}
                      />
                      <span className="truncate">{sc.fileName}</span>
                    </div>
                    <div className="text-[11px] text-[#939aab] font-mono mt-0.5 truncate">
                      {SCOPE_LABELS[sc.scope]}
                      {sc.songSlug ? ` · ${sc.songSlug}` : ''} ·{' '}
                      {sc.kind === 'chart-ref' ? 'Chart Ref' : sc.kind.toUpperCase()}
                    </div>
                  </div>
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
              ))}
            </div>

            {selected && (
              <div className="lg:col-span-8 rounded-2xl border border-[#272b36] bg-[#15171e] p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#272b36] pb-3">
                  <div className="min-w-0">
                    <h3 className="font-display text-base font-bold truncate">{selected.fileName}</h3>
                    <p className="text-xs font-mono text-[#939aab] truncate mt-0.5">
                      {selected.path}
                    </p>
                  </div>
                  {selected.assetId && sourceText !== null && (
                    <button
                      onClick={() =>
                        triggerDownload(
                          new Blob([sourceText], { type: 'text/plain' }),
                          selected.fileName
                        )
                      }
                      className="min-h-[36px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download
                    </button>
                  )}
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
                          ? 'Referenced by chart (attach script file to inspect)'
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
                    <div className="px-3 py-2 border-b border-[#272b36] text-[11px] font-mono text-[#939aab]">
                      Source Preview (read-only · never executed directly)
                    </div>
                    <pre className="p-3 text-xs font-mono text-[#c7cdd9] overflow-x-auto max-h-72 leading-relaxed">
                      {loadingText
                        ? 'Loading script source...'
                        : sourceText || '(Empty script file)'}
                    </pre>
                  </div>
                ) : (
                  <p className="text-xs text-[#939aab]">
                    This script was detected from a chart file reference. Import the matching{' '}
                    <span className="font-mono text-[#f2f4f8]">{selected.fileName}</span> file to
                    inspect its full hooks, effects, and source code.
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
