import React, { useState } from 'react';
import { Plus, Trash2, MessageSquare, Download, Upload, ArrowUp, ArrowDown, Play } from 'lucide-react';
import { DialogueConfig, DialogueLine, SongRecord } from '../types/fnf';
import { makeId } from '../lib/fnfParser';
import { slugifySimple } from '../lib/scriptParser';
import { triggerDownload } from '../lib/modArchive';
import { saveAsset } from '../lib/storage';

interface DialogueStudioProps {
  modId: string;
  songs: SongRecord[];
  dialogues: DialogueConfig[];
  onSaveDialogues: (next: DialogueConfig[]) => void;
  onToast: (message: string, tone?: 'ok' | 'error') => void;
}

export const DialogueStudio: React.FC<DialogueStudioProps> = ({
  modId,
  songs,
  dialogues,
  onSaveDialogues,
  onToast,
}) => {
  const [selectedSongId, setSelectedSongId] = useState<string>(songs[0]?.id || '');
  const [previewLineIdx, setPreviewLineIdx] = useState<number>(0);
  const [isPlayingPreview, setIsPlayingPreview] = useState<boolean>(false);

  const activeSong = songs.find((s) => s.id === selectedSongId) || songs[0] || null;
  const songSlug = activeSong ? slugifySimple(activeSong.title) : 'song';

  const activeDialogue =
    dialogues.find((d) => d.songId === activeSong?.id) || {
      id: makeId('dlg'),
      songId: activeSong?.id || '',
      songSlug,
      enabled: true,
      boxType: 'normal' as const,
      lines: [
        {
          id: makeId('line'),
          portrait: 'dad',
          expression: 'talk',
          text: 'So, you think you can defeat me in a rhythm battle?',
          boxState: 'normal',
        },
        {
          id: makeId('line'),
          portrait: 'bf',
          expression: 'bf',
          text: 'Beep bop boop skdoo bep!',
          boxState: 'normal',
        },
      ],
      updatedAt: Date.now(),
    };

  const updateActiveDialogue = (patch: Partial<DialogueConfig>) => {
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
  };

  const addLine = () => {
    const newLine: DialogueLine = {
      id: makeId('line'),
      portrait: 'dad',
      expression: 'talk',
      text: 'New dialogue line here...',
      boxState: 'normal',
    };
    updateActiveDialogue({ lines: [...activeDialogue.lines, newLine] });
  };

  const updateLine = (lineId: string, patch: Partial<DialogueLine>) => {
    const nextLines = activeDialogue.lines.map((l) => (l.id === lineId ? { ...l, ...patch } : l));
    updateActiveDialogue({ lines: nextLines });
  };

  const removeLine = (lineId: string) => {
    const nextLines = activeDialogue.lines.filter((l) => l.id !== lineId);
    updateActiveDialogue({ lines: nextLines });
  };

  const moveLine = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= activeDialogue.lines.length) return;
    const lines = [...activeDialogue.lines];
    const temp = lines[index];
    lines[index] = lines[target];
    lines[target] = temp;
    updateActiveDialogue({ lines });
  };

  const handleExportJson = async () => {
    if (!activeSong) return;
    const payload = {
      dialogue: activeDialogue.lines.map((l) => ({
        portrait: l.portrait,
        expression: l.expression,
        text: l.text,
        boxState: l.boxState || 'normal',
      })),
      boxType: activeDialogue.boxType,
    };
    const json = JSON.stringify(payload, null, 2);
    const fileName = `${songSlug}-dialogue.json`;
    triggerDownload(new Blob([json], { type: 'application/json' }), fileName);
    onToast(`Exported ${fileName}`);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold tracking-tight">Story Mode Dialogue &amp; Cutscenes</h2>
          <p className="text-sm text-[#939aab] mt-0.5">
            Create interactive dialogue boxes and story cutscenes that play before your songs.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={handleExportJson}
            className="min-h-[40px] px-3.5 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-medium flex items-center gap-1.5"
          >
            <Download className="w-4 h-4 text-[#06b6d4]" />
            Export dialogue.json
          </button>
        </div>
      </div>

      {songs.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#373c4b] bg-[#15171e]/60 px-6 py-14 text-center">
          <p className="font-display text-lg font-semibold">No songs available</p>
          <p className="text-sm text-[#939aab] mt-1">Add a song to your mod first before editing dialogue.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Song selector sidebar */}
          <div className="lg:col-span-3 space-y-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#939aab] px-1">Select Song</span>
            {songs.map((s) => {
              const hasDlg = dialogues.some((d) => d.songId === s.id && d.lines.length > 0);
              return (
                <div
                  key={s.id}
                  onClick={() => setSelectedSongId(s.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') setSelectedSongId(s.id);
                  }}
                  className={`p-3.5 rounded-xl border cursor-pointer flex items-center justify-between gap-2 ${
                    activeSong?.id === s.id
                      ? 'bg-[#1c1f29] border-[#ff4655]'
                      : 'bg-[#15171e] border-[#272b36] hover:border-[#373c4b]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate">{s.title}</div>
                    <div className="text-xs text-[#939aab] mt-0.5 truncate">
                      {hasDlg ? 'Has dialogue' : 'No dialogue'} · {s.difficulty}
                    </div>
                  </div>
                  <MessageSquare className={`w-4 h-4 shrink-0 ${hasDlg ? 'text-[#ff4655]' : 'text-[#687082]'}`} />
                </div>
              );
            })}
          </div>

          {/* Dialogue Editor Main Panel */}
          {activeSong && (
            <div className="lg:col-span-9 space-y-5">
              <div className="rounded-2xl border border-[#272b36] bg-[#15171e] p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#272b36]">
                  <div className="flex items-center gap-3">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={activeDialogue.enabled}
                        onChange={(e) => updateActiveDialogue({ enabled: e.target.checked })}
                        className="rounded border-[#272b36] bg-[#0d0e12] text-[#ff4655] focus:ring-0 w-4 h-4"
                      />
                      <span className="text-sm font-semibold">Enable Story Dialogue for {activeSong.title}</span>
                    </label>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-[#939aab]">Box Style:</span>
                    <select
                      value={activeDialogue.boxType}
                      onChange={(e) => updateActiveDialogue({ boxType: e.target.value as 'normal' | 'pixel' })}
                      className="px-3 py-1.5 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs"
                    >
                      <option value="normal">Standard (FNF)</option>
                      <option value="pixel">Pixel (Week 6)</option>
                    </select>
                  </div>
                </div>

                {/* Live Preview Box */}
                {activeDialogue.enabled && activeDialogue.lines.length > 0 && (
                  <div className="relative rounded-xl border border-[#272b36] bg-[#0d0e12] p-5 overflow-hidden shadow-lg">
                    <div className="absolute top-2 right-2 flex items-center gap-1.5">
                      <span className="text-[10px] font-mono text-[#939aab]">
                        Line {Math.min(previewLineIdx + 1, activeDialogue.lines.length)} of {activeDialogue.lines.length}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setPreviewLineIdx((idx) => (idx + 1) % activeDialogue.lines.length)
                        }
                        className="px-2 py-1 rounded bg-[#1c1f29] hover:bg-[#252936] text-[11px] font-medium"
                      >
                        Next Line &gt;
                      </button>
                    </div>

                    <div className="flex items-start gap-4 pt-2">
                      <div className="w-16 h-16 rounded-xl border border-[#373c4b] bg-[#1c1f29] flex items-center justify-center shrink-0">
                        <span className="font-display font-bold text-xs uppercase text-[#ff4655]">
                          {activeDialogue.lines[previewLineIdx]?.portrait || 'Dad'}
                        </span>
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="text-xs font-semibold text-[#06b6d4] uppercase tracking-wider">
                          {activeDialogue.lines[previewLineIdx]?.portrait || 'Character'}
                        </div>
                        <p className="text-sm text-[#f2f4f8] font-medium">
                          {activeDialogue.lines[previewLineIdx]?.text || '...'}
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                {/* Dialogue Lines List */}
                <div className="space-y-3 pt-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-[#939aab]">
                      Dialogue Lines ({activeDialogue.lines.length})
                    </span>
                    <button
                      onClick={addLine}
                      className="min-h-[36px] px-3 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs font-semibold flex items-center gap-1.5"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Line
                    </button>
                  </div>

                  {activeDialogue.lines.map((line, idx) => (
                    <div
                      key={line.id}
                      className="rounded-xl border border-[#272b36] bg-[#0d0e12] p-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-mono text-[#687082]">#{idx + 1}</span>
                          <select
                            value={line.portrait}
                            onChange={(e) => updateLine(line.id, { portrait: e.target.value })}
                            className="px-2.5 py-1.5 rounded-lg bg-[#15171e] border border-[#272b36] text-xs font-medium"
                          >
                            <option value="dad">Opponent (Dad)</option>
                            <option value="bf">Boyfriend (BF)</option>
                            <option value="gf">Girlfriend (GF)</option>
                            <option value="senpai">Senpai</option>
                            <option value="spirit">Spirit</option>
                          </select>
                          <input
                            type="text"
                            value={line.expression}
                            onChange={(e) => updateLine(line.id, { expression: e.target.value })}
                            placeholder="Expression (e.g. talk, angry)"
                            className="px-2.5 py-1.5 rounded-lg bg-[#15171e] border border-[#272b36] text-xs w-36"
                          />
                        </div>

                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => moveLine(idx, -1)}
                            disabled={idx === 0}
                            aria-label="Move line up"
                            className="p-1.5 rounded bg-[#15171e] hover:bg-[#1c1f29] text-[#939aab] disabled:opacity-30"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveLine(idx, 1)}
                            disabled={idx === activeDialogue.lines.length - 1}
                            aria-label="Move line down"
                            className="p-1.5 rounded bg-[#15171e] hover:bg-[#1c1f29] text-[#939aab] disabled:opacity-30"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeLine(line.id)}
                            aria-label="Delete line"
                            className="p-1.5 rounded bg-[#15171e] hover:bg-[#1c1f29] text-[#f43f5e]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <textarea
                        value={line.text}
                        onChange={(e) => updateLine(line.id, { text: e.target.value })}
                        rows={2}
                        placeholder="Dialogue text spoken by character..."
                        className="w-full rounded-lg bg-[#15171e] border border-[#272b36] p-2.5 text-sm text-[#f2f4f8] focus:outline-none focus:border-[#ff4655]"
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
