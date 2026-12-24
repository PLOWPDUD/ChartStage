import React, { useState } from 'react';
import { NOTE_LABELS, NoteLane, PlayerSettings, TouchControlsMode } from '../types/fnf';
import { DEFAULT_SETTINGS } from '../lib/storage';

interface SettingsViewProps {
  settings: PlayerSettings;
  onUpdateSettings: (patch: Partial<PlayerSettings>) => void;
  onToast: (message: string, tone?: 'ok' | 'error') => void;
}

function formatKeyCode(code: string): string {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Arrow')) return code.slice(5);
  return code;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  onUpdateSettings,
  onToast,
}) => {
  const [listeningLane, setListeningLane] = useState<NoteLane | null>(null);

  const startRemap = (lane: NoteLane) => {
    setListeningLane(lane);
    const handler = (e: KeyboardEvent) => {
      e.preventDefault();
      if (e.code === 'Escape') {
        setListeningLane(null);
        window.removeEventListener('keydown', handler);
        return;
      }
      const next: [string, string, string, string] = [...settings.keybinds];
      next[lane] = e.code;
      onUpdateSettings({ keybinds: next });
      setListeningLane(null);
      window.removeEventListener('keydown', handler);
      onToast(`${NOTE_LABELS[lane]} bound to ${formatKeyCode(e.code)}`);
    };
    window.addEventListener('keydown', handler);
  };

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8 pb-24 md:pb-12">
      <div className="border-b border-[#272b36] pb-4 flex items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight">Settings</h1>
          <p className="text-sm text-[#939aab] mt-1">
            Gameplay preferences, audio sync, keyboard bindings, and mobile touch controls.
          </p>
        </div>
        <button
          onClick={() => {
            onUpdateSettings(DEFAULT_SETTINGS);
            onToast('Settings reset to defaults.');
          }}
          className="min-h-[40px] px-3 rounded-lg bg-[#15171e] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium text-[#939aab] hover:text-[#f2f4f8] whitespace-nowrap"
        >
          Reset Defaults
        </button>
      </div>

      {/* Gameplay */}
      <section className="space-y-4">
        <h2 className="font-display text-lg font-semibold">Gameplay</h2>
        <div className="rounded-2xl border border-[#272b36] bg-[#15171e] divide-y divide-[#272b36]">
          {[
            {
              key: 'downscroll' as const,
              title: 'Downscroll',
              desc: 'Arrows scroll downward to receptors at the bottom.',
            },
            {
              key: 'middlescroll' as const,
              title: 'Middlescroll',
              desc: 'Center your note highway and hide opponent arrows.',
            },
            {
              key: 'ghostTapping' as const,
              title: 'Ghost Tapping',
              desc: 'Allow tapping empty space without counting a miss.',
            },
            {
              key: 'botplay' as const,
              title: 'Botplay Preview',
              desc: 'Auto-hit every note to preview charts and animations.',
            },
            {
              key: 'hitsounds' as const,
              title: 'Hitsounds',
              desc: 'Play a subtle tick sound on note hits.',
            },
          ].map((item) => (
            <label
              key={item.key}
              className="flex items-center justify-between gap-4 px-5 py-4 cursor-pointer"
            >
              <div>
                <div className="text-sm font-medium">{item.title}</div>
                <div className="text-xs text-[#939aab] mt-0.5">{item.desc}</div>
              </div>
              <input
                type="checkbox"
                checked={settings[item.key]}
                onChange={(e) => onUpdateSettings({ [item.key]: e.target.checked })}
                className="w-5 h-5 accent-[#ff4655] shrink-0"
              />
            </label>
          ))}
        </div>
      </section>

      {/* Audio & Sync */}
      <section className="space-y-4">
        <h2 className="font-display text-lg font-semibold">Audio &amp; Timing</h2>
        <div className="rounded-2xl border border-[#272b36] bg-[#15171e] p-5 space-y-5">
          <label className="block">
            <span className="flex justify-between text-sm font-medium">
              <span>Audio Offset</span>
              <span className="font-mono tabular-nums text-[#ff4655]">
                {settings.audioOffsetMs > 0 ? `+${settings.audioOffsetMs}` : settings.audioOffsetMs} ms
              </span>
            </span>
            <input
              type="range"
              min={-250}
              max={250}
              step={5}
              value={settings.audioOffsetMs}
              onChange={(e) => onUpdateSettings({ audioOffsetMs: Number(e.target.value) })}
              className="mt-2.5 w-full accent-[#ff4655]"
            />
          </label>

          <label className="block">
            <span className="flex justify-between text-sm font-medium">
              <span>Instrumental Volume</span>
              <span className="font-mono tabular-nums text-[#939aab]">
                {Math.round(settings.instVolume * 100)}%
              </span>
            </span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={settings.instVolume}
              onChange={(e) => onUpdateSettings({ instVolume: Number(e.target.value) })}
              className="mt-2.5 w-full accent-[#ff4655]"
            />
          </label>

          <label className="block">
            <span className="flex justify-between text-sm font-medium">
              <span>Voices Volume</span>
              <span className="font-mono tabular-nums text-[#939aab]">
                {Math.round(settings.voicesVolume * 100)}%
              </span>
            </span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={settings.voicesVolume}
              onChange={(e) => onUpdateSettings({ voicesVolume: Number(e.target.value) })}
              className="mt-2.5 w-full accent-[#ff4655]"
            />
          </label>
        </div>
      </section>

      {/* Mobile Touch Controls */}
      <section className="space-y-4">
        <h2 className="font-display text-lg font-semibold">Mobile Touch Pads</h2>
        <div className="grid grid-cols-3 gap-2 p-1.5 rounded-xl bg-[#15171e] border border-[#272b36]">
          {(
            [
              { id: 'auto', label: 'Auto Detect' },
              { id: 'always', label: 'Always Show' },
              { id: 'off', label: 'Off' },
            ] as Array<{ id: TouchControlsMode; label: string }>
          ).map((opt) => (
            <button
              key={opt.id}
              onClick={() => onUpdateSettings({ touchControls: opt.id })}
              className={`min-h-[44px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                settings.touchControls === opt.id
                  ? 'bg-[#1c1f29] text-[#f2f4f8]'
                  : 'text-[#939aab] hover:text-[#f2f4f8]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </section>

      {/* Keybinds */}
      <section className="space-y-4">
        <h2 className="font-display text-lg font-semibold">Keyboard Bindings</h2>
        <p className="text-xs text-[#939aab]">
          Arrow keys always work as secondary bindings. Tap any lane below to rebind your primary key.
        </p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {([0, 1, 2, 3] as NoteLane[]).map((lane) => (
            <button
              key={lane}
              onClick={() => startRemap(lane)}
              className={`min-h-[76px] p-3 rounded-xl border text-center transition-colors ${
                listeningLane === lane
                  ? 'bg-[#ff4655]/15 border-[#ff4655]'
                  : 'bg-[#15171e] border-[#272b36] hover:border-[#373c4b]'
              }`}
            >
              <div className="text-xs text-[#939aab]">{NOTE_LABELS[lane]}</div>
              <div className="font-mono text-lg font-semibold mt-1">
                {listeningLane === lane ? 'Press key...' : formatKeyCode(settings.keybinds[lane])}
              </div>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
};
