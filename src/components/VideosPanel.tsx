import React, { useEffect, useRef, useState } from 'react';
import { Film, FolderOpen, Trash2, Upload } from 'lucide-react';
import { ModVideoRecord } from '../types/fnf';
import { makeId } from '../lib/fnfParser';
import { importVideosFromFolder } from '../lib/modArchive';
import { getAssetObjectUrl, saveAsset } from '../lib/storage';

interface VideosPanelProps {
  modId: string;
  videos: ModVideoRecord[];
  onSaveVideos: (next: ModVideoRecord[]) => void;
  onToast: (message: string, tone?: 'ok' | 'error') => void;
}

export const VideosPanel: React.FC<VideosPanelProps> = ({
  modId,
  videos,
  onSaveVideos,
  onToast,
}) => {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all(
      videos.map(async (vid) => {
        const url = await getAssetObjectUrl(vid.assetId);
        return [vid.id, url] as const;
      })
    ).then((entries) => {
      if (cancelled) return;
      const next: Record<string, string> = {};
      for (const [id, url] of entries) {
        if (url) next[id] = url;
      }
      setUrls(next);
    });
    return () => {
      cancelled = true;
    };
  }, [videos]);

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const byKey = new Map<string, ModVideoRecord>();
    for (const vid of videos) byKey.set(vid.name.toLowerCase(), vid);

    let added = 0;
    for (const file of Array.from(fileList)) {
      if (!/\.(mp4|m4v|webm|mov)$/i.test(file.name) && !file.type.startsWith('video/')) {
        continue;
      }
      const saved = await saveAsset(modId, file, file.name, file.type || 'video/mp4');
      const nameNoExt = file.name.replace(/\.(mp4|m4v|webm|mov)$/i, '');
      const key = nameNoExt.toLowerCase();
      byKey.set(key, {
        id: byKey.get(key)?.id || makeId('vid'),
        name: nameNoExt,
        fileName: file.name,
        path: `videos/${file.name}`,
        assetId: saved.id,
        updatedAt: Date.now(),
      });
      added += 1;
    }

    if (added === 0) {
      onToast('Select MP4, WebM, or MOV video files.', 'error');
      return;
    }
    onSaveVideos(Array.from(byKey.values()));
    onToast(`Added ${added} cutscene video${added === 1 ? '' : 's'} to videos/.`);
  };

  const handleImportFolder = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    try {
      const { nextVideos, addedCount, updatedCount } = await importVideosFromFolder(
        modId,
        fileList,
        videos
      );
      if (addedCount === 0 && updatedCount === 0) {
        onToast('No MP4/WebM cutscene videos found in that folder.', 'error');
        return;
      }
      onSaveVideos(nextVideos);
      const parts: string[] = [];
      if (addedCount > 0) parts.push(`${addedCount} added`);
      if (updatedCount > 0) parts.push(`${updatedCount} updated`);
      onToast(`Detected cutscene videos from folder (${parts.join(', ')}).`);
    } catch {
      onToast('Could not read selected folder.', 'error');
    }
  };

  const deleteVideo = (id: string) => {
    onSaveVideos(videos.filter((vid) => vid.id !== id));
    onToast('Video removed.');
  };

  return (
    <div className="space-y-5">
      <input
        ref={fileInputRef}
        type="file"
        accept="video/mp4,video/webm,video/quicktime,.mp4,.m4v,.webm,.mov"
        multiple
        className="hidden"
        onChange={(e) => {
          handleUploadFiles(e.target.files);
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
          <h2 className="font-display text-xl font-bold tracking-tight">Videos Folder</h2>
          <p className="text-sm text-[#939aab] mt-0.5">
            Cutscenes in <span className="font-mono text-[#f2f4f8]">videos/</span> triggered by song{' '}
            <span className="font-mono text-[#06b6d4]">.lua</span> scripts calling{' '}
            <span className="font-mono text-[#f59e0b]">startVideo(&apos;name&apos;)</span>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => folderInputRef.current?.click()}
            className="min-h-[42px] px-4 py-2 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap"
          >
            <FolderOpen className="w-4 h-4 text-[#06b6d4]" />
            Scan Videos Folder
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[42px] px-4 py-2 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap"
          >
            <Upload className="w-4 h-4" />
            Upload MP4
          </button>
        </div>
      </div>

      {videos.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#373c4b] bg-[#15171e]/60 px-6 py-12 text-center space-y-3">
          <Film className="w-8 h-8 text-[#687082] mx-auto" />
          <div>
            <p className="font-display text-base font-semibold">No cutscene videos detected yet</p>
            <p className="text-sm text-[#939aab] mt-1 max-w-md mx-auto">
              Scan your mod&apos;s <span className="font-mono">videos/</span> folder or upload <span className="font-mono">.mp4</span> cutscenes to play them automatically with cutscene Lua scripts.
            </p>
          </div>
          <div className="pt-2 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={() => folderInputRef.current?.click()}
              className="min-h-[40px] px-4 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-medium inline-flex items-center gap-2"
            >
              <FolderOpen className="w-4 h-4 text-[#06b6d4]" />
              Scan Videos Folder
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[40px] px-4 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs font-semibold inline-flex items-center gap-2"
            >
              <Upload className="w-4 h-4" />
              Upload MP4
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {videos.map((vid) => (
            <div
              key={vid.id}
              className="rounded-2xl border border-[#272b36] bg-[#15171e] overflow-hidden flex flex-col"
            >
              <div className="aspect-video bg-[#090a0e] border-b border-[#272b36] flex items-center justify-center overflow-hidden">
                {urls[vid.id] ? (
                  <video
                    src={urls[vid.id]}
                    controls
                    preload="metadata"
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <Film className="w-6 h-6 text-[#687082]" />
                )}
              </div>
              <div className="p-3 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-mono font-semibold text-[#f2f4f8] truncate" title={vid.name}>
                    {vid.name}
                  </div>
                  <div className="text-[11px] font-mono text-[#939aab] truncate mt-0.5" title={vid.path}>
                    {vid.path}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => deleteVideo(vid.id)}
                  aria-label={`Remove ${vid.name}`}
                  className="p-1.5 rounded-lg text-[#939aab] hover:text-[#f43f5e] hover:bg-[#1c1f29] shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
