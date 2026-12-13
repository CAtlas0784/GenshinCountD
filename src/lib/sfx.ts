import {
  BGM,
  BGM_STAGES,
  BGM_TRANSITION,
  DEFAULT_TARGET_MS,
  HAS_CUSTOM_TIME,
  SHOW_STUDIO,
  TIME_SCALE,
  remainingMs,
  type BgmPlayMode,
  type BgmStageId,
  type BgmTrackSettings,
} from '../config';
import {
  collectExportableBgmTracks,
  listAllBgmTracks,
  mergeTrackSettings,
  resolveBgmStageId,
  resolveCrossfadeDurationSec,
  resolveStagePlaylist,
  resolveTrackBounds,
  type BgmTrackInfo,
  type EffectiveTrackSettings,
  type ResolvedPlaylist,
} from './bgm';
import {
  COUNTDOWN_HOUR_MS,
  getStageAnchorMs,
  hasInnerLoopBounds,
  resolveSyncedBgmTarget,
} from './bgmSync';
import {
  getDevTargetOverrideMs,
  getEffectiveTargetMs,
  parseCustomSyncTimeInput,
  setDevTargetOverrideMs,
  subscribeClockSync,
  syncedNowMs,
} from './clockSync';
import { formatBgmTracksTsBlock } from './trackFormat';
import type { ScreenGlitchKind } from '../components/stage/glitchEngine';

const GLOBAL_SFX_KEY = '__genshin73ActiveSfx';

interface BgmVoice {
  src: AudioBufferSourceNode;
  hpFilter: BiquadFilterNode;
  filter: BiquadFilterNode;
  dryGain: GainNode;
  wetGain: GainNode;
  trackGain: GainNode;
  tailGain: GainNode;
  track: BgmTrackInfo;
  url: string;
  duration: number;
  anchorCtxTime: number;
  anchorTrackSec: number;
  rate: number;
  singleLoop: boolean;
  looping: boolean;
  startSec: number;
  loopStart: number;
  loopEnd: number;
  endSec: number;
  fadeOutSec: number;
  fadingOut: boolean;
  cycleHourIndex: number | null;
  exitingLoop: boolean;
  stopTimer: number | null;
}

export interface AudioStudioSnapshot {
  currentStage: BgmStageId;
  effectiveStage: BgmStageId;
  previewStage: BgmStageId | null;
  paused: boolean;
  playing: boolean;
  muted: boolean;
  ready: boolean;
  currentTrack: BgmTrackInfo | null;
  poolTracks: BgmTrackInfo[];
  allTracks: BgmTrackInfo[];
  durationSec: number;
  positionSec: number;
  settings: EffectiveTrackSettings | null;
  hasOverride: boolean;
  editedTrackIds: string[];
  exportableCount: number;
  waveformPeaks: number[];
}

type DevStudioHmrMsg =
  | { type: 'request' }
  | {
      type: 'hello';
      overrides: Record<string, BgmTrackSettings>;
      previewStage: BgmStageId | null;
      targetMs: number | null;
    }
  | {
      type: 'snapshot';
      overrides: Record<string, BgmTrackSettings>;
      previewStage: BgmStageId | null;
      targetMs?: number | null;
    }
  | { type: 'patch'; trackId: string; settings: BgmTrackSettings }
  | { type: 'reset'; trackId: string }
  | { type: 'stage'; stageId: BgmStageId | null; withSlow: boolean }
  | { type: 'slow-reverb'; stageId?: BgmStageId }
  | { type: 'select-track'; trackId: string }
  | { type: 'seek'; sec: number; quickFade: boolean }
  | { type: 'pause'; paused: boolean; posSec: number }
  | { type: 'restart' }
  | { type: 'time-target'; targetMs: number | null };

/**
 * Procedural Web Audio synthesizer + multi-stage DAW-capable BGM player:
 * - Supports 5 timeline stage folders in `src/audio/`, multi-track playlists,
 *   per-track cut (`startSec` / `endSec`), A-B loop (`loopStartSec` / `loopEndSec`),
 *   real-time Speed/Pitch, Reverb, 2-band HPF/LPF EQ, Seek, and Tape-Stop Slow+Reverb transitions.
 * - Digital glitch SFX (ticks, digit slices, screen tears, chaos cuts) use sample-level
 *   PCM bitcrushed stutters and FM/comb data zips with zero muddy bass boom.
 * - Rainbow starburst transitions detonate a pure heavy sub-bass drop.
 */
class SoundEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private bgmLevel: GainNode | null = null;
  private bgmAnalyser: AnalyserNode | null = null;
  /** Full-range analyser on the music, for visuals that follow the song (not just the kick). */
  private bgmSpectrum: AnalyserNode | null = null;
  private spectrumBins: Uint8Array<ArrayBuffer> | null = null;
  private timeDomainBins: Float32Array<ArrayBuffer> | null = null;
  private bassAvg = 0;
  private prevSubEnergy = 0;
  private hitEnvelope = 0;
  private lastEnergyMs = 0;
  private dry: GainNode | null = null;
  private wet: GainNode | null = null;
  private transitionReverb: GainNode | null = null;
  private bassBus: WaveShaperNode | null = null;
  private subReverb: GainNode | null = null;
  private glitchBufs: AudioBuffer[] = [];
  private zipBufs: AudioBuffer[] = [];
  private tickBufs: AudioBuffer[] = [];
  private tockBufs: AudioBuffer[] = [];
  private noiseBuf: AudioBuffer | null = null;
  private bgmCache = new Map<string, AudioBuffer>();
  private bgmInFlight = new Map<string, Promise<AudioBuffer | null>>();
  private prewarmRetryAt = new Map<string, number>();
  private runtimeDurations = new Map<string, number>();
  private waveformCache = new Map<string, number[]>();
  private studioOverrides = new Map<string, BgmTrackSettings>();
  private studioPreviewStage: BgmStageId | null = null;
  private manualStudioControl = false;
  private patchBroadcastTimers = new Map<string, number>();
  private lastSyncCheckAt = 0;
  private timelineStageId: BgmStageId = '14d';
  private stagePlaylist: ResolvedPlaylist | null = null;
  private stageTrackOrder: BgmTrackInfo[] = [];
  private stageTrackPos = 0;
  private activeVoice: BgmVoice | null = null;
  private fadingVoices = new Set<BgmVoice>();
  private currentTrackMeta: BgmTrackInfo | null = null;
  private bgmPaused = false;
  private pausedAtSec = 0;
  private bgmEpoch = 0;
  private bgmLoadingEpoch: number | null = null;
  private bgmDropTimer: number | null = null;
  private bgmPrewarmTimer: number | null = null;
  private bgmMonitorTimer: number | null = null;
  private pendingDropAt = 0;
  private lastStageSwitchAt = 0;
  private lastSlowTransitionAt = 0;
  private phaseBassEndsAt = 0;
  private phaseDropTimer: number | null = null;
  private phaseDropEpoch = 0;
  private prewarmedStageId: BgmStageId | null = null;
  private stageRevealed = false;
  private tickParity = false;
  private muted = false;
  private unlocked = false;
  private destroyed = false;
  private suppressClockSync = false;
  private unsubClockSync: (() => void) | null = null;
  private readonly onGestureUnlock = () => {
    if (!this.destroyed) this.unlock();
  };
  private readonly onVisibilityChange = () => {
    if (!this.destroyed && document.visibilityState === 'visible') {
      this.reconcileActiveSync();
    }
  };
  private listeners = new Set<() => void>();

  constructor() {
    if (typeof window !== 'undefined') {
      const g = globalThis as unknown as Record<string, { destroy?: () => void } | undefined>;
      const prev = g[GLOBAL_SFX_KEY];
      if (prev && prev !== this && typeof prev.destroy === 'function') {
        prev.destroy();
      }
      g[GLOBAL_SFX_KEY] = this;

      if (import.meta.env.DEV) {
        this.loadStudioOverrides();
        this.setupDevHmrSync();
      }
      this.unsubClockSync = subscribeClockSync(() => this.reconcileActiveSync());
      document.addEventListener('visibilitychange', this.onVisibilityChange);
      this.tryAutoStart();
      window.addEventListener('pointerdown', this.onGestureUnlock, { passive: true });
      window.addEventListener('keydown', this.onGestureUnlock, { passive: true });
      window.addEventListener('touchstart', this.onGestureUnlock, { passive: true });
    }
  }

  private loadStudioOverrides() {
    if (!import.meta.env.DEV) return;
    try {
      const raw = window.localStorage.getItem('genshin73_audio_studio_v1');
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, BgmTrackSettings>;
      for (const [k, v] of Object.entries(parsed)) {
        if (v && typeof v === 'object') this.studioOverrides.set(k, v);
      }
    } catch {
      // ignore invalid storage
    }
  }

  private saveStudioOverrides() {
    if (!import.meta.env.DEV) return;
    try {
      const obj: Record<string, BgmTrackSettings> = {};
      for (const [k, v] of this.studioOverrides.entries()) obj[k] = v;
      window.localStorage.setItem('genshin73_audio_studio_v1', JSON.stringify(obj));
    } catch {
      // ignore storage quota
    }
  }

  /**
   * Attempt to start Web Audio immediately on load when the browser's autoplay policy
   * permits it (e.g. high Media Engagement Index or desktop/webview environments).
   */
  private tryAutoStart() {
    const nav = navigator as Navigator & {
      getAutoplayPolicy?: (type: string) => 'allowed' | 'allowed-muted' | 'disallowed';
    };
    if (typeof nav.getAutoplayPolicy === 'function') {
      if (nav.getAutoplayPolicy('audiocontext') === 'allowed') {
        this.unlock();
      }
      return;
    }
    this.unlock();
  }

  private makeSaturationCurve(amount = 3.2): Float32Array<ArrayBuffer> {
    const samples = 1024;
    const buf = new ArrayBuffer(samples * 4);
    const curve = new Float32Array(buf);
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / samples - 1;
      curve[i] = Math.tanh(x * amount) / Math.tanh(amount);
    }
    return curve;
  }

  private buildReverbImpulse(ctx: AudioContext, seconds = 1.1, decay = 3.8): AudioBuffer {
    const rate = ctx.sampleRate;
    const length = Math.floor(rate * seconds);
    const impulse = ctx.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
      }
    }
    return impulse;
  }

  private buildNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 1.5);
    const buf = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
    return buf;
  }

  private buildGlitchBuffers(ctx: AudioContext): AudioBuffer[] {
    const rate = ctx.sampleRate;
    const dur = 0.22;
    const len = Math.floor(rate * dur);
    const bufs: AudioBuffer[] = [];

    for (let b = 0; b < 6; b++) {
      const buf = ctx.createBuffer(1, len, rate);
      const data = buf.getChannelData(0);
      let hold = 1;
      let held = 0;
      let countdown = 0;
      const repeatGrainLen = Math.floor(rate * (0.004 + b * 0.002));
      const grain = new Float32Array(repeatGrainLen);
      for (let g = 0; g < repeatGrainLen; g++) {
        grain[g] = Math.round((Math.random() * 2 - 1) * 5) / 5;
      }

      let mode = 0;
      let modeSwitch = 0;
      for (let i = 0; i < len; i++) {
        if (modeSwitch <= 0) {
          mode = Math.floor(Math.random() * 4);
          modeSwitch = Math.floor(rate * (0.006 + Math.random() * 0.018));
          hold = 4 + Math.floor(Math.random() * 38);
        }
        modeSwitch--;

        if (mode === 0) {
          if (countdown <= 0) {
            held = Math.round((Math.random() * 2 - 1) * 6) / 6;
            countdown = hold;
          }
          countdown--;
          data[i] = held;
        } else if (mode === 1) {
          data[i] = grain[i % repeatGrainLen];
        } else if (mode === 2) {
          data[i] = Math.random() < 0.05 ? (Math.random() < 0.5 ? 0.95 : -0.95) : 0;
        } else {
          const period = 8 + Math.floor(Math.random() * 28);
          data[i] = ((i % period) < period / 2 ? 0.7 : -0.7) * (Math.random() > 0.2 ? 1 : 0.2);
        }
      }
      bufs.push(buf);
    }
    return bufs;
  }

  private buildZipBuffers(ctx: AudioContext): AudioBuffer[] {
    const rate = ctx.sampleRate;
    const len = Math.floor(rate * 0.16);
    const bufs: AudioBuffer[] = [];

    for (let b = 0; b < 4; b++) {
      const buf = ctx.createBuffer(1, len, rate);
      const data = buf.getChannelData(0);
      let phase = 0;
      let freq = 900 + Math.random() * 2400;
      let hop = 0;
      const combDelay = Math.floor(rate * (0.002 + b * 0.0014));

      for (let i = 0; i < len; i++) {
        if (hop <= 0) {
          freq = 480 + Math.random() * 4600;
          hop = Math.floor(rate * (0.004 + Math.random() * 0.01));
        }
        hop--;
        phase += (2 * Math.PI * freq) / rate;
        const raw = Math.tanh(Math.sin(phase + Math.sin(phase * 2.7) * 1.8) * 2.2);
        const delayed = i >= combDelay ? data[i - combDelay] * 0.45 : 0;
        data[i] = Math.max(-1, Math.min(1, raw * 0.65 + delayed));
      }
      bufs.push(buf);
    }
    return bufs;
  }

  private biquadBandpass(samples: Float32Array, sr: number, freq: number, q: number): Float32Array {
    const w0 = (2 * Math.PI * freq) / sr;
    const alpha = Math.sin(w0) / (2 * q);
    const b0 = alpha;
    const b1 = 0;
    const b2 = -alpha;
    const a0 = 1 + alpha;
    const a1 = -2 * Math.cos(w0);
    const a2 = 1 - alpha;
    const cB0 = b0 / a0;
    const cB1 = b1 / a0;
    const cB2 = b2 / a0;
    const cA1 = a1 / a0;
    const cA2 = a2 / a0;
    let x1 = 0;
    let x2 = 0;
    let y1 = 0;
    let y2 = 0;
    const out = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const x = samples[i];
      const y = cB0 * x + cB1 * x1 + cB2 * x2 - cA1 * y1 - cA2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = y;
      out[i] = y;
    }
    return out;
  }

  /**
   * Synthesize realistic mechanical lever-escapement clock-hand impulses
   * (primary tooth unlock transient + ~7.5ms banking-pin doublet + multi-mode casing knock).
   */
  private buildClockBuffers(ctx: AudioContext, isTock: boolean): AudioBuffer[] {
    const sr = ctx.sampleRate;
    const dur = 0.055;
    const len = Math.floor(sr * dur);
    const bufs: AudioBuffer[] = [];

    for (let v = 0; v < 2; v++) {
      const shift = 1 + (v === 0 ? -0.022 : 0.022);
      const bounceIdx = Math.floor(((isTock ? 0.0071 : 0.0082) + v * 0.0004) * sr);
      const exc = new Float32Array(len);

      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const wn = Math.random() * 2 - 1;
        // Soft-attack tooth unlock impulse + short micro-scrape
        const imp1 = (i < 4 ? Math.sin((Math.PI * (i + 1)) / 5) * 0.28 : 0) + wn * Math.exp(-t / 0.0009);
        let imp2 = 0;
        if (i >= bounceIdx) {
          const tb = (i - bounceIdx) / sr;
          const j = i - bounceIdx;
          imp2 =
            (j < 4 ? Math.sin((Math.PI * (j + 1)) / 5) * 0.14 : 0) +
            wn * 0.44 * Math.exp(-tb / 0.00075);
        }
        exc[i] = imp1 + imp2;
      }

      const fEsc = (isTock ? 2750 : 3650) * shift;
      const fBridge = (isTock ? 1320 : 1720) * shift;
      const fCase = (isTock ? 430 : 580) * shift;

      const esc = this.biquadBandpass(exc, sr, fEsc, 2.3);
      const brg = this.biquadBandpass(exc, sr, fBridge, 2.9);
      const cas = this.biquadBandpass(exc, sr, fCase, 2.0);

      const mix = new Float32Array(len);
      let peak = 1e-6;
      const casWeight = isTock ? 0.68 : 0.52;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const env = Math.exp(-t / 0.012);
        const s = (esc[i] * 0.85 + brg[i] * 0.68 + cas[i] * casWeight) * env;
        mix[i] = s;
        const av = Math.abs(s);
        if (av > peak) peak = av;
      }

      const buf = ctx.createBuffer(1, len, sr);
      const data = buf.getChannelData(0);
      const fadeSamples = Math.min(96, len);
      for (let i = 0; i < len; i++) {
        const fadeOut = i >= len - fadeSamples ? (len - i) / fadeSamples : 1;
        data[i] = (mix[i] / peak) * 0.86 * fadeOut;
      }
      bufs.push(buf);
    }
    return bufs;
  }

  private clampVol(value: number): number {
    return Number.isFinite(value) ? Math.max(0, Math.min(2, value)) : 0;
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined' || this.destroyed) return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      const ctx = new AudioCtx();

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 1;
      master.connect(ctx.destination);

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      comp.knee.value = 6;
      comp.ratio.value = 10;
      comp.attack.value = 0.002;
      comp.release.value = 0.18;
      comp.connect(master);

      const sfxBus = ctx.createGain();
      sfxBus.gain.value = this.clampVol(BGM.sfxVolume);
      sfxBus.connect(comp);

      // BGM stays outside heavy SFX compression so glitches/bass never pump music volume
      const bgmLevel = ctx.createGain();
      bgmLevel.gain.value = this.clampVol(BGM.volume);
      bgmLevel.connect(master);

      // Deep 3.0s dark cathedral reverb for tape-stop Slow+Reverb & echoing clock transitions
      const transConvolver = ctx.createConvolver();
      transConvolver.buffer = this.buildReverbImpulse(ctx, 3.0, 2.3);
      const transLp = ctx.createBiquadFilter();
      transLp.type = 'lowpass';
      transLp.frequency.value = 2400;
      const transitionReverb = ctx.createGain();
      transitionReverb.gain.value = 0.85;
      transitionReverb.connect(transConvolver);
      transConvolver.connect(transLp);
      transLp.connect(master);

      // Dry kick-punch sidechain (pre-reverb so 3s reverb tails never smear kick transients)
      const kickBand = ctx.createBiquadFilter();
      kickBand.type = 'bandpass';
      kickBand.frequency.value = 105;
      kickBand.Q.value = 0.9;
      const kickNorm = ctx.createGain();
      kickNorm.gain.value = 1 / Math.max(0.2, this.clampVol(BGM.volume));
      const bgmAnalyser = ctx.createAnalyser();
      bgmAnalyser.fftSize = 256;
      bgmLevel.connect(kickBand);
      kickBand.connect(kickNorm);
      kickNorm.connect(bgmAnalyser);
      this.bgmAnalyser = bgmAnalyser;
      const bgmSpectrum = ctx.createAnalyser();
      bgmSpectrum.fftSize = 128;
      bgmSpectrum.smoothingTimeConstant = 0.8;
      bgmLevel.connect(bgmSpectrum);
      this.bgmSpectrum = bgmSpectrum;
      this.spectrumBins = new Uint8Array(new ArrayBuffer(bgmSpectrum.frequencyBinCount));
      this.timeDomainBins = new Float32Array(new ArrayBuffer(bgmAnalyser.fftSize * 4));

      const dry = ctx.createGain();
      dry.gain.value = 1;
      dry.connect(sfxBus);

      // Glitch room reverb
      const convolver = ctx.createConvolver();
      convolver.buffer = this.buildReverbImpulse(ctx, 1.2, 3.6);
      const wetFilter = ctx.createBiquadFilter();
      wetFilter.type = 'bandpass';
      wetFilter.frequency.value = 1800;
      wetFilter.Q.value = 0.7;
      const wet = ctx.createGain();
      wet.gain.value = 0.22;
      wet.connect(convolver);
      convolver.connect(wetFilter);
      wetFilter.connect(sfxBus);

      // Heavy rainbow sub-bass saturation bus (adds rich 50-120Hz harmonic weight)
      const bassBus = ctx.createWaveShaper();
      bassBus.curve = this.makeSaturationCurve(3.4);
      bassBus.oversample = '2x';
      bassBus.connect(sfxBus);
      bassBus.connect(kickBand);

      // Deep long 2.4s low-passed cathedral reverb specifically for rainbow bass drops
      const bassConvolver = ctx.createConvolver();
      bassConvolver.buffer = this.buildReverbImpulse(ctx, 2.4, 2.4);
      const bassLp = ctx.createBiquadFilter();
      bassLp.type = 'lowpass';
      bassLp.frequency.value = 950;
      const subReverb = ctx.createGain();
      subReverb.gain.value = 0.48;
      subReverb.connect(bassConvolver);
      bassConvolver.connect(bassLp);
      bassLp.connect(sfxBus);

      this.ctx = ctx;
      this.master = master;
      this.sfxBus = sfxBus;
      this.bgmLevel = bgmLevel;
      this.transitionReverb = transitionReverb;
      this.dry = dry;
      this.wet = wet;
      this.bassBus = bassBus;
      this.subReverb = subReverb;
      this.noiseBuf = this.buildNoiseBuffer(ctx);
      this.glitchBufs = this.buildGlitchBuffers(ctx);
      this.zipBufs = this.buildZipBuffers(ctx);
      this.tickBufs = this.buildClockBuffers(ctx, false);
      this.tockBufs = this.buildClockBuffers(ctx, true);
    }
    return this.ctx;
  }

  private notify() {
    for (const fn of this.listeners) fn();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  isMuted(): boolean {
    return this.muted;
  }

  isReady(): boolean {
    return this.unlocked && this.ctx?.state === 'running';
  }

  /**
   * The music's spectrum (64 bins, 0-255, low to high), or null while muted or silent.
   * Read once per frame by the stage for its gentle music-following touches.
   */
  getMusicSpectrum(): Uint8Array | null {
    const an = this.bgmSpectrum;
    const bins = this.spectrumBins;
    if (this.destroyed || this.muted || !an || !bins || this.ctx?.state !== 'running') return null;
    an.getByteFrequencyData(bins);
    return bins;
  }

  /** Dry 105Hz bandpass linear-RMS kick/drop onset detector (immune to reverb & sub-drone walls). */
  getMusicEnergy(): { level: number; bass: number; hit: number } {
    const an = this.bgmAnalyser;
    const samples = this.timeDomainBins;
    const ctx = this.ctx;
    if (
      this.destroyed ||
      this.muted ||
      !an ||
      !samples ||
      !ctx ||
      ctx.state !== 'running' ||
      (!this.activeVoice && this.fadingVoices.size === 0 && performance.now() > this.phaseBassEndsAt)
    ) {
      this.bassAvg *= 0.85;
      this.prevSubEnergy = 0;
      this.hitEnvelope *= 0.8;
      return { level: 0, bass: 0, hit: 0 };
    }
    const now = performance.now();
    const dt =
      this.lastEnergyMs > 0 ? Math.min(0.05, Math.max(0.004, (now - this.lastEnergyMs) / 1000)) : 0.016;
    this.lastEnergyMs = now;

    an.getFloatTimeDomainData(samples);
    let sumSq = 0;
    let peak = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      sumSq += s * s;
      const a = Math.abs(s);
      if (a > peak) peak = a;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, samples.length));
    const energy = Math.min(1.5, rms * 2.4 + peak * 0.45);

    // Slow adaptive baseline (~260ms) so kick spikes punch cleanly even over heavy sustained bass
    const avgAlpha = 1 - Math.exp(-dt * 3.8);
    this.bassAvg += (energy - this.bassAvg) * avgAlpha;

    const ratio = energy / Math.max(0.035, this.bassAvg);
    const flux = energy - this.prevSubEnergy;
    this.prevSubEnergy = energy;

    if (energy > 0.05 && (ratio > 1.24 || (ratio > 1.14 && flux > 0.04))) {
      const impulse = Math.min(1, (ratio - 1.12) * 2.2 + Math.max(0, flux) * 2.4);
      if (impulse > this.hitEnvelope) {
        this.hitEnvelope = impulse;
      }
    }

    const hit = this.hitEnvelope;
    this.hitEnvelope *= Math.exp(-dt * 13);
    if (this.hitEnvelope < 0.008) this.hitEnvelope = 0;

    return { level: Math.min(1, energy), bass: Math.min(1, rms * 3.2), hit };
  }

  unlock(): boolean {
    if (this.destroyed) return false;
    if (this.unlocked && this.ctx?.state === 'running') return true;
    const ctx = this.ensureContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(() => {
          if (this.destroyed) return;
          this.unlocked = ctx.state === 'running';
          if (this.unlocked) this.maybeStartBgm();
          this.notify();
        })
        .catch(() => {});
    } else {
      this.unlocked = true;
      this.maybeStartBgm();
      this.notify();
    }
    return this.unlocked;
  }

  setMuted(next: boolean) {
    if (this.destroyed) return;
    this.muted = next;
    if (next) {
      this.stopFadingVoices();
      this.cancelPendingPhaseBass();
    } else {
      this.unlock();
    }
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(next ? 0 : 1, this.ctx.currentTime, 0.025);
    }
    if (!next) this.maybeStartBgm();
    this.notify();
  }

  private targetBgmGain(): number {
    const stageMult = this.stagePlaylist?.volume ?? 1;
    return this.clampVol(BGM.volume * stageMult);
  }

  private getEffectiveSettings(track: BgmTrackInfo): EffectiveTrackSettings {
    const stageRule = this.stagePlaylist?.stageRule;
    const override = import.meta.env.DEV ? this.studioOverrides.get(track.id) : undefined;
    return mergeTrackSettings(track, stageRule, override);
  }

  private trackIdsEqual(a: BgmTrackInfo[], b: BgmTrackInfo[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i].id !== b[i].id || a[i].url !== b[i].url) return false;
    }
    return true;
  }

  private buildTrackOrder(
    tracks: BgmTrackInfo[],
    mode: BgmPlayMode,
    avoidFirstId?: string,
  ): BgmTrackInfo[] {
    if (tracks.length <= 1) return [...tracks];
    if (mode === 'random-loop') {
      const idx = Math.floor(Math.random() * tracks.length);
      return [tracks[idx]];
    }
    if (mode === 'shuffle') {
      const arr = [...tracks];
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      if (avoidFirstId && arr.length > 1 && arr[0].id === avoidFirstId) {
        [arr[0], arr[arr.length - 1]] = [arr[arr.length - 1], arr[0]];
      }
      return arr;
    }
    return [...tracks];
  }

  private clearBgmTimers() {
    this.bgmLoadingEpoch = null;
    if (this.bgmDropTimer !== null) {
      window.clearTimeout(this.bgmDropTimer);
      this.bgmDropTimer = null;
    }
    if (this.bgmPrewarmTimer !== null) {
      window.clearTimeout(this.bgmPrewarmTimer);
      this.bgmPrewarmTimer = null;
    }
    if (this.bgmMonitorTimer !== null) {
      window.clearInterval(this.bgmMonitorTimer);
      this.bgmMonitorTimer = null;
    }
  }

  private cleanupVoice(voice: BgmVoice | null) {
    if (!voice) return;
    this.fadingVoices.delete(voice);
    if (voice.stopTimer !== null) {
      window.clearTimeout(voice.stopTimer);
      voice.stopTimer = null;
    }
    try {
      voice.src.onended = null;
      voice.src.stop();
    } catch {
      // ignore already-stopped nodes
    }
    try {
      voice.src.disconnect();
      voice.hpFilter.disconnect();
      voice.filter.disconnect();
      voice.dryGain.disconnect();
      voice.wetGain.disconnect();
      voice.trackGain.disconnect();
      voice.tailGain.disconnect();
    } catch {
      // ignore disconnect cleanup
    }
  }

  private stopFadingVoices() {
    for (const fv of Array.from(this.fadingVoices)) {
      this.cleanupVoice(fv);
    }
    this.fadingVoices.clear();
  }

  private cancelPendingPhaseBass() {
    this.phaseDropEpoch++;
    if (this.phaseDropTimer !== null) {
      window.clearTimeout(this.phaseDropTimer);
      this.phaseDropTimer = null;
    }
    this.phaseBassEndsAt = 0;
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stopBgm();
    this.unsubClockSync?.();
    this.unsubClockSync = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerdown', this.onGestureUnlock);
      window.removeEventListener('keydown', this.onGestureUnlock);
      window.removeEventListener('touchstart', this.onGestureUnlock);
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
    for (const tid of this.patchBroadcastTimers.values()) {
      window.clearTimeout(tid);
    }
    this.patchBroadcastTimers.clear();
    this.listeners.clear();
    this.bgmCache.clear();
    this.bgmInFlight.clear();
    this.prewarmRetryAt.clear();
    this.waveformCache.clear();
    const ctx = this.ctx;
    this.ctx = null;
    this.master = null;
    this.sfxBus = null;
    this.bgmLevel = null;
    this.bgmAnalyser = null;
    this.bgmSpectrum = null;
    this.spectrumBins = null;
    this.timeDomainBins = null;
    this.transitionReverb = null;
    this.dry = null;
    this.wet = null;
    this.bassBus = null;
    this.subReverb = null;
    if (ctx && ctx.state !== 'closed') {
      void ctx.close().catch(() => {});
    }
  }

  private getVoicePositionSec(voice: BgmVoice, ctxTime?: number): number {
    const ctx = this.ctx;
    const nowCtx = ctxTime ?? ctx?.currentTime ?? voice.anchorCtxTime;
    const elapsed = Math.max(0, nowCtx - voice.anchorCtxTime) * voice.rate;
    const raw = voice.anchorTrackSec + elapsed;
    if (voice.looping && voice.loopEnd > voice.loopStart) {
      if (raw >= voice.loopEnd) {
        const span = voice.loopEnd - voice.loopStart;
        return voice.loopStart + ((raw - voice.loopStart) % span);
      }
      return Math.max(0, raw);
    }
    return Math.min(voice.endSec, Math.max(0, raw));
  }

  private resolveLoopBounds(
    duration: number,
    settings: EffectiveTrackSettings,
  ): { startSec: number; endSec: number; loopStart: number; loopEnd: number } {
    return resolveTrackBounds(duration, settings);
  }

  private isClockSyncActive(): boolean {
    return (
      BGM.syncToClock &&
      TIME_SCALE === 1 &&
      !HAS_CUSTOM_TIME &&
      this.studioPreviewStage === null &&
      !this.manualStudioControl
    );
  }

  private getCurrentCountdownHourIndex(): number {
    return -Math.floor(remainingMs() / COUNTDOWN_HOUR_MS) || 0;
  }

  private isHourlyLoopExitEnabled(): boolean {
    return (
      BGM.loop &&
      BGM.hourlyLoopExit &&
      TIME_SCALE === 1 &&
      this.studioPreviewStage === null &&
      !this.manualStudioControl
    );
  }

  private shouldExitSingleLoop(av: BgmVoice): boolean {
    return Boolean(
      av.singleLoop &&
        !av.exitingLoop &&
        !av.fadingOut &&
        av.cycleHourIndex !== null &&
        this.isHourlyLoopExitEnabled() &&
        hasInnerLoopBounds(av) &&
        this.getCurrentCountdownHourIndex() > av.cycleHourIndex,
    );
  }

  private triggerVoiceLoopExit(av: BgmVoice) {
    av.exitingLoop = true;
    if (av.looping && this.ctx) {
      const t = this.ctx.currentTime;
      av.anchorTrackSec = this.getVoicePositionSec(av, t);
      av.anchorCtxTime = t;
      av.looping = false;
      av.src.loop = false;
    }
  }

  private reconcileVoiceWithClock(av: BgmVoice, immediate = false) {
    const pl = this.stagePlaylist;
    if (!pl || !this.isClockSyncActive() || av.fadingOut) return;
    const targetMs = getEffectiveTargetMs(DEFAULT_TARGET_MS);
    const expected = resolveSyncedBgmTarget(pl, syncedNowMs(), targetMs, this.runtimeDurations);
    if (!expected || expected.inBridgeDelayMs > 0) return;

    const voiceAgeSec = Math.max(0, (this.ctx?.currentTime ?? av.anchorCtxTime) - av.anchorCtxTime);

    if (expected.track.id !== av.track.id) {
      // Avoid reverting a crossfaded incoming track within +/-450ms of the sync seam.
      if (!immediate && voiceAgeSec < 0.45) return;
      this.cleanupVoice(this.activeVoice);
      this.activeVoice = null;
      this.stopFadingVoices();
      this.scheduleNextTrackPlayback(0);
      return;
    }

    if (!immediate && voiceAgeSec < 0.45) return;

    if (av.singleLoop) {
      av.cycleHourIndex = expected.cycleHourIndex;
      if (expected.exitingLoop && !av.exitingLoop) {
        this.triggerVoiceLoopExit(av);
      } else if (!expected.exitingLoop && av.exitingLoop) {
        av.exitingLoop = false;
        this.applyLiveSettingsToVoice(av, this.getEffectiveSettings(av.track));
      }
    }

    const pos = this.getVoicePositionSec(av);
    const driftSec = Math.abs(pos - expected.offsetSec);
    if (driftSec > 0.45 * av.rate && av.src.buffer) {
      const epoch = ++this.bgmEpoch;
      this.startTrackFromBuffer(
        av.track,
        av.src.buffer,
        epoch,
        expected.offsetSec,
        true,
        false,
        {
          cycleHourIndex: expected.cycleHourIndex,
          exitingLoop: expected.exitingLoop,
        },
      );
    }
  }

  private reconcileActiveSync() {
    if (
      this.destroyed ||
      this.suppressClockSync ||
      !this.activeVoice ||
      this.bgmPaused ||
      this.muted ||
      this.ctx?.state !== 'running'
    ) {
      return;
    }
    this.reconcileVoiceWithClock(this.activeVoice);
  }

  private isSingleLoopMode(): boolean {
    return Boolean(
      BGM.loop &&
        this.stagePlaylist &&
        (this.stageTrackOrder.length <= 1 || this.stagePlaylist.mode === 'random-loop'),
    );
  }

  private scheduleEqualPowerFade(
    gainParam: AudioParam,
    from: number,
    to: number,
    startSec: number,
    durationSec: number,
    curve: 'cosOut' | 'sinIn',
  ) {
    gainParam.cancelScheduledValues(startSec);
    const safeFrom = Math.max(0.0001, from);
    const safeTo = Math.max(0.0001, to);
    gainParam.setValueAtTime(safeFrom, startSec);
    if (durationSec <= 0.02) {
      gainParam.linearRampToValueAtTime(safeTo, startSec + Math.max(0.012, durationSec));
      return;
    }
    const steps = 16;
    for (let i = 1; i <= steps; i++) {
      const u = i / steps;
      const weight =
        curve === 'sinIn' ? Math.sin(u * Math.PI * 0.5) : Math.cos(u * Math.PI * 0.5);
      const amp =
        curve === 'sinIn'
          ? safeFrom + (safeTo - safeFrom) * weight
          : safeTo + (safeFrom - safeTo) * weight;
      gainParam.linearRampToValueAtTime(Math.max(0.0001, amp), startSec + durationSec * u);
    }
  }

  private schedulePerceptualFade(
    gainParam: AudioParam,
    from: number,
    to: number,
    startSec: number,
    durationSec: number,
  ) {
    this.scheduleEqualPowerFade(
      gainParam,
      from,
      to,
      startSec,
      durationSec,
      to > from ? 'sinIn' : 'cosOut',
    );
  }

  private crossfadeOutVoice(voice: BgmVoice, durationSec: number) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || this.destroyed) {
      this.cleanupVoice(voice);
      return;
    }
    this.stopFadingVoices();
    this.fadingVoices.add(voice);
    voice.src.onended = null;
    voice.looping = false;
    voice.src.loop = false;
    voice.fadingOut = true;

    const t = ctx.currentTime;
    const dur = Math.max(0.05, durationSec);
    this.scheduleEqualPowerFade(
      voice.tailGain.gain,
      Math.max(0.0001, voice.tailGain.gain.value),
      0.0001,
      t,
      dur,
      'cosOut',
    );
    const stopAt = t + dur + 0.06;
    try {
      voice.src.stop(stopAt);
    } catch {
      // ignore if already stopped
    }
    voice.stopTimer = window.setTimeout(() => {
      voice.stopTimer = null;
      this.cleanupVoice(voice);
    }, dur * 1000 + 100);
  }

  private applyLiveSettingsToVoice(voice: BgmVoice, settings: EffectiveTrackSettings) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const bounds = this.resolveLoopBounds(voice.duration, settings);

    if (Math.abs(voice.rate - settings.playbackRate) > 0.0005) {
      voice.anchorTrackSec = this.getVoicePositionSec(voice, t);
      voice.anchorCtxTime = t;
      voice.rate = settings.playbackRate;
      voice.src.playbackRate.setTargetAtTime(voice.rate, t, 0.02);
    }

    voice.hpFilter.frequency.setTargetAtTime(settings.highpassHz, t, 0.02);
    voice.filter.frequency.setTargetAtTime(settings.lowpassHz, t, 0.02);
    voice.trackGain.gain.setTargetAtTime(this.clampVol(settings.volume), t, 0.025);

    const revTarget = settings.reverb * Math.max(0.15, this.targetBgmGain());
    voice.wetGain.gain.setTargetAtTime(revTarget, t, 0.03);

    voice.startSec = bounds.startSec;
    voice.endSec = bounds.endSec;
    voice.loopStart = bounds.loopStart;
    voice.loopEnd = bounds.loopEnd;
    voice.fadeOutSec = settings.fadeOutSec;

    const shouldNativeLoop = voice.singleLoop && !voice.exitingLoop && settings.fadeOutSec <= 0.05;
    if (voice.looping !== shouldNativeLoop) {
      voice.anchorTrackSec = this.getVoicePositionSec(voice, t);
      voice.anchorCtxTime = t;
      voice.looping = shouldNativeLoop;
      voice.src.loop = shouldNativeLoop;
    }
    if (voice.looping) {
      voice.src.loopStart = bounds.loopStart;
      voice.src.loopEnd = bounds.loopEnd;
    }

    // If user extends Fade-Out / End / Loop-B past current playhead while fading, cancel pending fade-out.
    if (voice.fadingOut && !voice.looping) {
      const boundary =
        voice.singleLoop && !voice.exitingLoop && voice.anchorTrackSec <= voice.loopEnd + 0.08
          ? voice.loopEnd
          : voice.endSec;
      const effFadeOut = voice.singleLoop
        ? voice.fadeOutSec
        : voice.fadeOutSec > 0.01
          ? voice.fadeOutSec
          : BGM.trackFadeSec;
      const pos = this.getVoicePositionSec(voice, t);
      const triggerAt = boundary - effFadeOut * voice.rate;
      if (effFadeOut <= 0.01 || pos < triggerAt - 0.05) {
        voice.fadingOut = false;
        this.schedulePerceptualFade(voice.tailGain.gain, voice.tailGain.gain.value, 1, t, 0.12);
      }
    }
  }

  /**
   * Update active countdown music stage (5 day-range brackets), live volume, and play mode.
   * Performs a Tape-Stop Slow+Reverb + slowing clock echoes bridge when crossing between stage pools.
   */
  setMusicStage(stageId: BgmStageId, revealed: boolean, justCrossedZero = false) {
    if (this.destroyed) return;
    this.timelineStageId = stageId;
    this.stageRevealed = revealed;

    const effectiveStage = this.studioPreviewStage ?? stageId;
    const effectiveCrossZero = this.studioPreviewStage ? false : justCrossedZero;
    this.applyStageSelection(effectiveStage, effectiveCrossZero, false);
  }

  private applyStageSelection(
    effectiveStage: BgmStageId,
    justCrossedZero: boolean,
    forceSlowTransition: boolean,
  ) {
    if (this.destroyed) return;
    const nextPl = resolveStagePlaylist(effectiveStage);

    if (this.ctx && this.sfxBus) {
      this.sfxBus.gain.setTargetAtTime(this.clampVol(BGM.sfxVolume), this.ctx.currentTime, 0.03);
    }

    if (!nextPl) {
      this.bgmEpoch++;
      this.clearBgmTimers();
      this.stopFadingVoices();
      this.cancelPendingPhaseBass();
      this.cleanupVoice(this.activeVoice);
      this.activeVoice = null;
      this.stagePlaylist = null;
      this.stageTrackOrder = [];
      this.currentTrackMeta = null;
      this.notify();
      return;
    }

    const poolChanged =
      !this.stagePlaylist ||
      this.stagePlaylist.poolKey !== nextPl.poolKey ||
      !this.trackIdsEqual(this.stagePlaylist.tracks, nextPl.tracks);

    const prevMode = this.stagePlaylist?.mode;
    this.stagePlaylist = nextPl;

    if (this.ctx && this.bgmLevel) {
      this.bgmLevel.gain.setTargetAtTime(this.targetBgmGain(), this.ctx.currentTime, 0.04);
    }

    if (!poolChanged && !forceSlowTransition) {
      if (prevMode !== nextPl.mode) {
        const currentId = this.activeVoice?.track.id ?? this.currentTrackMeta?.id;
        this.stageTrackOrder = this.buildTrackOrder(nextPl.tracks, nextPl.mode);
        const curIdx = currentId ? this.stageTrackOrder.findIndex((t) => t.id === currentId) : -1;
        this.stageTrackPos = curIdx >= 0 ? curIdx : 0;
      }
      if (this.activeVoice) {
        const settings = this.getEffectiveSettings(this.activeVoice.track);
        this.applyLiveSettingsToVoice(this.activeVoice, settings);
      } else if (this.bgmDropTimer === null && !this.bgmPaused) {
        this.scheduleNextTrackPlayback(0);
      }
      this.notify();
      return;
    }

    const targetMs = getEffectiveTargetMs(DEFAULT_TARGET_MS);
    const syncPreview = this.isClockSyncActive()
      ? resolveSyncedBgmTarget(nextPl, syncedNowMs(), targetMs, this.runtimeDurations)
      : null;
    if (syncPreview) {
      this.stageTrackOrder = syncPreview.trackOrder;
      this.stageTrackPos = syncPreview.trackIndex;
      this.currentTrackMeta = syncPreview.track;
    } else {
      this.stageTrackOrder = this.buildTrackOrder(nextPl.tracks, nextPl.mode);
      this.stageTrackPos = 0;
      this.currentTrackMeta = this.stageTrackOrder[0] ?? null;
    }

    const nowMs = performance.now();
    const oldVoice = this.activeVoice;
    this.activeVoice = null;
    this.bgmPaused = false;
    this.prewarmedStageId = null;
    this.clearBgmTimers();
    const remainingBassWait = Math.max(0, this.phaseBassEndsAt - nowMs);
    const zeroBridgeMs = BGM_TRANSITION.enabled
      ? Math.round(BGM_TRANSITION.zeroDurationSec * 1000)
      : 0;

    if (oldVoice && BGM_TRANSITION.enabled && !this.muted) {
      const rapidDemoSwitch =
        !forceSlowTransition && TIME_SCALE > 1 && nowMs - this.lastStageSwitchAt < 3500;
      this.lastStageSwitchAt = nowMs;

      if (rapidDemoSwitch) {
        this.stopFadingVoices();
        this.cleanupVoice(oldVoice);
        this.scheduleNextTrackPlayback(remainingBassWait, undefined, true);
      } else {
        const waitMs = Math.max(
          this.triggerSlowReverbTransition(oldVoice, justCrossedZero),
          remainingBassWait,
        );
        this.scheduleNextTrackPlayback(waitMs, undefined, waitMs > 0);
      }
    } else {
      this.stopFadingVoices();
      this.cleanupVoice(oldVoice);
      this.lastStageSwitchAt = nowMs;
      const waitMs = Math.max(justCrossedZero ? zeroBridgeMs : 0, remainingBassWait);
      this.scheduleNextTrackPlayback(waitMs, undefined, waitMs > 0);
    }
    this.notify();
  }

  /**
   * Execute real-time Tape-Stop Slow+Reverb on the outgoing BGM voice + slowing echoed clock hits.
   */
  private triggerSlowReverbTransition(voice: BgmVoice, isZeroClimax: boolean): number {
    this.stopFadingVoices();
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || this.destroyed) {
      this.cleanupVoice(voice);
      return 0;
    }

    this.lastSlowTransitionAt = performance.now();
    this.fadingVoices.add(voice);

    const t = ctx.currentTime;
    const dur = Math.max(1.2, BGM_TRANSITION.durationSec);
    const minRate = Math.max(0.08, Math.min(0.85, BGM_TRANSITION.minPlaybackRate));
    const lowEnd = Math.max(180, BGM_TRANSITION.lowpassEndHz);
    const startRate = voice.rate;
    const startFilter = voice.filter.frequency.value || 18000;
    const startWet = voice.wetGain.gain.value || 0.0001;
    const sendTarget = Math.min(
      1.5,
      Math.max(0.05, BGM_TRANSITION.reverbSend) * Math.max(0.32, this.targetBgmGain()) * 1.15,
    );

    voice.src.onended = null;
    voice.src.loop = false;

    const slowDur = isZeroClimax ? 1.05 : Math.min(1.15, dur * 0.45);
    voice.src.playbackRate.cancelScheduledValues(t);
    voice.src.playbackRate.setValueAtTime(Math.max(0.1, startRate), t);
    voice.src.playbackRate.exponentialRampToValueAtTime(minRate, t + slowDur * 0.66);

    // Open overly tight track LPFs gently at onset so pitch bend remains unmistakable before darkening.
    voice.filter.frequency.cancelScheduledValues(t);
    voice.filter.frequency.setValueAtTime(Math.max(200, startFilter), t);
    if (startFilter < 2400) {
      voice.filter.frequency.linearRampToValueAtTime(2400, t + 0.05);
    }
    voice.filter.frequency.exponentialRampToValueAtTime(
      lowEnd,
      t + (isZeroClimax ? 0.9 : slowDur * 0.86),
    );

    const wetEndSec = isZeroClimax ? 1.45 : Math.max(1.25, Math.min(dur - 0.68, slowDur * 1.48));
    const curTail = Math.max(0.0001, voice.tailGain.gain.value);

    voice.dryGain.gain.cancelScheduledValues(t);
    voice.dryGain.gain.setValueAtTime(1, t);
    if (isZeroClimax) {
      // Audible tape-stop plunge right into the 0.36-0.43s blackout silence vacuum.
      voice.dryGain.gain.linearRampToValueAtTime(0.68, t + 0.34);
      voice.dryGain.gain.linearRampToValueAtTime(0.06, t + 0.42);
      voice.dryGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
    } else {
      voice.dryGain.gain.linearRampToValueAtTime(0.72, t + Math.min(0.45, slowDur * 0.45));
      voice.dryGain.gain.linearRampToValueAtTime(0.22, t + Math.min(0.78, slowDur * 0.78));
      voice.dryGain.gain.exponentialRampToValueAtTime(0.0001, t + Math.min(1.12, slowDur * 1.12));
    }

    voice.wetGain.gain.cancelScheduledValues(t);
    voice.wetGain.gain.setValueAtTime(Math.max(0.0001, startWet), t);
    voice.wetGain.gain.linearRampToValueAtTime(sendTarget, t + (isZeroClimax ? 0.25 : 0.22));
    voice.wetGain.gain.linearRampToValueAtTime(
      sendTarget * (isZeroClimax ? 0.72 : 0.85),
      t + (isZeroClimax ? 0.8 : Math.min(0.9, wetEndSec * 0.6)),
    );
    voice.wetGain.gain.exponentialRampToValueAtTime(0.0001, t + wetEndSec);

    voice.tailGain.gain.cancelScheduledValues(t);
    voice.tailGain.gain.setValueAtTime(curTail, t);
    voice.tailGain.gain.linearRampToValueAtTime(Math.max(curTail, 0.96), t + 0.04);
    if (!isZeroClimax) {
      voice.tailGain.gain.linearRampToValueAtTime(0.88, t + Math.min(0.88, wetEndSec * 0.58));
    }
    voice.tailGain.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(1.2, wetEndSec - 0.04));

    const stopAtSec = isZeroClimax
      ? 1.55
      : Math.min(dur - 0.58, Math.max(1.35, wetEndSec + 0.08));
    try {
      voice.src.stop(t + stopAtSec);
    } catch {
      // ignore if already ended
    }
    voice.stopTimer = window.setTimeout(() => {
      voice.stopTimer = null;
      this.cleanupVoice(voice);
    }, stopAtSec * 1000 + 120);

    if (!isZeroClimax) {
      this.scheduleSlowClockEchoes(t, Math.min(0.75, dur * 0.34));
    }

    return isZeroClimax
      ? Math.round(BGM_TRANSITION.zeroDurationSec * 1000)
      : Math.round(dur * 1000);
  }

  private scheduleSlowClockEchoes(t: number, dur: number) {
    const a = this.activeOut();
    if (!a || !this.transitionReverb) return;
    const { ctx, dry } = a;
    const count = Math.max(0, Math.min(5, Math.round(BGM_TRANSITION.clockHits)));
    const ratios = [0.2, 0.48, 0.78, 0.92, 1.0];
    const rates = [0.95, 0.82, 0.7, 0.62, 0.56];

    for (let i = 0; i < count; i++) {
      const hitAt = t + dur * (ratios[i] ?? 0.5);
      const isTock = i % 2 === 1;
      const pool = isTock ? this.tockBufs : this.tickBufs;
      if (pool.length === 0) continue;

      const src = ctx.createBufferSource();
      src.buffer = pool[i % pool.length];
      src.playbackRate.setValueAtTime(rates[i] ?? 0.72, hitAt);

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(4600 - i * 750, hitAt);

      const dG = ctx.createGain();
      dG.gain.setValueAtTime(0.45, hitAt);
      const wG = ctx.createGain();
      wG.gain.setValueAtTime(0.85, hitAt);

      src.connect(lp);
      if (typeof ctx.createStereoPanner === 'function') {
        const pan = ctx.createStereoPanner();
        pan.pan.setValueAtTime(isTock ? 0.18 : -0.18, hitAt);
        lp.connect(pan);
        pan.connect(dG);
        pan.connect(wG);
      } else {
        lp.connect(dG);
        lp.connect(wG);
      }
      dG.connect(dry);
      wG.connect(this.transitionReverb);
      src.start(hitAt);
    }
  }

  stopBgm() {
    this.bgmEpoch++;
    this.clearBgmTimers();
    this.stopFadingVoices();
    this.cancelPendingPhaseBass();
    this.cleanupVoice(this.activeVoice);
    this.activeVoice = null;
  }

  private computeWaveformPeaks(url: string, buf: AudioBuffer, bars = 120): number[] {
    const cached = this.waveformCache.get(url);
    if (cached && cached.length === bars) return cached;

    const ch0 = buf.getChannelData(0);
    const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
    const len = ch0.length;
    const step = Math.max(1, Math.floor(len / bars));
    const sampleStride = Math.max(1, Math.floor(step / 48));
    const peaks: number[] = [];
    let globalMax = 1e-4;

    for (let i = 0; i < bars; i++) {
      const start = i * step;
      const end = Math.min(len, start + step);
      let mx = 0;
      for (let j = start; j < end; j += sampleStride) {
        const v0 = Math.abs(ch0[j]);
        const v1 = ch1 ? Math.abs(ch1[j]) : v0;
        const v = (v0 + v1) * 0.5;
        if (v > mx) mx = v;
      }
      peaks.push(mx);
      if (mx > globalMax) globalMax = mx;
    }

    const norm = peaks.map((p) => Math.max(0.06, Math.min(1, p / globalMax)));
    this.waveformCache.set(url, norm);
    return norm;
  }

  private evictBgmCacheIfNeeded(incomingUrl: string) {
    const maxEntries =
      typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches ? 3 : 4;
    if (this.bgmCache.size < maxEntries) return;

    const protectedUrls = new Set<string>([incomingUrl]);
    if (this.activeVoice?.url) protectedUrls.add(this.activeVoice.url);
    for (const fv of this.fadingVoices) {
      if (fv.url) protectedUrls.add(fv.url);
    }
    if (this.currentTrackMeta?.url) protectedUrls.add(this.currentTrackMeta.url);
    const nextTrack = this.peekNextTrack();
    if (nextTrack?.url) protectedUrls.add(nextTrack.url);

    while (this.bgmCache.size >= maxEntries) {
      let evictKey: string | null = null;
      for (const k of this.bgmCache.keys()) {
        if (!protectedUrls.has(k)) {
          evictKey = k;
          break;
        }
      }
      if (!evictKey) {
        if (this.bgmCache.size >= maxEntries + 1) {
          for (const k of this.bgmCache.keys()) {
            if (k !== incomingUrl) {
              evictKey = k;
              break;
            }
          }
        }
        if (!evictKey) break;
      }
      this.bgmCache.delete(evictKey);
    }
  }

  private async fetchAndDecodeTrack(url: string): Promise<AudioBuffer | null> {
    const cached = this.bgmCache.get(url);
    if (cached) {
      this.bgmCache.delete(url);
      this.bgmCache.set(url, cached);
      return cached;
    }

    const inFlight = this.bgmInFlight.get(url);
    if (inFlight) return inFlight;

    const ctx = this.ensureContext();
    if (!ctx) return null;

    const job = (async (): Promise<AudioBuffer | null> => {
      try {
        const res = await fetch(url, { cache: 'default' });
        if (!res.ok || this.destroyed) return null;
        const arr = await res.arrayBuffer();
        if (this.destroyed) return null;
        const decoded = await ctx.decodeAudioData(arr);
        if (this.destroyed) return null;
        this.evictBgmCacheIfNeeded(url);
        this.bgmCache.set(url, decoded);
        return decoded;
      } catch {
        return null;
      }
    })();

    this.bgmInFlight.set(url, job);
    void job.finally(() => {
      if (this.bgmInFlight.get(url) === job) {
        this.bgmInFlight.delete(url);
      }
    });
    return job;
  }

  private prewarmTrackUrl(track: BgmTrackInfo, onDone?: (ok: boolean) => void) {
    if (
      this.destroyed ||
      this.muted ||
      this.bgmCache.has(track.url) ||
      this.bgmInFlight.has(track.url)
    ) {
      if (this.bgmCache.has(track.url)) onDone?.(true);
      return;
    }
    const retryAt = this.prewarmRetryAt.get(track.url) ?? 0;
    if (performance.now() < retryAt) return;

    void this.fetchAndDecodeTrack(track.url).then((buf) => {
      if (this.destroyed) return;
      if (buf) {
        this.runtimeDurations.set(track.id, buf.duration);
        this.prewarmRetryAt.delete(track.url);
        onDone?.(true);
      } else {
        this.prewarmRetryAt.set(track.url, performance.now() + 5_000);
        onDone?.(false);
      }
    });
  }

  private resolveUpcomingTrackInStage(av?: BgmVoice | null): BgmTrackInfo | null {
    if (this.isSingleLoopMode() || this.stageTrackOrder.length <= 1) return null;
    if (
      this.isClockSyncActive() &&
      this.stagePlaylist?.mode === 'shuffle' &&
      this.stageTrackPos >= this.stageTrackOrder.length - 1 &&
      av
    ) {
      const pos = this.getVoicePositionSec(av);
      const leftMs = Math.max(0, ((av.endSec - pos) / av.rate) * 1000);
      const future = resolveSyncedBgmTarget(
        this.stagePlaylist,
        syncedNowMs() + leftMs + 250,
        getEffectiveTargetMs(DEFAULT_TARGET_MS),
        this.runtimeDurations,
      );
      if (future?.track) return future.track;
    }
    return this.peekNextTrack();
  }

  private maybePrewarmUpcomingTrack(av: BgmVoice) {
    if (this.destroyed || av.singleLoop || !BGM.loop || this.muted || this.bgmPaused) return;
    const pos = this.getVoicePositionSec(av);
    const realLeft = Math.max(0, (av.endSec - pos) / av.rate);
    const leadSec = Math.max(
      BGM.prewarmTrackLeadSec,
      (av.fadeOutSec > 0.05 ? av.fadeOutSec : BGM.trackFadeSec) + 4,
    );
    if (realLeft <= leadSec) {
      const upcoming = this.resolveUpcomingTrackInStage(av);
      if (upcoming && upcoming.url !== av.url) {
        this.prewarmTrackUrl(upcoming);
      }
    }
  }

  private maybeStartBgm() {
    if (
      !this.destroyed &&
      !this.muted &&
      !this.bgmPaused &&
      !this.activeVoice &&
      this.bgmLoadingEpoch === null &&
      this.bgmDropTimer === null &&
      this.stagePlaylist &&
      this.stageTrackOrder.length > 0 &&
      (!BGM.startAfterIntro || this.stageRevealed) &&
      this.ctx?.state === 'running'
    ) {
      this.scheduleNextTrackPlayback(0, this.pausedAtSec > 0 ? this.pausedAtSec : undefined);
    }
  }

  private scheduleNextTrackPlayback(
    delayMs: number,
    explicitOffsetSec?: number,
    seamEntry = false,
  ) {
    const pl = this.stagePlaylist;
    if (!pl || this.stageTrackOrder.length === 0 || this.destroyed) return;

    this.clearBgmTimers();
    const epoch = ++this.bgmEpoch;
    this.bgmLoadingEpoch = epoch;
    const syncMode = explicitOffsetSec === undefined && this.isClockSyncActive();
    const activeTargetMs = getEffectiveTargetMs(DEFAULT_TARGET_MS);
    const syncTarget = syncMode
      ? resolveSyncedBgmTarget(pl, syncedNowMs(), activeTargetMs, this.runtimeDurations)
      : null;

    if (syncTarget) {
      this.stageTrackOrder = syncTarget.trackOrder;
      this.stageTrackPos = syncTarget.trackIndex;
    }

    const track =
      syncTarget?.track ?? this.stageTrackOrder[this.stageTrackPos % this.stageTrackOrder.length];
    const effectiveDelay = syncTarget ? Math.max(delayMs, syncTarget.inBridgeDelayMs) : delayMs;

    this.currentTrackMeta = track;
    this.pendingDropAt = performance.now() + effectiveDelay;

    void this.fetchAndDecodeTrack(track.url).then((buf) => {
      if (this.bgmLoadingEpoch === epoch) this.bgmLoadingEpoch = null;
      if (this.destroyed || !buf || epoch !== this.bgmEpoch) return;
      this.runtimeDurations.set(track.id, buf.duration);
      this.notify();
      if (this.bgmPaused) return;

      this.maybePrewarmNextStageTrack();

      const launchAligned = () => {
        if (epoch !== this.bgmEpoch || this.bgmPaused || this.muted) return;
        const fadeMode: boolean | 'seam' = seamEntry ? 'seam' : false;
        if (syncMode && this.isClockSyncActive()) {
          const fresh = resolveSyncedBgmTarget(
            pl,
            syncedNowMs(),
            getEffectiveTargetMs(DEFAULT_TARGET_MS),
            this.runtimeDurations,
          );
          if (fresh) {
            if (fresh.inBridgeDelayMs > 25) {
              this.scheduleNextTrackPlayback(fresh.inBridgeDelayMs, undefined, seamEntry);
              return;
            }
            if (fresh.track.id !== track.id) {
              this.scheduleNextTrackPlayback(0, undefined, seamEntry);
              return;
            }
            this.stageTrackOrder = fresh.trackOrder;
            this.stageTrackPos = fresh.trackIndex;
            this.startTrackFromBuffer(track, buf, epoch, fresh.offsetSec, fadeMode, false, {
              cycleHourIndex: fresh.cycleHourIndex,
              exitingLoop: fresh.exitingLoop,
            });
            return;
          }
        }
        this.startTrackFromBuffer(track, buf, epoch, explicitOffsetSec, fadeMode);
      };

      const waitMs = Math.max(0, this.pendingDropAt - performance.now());
      if (waitMs <= 12) {
        launchAligned();
      } else {
        this.bgmDropTimer = window.setTimeout(() => {
          this.bgmDropTimer = null;
          launchAligned();
        }, waitMs);
      }
    });
  }

  private maybePrewarmNextStageTrack() {
    if (
      this.destroyed ||
      this.muted ||
      this.bgmPaused ||
      this.studioPreviewStage !== null ||
      this.manualStudioControl ||
      TIME_SCALE > 1
    ) {
      return;
    }
    const pl = this.stagePlaylist;
    if (!pl || pl.stageId === 'zero') return;
    const ruleIdx = BGM_STAGES.findIndex((r) => r.id === pl.stageId);
    if (ruleIdx < 0 || ruleIdx + 1 >= BGM_STAGES.length) return;
    const curRule = BGM_STAGES[ruleIdx];
    const nextRule = BGM_STAGES[ruleIdx + 1];
    const leadMs = Math.max(18_000, BGM.prewarmStageLeadSec * 1000);
    const msToBoundary = remainingMs() - Math.max(0, curRule.minHours) * 3_600_000;
    if (msToBoundary > leadMs) {
      if (this.prewarmedStageId === nextRule.id) this.prewarmedStageId = null;
      return;
    }
    if (msToBoundary <= 0) return;
    if (this.prewarmedStageId === nextRule.id) return;

    const nextPl = resolveStagePlaylist(nextRule.id);
    if (!nextPl || nextPl.tracks.length === 0) return;
    let targetTrack = nextPl.tracks[0];
    if (this.isClockSyncActive()) {
      const targetMs = getEffectiveTargetMs(DEFAULT_TARGET_MS);
      const anchorMs = getStageAnchorMs(nextRule.id, targetMs);
      const preview = resolveSyncedBgmTarget(nextPl, anchorMs + 40, targetMs, this.runtimeDurations);
      if (preview?.track) targetTrack = preview.track;
    }
    if (!targetTrack) return;

    if (this.bgmCache.has(targetTrack.url)) {
      this.prewarmedStageId = nextRule.id;
      return;
    }

    this.prewarmTrackUrl(targetTrack, (ok) => {
      if (ok) {
        this.prewarmedStageId = nextRule.id;
      } else if (this.prewarmedStageId === nextRule.id) {
        this.prewarmedStageId = null;
      }
    });
  }

  private startTrackFromBuffer(
    track: BgmTrackInfo,
    buf: AudioBuffer,
    epoch: number,
    explicitOffsetSec?: number,
    quickFade: boolean | 'seam' | { crossfadeSec: number } = false,
    preserveFading = false,
    loopMeta?: { cycleHourIndex?: number | null; exitingLoop?: boolean },
  ) {
    if (this.destroyed || epoch !== this.bgmEpoch || this.muted || this.bgmPaused) return;
    if (BGM.startAfterIntro && !this.stageRevealed) return;
    const ctx = this.ctx;
    const pl = this.stagePlaylist;
    if (!ctx || ctx.state !== 'running' || !this.bgmLevel || !this.transitionReverb || !pl) return;

    this.clearBgmTimers();
    if (!preserveFading) {
      this.stopFadingVoices();
    }
    this.cleanupVoice(this.activeVoice);
    this.pausedAtSec = 0;

    const settings = this.getEffectiveSettings(track);
    const bounds = this.resolveLoopBounds(buf.duration, settings);
    const startOffset =
      explicitOffsetSec !== undefined
        ? Math.max(0, Math.min(explicitOffsetSec, Math.max(0, bounds.endSec - 0.05)))
        : bounds.startSec;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.setValueAtTime(settings.playbackRate, ctx.currentTime);

    const hpFilter = ctx.createBiquadFilter();
    hpFilter.type = 'highpass';
    hpFilter.frequency.value = settings.highpassHz;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = settings.lowpassHz;

    const dryGain = ctx.createGain();
    dryGain.gain.value = 1;

    const wetGain = ctx.createGain();
    wetGain.gain.value = settings.reverb * Math.max(0.15, this.targetBgmGain());

    const trackGain = ctx.createGain();
    trackGain.gain.value = this.clampVol(settings.volume);

    const tailGain = ctx.createGain();
    const t = ctx.currentTime;
    const fadeSec =
      typeof quickFade === 'object'
        ? Math.max(0.03, quickFade.crossfadeSec)
        : quickFade === true
          ? Math.min(0.05, Math.max(0.02, settings.fadeInSec))
          : quickFade === 'seam'
            ? Math.min(0.28, Math.max(0.02, settings.fadeInSec))
            : Math.max(0.01, settings.fadeInSec);

    if (fadeSec <= 0.025) {
      tailGain.gain.setValueAtTime(1, t);
    } else {
      this.scheduleEqualPowerFade(tailGain.gain, 0.0001, 1, t, fadeSec, 'sinIn');
    }

    // Route trackGain & tailGain BEFORE dry/wet split so Fade-In and Crossfade govern 100% of wet reverb too.
    src.connect(hpFilter);
    hpFilter.connect(filter);
    filter.connect(trackGain);
    trackGain.connect(tailGain);
    tailGain.connect(dryGain);
    dryGain.connect(this.bgmLevel);
    tailGain.connect(wetGain);
    wetGain.connect(this.transitionReverb);

    const singleLoop = this.isSingleLoopMode();
    const exitingLoop = Boolean(singleLoop && loopMeta?.exitingLoop);
    const cycleHourIndex = singleLoop
      ? loopMeta?.cycleHourIndex !== undefined
        ? loopMeta.cycleHourIndex
        : this.getCurrentCountdownHourIndex()
      : null;
    const useNativeLoop = singleLoop && !exitingLoop && settings.fadeOutSec <= 0.05;
    if (useNativeLoop) {
      src.loop = true;
      src.loopStart = bounds.loopStart;
      src.loopEnd = bounds.loopEnd;
    } else {
      src.loop = false;
      const nextTrack = singleLoop ? null : this.resolveUpcomingTrackInStage();
      if (nextTrack && nextTrack.url !== track.url && buf.duration > 4) {
        const realLeft = Math.max(0, (bounds.endSec - startOffset) / settings.playbackRate);
        const leadSec = Math.max(
          BGM.prewarmTrackLeadSec,
          (settings.fadeOutSec > 0.05 ? settings.fadeOutSec : BGM.trackFadeSec) + 4,
        );
        if (realLeft <= leadSec) {
          this.prewarmTrackUrl(nextTrack);
        } else {
          this.bgmPrewarmTimer = window.setTimeout(() => {
            this.bgmPrewarmTimer = null;
            if (epoch === this.bgmEpoch && !this.destroyed) {
              const upcoming = this.resolveUpcomingTrackInStage(this.activeVoice) ?? nextTrack;
              if (upcoming.url !== track.url) this.prewarmTrackUrl(upcoming);
            }
          }, (realLeft - leadSec) * 1000);
        }
      }
    }

    const voice: BgmVoice = {
      src,
      hpFilter,
      filter,
      dryGain,
      wetGain,
      trackGain,
      tailGain,
      track,
      url: track.url,
      duration: buf.duration,
      anchorCtxTime: t,
      anchorTrackSec: startOffset,
      rate: settings.playbackRate,
      singleLoop,
      looping: useNativeLoop,
      startSec: bounds.startSec,
      loopStart: bounds.loopStart,
      loopEnd: bounds.loopEnd,
      endSec: bounds.endSec,
      fadeOutSec: settings.fadeOutSec,
      fadingOut: false,
      cycleHourIndex,
      exitingLoop,
      stopTimer: null,
    };

    src.onended = () => {
      if (this.destroyed || this.activeVoice !== voice || epoch !== this.bgmEpoch) return;
      this.clearBgmTimers();
      this.cleanupVoice(voice);
      this.activeVoice = null;
      if (voice.singleLoop && BGM.loop && !voice.looping) {
        const nextEpoch = ++this.bgmEpoch;
        const restartFromBeginning = voice.exitingLoop;
        this.startTrackFromBuffer(
          track,
          buf,
          nextEpoch,
          restartFromBeginning ? voice.startSec : voice.loopStart,
          false,
          false,
          {
            cycleHourIndex: restartFromBeginning
              ? this.getCurrentCountdownHourIndex()
              : voice.cycleHourIndex,
            exitingLoop: false,
          },
        );
      } else if (!voice.singleLoop && BGM.loop) {
        this.advancePlaylistCursor(track.id);
        this.scheduleNextTrackPlayback(0);
      } else {
        this.notify();
      }
    };

    this.activeVoice = voice;
    this.currentTrackMeta = track;
    src.start(t, startOffset);
    this.maybePrewarmNextStageTrack();

    this.bgmMonitorTimer = window.setInterval(() => {
      const av = this.activeVoice;
      if (this.destroyed || !av || av !== voice || !this.ctx) {
        this.clearBgmTimers();
        return;
      }

      const nowPerf = performance.now();
      if (!av.fadingOut && nowPerf - this.lastSyncCheckAt >= 1500) {
        this.lastSyncCheckAt = nowPerf;
        if (this.isClockSyncActive()) {
          this.reconcileVoiceWithClock(av);
          if (this.activeVoice !== av) return;
        }
        this.maybePrewarmUpcomingTrack(av);
        this.maybePrewarmNextStageTrack();
      }

      if (this.shouldExitSingleLoop(av)) {
        this.triggerVoiceLoopExit(av);
      }

      if (av.looping) return;
      const pos = this.getVoicePositionSec(av);
      const exitingSingleLoop = av.singleLoop && av.exitingLoop;
      const boundary =
        av.singleLoop && !exitingSingleLoop && av.anchorTrackSec <= av.loopEnd + 0.08
          ? av.loopEnd
          : av.endSec;
      const segStart = av.singleLoop
        ? av.anchorTrackSec <= av.loopStart + 0.08
          ? av.anchorTrackSec
          : av.loopStart
        : av.anchorTrackSec;
      const curSegReal = Math.max(0.05, (boundary - segStart) / av.rate);
      const nextSegReal = av.singleLoop
        ? exitingSingleLoop
          ? Math.max(0.05, (av.endSec - av.startSec) / av.rate)
          : Math.max(0.05, (av.loopEnd - av.loopStart) / av.rate)
        : curSegReal;
      const refReal = av.singleLoop ? Math.min(curSegReal, nextSegReal) : curSegReal;
      const xfadeSec = BGM.loop
        ? resolveCrossfadeDurationSec(av.fadeOutSec, av.singleLoop, refReal)
        : av.fadeOutSec > 0.05
          ? Math.min(curSegReal * 0.45, av.fadeOutSec)
          : 0;
      const xfadeTrackSpan = xfadeSec * av.rate;

      if (!av.fadingOut && xfadeSec > 0.05 && pos >= boundary - xfadeTrackSpan) {
        const overlapSec = Math.max(0.05, (boundary - pos) / av.rate);

        if (av.singleLoop && BGM.loop) {
          this.clearBgmTimers();
          this.activeVoice = null;
          this.crossfadeOutVoice(av, overlapSec);
          const nextEpoch = ++this.bgmEpoch;
          const restartFromBeginning = exitingSingleLoop;
          const nextOffset = restartFromBeginning ? av.startSec : av.loopStart;
          const nextCycleHour = restartFromBeginning
            ? this.getCurrentCountdownHourIndex()
            : av.cycleHourIndex;
          this.startTrackFromBuffer(
            track,
            buf,
            nextEpoch,
            nextOffset,
            { crossfadeSec: overlapSec },
            true,
            {
              cycleHourIndex: nextCycleHour,
              exitingLoop: false,
            },
          );
          return;
        }

        if (!av.singleLoop && BGM.loop) {
          this.advancePlaylistCursor(track.id);
          const nextTrack =
            this.stageTrackOrder[this.stageTrackPos % this.stageTrackOrder.length];
          const nextBuf = nextTrack ? this.bgmCache.get(nextTrack.url) : undefined;
          if (nextTrack && nextBuf) {
            this.clearBgmTimers();
            this.activeVoice = null;
            this.crossfadeOutVoice(av, overlapSec);
            const nextEpoch = ++this.bgmEpoch;
            const nextSettings = this.getEffectiveSettings(nextTrack);
            const nextBounds = this.resolveLoopBounds(nextBuf.duration, nextSettings);
            this.startTrackFromBuffer(
              nextTrack,
              nextBuf,
              nextEpoch,
              nextBounds.startSec,
              { crossfadeSec: overlapSec },
              true,
            );
            return;
          }
          if (nextTrack) void this.fetchAndDecodeTrack(nextTrack.url);
        }

        av.fadingOut = true;
        this.scheduleEqualPowerFade(
          av.tailGain.gain,
          Math.max(0.0001, av.tailGain.gain.value),
          0.0001,
          this.ctx.currentTime,
          overlapSec,
          'cosOut',
        );
      }

      if (pos >= boundary - 0.02) {
        this.clearBgmTimers();
        this.cleanupVoice(av);
        this.activeVoice = null;
        if (this.isClockSyncActive() && BGM.loop) {
          this.scheduleNextTrackPlayback(0);
        } else if (av.singleLoop && BGM.loop) {
          const nextEpoch = ++this.bgmEpoch;
          const restartFromBeginning = exitingSingleLoop;
          this.startTrackFromBuffer(
            track,
            buf,
            nextEpoch,
            restartFromBeginning ? av.startSec : av.loopStart,
            false,
            false,
            {
              cycleHourIndex: restartFromBeginning
                ? this.getCurrentCountdownHourIndex()
                : av.cycleHourIndex,
              exitingLoop: false,
            },
          );
        } else if (BGM.loop) {
          if (!av.fadingOut) this.advancePlaylistCursor(track.id);
          this.scheduleNextTrackPlayback(0);
        } else {
          this.notify();
        }
      }
    }, 45);

    this.notify();
  }

  private peekNextTrack(): BgmTrackInfo | null {
    const pl = this.stagePlaylist;
    if (!pl || this.stageTrackOrder.length <= 1) return null;
    const nextIdx = (this.stageTrackPos + 1) % this.stageTrackOrder.length;
    return this.stageTrackOrder[nextIdx] ?? null;
  }

  private advancePlaylistCursor(justFinishedId: string) {
    const pl = this.stagePlaylist;
    if (!pl || this.stageTrackOrder.length <= 1) return;
    if (this.stageTrackPos + 1 < this.stageTrackOrder.length) {
      this.stageTrackPos++;
    } else {
      this.stageTrackPos = 0;
      if (pl.mode === 'shuffle') {
        this.stageTrackOrder = this.buildTrackOrder(pl.tracks, 'shuffle', justFinishedId);
      }
    }
  }

  /* --------------------------------------------------- Audio Studio API */

  getStudioState(): AudioStudioSnapshot {
    if (!import.meta.env.DEV) {
      return {
        currentStage: this.timelineStageId,
        effectiveStage: this.stagePlaylist?.stageId ?? this.timelineStageId,
        previewStage: null,
        paused: this.bgmPaused,
        playing: Boolean(this.activeVoice && !this.bgmPaused && !this.muted),
        muted: this.muted,
        ready: this.isReady(),
        currentTrack: null,
        poolTracks: [],
        allTracks: [],
        durationSec: 0,
        positionSec: 0,
        settings: null,
        hasOverride: false,
        editedTrackIds: [],
        exportableCount: 0,
        waveformPeaks: [],
      };
    }
    const track = this.activeVoice?.track ?? this.currentTrackMeta;
    const buf = track ? this.bgmCache.get(track.url) : undefined;
    const durationSec = this.activeVoice?.duration ?? buf?.duration ?? 0;
    const positionSec = this.activeVoice
      ? this.getVoicePositionSec(this.activeVoice)
      : Math.min(durationSec, this.pausedAtSec);
    const settings = track ? this.getEffectiveSettings(track) : null;
    const peaks = track && buf ? (this.waveformCache.get(track.url) ?? this.computeWaveformPeaks(track.url, buf)) : [];

    const exported = collectExportableBgmTracks(this.studioOverrides);
    return {
      currentStage: this.timelineStageId,
      effectiveStage: this.stagePlaylist?.stageId ?? this.studioPreviewStage ?? this.timelineStageId,
      previewStage: this.studioPreviewStage,
      paused: this.bgmPaused,
      playing: Boolean(this.activeVoice && !this.bgmPaused && !this.muted),
      muted: this.muted,
      ready: this.isReady(),
      currentTrack: track,
      poolTracks: this.stagePlaylist?.tracks ?? [],
      allTracks: listAllBgmTracks(),
      durationSec,
      positionSec,
      settings,
      hasOverride: Boolean(track && this.studioOverrides.has(track.id)),
      editedTrackIds: Array.from(this.studioOverrides.keys()),
      exportableCount: Object.keys(exported).length,
      waveformPeaks: peaks,
    };
  }

  getExportableBgmTracksRecord(): Record<string, BgmTrackSettings> {
    if (!import.meta.env.DEV) return {};
    return collectExportableBgmTracks(this.studioOverrides);
  }

  exportAllBgmTracksConfig(): string {
    if (!import.meta.env.DEV) return '';
    return formatBgmTracksTsBlock(this.getExportableBgmTracksRecord());
  }

  private emitDevStudioMsg(msg: DevStudioHmrMsg) {
    if (import.meta.env.DEV && import.meta.hot) {
      import.meta.hot.send('studio:sync', msg);
    }
  }

  private setupDevHmrSync() {
    if (!import.meta.env.DEV || !import.meta.hot) return;
    import.meta.hot.on('studio:sync', (raw: unknown) => {
      if (this.destroyed || !raw || typeof raw !== 'object') return;
      this.handleRemoteStudioSync(raw as DevStudioHmrMsg);
    });

    const announce = () => {
      if (this.destroyed) return;
      const curTarget = getDevTargetOverrideMs();
      if (
        SHOW_STUDIO &&
        (this.studioOverrides.size > 0 || this.studioPreviewStage !== null || curTarget !== null)
      ) {
        const obj: Record<string, BgmTrackSettings> = {};
        for (const [k, v] of this.studioOverrides.entries()) obj[k] = v;
        this.emitDevStudioMsg({
          type: 'hello',
          overrides: obj,
          previewStage: this.studioPreviewStage,
          targetMs: curTarget,
        });
      } else {
        this.emitDevStudioMsg({ type: 'request' });
      }
    };
    import.meta.hot.on('vite:ws:connect', announce);
    window.setTimeout(announce, 180);
  }

  private applySyncedDevTargetMsLocal(targetMs: number | null, broadcast: boolean) {
    if (!import.meta.env.DEV || this.destroyed) return;
    const prevEffectiveStage =
      this.stagePlaylist?.stageId ?? this.studioPreviewStage ?? this.timelineStageId;
    const wasManualOrPreview = this.studioPreviewStage !== null || this.manualStudioControl;

    this.studioPreviewStage = null;
    this.manualStudioControl = false;
    this.bgmPaused = false;
    this.cancelPendingPhaseBass();

    this.suppressClockSync = true;
    try {
      setDevTargetOverrideMs(targetMs);
    } finally {
      this.suppressClockSync = false;
    }

    const nextRemaining = getEffectiveTargetMs(DEFAULT_TARGET_MS) - syncedNowMs();
    const nextStage = resolveBgmStageId(nextRemaining, nextRemaining <= 0);
    const justCrossedZero = prevEffectiveStage !== 'zero' && nextStage === 'zero';
    this.timelineStageId = nextStage;
    this.prewarmedStageId = null;

    if (prevEffectiveStage !== nextStage || !this.stagePlaylist) {
      this.applyStageSelection(nextStage, justCrossedZero, false);
    } else if (this.activeVoice) {
      if (wasManualOrPreview) {
        this.stopFadingVoices();
        this.stageTrackOrder = this.buildTrackOrder(
          this.stagePlaylist.tracks,
          this.stagePlaylist.mode,
        );
      }
      this.reconcileVoiceWithClock(this.activeVoice, true);
      if (this.activeVoice) {
        this.maybePrewarmUpcomingTrack(this.activeVoice);
      }
    } else if (this.bgmDropTimer === null) {
      this.maybeStartBgm();
    }
    this.maybePrewarmNextStageTrack();

    this.notify();
    if (broadcast) {
      this.emitDevStudioMsg({ type: 'time-target', targetMs });
    }
  }

  /** Jump BOTH desktop and synced LAN mobile clients to an exact shared remaining duration (`null` = live real release). */
  setSyncedDevRemainingMs(remainingMsVal: number | null) {
    if (!import.meta.env.DEV) return;
    const nextTarget = remainingMsVal === null ? null : Math.round(syncedNowMs() + remainingMsVal);
    this.applySyncedDevTargetMsLocal(nextTarget, true);
  }

  /** Nudge active synced dev countdown by `deltaMs` (both desktop and LAN mobile stay locked in step). */
  adjustSyncedDevRemainingMs(deltaMs: number) {
    if (!import.meta.env.DEV) return;
    const baseTarget = getEffectiveTargetMs(DEFAULT_TARGET_MS);
    const curRemaining = Math.max(0, baseTarget - syncedNowMs());
    const nextTarget = Math.round(syncedNowMs() + Math.max(0, curRemaining + deltaMs));
    this.applySyncedDevTargetMsLocal(nextTarget, true);
  }

  /** Parse custom duration/clock/date input and broadcast synced target across dev devices. */
  applyCustomDevTimeInput(raw: string): { ok: true; label: string } | { ok: false } {
    if (!import.meta.env.DEV) return { ok: false };
    const parsed = parseCustomSyncTimeInput(raw, syncedNowMs());
    if (!parsed) return { ok: false };
    if (parsed.kind === 'real') {
      this.applySyncedDevTargetMsLocal(null, true);
      return { ok: true, label: 'REAL RELEASE' };
    }
    this.applySyncedDevTargetMsLocal(Math.round(parsed.targetMs), true);
    return { ok: true, label: parsed.label };
  }

  private handleRemoteStudioSync(msg: DevStudioHmrMsg) {
    if (!import.meta.env.DEV || this.destroyed) return;
    switch (msg.type) {
      case 'snapshot':
      case 'hello': {
        for (const [id, cfg] of Object.entries(msg.overrides)) {
          this.studioOverrides.set(id, cfg);
        }
        if (msg.targetMs !== undefined) {
          this.suppressClockSync = true;
          try {
            setDevTargetOverrideMs(msg.targetMs);
          } finally {
            this.suppressClockSync = false;
          }
          const nextRem = getEffectiveTargetMs(DEFAULT_TARGET_MS) - syncedNowMs();
          this.timelineStageId = resolveBgmStageId(nextRem, nextRem <= 0);
        }
        if (msg.previewStage !== undefined && msg.previewStage !== this.studioPreviewStage) {
          this.manualStudioControl = msg.previewStage !== null;
          this.studioPreviewStage = msg.previewStage;
          this.cancelPendingPhaseBass();
          this.applyStageSelection(msg.previewStage ?? this.timelineStageId, false, false);
        } else if (msg.targetMs !== undefined && this.studioPreviewStage === null) {
          const targetStage = this.timelineStageId;
          if (this.stagePlaylist?.stageId !== targetStage) {
            this.cancelPendingPhaseBass();
            this.applyStageSelection(targetStage, targetStage === 'zero', false);
          } else if (this.activeVoice) {
            this.reconcileVoiceWithClock(this.activeVoice);
          }
        } else if (this.activeVoice) {
          const effective = this.getEffectiveSettings(this.activeVoice.track);
          this.applyLiveSettingsToVoice(this.activeVoice, effective);
        }
        this.notify();
        break;
      }
      case 'time-target':
        this.applySyncedDevTargetMsLocal(msg.targetMs, false);
        break;
      case 'patch':
        this.applyTrackPatchLocal(msg.trackId, msg.settings, false);
        break;
      case 'reset':
        this.resetTrackStudioLocal(msg.trackId, false);
        break;
      case 'stage':
        this.setStudioPreviewStageLocal(msg.stageId, msg.withSlow, false);
        break;
      case 'slow-reverb':
        this.testSlowReverbTransitionLocal(msg.stageId, false);
        break;
      case 'select-track':
        this.selectStudioTrackLocal(msg.trackId, false);
        break;
      case 'seek':
        this.seekTrackLocal(msg.sec, msg.quickFade, false);
        break;
      case 'pause':
        this.applyPauseStateLocal(msg.paused, msg.posSec, false);
        break;
      case 'restart':
        this.restartCurrentTrackLocal(false);
        break;
    }
  }

  private setStudioPreviewStageLocal(
    stageId: BgmStageId | null,
    withSlowTransition: boolean,
    broadcast: boolean,
  ) {
    if (stageId === null) this.manualStudioControl = false;
    else this.manualStudioControl = true;
    this.studioPreviewStage = stageId;
    this.cancelPendingPhaseBass();
    const target = stageId ?? this.timelineStageId;
    this.applyStageSelection(target, false, withSlowTransition);
    if (broadcast) {
      this.emitDevStudioMsg({ type: 'stage', stageId, withSlow: withSlowTransition });
    }
  }

  private testSlowReverbTransitionLocal(targetStageId: BgmStageId | undefined, broadcast: boolean) {
    if (targetStageId) {
      this.studioPreviewStage = targetStageId;
    }
    this.cancelPendingPhaseBass();
    const target = targetStageId ?? this.studioPreviewStage ?? this.timelineStageId;
    this.applyStageSelection(target, false, true);
    if (broadcast) {
      this.emitDevStudioMsg({ type: 'slow-reverb', stageId: targetStageId });
    }
  }

  private selectStudioTrackLocal(trackId: string, broadcast: boolean) {
    if (this.destroyed) return;
    this.manualStudioControl = true;
    const pl = this.stagePlaylist;
    if (!pl) return;
    let idx = this.stageTrackOrder.findIndex((t) => t.id === trackId);
    if (idx < 0) {
      const fromAll = listAllBgmTracks().find((t) => t.id === trackId);
      if (!fromAll) return;
      this.stageTrackOrder = [fromAll, ...this.stageTrackOrder.filter((t) => t.id !== trackId)];
      idx = 0;
    }
    this.stageTrackPos = idx;
    this.bgmPaused = false;
    this.pausedAtSec = 0;
    this.cancelPendingPhaseBass();

    const targetTrack = this.stageTrackOrder[idx];
    const hasPlayingVoice =
      Boolean(this.activeVoice) && !this.muted && this.ctx?.state === 'running';

    if (hasPlayingVoice && targetTrack && targetTrack.id !== this.activeVoice?.track.id) {
      this.clearBgmTimers();
      const epoch = ++this.bgmEpoch;
      this.bgmLoadingEpoch = epoch;
      this.currentTrackMeta = targetTrack;
      this.notify();

      void this.fetchAndDecodeTrack(targetTrack.url).then((buf) => {
        if (this.bgmLoadingEpoch === epoch) this.bgmLoadingEpoch = null;
        if (this.destroyed || !buf || epoch !== this.bgmEpoch || this.bgmPaused || this.muted) {
          return;
        }
        this.runtimeDurations.set(targetTrack.id, buf.duration);
        const cur = this.activeVoice;
        const targetSettings = this.getEffectiveSettings(targetTrack);
        const targetBounds = this.resolveLoopBounds(buf.duration, targetSettings);
        if (cur && this.ctx?.state === 'running') {
          const outSettings = this.getEffectiveSettings(cur.track);
          const outRemReal = Math.max(
            0.25,
            (cur.endSec - this.getVoicePositionSec(cur)) / Math.max(0.2, cur.rate),
          );
          const inReal = Math.max(
            0.25,
            (targetBounds.endSec - targetBounds.startSec) /
              Math.max(0.2, targetSettings.playbackRate),
          );
          const requestedXfade =
            outSettings.fadeOutSec > 0.05 ? outSettings.fadeOutSec : BGM.trackFadeSec;
          const xfadeSec = Math.max(0.2, Math.min(requestedXfade, outRemReal, inReal * 0.45));
          this.clearBgmTimers();
          this.activeVoice = null;
          this.crossfadeOutVoice(cur, xfadeSec);
          this.startTrackFromBuffer(
            targetTrack,
            buf,
            epoch,
            targetBounds.startSec,
            { crossfadeSec: xfadeSec },
            true,
          );
        } else {
          this.startTrackFromBuffer(targetTrack, buf, epoch, targetBounds.startSec, false);
        }
      });
    } else {
      this.clearBgmTimers();
      this.cleanupVoice(this.activeVoice);
      this.activeVoice = null;
      this.stopFadingVoices();
      this.scheduleNextTrackPlayback(0);
      this.notify();
    }

    if (broadcast) {
      this.emitDevStudioMsg({ type: 'select-track', trackId });
    }
  }

  private seekTrackLocal(sec: number, quickFade: boolean, broadcast: boolean) {
    this.manualStudioControl = true;
    const track = this.activeVoice?.track ?? this.currentTrackMeta;
    if (!track) return;
    const buf = this.bgmCache.get(track.url);
    const dur = this.activeVoice?.duration ?? buf?.duration ?? 0;
    const clamped = Math.max(0, Math.min(sec, Math.max(0, dur - 0.05)));

    this.stopFadingVoices();
    this.cancelPendingPhaseBass();
    if (!buf || this.bgmPaused || this.muted || this.ctx?.state !== 'running') {
      this.pausedAtSec = clamped;
      this.notify();
    } else {
      const epoch = ++this.bgmEpoch;
      this.startTrackFromBuffer(track, buf, epoch, clamped, quickFade);
    }
    if (broadcast) {
      this.emitDevStudioMsg({ type: 'seek', sec: clamped, quickFade });
    }
  }

  private applyPauseStateLocal(nextPaused: boolean, explicitPosSec: number | undefined, broadcast: boolean) {
    this.manualStudioControl = true;
    this.stopFadingVoices();
    this.cancelPendingPhaseBass();
    if (!nextPaused) {
      this.bgmPaused = false;
      if (explicitPosSec !== undefined) this.pausedAtSec = explicitPosSec;
      const track = this.currentTrackMeta;
      const buf = track ? this.bgmCache.get(track.url) : undefined;
      if (track && buf && this.ctx?.state === 'running' && !this.muted) {
        const settings = this.getEffectiveSettings(track);
        const epoch = ++this.bgmEpoch;
        const fromStart = this.pausedAtSec <= settings.startSec + 0.05;
        this.startTrackFromBuffer(track, buf, epoch, this.pausedAtSec, !fromStart);
      } else {
        this.maybeStartBgm();
      }
      this.notify();
      if (broadcast) {
        this.emitDevStudioMsg({ type: 'pause', paused: false, posSec: this.pausedAtSec });
      }
      return;
    }

    this.bgmEpoch++;
    this.clearBgmTimers();
    if (this.activeVoice) {
      this.pausedAtSec = explicitPosSec ?? this.getVoicePositionSec(this.activeVoice);
      this.cleanupVoice(this.activeVoice);
      this.activeVoice = null;
    } else if (explicitPosSec !== undefined) {
      this.pausedAtSec = explicitPosSec;
    }
    this.bgmPaused = true;
    this.notify();
    if (broadcast) {
      this.emitDevStudioMsg({ type: 'pause', paused: true, posSec: this.pausedAtSec });
    }
  }

  private restartCurrentTrackLocal(broadcast: boolean) {
    this.manualStudioControl = true;
    const track = this.activeVoice?.track ?? this.currentTrackMeta;
    if (!track) return;
    const settings = this.getEffectiveSettings(track);
    this.bgmPaused = false;
    this.seekTrackLocal(settings.startSec, false, false);
    if (broadcast) {
      this.emitDevStudioMsg({ type: 'restart' });
    }
  }

  private applyTrackPatchLocal(trackId: string, patch: BgmTrackSettings, broadcast: boolean) {
    if (
      patch.startSec !== undefined ||
      patch.endSec !== undefined ||
      patch.loopStartSec !== undefined ||
      patch.loopEndSec !== undefined ||
      patch.playbackRate !== undefined
    ) {
      this.manualStudioControl = true;
    }
    const prev = this.studioOverrides.get(trackId) ?? {};
    const next: BgmTrackSettings = { ...prev, ...patch };
    this.studioOverrides.set(trackId, next);
    if (broadcast) this.saveStudioOverrides();

    if (this.activeVoice && this.activeVoice.track.id === trackId) {
      const effective = this.getEffectiveSettings(this.activeVoice.track);
      this.applyLiveSettingsToVoice(this.activeVoice, effective);
      const pos = this.getVoicePositionSec(this.activeVoice);
      const bounds = this.resolveLoopBounds(this.activeVoice.duration, effective);
      if (pos < bounds.startSec - 0.05 || pos > bounds.endSec + 0.05) {
        this.seekTrackLocal(bounds.startSec, true, false);
      }
    }
    this.notify();

    if (broadcast) {
      const existingTimer = this.patchBroadcastTimers.get(trackId);
      if (existingTimer !== undefined) window.clearTimeout(existingTimer);
      const tid = window.setTimeout(() => {
        this.patchBroadcastTimers.delete(trackId);
        const latest = this.studioOverrides.get(trackId);
        if (latest) {
          this.emitDevStudioMsg({ type: 'patch', trackId, settings: latest });
        }
      }, 45);
      this.patchBroadcastTimers.set(trackId, tid);
    }
  }

  private resetTrackStudioLocal(trackId: string, broadcast: boolean) {
    this.studioOverrides.delete(trackId);
    if (broadcast) this.saveStudioOverrides();
    if (this.activeVoice && this.activeVoice.track.id === trackId) {
      const effective = this.getEffectiveSettings(this.activeVoice.track);
      this.applyLiveSettingsToVoice(this.activeVoice, effective);
    }
    this.notify();
    if (broadcast) {
      this.emitDevStudioMsg({ type: 'reset', trackId });
    }
  }

  setStudioPreviewStage(stageId: BgmStageId | null, withSlowTransition = true) {
    if (!import.meta.env.DEV) return;
    this.setStudioPreviewStageLocal(stageId, withSlowTransition, true);
  }

  testSlowReverbTransition(targetStageId?: BgmStageId) {
    if (!import.meta.env.DEV) return;
    this.unlock();
    this.testSlowReverbTransitionLocal(targetStageId, true);
  }

  selectStudioTrack(trackId: string) {
    if (!import.meta.env.DEV) return;
    this.unlock();
    this.selectStudioTrackLocal(trackId, true);
  }

  seekTrack(sec: number, quickFade = true) {
    if (!import.meta.env.DEV) return;
    this.unlock();
    this.seekTrackLocal(sec, quickFade, true);
  }

  togglePlayPause() {
    if (!import.meta.env.DEV) return;
    this.unlock();
    this.applyPauseStateLocal(!this.bgmPaused, undefined, true);
  }

  restartCurrentTrack() {
    if (!import.meta.env.DEV) return;
    this.unlock();
    this.restartCurrentTrackLocal(true);
  }

  updateTrackStudioSettings(trackId: string, patch: BgmTrackSettings) {
    if (!import.meta.env.DEV) return;
    this.applyTrackPatchLocal(trackId, patch, true);
  }

  resetTrackStudioSettings(trackId: string) {
    if (!import.meta.env.DEV) return;
    this.resetTrackStudioLocal(trackId, true);
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  private activeOut(): {
    ctx: AudioContext;
    dry: GainNode;
    wet: GainNode;
    bassBus: WaveShaperNode;
    subReverb: GainNode;
  } | null {
    if (this.muted) return null;
    const ctx = this.ctx;
    if (
      !ctx ||
      !this.dry ||
      !this.wet ||
      !this.bassBus ||
      !this.subReverb ||
      ctx.state !== 'running'
    ) {
      return null;
    }
    return {
      ctx,
      dry: this.dry,
      wet: this.wet,
      bassBus: this.bassBus,
      subReverb: this.subReverb,
    };
  }

  /**
   * Sustained EDM Synth Bass + Wide Supersaw Treble engine (zero percussive drum pitch-dives):
   * 1. Rock-steady sustained Sub-Bass (pure sine locked on rootHz, held long cleanly)
   * 2. Stereo-detuned Reese mid-bass sawtooths + resonant sweeping LPF & LFO growl -> bassBus saturation
   * 3. High-passed blazing stereo Supersaw Treble chord/lead shimmer sweeping up smoothly
   */
  private fireEdmSustainDrop(spec: {
    startDelaySec?: number;
    rootHz: number;
    durationSec: number;
    subGain: number;
    reeseGain: number;
    reeseCutStart: number;
    reeseCutEnd: number;
    reeseLfoHz: number;
    reeseLfoDepth: number;
    trebleNotes: number[];
    trebleGain: number;
    trebleCutStart: number;
    trebleCutEnd: number;
    shatterGlitchGain?: number;
  }) {
    const a = this.activeOut();
    if (!a) return;
    const { ctx, dry, wet, bassBus, subReverb } = a;
    const delaySec = Math.max(0, spec.startDelaySec ?? 0);
    const t = ctx.currentTime + delaySec;
    const dur = spec.durationSec;
    const holdEnd = t + dur * 0.56;
    const stopAt = t + dur + 0.08;

    // 1. Sustained Sub-Bass (locked steady pitch, soft attack -> long pressure sustain)
    if (spec.subGain > 0.005) {
      const sub = ctx.createOscillator();
      const subG = ctx.createGain();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(spec.rootHz, t);

      subG.gain.setValueAtTime(0.0001, t);
      subG.gain.linearRampToValueAtTime(spec.subGain, t + 0.028);
      subG.gain.linearRampToValueAtTime(spec.subGain * 0.78, holdEnd);
      subG.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      sub.connect(subG);
      subG.connect(bassBus);
      subG.connect(subReverb);
      sub.start(t);
      sub.stop(stopAt);
    }

    // 2. Growling Detuned Reese Mid-Bass (unison detuned sawtooths + resonant LPF + optional LFO)
    if (spec.reeseGain > 0.005) {
      const reeseLp = ctx.createBiquadFilter();
      reeseLp.type = 'lowpass';
      reeseLp.Q.value = 3.6;
      reeseLp.frequency.setValueAtTime(spec.reeseCutStart, t);
      reeseLp.frequency.exponentialRampToValueAtTime(
        Math.max(90, spec.reeseCutEnd),
        t + dur * 0.85,
      );

      let lfo: OscillatorNode | null = null;
      if (spec.reeseLfoHz > 0 && spec.reeseLfoDepth > 0) {
        lfo = ctx.createOscillator();
        const lfoG = ctx.createGain();
        lfo.type = 'sine';
        lfo.frequency.setValueAtTime(spec.reeseLfoHz, t);
        lfoG.gain.setValueAtTime(spec.reeseLfoDepth, t);
        lfoG.gain.exponentialRampToValueAtTime(
          Math.max(10, spec.reeseLfoDepth * 0.2),
          t + dur * 0.9,
        );
        lfo.connect(lfoG);
        lfoG.connect(reeseLp.frequency);
        lfo.start(t);
        lfo.stop(stopAt);
      }

      const reeseG = ctx.createGain();
      reeseG.gain.setValueAtTime(0.0001, t);
      reeseG.gain.linearRampToValueAtTime(spec.reeseGain, t + 0.036);
      reeseG.gain.linearRampToValueAtTime(spec.reeseGain * 0.74, holdEnd);
      reeseG.gain.exponentialRampToValueAtTime(0.0001, t + dur * 0.96);

      const voices: [number, number, number][] = [
        [spec.rootHz * 2, -16, -0.4],
        [spec.rootHz * 2, 0, 0],
        [spec.rootHz * 2, 16, 0.4],
        [spec.rootHz * 3, 9, 0],
      ];
      for (const [freq, detune, panVal] of voices) {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq, t);
        osc.detune.setValueAtTime(detune, t);
        if (typeof ctx.createStereoPanner === 'function' && panVal !== 0) {
          const p = ctx.createStereoPanner();
          p.pan.setValueAtTime(panVal, t);
          osc.connect(p);
          p.connect(reeseLp);
        } else {
          osc.connect(reeseLp);
        }
        osc.start(t);
        osc.stop(stopAt);
      }

      reeseLp.connect(reeseG);
      reeseG.connect(bassBus);
      reeseG.connect(subReverb);
    }

    // 3. Blazing Wide EDM Supersaw Treble Lead/Chord (high-passed clean air + sweeping brightness)
    if (spec.trebleNotes.length > 0 && spec.trebleGain > 0.001) {
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(920, t);

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.Q.value = 1.6;
      lp.frequency.setValueAtTime(spec.trebleCutStart, t);
      lp.frequency.exponentialRampToValueAtTime(
        Math.max(1100, spec.trebleCutEnd),
        t + dur * 0.42,
      );
      lp.frequency.exponentialRampToValueAtTime(2400, t + dur * 0.95);

      const trG = ctx.createGain();
      trG.gain.setValueAtTime(0.0001, t);
      trG.gain.linearRampToValueAtTime(spec.trebleGain, t + 0.045);
      trG.gain.linearRampToValueAtTime(spec.trebleGain * 0.72, holdEnd);
      trG.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      for (let i = 0; i < spec.trebleNotes.length; i++) {
        const f = spec.trebleNotes[i];
        const voicePairs: [number, number][] = [
          [-14, -0.52],
          [14, 0.52],
        ];
        for (const [detune, panVal] of voicePairs) {
          const osc = ctx.createOscillator();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(f, t);
          osc.detune.setValueAtTime(detune, t);
          if (typeof ctx.createStereoPanner === 'function') {
            const p = ctx.createStereoPanner();
            p.pan.setValueAtTime(panVal, t);
            osc.connect(p);
            p.connect(hp);
          } else {
            osc.connect(hp);
          }
          osc.start(t);
          osc.stop(stopAt);
        }
      }

      hp.connect(lp);
      lp.connect(trG);
      trG.connect(dry);
      trG.connect(wet);
    }

    // 4. Optional crisp digital shatter/glitch transient (no drum boom)
    if (spec.shatterGlitchGain && spec.shatterGlitchGain > 0) {
      this.triggerGlitchSlice(delaySec, 0.058, spec.shatterGlitchGain, 1500, 9200, true, 0, 1.15);
    }
  }

  /**
   * Pure Heavy Rainbow Bass Drop (distinct from DD/HH synths — pure heavy BASS + DROP only):
   * Deep smooth sub-bass drop glide (72Hz -> 40Hz -> 27Hz) + dark low-passed harmonic warmth.
   * No percussive drum snap and no repeating treble synth chords.
   */
  private fireRainbowBassDrop(intensity = 1) {
    const a = this.activeOut();
    if (!a) return;
    const { ctx, bassBus, subReverb } = a;
    const t = ctx.currentTime;
    const dur = 2.8 + intensity * 0.85;
    const stopAt = t + dur + 0.08;

    // 1. Pure heavy sustained Sub-Bass Drop (smooth bass gravity plunge, zero drum click)
    const sub = ctx.createOscillator();
    const subG = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(72, t);
    sub.frequency.exponentialRampToValueAtTime(40, t + 0.32);
    sub.frequency.exponentialRampToValueAtTime(27, t + dur);

    subG.gain.setValueAtTime(0.0001, t);
    subG.gain.linearRampToValueAtTime(0.96 * intensity, t + 0.024);
    subG.gain.linearRampToValueAtTime(0.76 * intensity, t + dur * 0.55);
    subG.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    sub.connect(subG);
    subG.connect(bassBus);
    subG.connect(subReverb);
    sub.start(t);
    sub.stop(stopAt);

    // 2. Dark saturated low-octave bass warmth (strictly low-passed < 340Hz, zero treble)
    const warm = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    const warmG = ctx.createGain();
    warm.type = 'sawtooth';
    warm.frequency.setValueAtTime(144, t);
    warm.frequency.exponentialRampToValueAtTime(80, t + 0.34);
    warm.frequency.exponentialRampToValueAtTime(54, t + dur * 0.9);

    lp.type = 'lowpass';
    lp.Q.value = 1.8;
    lp.frequency.setValueAtTime(340, t);
    lp.frequency.exponentialRampToValueAtTime(110, t + dur * 0.85);

    warmG.gain.setValueAtTime(0.0001, t);
    warmG.gain.linearRampToValueAtTime(0.32 * intensity, t + 0.032);
    warmG.gain.linearRampToValueAtTime(0.2 * intensity, t + dur * 0.5);
    warmG.gain.exponentialRampToValueAtTime(0.0001, t + dur * 0.92);

    warm.connect(lp);
    lp.connect(warmG);
    warmG.connect(bassBus);
    warmG.connect(subReverb);
    warm.start(t);
    warm.stop(stopAt);
  }

  private triggerGlitchSlice(
    delaySec: number,
    durSec: number,
    gainVal: number,
    hpFreq: number,
    lpFreq: number,
    useZip: boolean,
    panVal = 0,
    rate = 1,
  ) {
    const a = this.activeOut();
    if (!a) return;
    const { ctx, dry, wet } = a;
    const pool = useZip ? this.zipBufs : this.glitchBufs;
    if (pool.length === 0) return;

    const t = ctx.currentTime + delaySec;
    const buf = pool[(Math.random() * pool.length) | 0];
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.setValueAtTime(rate, t);

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(hpFreq, t);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(lpFreq, t);

    const g = ctx.createGain();
    g.gain.setValueAtTime(gainVal, t);
    g.gain.setValueAtTime(gainVal, t + Math.max(0.005, durSec - 0.012));
    g.gain.exponentialRampToValueAtTime(0.0001, t + durSec);

    const offset = Math.random() * Math.max(0.01, buf.duration - durSec);
    if (typeof ctx.createStereoPanner === 'function') {
      const pan = ctx.createStereoPanner();
      pan.pan.setValueAtTime(panVal, t);
      src.connect(hp);
      hp.connect(lp);
      lp.connect(g);
      g.connect(pan);
      pan.connect(dry);
      pan.connect(wet);
    } else {
      src.connect(hp);
      hp.connect(lp);
      lp.connect(g);
      g.connect(dry);
      g.connect(wet);
    }

    src.start(t, offset, durSec);
  }

  /** Celestial crystal chime as each constellation rune lights up. */
  playIntroNode(index: number) {
    const a = this.activeOut();
    if (!a) return;
    const { ctx, dry, wet } = a;
    const t = ctx.currentTime;
    const notes = [523.25, 587.33, 659.25, 783.99, 880.0, 987.77, 1046.5];
    const base = notes[index % notes.length];

    for (const mult of [1, 2]) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(base * mult, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(mult === 1 ? 0.05 : 0.018, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
      osc.connect(g);
      g.connect(dry);
      g.connect(wet);
      osc.start(t);
      osc.stop(t + 0.95);
    }
  }

  /** Sub-bass & shimmer riser building up into the IntroGate rainbow starburst. */
  playIntroSwell() {
    const a = this.activeOut();
    if (!a || !this.noiseBuf) return;
    const { ctx, dry, wet, bassBus } = a;
    const t = ctx.currentTime;

    const rise = ctx.createOscillator();
    const rg = ctx.createGain();
    rise.type = 'triangle';
    rise.frequency.setValueAtTime(36, t);
    rise.frequency.exponentialRampToValueAtTime(115, t + 0.85);
    rg.gain.setValueAtTime(0.005, t);
    rg.gain.exponentialRampToValueAtTime(0.28, t + 0.82);
    rg.gain.exponentialRampToValueAtTime(0.0001, t + 0.88);
    rise.connect(rg);
    rg.connect(bassBus);
    rise.start(t);
    rise.stop(t + 0.9);

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(260, t);
    bp.frequency.exponentialRampToValueAtTime(4200, t + 0.85);
    bp.Q.value = 2.6;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.exponentialRampToValueAtTime(0.18, t + 0.8);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.88);
    src.connect(bp);
    bp.connect(g);
    g.connect(dry);
    g.connect(wet);
    src.start(t);
    src.stop(t + 0.9);
  }

  /** Heavy bass impact when Intro rainbow starburst opens into the countdown stage. */
  playIntroFlash() {
    this.fireRainbowBassDrop(0.88);
  }

  /** Mechanical timepiece Tick / Tock second-hand escapement hit synced to each second. */
  playTick(tension: number, _zero: boolean, isTock?: boolean) {
    const a = this.activeOut();
    if (!a) return;
    const { ctx, dry, wet } = a;
    const useTock = isTock !== undefined ? isTock : (this.tickParity = !this.tickParity);
    const pool = useTock ? this.tockBufs : this.tickBufs;
    if (pool.length === 0) return;

    const t = ctx.currentTime;
    const buf = pool[(Math.random() * pool.length) | 0];
    const src = ctx.createBufferSource();
    src.buffer = buf;
    // Slightly tighter, brighter escapement tension as countdown approaches 0
    src.playbackRate.setValueAtTime(1 + tension * 0.08, t);

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(190 + tension * 150, t);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(6200 + tension * 2600, t);

    const tickDry = ctx.createGain();
    tickDry.gain.setValueAtTime(0.38 + tension * 0.14, t);

    const tickWet = ctx.createGain();
    tickWet.gain.setValueAtTime(0.1, t);

    src.connect(hp);
    hp.connect(lp);
    if (typeof ctx.createStereoPanner === 'function') {
      const pan = ctx.createStereoPanner();
      pan.pan.setValueAtTime(useTock ? 0.05 : -0.05, t);
      lp.connect(pan);
      pan.connect(tickDry);
      pan.connect(tickWet);
    } else {
      lp.connect(tickDry);
      lp.connect(tickWet);
    }
    tickDry.connect(dry);
    tickWet.connect(wet);
    src.start(t);
  }

  /** Crisp 3:01 digit-slice glitch: 2 rapid staggered digital data-crackle bursts. */
  playDigitGlitch(tension: number) {
    const vol = 0.14 + tension * 0.06;
    this.triggerGlitchSlice(0, 0.042, vol, 900, 6800, true, -0.25, 1.15);
    this.triggerGlitchSlice(0.038, 0.036, vol * 0.85, 1600, 8200, false, 0.28, 0.92);
  }

  /**
   * Hour (HH) rollover SFX:
   * Sustained EDM Treble Supersaw shimmer + tight sustained Reese synth swell (no drum thump).
   */
  playHourRollover(tension: number) {
    this.triggerGlitchSlice(0, 0.042, 0.14 + tension * 0.04, 1400, 8800, true, -0.3, 1.2);
    this.fireEdmSustainDrop({
      rootHz: 55.0, // A1 tight sub-floor
      durationSec: 1.55,
      subGain: 0.3,
      reeseGain: 0.19,
      reeseCutStart: 380,
      reeseCutEnd: 880 + tension * 320,
      reeseLfoHz: 0,
      reeseLfoDepth: 0,
      trebleNotes: [659.25, 987.77, 1318.51], // E5, B5, E6 bright EDM treble
      trebleGain: 0.075,
      trebleCutStart: 2200,
      trebleCutEnd: 9400,
    });
  }

  /**
   * Day (DD) rollover SFX:
   * Long sustained EDM Reese Bass growl + wide luminous Supersaw Treble drop + stereo glitch tear.
   * When crossing a BGM stage boundary, gives the outgoing track clean Tape-Stop Slow+Reverb room first,
   * then lands the heavy Bass Drop so it finishes cleanly right before the next stage track drops in.
   */
  playDayRollover(tension: number, stageTransition = false) {
    if (this.destroyed) return;
    this.triggerGlitchSlice(0, 0.048, 0.16 + tension * 0.04, 900, 9000, true, -0.45, 1.2);
    this.triggerGlitchSlice(0.036, 0.042, 0.13, 1500, 9600, false, 0.45, 0.95);
    const hasOutgoingBgm =
      BGM_TRANSITION.enabled &&
      ((this.activeVoice !== null && !this.bgmPaused) ||
        performance.now() - this.lastSlowTransitionAt < 650);
    const usePhaseBridge = stageTransition && hasOutgoingBgm;
    const bassDelaySec = usePhaseBridge ? 0.68 : 0;
    const bassDurSec = usePhaseBridge ? 1.44 : 2.85;
    const dropSpec = {
      rootHz: 36.71, // D1 heavy sustained EDM sub
      durationSec: bassDurSec,
      subGain: usePhaseBridge ? 0.72 : 0.62,
      reeseGain: usePhaseBridge ? 0.42 : 0.36,
      reeseCutStart: 340,
      reeseCutEnd: 1150 + tension * 350,
      reeseLfoHz: 3.8,
      reeseLfoDepth: 190,
      trebleNotes: [587.33, 880.0, 1174.66, 1479.98], // D5, A5, D6, F#6 wide supersaw treble
      trebleGain: usePhaseBridge ? 0.092 : 0.088,
      trebleCutStart: 1900,
      trebleCutEnd: 9800,
    };

    if (stageTransition) {
      this.cancelPendingPhaseBass();
      const token = this.phaseDropEpoch;
      this.phaseBassEndsAt = performance.now() + (bassDelaySec + bassDurSec + 0.03) * 1000;
      if (bassDelaySec > 0) {
        this.phaseDropTimer = window.setTimeout(() => {
          this.phaseDropTimer = null;
          if (!this.destroyed && !this.muted && token === this.phaseDropEpoch) {
            this.fireEdmSustainDrop(dropSpec);
          }
        }, bassDelaySec * 1000);
        return;
      }
    }
    this.fireEdmSustainDrop(dropSpec);
  }

  /** Authentic digital screen glitch SFX (bitcrush stutters & FM tears, no bass boom). */
  playScreenGlitch(kind: ScreenGlitchKind, heavy: boolean, zero = false) {
    if (heavy) {
      const vol = zero ? 0.26 : 0.21;
      this.triggerGlitchSlice(0, 0.038, vol, 450, 8500, false, -0.45, 1.25);
      this.triggerGlitchSlice(0.026, 0.045, vol * 0.95, 1100, 9200, true, 0.42, 0.85);
      this.triggerGlitchSlice(0.058, 0.032, vol * 0.72, 1800, 7600, false, 0, 1.4);

      const a = this.activeOut();
      if (a) {
        const { ctx, dry } = a;
        const t = ctx.currentTime;
        const snap = ctx.createOscillator();
        const sg = ctx.createGain();
        snap.type = 'sawtooth';
        snap.frequency.setValueAtTime(zero ? 220 : 280, t);
        snap.frequency.exponentialRampToValueAtTime(52, t + 0.045);
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 620;
        sg.gain.setValueAtTime(0.16, t);
        sg.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);
        snap.connect(lp);
        lp.connect(sg);
        sg.connect(dry);
        snap.start(t);
        snap.stop(t + 0.06);
      }
    } else if (kind === 'barcode') {
      this.triggerGlitchSlice(0, 0.052, 0.14, 1500, 8500, false, -0.2, 1.1);
      this.triggerGlitchSlice(0.036, 0.038, 0.1, 2200, 9000, true, 0.25, 1.35);
    } else {
      this.triggerGlitchSlice(0, 0.048, 0.14, 800, 6800, true, 0.15, 0.95);
    }
  }

  /** Subliminal 50ms micro-glitch tick used during 3:16 Time-Chaos blitz. */
  playChaosMicroCut(stepIdx: number) {
    const pan = ((stepIdx % 3) - 1) * 0.5;
    const rate = 0.8 + (stepIdx % 5) * 0.16;
    this.triggerGlitchSlice(0, 0.036, 0.18, 700, 8800, stepIdx % 2 === 0, pan, rate);
  }

  /**
   * Multi-phase climax audio hits when reaching 00:00:00:00:
   * - 'burst': 0.36s deep sub-riser cutting dead silent for the Black Impact Frame
   * - 'shatter': Massive 4-layer heavy bass drop + crystalline rainbow chord on White Shatter
   * - 'chaos' / 'crimson': Rapid digital glitch snaps
   */
  playClimaxImpact(phase: 'burst' | 'shatter' | 'chaos' | 'crimson') {
    const a = this.activeOut();
    if (!a) return;
    const { ctx, dry, bassBus } = a;
    const t = ctx.currentTime;

    if (phase === 'burst') {
      // Sub-riser stopping sharply at 0.35s to create a 70ms vacuum right before the drop!
      const rise = ctx.createOscillator();
      const rg = ctx.createGain();
      rise.type = 'triangle';
      rise.frequency.setValueAtTime(34, t);
      rise.frequency.exponentialRampToValueAtTime(125, t + 0.35);
      rg.gain.setValueAtTime(0.01, t);
      rg.gain.exponentialRampToValueAtTime(0.32, t + 0.33);
      rg.gain.linearRampToValueAtTime(0.0001, t + 0.36);
      rise.connect(rg);
      rg.connect(bassBus);
      rise.start(t);
      rise.stop(t + 0.37);

      if (this.noiseBuf) {
        const nSrc = ctx.createBufferSource();
        nSrc.buffer = this.noiseBuf;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(240, t);
        bp.frequency.exponentialRampToValueAtTime(3600, t + 0.35);
        bp.Q.value = 3.0;
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.01, t);
        ng.gain.exponentialRampToValueAtTime(0.18, t + 0.34);
        ng.gain.linearRampToValueAtTime(0.0001, t + 0.36);
        nSrc.connect(bp);
        bp.connect(ng);
        ng.connect(dry);
        nSrc.start(t);
        nSrc.stop(t + 0.37);
      }
    } else if (phase === 'shatter') {
      // Pure heavy Rainbow bass drop (no repeating DD/HH treble synth)
      this.fireRainbowBassDrop(1.0);
    } else if (phase === 'chaos') {
      this.playScreenGlitch('zoom_punch', true, false);
    } else {
      this.playScreenGlitch('zoom_punch', true, true);
    }
  }
}

export const sfx = new SoundEngine();

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    sfx.destroy();
  });
}
