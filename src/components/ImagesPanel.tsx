import React, { useEffect, useRef, useState } from 'react';
import { FolderOpen, Image as ImageIcon, Trash2, Upload } from 'lucide-react';
import { ModImageRecord } from '../types/fnf';
import { makeId } from '../lib/fnfParser';
import { importImagesFromFolder } from '../lib/modArchive';
import { getAssetObjectUrl, saveAsset } from '../lib/storage';

interface ImagesPanelProps {
  modId: string;
  images: ModImageRecord[];
  onSaveImages: (next: ModImageRecord[]) => void;
  onToast: (message: string, tone?: 'ok' | 'error') => void;
}

export const ImagesPanel: React.FC<ImagesPanelProps> = ({
  modId,
  images,
  onSaveImages,
  onToast,
}) => {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all(
      images.map(async (img) => {
        const url = await getAssetObjectUrl(img.assetId);
        return [img.id, url] as const;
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
  }, [images]);

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const byKey = new Map<string, ModImageRecord>();
    for (const img of images) byKey.set(img.name.toLowerCase(), img);

    let added = 0;
    for (const file of Array.from(fileList)) {
      if (!/\.(png|jpg|jpeg|webp|gif)$/i.test(file.name) && !file.type.startsWith('image/')) {
        continue;
      }
      const saved = await saveAsset(modId, file, file.name, file.type || 'image/png');
      const nameNoExt = file.name.replace(/\.(png|jpg|jpeg|webp|gif)$/i, '');
      const key = nameNoExt.toLowerCase();
      byKey.set(key, {
        id: byKey.get(key)?.id || makeId('img'),
        name: nameNoExt,
        fileName: file.name,
        path: `images/${file.name}`,
        assetId: saved.id,
        updatedAt: Date.now(),
      });
      added += 1;
    }

    if (added === 0) {
      onToast('Select PNG, JPG, WebP, or GIF image files.', 'error');
      return;
    }
    onSaveImages(Array.from(byKey.values()));
    onToast(`Added ${added} image${added === 1 ? '' : 's'} to images/.`);
  };

  const handleImportFolder = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    try {
      const { nextImages, addedCount, updatedCount } = await importImagesFromFolder(
        modId,
        fileList,
        images
      );
      if (addedCount === 0 && updatedCount === 0) {
        onToast('No popup/event images found in that images/ folder.', 'error');
        return;
      }
      onSaveImages(nextImages);
      const parts: string[] = [];
      if (addedCount > 0) parts.push(`${addedCount} added`);
      if (updatedCount > 0) parts.push(`${updatedCount} updated`);
      onToast(`Detected images from folder (${parts.join(', ')}).`);
    } catch {
      onToast('Could not read selected folder.', 'error');
    }
  };

  const deleteImage = (id: string) => {
    onSaveImages(images.filter((img) => img.id !== id));
    onToast('Image removed.');
  };

  return (
    <div className="space-y-5">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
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
          <h2 className="font-display text-xl font-bold tracking-tight">Images Folder</h2>
          <p className="text-sm text-[#939aab] mt-0.5">
            Images detected in <span className="font-mono text-[#f2f4f8]">images/</span> for{' '}
            <span className="font-mono text-[#f59e0b]">Image Popup</span> /{' '}
            <span className="font-mono text-[#f59e0b]">imagepopup</span> chart events.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => folderInputRef.current?.click()}
            className="min-h-[42px] px-4 py-2 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap"
          >
            <FolderOpen className="w-4 h-4 text-[#06b6d4]" />
            Scan Images Folder
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[42px] px-4 py-2 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap"
          >
            <Upload className="w-4 h-4" />
            Upload Images
          </button>
        </div>
      </div>

      {images.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#373c4b] bg-[#15171e]/60 px-6 py-12 text-center space-y-3">
          <ImageIcon className="w-8 h-8 text-[#687082] mx-auto" />
          <div>
            <p className="font-display text-base font-semibold">No popup images detected yet</p>
            <p className="text-sm text-[#939aab] mt-1 max-w-md mx-auto">
              Scan your mod&apos;s <span className="font-mono">images/</span> folder or upload PNG/JPG/WebP assets to trigger them with <span className="font-mono">Image Popup</span> events.
            </p>
          </div>
          <div className="pt-2 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={() => folderInputRef.current?.click()}
              className="min-h-[40px] px-4 rounded-lg bg-[#1c1f29] hover:bg-[#252936] border border-[#272b36] text-xs font-medium inline-flex items-center gap-2"
            >
              <FolderOpen className="w-4 h-4 text-[#06b6d4]" />
              Scan Images Folder
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[40px] px-4 rounded-lg bg-[#ff4655] hover:bg-[#ff5b69] text-white text-xs font-semibold inline-flex items-center gap-2"
            >
              <Upload className="w-4 h-4" />
              Upload Images
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
          {images.map((img) => (
            <div
              key={img.id}
              className="rounded-2xl border border-[#272b36] bg-[#15171e] overflow-hidden flex flex-col"
            >
              <div className="aspect-[16/10] bg-[#090a0e] border-b border-[#272b36] flex items-center justify-center p-2 overflow-hidden">
                {urls[img.id] ? (
                  <img
                    src={urls[img.id]}
                    alt={img.name}
                    className="max-w-full max-h-full object-contain"
                  />
                ) : (
                  <ImageIcon className="w-6 h-6 text-[#687082]" />
                )}
              </div>
              <div className="p-3 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-mono font-semibold text-[#f2f4f8] truncate" title={img.name}>
                    {img.name}
                  </div>
                  <div className="text-[11px] font-mono text-[#939aab] truncate mt-0.5" title={img.path}>
                    {img.path}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => deleteImage(img.id)}
                  aria-label={`Remove ${img.name}`}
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
