import React, { useEffect, useRef, useState } from 'react';
import {
  Database,
  Download,
  Eye,
  Gamepad2,
  Keyboard,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Upload,
  Volume2,
} from 'lucide-react';
import {
  NOTE_COLORS,
  NOTE_LABELS,
  NoteLane,
  PerformanceMode,
  PlayerSettings,
  TouchControlsMode,
  TouchPadSize,
  WaveformSource,
} from '../types/fnf';
import { clearPersonalBests, DEFAULT_SETTINGS, loadPersonalBests } from '../lib/storage';

interface SettingsViewProps {
  settings: PlayerSettings;
  onUpdateSettings: (patch: Partial<PlayerSettings>) => void;
  onToast: (message: string, tone?: 'ok' | 'error') => void;
}

type SettingsTab = 'all' | 'gameplay' | 'visuals' | 'audio' | 'controls' | 'editor' | 'data';

const TABS: Array<{ id: SettingsTab; label: string; icon: React.FC<{ className?: string }> }> = [
  { id: 'all', label: 'All', icon: SlidersHorizontal },
  { id: 'gameplay', label: 'Gameplay', icon: Gamepad2 },
  { id: 'visuals', label: 'Visuals', icon: Eye },
  { id: 'audio', label: 'Audio', icon: Volume2 },
  { id: 'controls', label: 'Controls', icon: Keyboard },
  { id: 'editor', label: 'Editor', icon: SlidersHorizontal },
  { id: 'data', label: 'Data', icon: Database },
];

const KEYBIND_PRESETS: Array<{
  id: string;
  label: string;
  primary: [string, string, string, string];
  alt: [string, string, string, string];
}> = [
  {
    id: 'wasd',
    label: 'ASWD + Arrows',
    primary: ['KeyA', 'KeyS', 'KeyW', 'KeyD'],
    alt: ['ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowRight'],
  },
  {
    id: 'dfjk',
    label: 'DFJK + Arrows',
    primary: ['KeyD', 'KeyF', 'KeyJ', 'KeyK'],
    alt: ['ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowRight'],
  },
  {
    id: 'askl',
    label: 'ASKL + Arrows',
    primary: ['KeyA', 'KeyS', 'KeyK', 'KeyL'],
    alt: ['ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowRight'],
  },
  {
    id: 'zx',
    label: 'ZX,. + Arrows',
    primary: ['KeyZ', 'KeyX', 'Comma', 'Period'],
    alt: ['ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowRight'],
  },
];

function formatKeyCode(code: string): string {
  if (!code) return '—';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Arrow')) {
    const dir = code.slice(5);
    if (dir === 'Left') return '←';
    if (dir === 'Down') return '↓';
    if (dir === 'Up') return '↑';
    if (dir === 'Right') return '→';
    return dir;
  }
  if (code === 'Comma') return ',';
  if (code === 'Period') return '.';
  if (code === 'Slash') return '/';
  if (code === 'Semicolon') return ';';
  if (code === 'Quote') return "'";
  if (code === 'Space') return 'Space';
  return code;
}

function playPreviewHitsound(volume: number): void {
  const clamped = Math.max(0, Math.min(1, volume));
  if (clamped <= 0.001) return;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1600, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(620, ctx.currentTime + 0.028);
    gain.gain.setValueAtTime(clamped * 0.2, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.032);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.04);
    osc.onended = () => {
      ctx.close().catch(() => {});
    };
  } catch {
    // ignore if audio locked
  }
}

interface ToggleRowProps {
  title: string;
  desc: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}

const ToggleRow: React.FC<ToggleRowProps> = ({ title, desc, checked, onChange }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    className="w-full flex items-center justify-between gap-4 px-5 py-3.5 text-left hover:bg-[#191c25] transition-colors"
  >
    <div className="min-w-0">
      <div className="text-sm font-medium text-[#f2f4f8]">{title}</div>
      <div className="text-xs text-[#939aab] mt-0.5">{desc}</div>
    </div>
    <span
      className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border transition-colors ${
        checked
          ? 'bg-[#ff4655] border-[#ff4655]'
          : 'bg-[#0d0e12] border-[#343948]'
      }`}
    >
      <span
        className={`inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform mt-[3px] ${
          checked ? 'translate-x-[22px]' : 'translate-x-[3px]'
        }`}
      />
    </span>
  </button>
);

interface SliderRowProps {
  label: string;
  desc?: string;
  valueLabel: string;
  accent?: boolean;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (val: number) => void;
  actions?: React.ReactNode;
}

const SliderRow: React.FC<SliderRowProps> = ({
  label,
  desc,
  valueLabel,
  accent,
  min,
  max,
  step,
  value,
  onChange,
  actions,
}) => (
  <div className="space-y-2">
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="text-sm font-medium text-[#f2f4f8]">{label}</div>
        {desc && <div className="text-xs text-[#939aab] mt-0.5">{desc}</div>}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {actions}
        <span
          className={`font-mono text-xs font-medium tabular-nums min-w-[54px] text-right ${
            accent ? 'text-[#ff4655]' : 'text-[#c8cedb]'
          }`}
        >
          {valueLabel}
        </span>
      </div>
    </div>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className="w-full accent-[#ff4655] cursor-pointer"
    />
  </div>
);

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  onUpdateSettings,
  onToast,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>('all');
  const [listening, setListening] = useState<{ slot: 'primary' | 'alt'; lane: NoteLane } | null>(
    null
  );
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmClearScores, setConfirmClearScores] = useState(false);
  const [scoreCount, setScoreCount] = useState<number>(() => Object.keys(loadPersonalBests()).length);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const listenerRef = useRef<((e: KeyboardEvent) => void) | null>(null);

  useEffect(() => {
    return () => {
      if (listenerRef.current) {
        window.removeEventListener('keydown', listenerRef.current);
      }
    };
  }, []);

  const stopRemap = () => {
    if (listenerRef.current) {
      window.removeEventListener('keydown', listenerRef.current);
      listenerRef.current = null;
    }
    setListening(null);
  };

  const startRemap = (slot: 'primary' | 'alt', lane: NoteLane) => {
    if (listening && listening.slot === slot && listening.lane === lane) {
      stopRemap();
      return;
    }
    stopRemap();
    setListening({ slot, lane });
    const handler = (e: KeyboardEvent) => {
      e.preventDefault();
      if (e.code === 'Escape') {
        stopRemap();
        return;
      }
      const key = slot === 'primary' ? 'keybinds' : 'altKeybinds';
      const next: [string, string, string, string] = [...settings[key]];
      next[lane] = e.code;
      onUpdateSettings({ [key]: next });
      stopRemap();
      onToast(
        `${NOTE_LABELS[lane]} (${slot === 'primary' ? 'primary' : 'secondary'}) bound to ${formatKeyCode(e.code)}`
      );
    };
    listenerRef.current = handler;
    window.addEventListener('keydown', handler);
  };

  const exportSettings = () => {
    try {
      const blob = new Blob([JSON.stringify(settings, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'chartstage-settings.json';
      a.click();
      URL.revokeObjectURL(url);
      onToast('Exported settings JSON.');
    } catch {
      onToast('Could not export settings.', 'error');
    }
  };

  const handleImportSettings = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Partial<PlayerSettings>;
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('Invalid settings object');
      }
      const patch: Partial<PlayerSettings> = {};
      const boolKeys: Array<keyof PlayerSettings> = [
        'downscroll',
        'middlescroll',
        'ghostTapping',
        'botplay',
        'noFail',
        'skipCountdown',
        'autoPause',
        'noteSplashes',
        'cameraZooms',
        'flashingLights',
        'opponentNotes',
        'showJudgements',
        'showTimingMs',
        'hitsounds',
        'muteVoicesOnMiss',
        'metronome',
        'showWaveform',
      ];
      for (const k of boolKeys) {
        if (typeof parsed[k] === 'boolean') {
          (patch as Record<string, unknown>)[k] = parsed[k];
        }
      }
      const numBounds: Array<[keyof PlayerSettings, number, number]> = [
        ['audioOffsetMs', -250, 250],
        ['instVolume', 0, 1],
        ['voicesVolume', 0, 1],
        ['hitsoundVolume', 0, 1],
        ['scrollSpeedOverride', 0, 4],
        ['laneBgOpacity', 0, 0.9],
        ['stageDim', 0, 0.8],
        ['sustainOpacity', 0.15, 1],
      ];
      for (const [k, min, max] of numBounds) {
        const val = parsed[k];
        if (typeof val === 'number' && Number.isFinite(val)) {
          (patch as Record<string, unknown>)[k] = Math.max(min, Math.min(max, val));
        }
      }
      if (
        parsed.waveformSource === 'inst' ||
        parsed.waveformSource === 'voices' ||
        parsed.waveformSource === 'both'
      ) {
        patch.waveformSource = parsed.waveformSource;
      }
      if (
        parsed.touchControls === 'auto' ||
        parsed.touchControls === 'always' ||
        parsed.touchControls === 'off'
      ) {
        patch.touchControls = parsed.touchControls;
      }
      if (
        parsed.touchPadSize === 'compact' ||
        parsed.touchPadSize === 'normal' ||
        parsed.touchPadSize === 'large'
      ) {
        patch.touchPadSize = parsed.touchPadSize;
      }
      if (
        parsed.performanceMode === 'auto' ||
        parsed.performanceMode === 'high' ||
        parsed.performanceMode === 'low'
      ) {
        patch.performanceMode = parsed.performanceMode;
      }
      if (
        Array.isArray(parsed.keybinds) &&
        parsed.keybinds.length === 4 &&
        parsed.keybinds.every((c) => typeof c === 'string')
      ) {
        patch.keybinds = parsed.keybinds as [string, string, string, string];
      }
      if (
        Array.isArray(parsed.altKeybinds) &&
        parsed.altKeybinds.length === 4 &&
        parsed.altKeybinds.every((c) => typeof c === 'string')
      ) {
        patch.altKeybinds = parsed.altKeybinds as [string, string, string, string];
      }
      onUpdateSettings(patch);
      onToast('Imported settings JSON.');
    } catch {
      onToast('Invalid settings JSON file.', 'error');
    }
  };

  const show = (tab: Exclude<SettingsTab, 'all'>) => activeTab === 'all' || activeTab === tab;

  const activePresetId = KEYBIND_PRESETS.find(
    (p) =>
      p.primary.every((k, i) => settings.keybinds[i] === k) &&
      p.alt.every((k, i) => settings.altKeybinds[i] === k)
  )?.id;

  const scrollSpeedVal = settings.scrollSpeedOverride ?? 0;
  const laneBgVal = settings.laneBgOpacity ?? 0.36;
  const stageDimVal = settings.stageDim ?? 0;
  const sustainVal = settings.sustainOpacity ?? 0.7;
  const hitsoundVol = settings.hitsoundVolume ?? 0.7;
  const padSize: TouchPadSize = settings.touchPadSize || 'normal';
  const wfSource: WaveformSource = settings.waveformSource || 'inst';

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6 pb-24 md:pb-12">
      {/* Header */}
      <div className="border-b border-[#272b36] pb-4 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight">Settings</h1>
          <p className="text-sm text-[#939aab] mt-1">
            Customize gameplay feel, stage visuals, audio sync, controls, and editor defaults.
          </p>
        </div>
        {confirmReset ? (
          <div className="flex items-center gap-2">
            <span className="text-xs text-[#c8cedb]">Reset everything?</span>
            <button
              onClick={() => {
                onUpdateSettings({ ...DEFAULT_SETTINGS });
                setConfirmReset(false);
                onToast('Settings reset to defaults.');
              }}
              className="min-h-[36px] px-3 rounded-lg bg-[#ff4655] hover:bg-[#ff5a67] text-xs font-medium text-white whitespace-nowrap"
            >
              Confirm
            </button>
            <button
              onClick={() => setConfirmReset(false)}
              className="min-h-[36px] px-3 rounded-lg bg-[#15171e] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium text-[#939aab]"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            onClick={() => setConfirmReset(true)}
            className="min-h-[38px] px-3.5 rounded-lg bg-[#15171e] hover:bg-[#1c1f29] border border-[#272b36] text-xs font-medium text-[#939aab] hover:text-[#f2f4f8] flex items-center gap-1.5 whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset Defaults
          </button>
        )}
      </div>

      {/* Category Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`min-h-[36px] px-3 rounded-lg border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                active
                  ? 'bg-[#1c1f29] border-[#ff4655]/70 text-[#f2f4f8]'
                  : 'bg-[#15171e] border-[#272b36] text-[#939aab] hover:text-[#f2f4f8] hover:border-[#373c4b]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Gameplay */}
      {show('gameplay') && (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Gamepad2 className="w-4 h-4 text-[#ff4655]" />
            <h2 className="font-display text-lg font-semibold">Gameplay</h2>
          </div>
          <div className="rounded-2xl border border-[#272b36] bg-[#15171e] divide-y divide-[#272b36] overflow-hidden">
            <ToggleRow
              title="Downscroll"
              desc="Scroll arrows downward to receptors at the bottom of the screen."
              checked={settings.downscroll}
              onChange={(v) => onUpdateSettings({ downscroll: v })}
            />
            <ToggleRow
              title="Middlescroll"
              desc="Center your note highway and hide the opponent strumline."
              checked={settings.middlescroll}
              onChange={(v) => onUpdateSettings({ middlescroll: v })}
            />
            <ToggleRow
              title="Ghost Tapping"
              desc="Allow tapping empty space without counting a miss or losing health."
              checked={settings.ghostTapping}
              onChange={(v) => onUpdateSettings({ ghostTapping: v })}
            />
            <ToggleRow
              title="Botplay Preview"
              desc="Auto-hit every note to preview charts, cameras, and animations."
              checked={settings.botplay}
              onChange={(v) => onUpdateSettings({ botplay: v })}
            />
            <ToggleRow
              title="No Fail Mode"
              desc="Keep playing even if health reaches zero (great for practicing tough charts)."
              checked={Boolean(settings.noFail)}
              onChange={(v) => onUpdateSettings({ noFail: v })}
            />
            <ToggleRow
              title="Skip Countdown"
              desc="Jump straight into the song without the 3-2-1-GO! intro."
              checked={Boolean(settings.skipCountdown)}
              onChange={(v) => onUpdateSettings({ skipCountdown: v })}
            />
            <ToggleRow
              title="Auto-Pause on Tab Switch"
              desc="Automatically pause gameplay if you switch tabs or minimize the browser."
              checked={settings.autoPause !== false}
              onChange={(v) => onUpdateSettings({ autoPause: v })}
            />
            <ToggleRow
              title="Hitsounds"
              desc="Play a crisp percussive tick sound on every hit note."
              checked={settings.hitsounds}
              onChange={(v) => onUpdateSettings({ hitsounds: v })}
            />
            <ToggleRow
              title="Metronome During Play"
              desc="Play a subtle beat click synced to the song BPM while playing."
              checked={settings.metronome}
              onChange={(v) => onUpdateSettings({ metronome: v })}
            />
          </div>
        </section>
      )}

      {/* Visuals & Accessibility */}
      {show('visuals') && (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Eye className="w-4 h-4 text-[#ff4655]" />
            <h2 className="font-display text-lg font-semibold">Visuals &amp; Accessibility</h2>
          </div>

          <div className="rounded-2xl border border-[#272b36] bg-[#15171e] p-5 space-y-5">
            <SliderRow
              label="Scroll Speed Override"
              desc="Set to Auto to follow each chart's native speed."
              valueLabel={scrollSpeedVal > 0 ? `${scrollSpeedVal.toFixed(1)}×` : 'Auto'}
              accent={scrollSpeedVal > 0}
              min={0}
              max={4}
              step={0.1}
              value={scrollSpeedVal}
              onChange={(v) => onUpdateSettings({ scrollSpeedOverride: Number(v.toFixed(1)) })}
              actions={
                scrollSpeedVal > 0 ? (
                  <button
                    onClick={() => onUpdateSettings({ scrollSpeedOverride: 0 })}
                    className="px-2 py-0.5 rounded bg-[#1c1f29] hover:bg-[#272b36] border border-[#272b36] text-[11px] text-[#939aab] hover:text-[#f2f4f8]"
                  >
                    Auto
                  </button>
                ) : undefined
              }
            />
            <SliderRow
              label="Lane Backing Opacity"
              desc="Dark backdrop strip behind the arrows for clearer contrast."
              valueLabel={`${Math.round(laneBgVal * 100)}%`}
              min={0}
              max={0.9}
              step={0.02}
              value={laneBgVal}
              onChange={(v) => onUpdateSettings({ laneBgOpacity: Number(v.toFixed(2)) })}
            />
            <SliderRow
              label="Stage Dim"
              desc="Extra darkness over the stage background behind the characters."
              valueLabel={`${Math.round(stageDimVal * 100)}%`}
              min={0}
              max={0.8}
              step={0.05}
              value={stageDimVal}
              onChange={(v) => onUpdateSettings({ stageDim: Number(v.toFixed(2)) })}
            />
            <SliderRow
              label="Sustain Tail Opacity"
              desc="Adjust visibility of held note trails."
              valueLabel={`${Math.round(sustainVal * 100)}%`}
              min={0.15}
              max={1}
              step={0.05}
              value={sustainVal}
              onChange={(v) => onUpdateSettings({ sustainOpacity: Number(v.toFixed(2)) })}
            />
            <div className="pt-2 border-t border-[#272b36]/70 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-medium text-[#f2f4f8]">Render Quality &amp; Mobile FPS</div>
                  <div className="text-xs text-[#939aab] mt-0.5">
                    Auto caps pixel density and downscales giant stage sheets on phones to keep 60 FPS smooth.
                  </div>
                </div>
                <div className="inline-flex rounded-lg bg-[#0d0e12] border border-[#272b36] p-1 gap-1">
                  {(
                    [
                      { id: 'auto', label: 'Auto' },
                      { id: 'high', label: 'High' },
                      { id: 'low', label: 'Low-Lag' },
                    ] as Array<{ id: PerformanceMode; label: string }>
                  ).map((opt) => {
                    const active = (settings.performanceMode || 'auto') === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onUpdateSettings({ performanceMode: opt.id })}
                        className={`min-h-[36px] px-3 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-[#ff4655] text-white'
                            : 'text-[#939aab] hover:text-[#f2f4f8]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-[#272b36] bg-[#15171e] divide-y divide-[#272b36] overflow-hidden">
            <ToggleRow
              title="Note Splashes"
              desc="Show burst animations on Sick and Good note hits."
              checked={settings.noteSplashes !== false}
              onChange={(v) => onUpdateSettings({ noteSplashes: v })}
            />
            <ToggleRow
              title="Camera Zooms &amp; Beat Bob"
              desc="Pulse the stage camera on beats, zooms, and shake events."
              checked={settings.cameraZooms !== false}
              onChange={(v) => onUpdateSettings({ cameraZooms: v })}
            />
            <ToggleRow
              title="Flashing Lights"
              desc="Enable bright flash events and crimson hurt-note screen flashes."
              checked={settings.flashingLights !== false}
              onChange={(v) => onUpdateSettings({ flashingLights: v })}
            />
            <ToggleRow
              title="Show Opponent Notes"
              desc="Display the opponent strumline and notes on wide screens."
              checked={settings.opponentNotes !== false}
              onChange={(v) => onUpdateSettings({ opponentNotes: v })}
            />
            <ToggleRow
              title="Judgement Popups"
              desc="Show Sick!, Good, Bad, Shit, and Miss popups during play."
              checked={settings.showJudgements !== false}
              onChange={(v) => onUpdateSettings({ showJudgements: v })}
            />
            <ToggleRow
              title="Hit Timing Offset (ms)"
              desc="Display early/late millisecond timing under judgement popups."
              checked={settings.showTimingMs !== false}
              onChange={(v) => onUpdateSettings({ showTimingMs: v })}
            />
          </div>
        </section>
      )}

      {/* Audio & Timing */}
      {show('audio') && (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Volume2 className="w-4 h-4 text-[#ff4655]" />
            <h2 className="font-display text-lg font-semibold">Audio &amp; Timing</h2>
          </div>

          <div className="rounded-2xl border border-[#272b36] bg-[#15171e] p-5 space-y-5">
            <SliderRow
              label="Audio Offset"
              desc="Shift note timing if your speakers or headphones feel early or late."
              valueLabel={`${settings.audioOffsetMs > 0 ? `+${settings.audioOffsetMs}` : settings.audioOffsetMs} ms`}
              accent
              min={-250}
              max={250}
              step={5}
              value={settings.audioOffsetMs}
              onChange={(v) => onUpdateSettings({ audioOffsetMs: v })}
              actions={
                <div className="flex items-center gap-1">
                  <button
                    onClick={() =>
                      onUpdateSettings({ audioOffsetMs: Math.max(-250, settings.audioOffsetMs - 5) })
                    }
                    className="px-2 py-0.5 rounded bg-[#1c1f29] hover:bg-[#272b36] border border-[#272b36] text-[11px] font-mono text-[#c8cedb]"
                  >
                    −5
                  </button>
                  <button
                    onClick={() => onUpdateSettings({ audioOffsetMs: 0 })}
                    className="px-2 py-0.5 rounded bg-[#1c1f29] hover:bg-[#272b36] border border-[#272b36] text-[11px] font-mono text-[#939aab] hover:text-[#f2f4f8]"
                  >
                    0
                  </button>
                  <button
                    onClick={() =>
                      onUpdateSettings({ audioOffsetMs: Math.min(250, settings.audioOffsetMs + 5) })
                    }
                    className="px-2 py-0.5 rounded bg-[#1c1f29] hover:bg-[#272b36] border border-[#272b36] text-[11px] font-mono text-[#c8cedb]"
                  >
                    +5
                  </button>
                </div>
              }
            />

            <SliderRow
              label="Instrumental Volume"
              valueLabel={`${Math.round(settings.instVolume * 100)}%`}
              min={0}
              max={1}
              step={0.05}
              value={settings.instVolume}
              onChange={(v) => onUpdateSettings({ instVolume: v })}
            />

            <SliderRow
              label="Voices Volume"
              valueLabel={`${Math.round(settings.voicesVolume * 100)}%`}
              min={0}
              max={1}
              step={0.05}
              value={settings.voicesVolume}
              onChange={(v) => onUpdateSettings({ voicesVolume: v })}
            />

            <SliderRow
              label="Hitsound Volume"
              desc="Volume level for the note hit tick sound."
              valueLabel={`${Math.round(hitsoundVol * 100)}%`}
              min={0}
              max={1}
              step={0.05}
              value={hitsoundVol}
              onChange={(v) => onUpdateSettings({ hitsoundVolume: v })}
              actions={
                <button
                  onClick={() => playPreviewHitsound(hitsoundVol)}
                  className="px-2 py-0.5 rounded bg-[#1c1f29] hover:bg-[#272b36] border border-[#272b36] text-[11px] text-[#c8cedb] hover:text-[#f2f4f8]"
                >
                  Test
                </button>
              }
            />
          </div>

          <div className="rounded-2xl border border-[#272b36] bg-[#15171e] overflow-hidden">
            <ToggleRow
              title="Mute Voices on Miss"
              desc="Briefly silence the vocal track after missing a note until your next hit."
              checked={settings.muteVoicesOnMiss !== false}
              onChange={(v) => onUpdateSettings({ muteVoicesOnMiss: v })}
            />
          </div>
        </section>
      )}

      {/* Controls & Keybinds */}
      {show('controls') && (
        <section className="space-y-4">
          <div className="flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-[#ff4655]" />
            <h2 className="font-display text-lg font-semibold">Controls &amp; Touch Pads</h2>
          </div>

          <div className="rounded-2xl border border-[#272b36] bg-[#15171e] p-5 space-y-5">
            {/* Presets */}
            <div className="space-y-2">
              <div className="text-sm font-medium text-[#f2f4f8]">Quick Keybind Presets</div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {KEYBIND_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    onClick={() => {
                      stopRemap();
                      onUpdateSettings({
                        keybinds: [...preset.primary] as [string, string, string, string],
                        altKeybinds: [...preset.alt] as [string, string, string, string],
                      });
                      onToast(`Applied ${preset.label} preset.`);
                    }}
                    className={`min-h-[38px] px-2.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                      activePresetId === preset.id
                        ? 'bg-[#ff4655]/15 border-[#ff4655] text-[#f2f4f8]'
                        : 'bg-[#0d0e12] border-[#272b36] text-[#939aab] hover:text-[#f2f4f8] hover:border-[#373c4b]'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Primary & Secondary Lanes */}
            <div className="space-y-2">
              <p className="text-xs text-[#939aab]">
                Click any slot below and press a key to bind it. Press Escape to cancel.
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {([0, 1, 2, 3] as NoteLane[]).map((lane) => {
                  const isPrimaryListening =
                    listening?.slot === 'primary' && listening?.lane === lane;
                  const isAltListening = listening?.slot === 'alt' && listening?.lane === lane;
                  return (
                    <div
                      key={lane}
                      className="rounded-xl border border-[#272b36] bg-[#0d0e12] p-3 space-y-2"
                    >
                      <div className="flex items-center justify-center gap-1.5 text-xs font-medium text-[#c8cedb]">
                        <span
                          className="w-2 h-2 rounded-full"
                          style={{ backgroundColor: NOTE_COLORS[lane] }}
                        />
                        {NOTE_LABELS[lane]}
                      </div>
                      <button
                        onClick={() => startRemap('primary', lane)}
                        className={`w-full min-h-[42px] px-2 rounded-lg border text-center transition-colors ${
                          isPrimaryListening
                            ? 'bg-[#ff4655]/15 border-[#ff4655] text-[#f2f4f8]'
                            : 'bg-[#15171e] border-[#272b36] hover:border-[#3f4556] text-[#f2f4f8]'
                        }`}
                      >
                        <div className="text-[10px] uppercase tracking-wider text-[#939aab]">
                          Primary
                        </div>
                        <div className="font-mono text-sm font-semibold leading-tight mt-0.5">
                          {isPrimaryListening ? 'Press...' : formatKeyCode(settings.keybinds[lane])}
                        </div>
                      </button>
                      <button
                        onClick={() => startRemap('alt', lane)}
                        className={`w-full min-h-[38px] px-2 rounded-lg border text-center transition-colors ${
                          isAltListening
                            ? 'bg-[#ff4655]/15 border-[#ff4655] text-[#f2f4f8]'
                            : 'bg-[#15171e] border-[#272b36] hover:border-[#3f4556] text-[#c8cedb]'
                        }`}
                      >
                        <div className="text-[10px] uppercase tracking-wider text-[#939aab]">
                          Secondary
                        </div>
                        <div className="font-mono text-xs font-medium leading-tight mt-0.5">
                          {isAltListening ? 'Press...' : formatKeyCode(settings.altKeybinds[lane])}
                        </div>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Mobile Touch Pads */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-[#272b36]">
              <div className="space-y-2">
                <div className="text-sm font-medium text-[#f2f4f8]">Mobile Touch Pads</div>
                <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[#0d0e12] border border-[#272b36]">
                  {(
                    [
                      { id: 'auto', label: 'Auto' },
                      { id: 'always', label: 'Always' },
                      { id: 'off', label: 'Off' },
                    ] as Array<{ id: TouchControlsMode; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      onClick={() => onUpdateSettings({ touchControls: opt.id })}
                      className={`min-h-[36px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                        settings.touchControls === opt.id
                          ? 'bg-[#1c1f29] text-[#f2f4f8]'
                          : 'text-[#939aab] hover:text-[#f2f4f8]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-sm font-medium text-[#f2f4f8]">Touch Pad Size</div>
                <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[#0d0e12] border border-[#272b36]">
                  {(
                    [
                      { id: 'compact', label: 'Compact' },
                      { id: 'normal', label: 'Normal' },
                      { id: 'large', label: 'Large' },
                    ] as Array<{ id: TouchPadSize; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      onClick={() => onUpdateSettings({ touchPadSize: opt.id })}
                      className={`min-h-[36px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                        padSize === opt.id
                          ? 'bg-[#1c1f29] text-[#f2f4f8]'
                          : 'text-[#939aab] hover:text-[#f2f4f8]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Chart Editor Defaults */}
      {show('editor') && (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-[#ff4655]" />
            <h2 className="font-display text-lg font-semibold">Chart Editor</h2>
          </div>

          <div className="rounded-2xl border border-[#272b36] bg-[#15171e] overflow-hidden divide-y divide-[#272b36]">
            <ToggleRow
              title="Show Audio Waveform"
              desc="Render the track waveform directly behind the chart grid."
              checked={settings.showWaveform}
              onChange={(v) => onUpdateSettings({ showWaveform: v })}
            />
            <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-[#f2f4f8]">Default Waveform Source</div>
                <div className="text-xs text-[#939aab] mt-0.5">
                  Choose whether the chart grid plots Instrumental, Voices, or both tracks.
                </div>
              </div>
              <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#0d0e12] border border-[#272b36]">
                {(
                  [
                    { id: 'inst', label: 'Inst' },
                    { id: 'voices', label: 'Voices' },
                    { id: 'both', label: 'Both' },
                  ] as Array<{ id: WaveformSource; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    onClick={() => onUpdateSettings({ waveformSource: opt.id })}
                    className={`min-h-[34px] px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                      wfSource === opt.id
                        ? 'bg-[#1c1f29] text-[#f2f4f8]'
                        : 'text-[#939aab] hover:text-[#f2f4f8]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Data & Backup */}
      {show('data') && (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-[#ff4655]" />
            <h2 className="font-display text-lg font-semibold">Data &amp; Backup</h2>
          </div>

          <div className="rounded-2xl border border-[#272b36] bg-[#15171e] divide-y divide-[#272b36] overflow-hidden">
            <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-[#f2f4f8]">Export / Import Preferences</div>
                <div className="text-xs text-[#939aab] mt-0.5">
                  Save your keybinds, audio offset, and visual preferences as a JSON backup.
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={exportSettings}
                  className="min-h-[36px] px-3 rounded-lg bg-[#1c1f29] hover:bg-[#272b36] border border-[#272b36] text-xs font-medium text-[#f2f4f8] flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export JSON
                </button>
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[36px] px-3 rounded-lg bg-[#1c1f29] hover:bg-[#272b36] border border-[#272b36] text-xs font-medium text-[#f2f4f8] flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Import JSON
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  onChange={handleImportSettings}
                  className="hidden"
                />
              </div>
            </div>

            <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-[#f2f4f8]">Saved Personal Bests</div>
                <div className="text-xs text-[#939aab] mt-0.5">
                  {scoreCount === 0
                    ? 'No saved high scores yet.'
                    : `${scoreCount} saved ${scoreCount === 1 ? 'record' : 'records'} stored locally in this browser.`}
                </div>
              </div>
              {confirmClearScores ? (
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => {
                      clearPersonalBests();
                      setScoreCount(0);
                      setConfirmClearScores(false);
                      onToast('Cleared all saved high scores.');
                    }}
                    className="min-h-[36px] px-3 rounded-lg bg-[#ff4655] hover:bg-[#ff5a67] text-xs font-medium text-white whitespace-nowrap"
                  >
                    Clear All
                  </button>
                  <button
                    onClick={() => setConfirmClearScores(false)}
                    className="min-h-[36px] px-3 rounded-lg bg-[#0d0e12] border border-[#272b36] text-xs font-medium text-[#939aab]"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  disabled={scoreCount === 0}
                  onClick={() => setConfirmClearScores(true)}
                  className="min-h-[36px] px-3 rounded-lg bg-[#0d0e12] hover:bg-[#1c1f29] disabled:opacity-45 disabled:pointer-events-none border border-[#272b36] text-xs font-medium text-[#f43f5e] flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear Scores
                </button>
              )}
            </div>
          </div>
        </section>
      )}
    </div>
  );
};
