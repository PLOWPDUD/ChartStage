/**
 * Sample-accurate dual-track Web Audio API engine for FNF mods.
 * Supports synchronized Inst + Voices playback, vocal muting on miss,
 * waveform peak generation, metronome ticks, and audio-less clock fallback.
 */
export interface WaveformPeaks {
  peaks: Float32Array;
  durationMs: number;
  bucketMs: number;
}

export class RhythmAudioEngine {
  private ctx: AudioContext | null = null;
  private instBuffer: AudioBuffer | null = null;
  private voicesBuffer: AudioBuffer | null = null;
  private instSource: AudioBufferSourceNode | null = null;
  private voicesSource: AudioBufferSourceNode | null = null;
  private instGain: GainNode | null = null;
  private voicesGain: GainNode | null = null;

  private isPlaying = false;
  private startCtxTime = 0;
  private startPerfTime = 0;
  private offsetMs = 0; // song position at start
  private durationMs = 60000;
  private instVolume = 0.85;
  private voicesVolume = 0.9;
  private voicesMutedByMiss = false;
  private playbackRate = 1;

  public ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public async decodeBlob(blob: Blob): Promise<AudioBuffer> {
    const ctx = this.ensureContext();
    const arrayBuffer = await blob.arrayBuffer();
    return ctx.decodeAudioData(arrayBuffer.slice(0));
  }

  public async loadTracks(
    instBlob: Blob | null,
    voicesBlob: Blob | null,
    fallbackDurationMs: number
  ): Promise<{ durationMs: number; instBuffer: AudioBuffer | null; voicesBuffer: AudioBuffer | null }> {
    this.stop();
    this.instBuffer = null;
    this.voicesBuffer = null;

    if (instBlob) {
      try {
        this.instBuffer = await this.decodeBlob(instBlob);
      } catch (err) {
        console.warn('Failed to decode Inst audio:', err);
      }
    }
    if (voicesBlob) {
      try {
        this.voicesBuffer = await this.decodeBlob(voicesBlob);
      } catch (err) {
        console.warn('Failed to decode Voices audio:', err);
      }
    }

    const instDur = this.instBuffer ? this.instBuffer.duration * 1000 : 0;
    const voicesDur = this.voicesBuffer ? this.voicesBuffer.duration * 1000 : 0;
    this.durationMs = Math.max(instDur, voicesDur, fallbackDurationMs, 10000);

    return {
      durationMs: this.durationMs,
      instBuffer: this.instBuffer,
      voicesBuffer: this.voicesBuffer,
    };
  }

  public hasAudio(): boolean {
    return Boolean(this.instBuffer || this.voicesBuffer);
  }

  public getDurationMs(): number {
    return this.durationMs;
  }

  public setDurationMs(ms: number): void {
    const instDur = this.instBuffer ? this.instBuffer.duration * 1000 : 0;
    const voicesDur = this.voicesBuffer ? this.voicesBuffer.duration * 1000 : 0;
    this.durationMs = Math.max(instDur, voicesDur, ms, 10000);
  }

  public setVolumes(inst: number, voices: number): void {
    this.instVolume = Math.max(0, Math.min(1, inst));
    this.voicesVolume = Math.max(0, Math.min(1, voices));
    const now = this.ctx?.currentTime ?? 0;
    if (this.instGain) {
      this.instGain.gain.setValueAtTime(this.instVolume, now);
    }
    if (this.voicesGain && !this.voicesMutedByMiss) {
      this.voicesGain.gain.setValueAtTime(this.voicesVolume, now);
    }
  }

  public setVoicesMutedByMiss(muted: boolean): void {
    this.voicesMutedByMiss = muted;
    if (this.voicesGain && this.ctx) {
      this.voicesGain.gain.setTargetAtTime(muted ? 0 : this.voicesVolume, this.ctx.currentTime, 0.015);
    }
  }

  public play(fromMs = 0, rate = 1): void {
    this.stopSources();
    this.offsetMs = Math.max(0, fromMs);
    this.playbackRate = rate;
    this.voicesMutedByMiss = false;
    this.isPlaying = true;
    this.startPerfTime = performance.now();

    if (!this.hasAudio()) {
      return;
    }

    const ctx = this.ensureContext();
    const startSec = this.offsetMs / 1000;
    const scheduleTime = ctx.currentTime + 0.02;
    this.startCtxTime = scheduleTime;

    if (this.instBuffer && startSec < this.instBuffer.duration) {
      const src = ctx.createBufferSource();
      src.buffer = this.instBuffer;
      src.playbackRate.value = rate;
      const gain = ctx.createGain();
      gain.gain.value = this.instVolume;
      src.connect(gain);
      gain.connect(ctx.destination);
      src.start(scheduleTime, startSec);
      this.instSource = src;
      this.instGain = gain;
    }

    if (this.voicesBuffer && startSec < this.voicesBuffer.duration) {
      const src = ctx.createBufferSource();
      src.buffer = this.voicesBuffer;
      src.playbackRate.value = rate;
      const gain = ctx.createGain();
      gain.gain.value = this.voicesVolume;
      src.connect(gain);
      gain.connect(ctx.destination);
      src.start(scheduleTime, startSec);
      this.voicesSource = src;
      this.voicesGain = gain;
    }
  }

  public pause(): number {
    const pos = this.getSongTimeMs();
    this.stopSources();
    this.isPlaying = false;
    this.offsetMs = pos;
    return pos;
  }

  public stop(): void {
    this.stopSources();
    this.isPlaying = false;
    this.offsetMs = 0;
  }

  public seek(ms: number): void {
    const clamped = Math.max(0, Math.min(this.durationMs, ms));
    if (this.isPlaying) {
      this.play(clamped, this.playbackRate);
    } else {
      this.offsetMs = clamped;
    }
  }

  public setPlaybackRate(rate: number): void {
    const next = Math.max(0.25, Math.min(2, rate));
    if (Math.abs(next - this.playbackRate) < 0.001) return;
    if (this.isPlaying) {
      const pos = this.getSongTimeMs();
      this.play(pos, next);
    } else {
      this.playbackRate = next;
    }
  }

  public getPlaybackRate(): number {
    return this.playbackRate;
  }

  public getIsPlaying(): boolean {
    return this.isPlaying;
  }

  public getSongTimeMs(): number {
    if (!this.isPlaying) return this.offsetMs;
    if (this.hasAudio() && this.ctx) {
      const elapsedSec = this.ctx.currentTime - this.startCtxTime;
      return Math.max(0, this.offsetMs + elapsedSec * 1000 * this.playbackRate);
    }
    const elapsedMs = performance.now() - this.startPerfTime;
    return Math.max(0, this.offsetMs + elapsedMs * this.playbackRate);
  }

  /** Crisp subtle click for metronome ticks */
  public playMetronomeClick(accent = false): void {
    try {
      const ctx = this.ensureContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(accent ? 1240 : 880, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(accent ? 520 : 380, ctx.currentTime + 0.035);
      gain.gain.setValueAtTime(accent ? 0.16 : 0.09, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.045);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.05);
    } catch {
      // ignore if audio locked
    }
  }

  /** Crisp percussive hitsound for note taps / editor preview */
  public playHitsound(volume = 0.7): void {
    const clamped = Math.max(0, Math.min(1, volume));
    if (clamped <= 0.001) return;
    try {
      const ctx = this.ensureContext();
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
      osc.stop(ctx.currentTime + 0.035);
    } catch {
      // ignore if audio locked
    }
  }

  public dispose(): void {
    this.stopSources();
    this.instBuffer = null;
    this.voicesBuffer = null;
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }

  private stopSources(): void {
    if (this.instSource) {
      try {
        this.instSource.stop();
        this.instSource.disconnect();
      } catch {
        // already stopped
      }
      this.instSource = null;
    }
    if (this.voicesSource) {
      try {
        this.voicesSource.stop();
        this.voicesSource.disconnect();
      } catch {
        // already stopped
      }
      this.voicesSource = null;
    }
    this.instGain = null;
    this.voicesGain = null;
  }
}

export function extractWaveformPeaks(buffer: AudioBuffer | null, bucketMs = 20): WaveformPeaks | null {
  if (!buffer) return null;
  const durationMs = buffer.duration * 1000;
  const numBuckets = Math.max(1, Math.ceil(durationMs / bucketMs));
  const peaks = new Float32Array(numBuckets);
  const channels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const samplesPerBucket = Math.max(1, Math.floor((sampleRate * bucketMs) / 1000));

  const chData: Float32Array[] = [];
  for (let c = 0; c < channels; c++) {
    chData.push(buffer.getChannelData(c));
  }

  let globalMax = 0.0001;
  for (let b = 0; b < numBuckets; b++) {
    const start = b * samplesPerBucket;
    const end = Math.min(buffer.length, start + samplesPerBucket);
    const step = Math.max(1, Math.floor((end - start) / 64));
    let maxAmp = 0;
    for (let i = start; i < end; i += step) {
      let sum = 0;
      for (let c = 0; c < channels; c++) {
        sum += Math.abs(chData[c][i]);
      }
      const avg = sum / channels;
      if (avg > maxAmp) maxAmp = avg;
    }
    peaks[b] = maxAmp;
    if (maxAmp > globalMax) globalMax = maxAmp;
  }

  // Normalize to 0..1
  for (let b = 0; b < numBuckets; b++) {
    peaks[b] = peaks[b] / globalMax;
  }

  return { peaks, durationMs, bucketMs };
}
