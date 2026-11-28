import { BGM } from '../config';
import type { ScreenGlitchKind } from '../components/stage/glitchEngine';

/**
 * Procedural Web Audio synthesizer + gapless looping BGM player:
 * - BGM (dropped in `src/audio/`) plays via Web Audio `AudioBufferSourceNode` with 0-gap loop
 *   and independent `BGM.volume` gain (`src/config.ts`).
 * - Digital glitch SFX (ticks, digit slices, screen tears, chaos cuts) use sample-level
 *   PCM bitcrushed stutters and FM/comb data zips with zero muddy bass boom.
 * - Rainbow starburst transitions (IntroGate flash & 0-climax rainbow supernova) detonate a
 *   multi-layer WaveShaper-saturated sub-bass drop + cavernous reverb tail.
 */
class SoundEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private bgmFade: GainNode | null = null;
  private bgmLevel: GainNode | null = null;
  private dry: GainNode | null = null;
  private wet: GainNode | null = null;
  private bassBus: WaveShaperNode | null = null;
  private subReverb: GainNode | null = null;
  private glitchBufs: AudioBuffer[] = [];
  private zipBufs: AudioBuffer[] = [];
  private tickBufs: AudioBuffer[] = [];
  private tockBufs: AudioBuffer[] = [];
  private noiseBuf: AudioBuffer | null = null;
  private bgmUrl: string | null = null;
  private bgmLoadingUrl: string | null = null;
  private bgmLoadedUrl: string | null = null;
  private bgmBuffer: AudioBuffer | null = null;
  private bgmSource: AudioBufferSourceNode | null = null;
  private bgmEpoch = 0;
  private stageRevealed = false;
  private tickParity = false;
  private muted = false;
  private unlocked = false;
  private listeners = new Set<() => void>();

  constructor() {
    if (typeof window !== 'undefined') {
      this.tryAutoStart();
      const unlockOnGesture = () => {
        this.unlock();
      };
      window.addEventListener('pointerdown', unlockOnGesture, { passive: true });
      window.addEventListener('keydown', unlockOnGesture, { passive: true });
      window.addEventListener('touchstart', unlockOnGesture, { passive: true });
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
    if (typeof window === 'undefined') return null;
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

      const bgmFade = ctx.createGain();
      bgmFade.gain.value = 1;
      bgmFade.connect(bgmLevel);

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
      this.bgmFade = bgmFade;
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

  unlock(): boolean {
    const ctx = this.ensureContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(() => {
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
    this.muted = next;
    if (!next) this.unlock();
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(next ? 0 : 1, this.ctx.currentTime, 0.025);
    }
    if (!next) this.maybeStartBgm();
    this.notify();
  }

  /** Configure / live-update BGM track URL, loop points, and BGM/SFX gain levels from `config.ts`. */
  configureBgm(url: string | null, revealed: boolean) {
    this.stageRevealed = revealed;

    if (this.ctx && this.sfxBus) {
      this.sfxBus.gain.setTargetAtTime(this.clampVol(BGM.sfxVolume), this.ctx.currentTime, 0.03);
    }
    if (this.ctx && this.bgmLevel) {
      this.bgmLevel.gain.setTargetAtTime(this.clampVol(BGM.volume), this.ctx.currentTime, 0.03);
    }

    if (url !== this.bgmUrl) {
      this.bgmEpoch++;
      this.stopBgm();
      this.bgmBuffer = null;
      this.bgmLoadedUrl = null;
      this.bgmLoadingUrl = null;
      this.bgmUrl = url;
    }

    if (this.bgmSource && this.bgmBuffer) {
      this.applyLoopBounds(this.bgmSource, this.bgmBuffer.duration);
    }

    if (this.bgmUrl) {
      this.ensureBgmLoaded();
      this.maybeStartBgm();
    }
  }

  stopBgm() {
    if (!this.bgmSource) return;
    try {
      this.bgmSource.onended = null;
      this.bgmSource.stop();
      this.bgmSource.disconnect();
    } catch {
      // ignore already-stopped nodes
    }
    this.bgmSource = null;
  }

  private applyLoopBounds(src: AudioBufferSourceNode, duration: number) {
    src.loop = BGM.loop;
    if (BGM.loop) {
      const start = Math.max(0, Math.min(BGM.loopStartSec || 0, Math.max(0, duration - 0.05)));
      src.loopStart = start;
      src.loopEnd =
        BGM.loopEndSec > start && BGM.loopEndSec <= duration ? BGM.loopEndSec : duration;
    }
  }

  private ensureBgmLoaded() {
    const url = this.bgmUrl;
    if (!url || this.bgmLoadedUrl === url || this.bgmLoadingUrl === url) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    this.bgmLoadingUrl = url;
    const epoch = this.bgmEpoch;
    void (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) return;
        const arr = await res.arrayBuffer();
        if (epoch !== this.bgmEpoch) return;
        const decoded = await ctx.decodeAudioData(arr);
        if (epoch !== this.bgmEpoch) return;
        this.bgmBuffer = decoded;
        this.bgmLoadedUrl = url;
        this.bgmLoadingUrl = null;
        this.maybeStartBgm();
      } catch {
        if (epoch === this.bgmEpoch) this.bgmLoadingUrl = null;
      }
    })();
  }

  private maybeStartBgm() {
    if (this.muted || this.bgmSource || !this.bgmBuffer || !this.bgmFade) return;
    if (BGM.startAfterIntro && !this.stageRevealed) return;
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;

    const src = ctx.createBufferSource();
    src.buffer = this.bgmBuffer;
    this.applyLoopBounds(src, this.bgmBuffer.duration);

    const t = ctx.currentTime;
    const fade = Math.max(0.02, BGM.fadeInSec || 0);
    this.bgmFade.gain.cancelScheduledValues(t);
    this.bgmFade.gain.setValueAtTime(0.0001, t);
    this.bgmFade.gain.linearRampToValueAtTime(1, t + fade);

    src.onended = () => {
      if (this.bgmSource === src) this.bgmSource = null;
    };
    src.connect(this.bgmFade);
    src.start(t);
    this.bgmSource = src;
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
    const t = ctx.currentTime;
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
      this.triggerGlitchSlice(0, 0.058, spec.shatterGlitchGain, 1500, 9200, true, 0, 1.15);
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
   */
  playDayRollover(tension: number) {
    this.triggerGlitchSlice(0, 0.048, 0.16 + tension * 0.04, 900, 9000, true, -0.45, 1.2);
    this.triggerGlitchSlice(0.036, 0.042, 0.13, 1500, 9600, false, 0.45, 0.95);
    this.fireEdmSustainDrop({
      rootHz: 36.71, // D1 heavy sustained EDM sub
      durationSec: 2.85,
      subGain: 0.62,
      reeseGain: 0.36,
      reeseCutStart: 340,
      reeseCutEnd: 1150 + tension * 350,
      reeseLfoHz: 3.8,
      reeseLfoDepth: 190,
      trebleNotes: [587.33, 880.0, 1174.66, 1479.98], // D5, A5, D6, F#6 wide supersaw treble
      trebleGain: 0.088,
      trebleCutStart: 1900,
      trebleCutEnd: 9800,
    });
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
    sfx.stopBgm();
  });
}
