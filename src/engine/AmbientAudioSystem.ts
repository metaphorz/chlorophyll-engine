import * as THREE from 'three';
import { getRiverCenterX, WATER_LEVEL } from './TerrainField';

interface LoopTrack {
  source: AudioBufferSourceNode;
  gain: GainNode;
  filter: BiquadFilterNode;
}

/**
 * Dynamic Seasonal & Spatial Ambient Soundscape System (Web Audio API).
 *
 * Combines Public Domain field recordings (`songbirds.mp3`, `river_stream.mp3`)
 * with a gentle, broadband stereo outdoor wind synthesizer (zero tonal whistling):
 *   - Spring / Summer / Autumn: soft woodland songbirds + gentle leaf breeze
 *   - Winter: songbirds quiet down while a fuller, soft broadband winter wind
 *     (low valley air current + pine-needle whisper) swells organically with gusts
 *   - Spatial River: stony river stream swells softly near the valley water
 */
export class AmbientAudioSystem {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;

  private birdsTrack: LoopTrack | null = null;
  private riverTrack: LoopTrack | null = null;
  private lowWindTrack: LoopTrack | null = null;
  private canopyWhisperTrack: LoopTrack | null = null;

  private enabled = false;
  private loading = false;
  private loaded = false;
  private disposed = false;
  private volume = 0.35;
  private nextChirpAt = 0;
  private unlockHandler: ((e: Event) => void) | null = null;
  private onStateChange?: () => void;

  public setOnStateChange(cb: () => void): void {
    this.onStateChange = cb;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public isAwaitingGesture(): boolean {
    return this.enabled && (!this.ctx || this.ctx.state !== 'running');
  }

  public getVolume(): number {
    return this.volume;
  }

  public setVolume(v: number): void {
    this.volume = THREE.MathUtils.clamp(v, 0, 1);
    if (this.ctx && this.masterGain && this.enabled) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.08);
    }
  }

  private clearUnlockListeners(): void {
    if (!this.unlockHandler) return;
    window.removeEventListener('pointerdown', this.unlockHandler, true);
    window.removeEventListener('keydown', this.unlockHandler, true);
    this.unlockHandler = null;
  }

  private armAutoplayUnlock(): void {
    if (this.unlockHandler || this.disposed) return;
    this.unlockHandler = (e: Event) => {
      if ((e.target as HTMLElement | null)?.closest?.('#btn-toggle-audio')) return;
      if (!this.enabled || this.disposed) {
        this.clearUnlockListeners();
        return;
      }
      void this.setEnabled(true);
    };
    window.addEventListener('pointerdown', this.unlockHandler, true);
    window.addEventListener('keydown', this.unlockHandler, true);
  }

  public async setEnabled(on: boolean): Promise<boolean> {
    if (this.disposed) return false;
    this.enabled = on;

    if (!on) {
      this.clearUnlockListeners();
      if (this.ctx && this.masterGain) {
        this.masterGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.12);
      }
      if (this.ctx && this.ctx.state === 'running') {
        try {
          await this.ctx.suspend();
        } catch {
          // ignore
        }
      }
      this.onStateChange?.();
      return false;
    }

    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        this.enabled = false;
        this.onStateChange?.();
        return false;
      }
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0;
      this.masterGain.connect(this.ctx.destination);

      // Stereo broadband noise beds (low-Q filters -> natural outdoor air rush, zero wolf/whistle resonance!)
      const brownBuf = this.createStereoNoiseBuffer(this.ctx, 6.0, true);
      const pinkBuf = this.createStereoNoiseBuffer(this.ctx, 6.0, false);
      this.lowWindTrack = this.startBufferLoop(this.ctx, brownBuf, 'lowpass', 260, 0.45);
      this.canopyWhisperTrack = this.startBufferLoop(this.ctx, pinkBuf, 'bandpass', 1100, 0.42);
    }

    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        // Autoplay policy blocked resume until first user gesture
      }
    }

    if (this.ctx.state !== 'running') {
      // Armed: will unlock cleanly on the very first click, drag, or key press
      this.armAutoplayUnlock();
    } else {
      this.clearUnlockListeners();
      if (!this.loaded && !this.loading) {
        this.loading = true;
        void this.loadFieldRecordings();
      }
      if (this.masterGain) {
        this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.25);
      }
    }

    this.onStateChange?.();
    return this.ctx.state === 'running';
  }

  /**
   * Generates a seamlessly loopable 2-channel stereo pink or brown-pink noise buffer
   * (decorrelated left/right channels create wide, natural outdoor air spaciousness).
   */
  private createStereoNoiseBuffer(ctx: AudioContext, seconds: number, warmBrown: boolean): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    const xfadeSamples = Math.min(Math.floor(ctx.sampleRate * 0.4), len >> 3);

    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      let brown = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.055;
        b6 = white * 0.115926;

        if (warmBrown) {
          brown = (brown + white * 0.032) * 0.988;
          data[i] = brown * 0.72 + pink * 0.38;
        } else {
          data[i] = pink;
        }
      }
      // Crossfade tail into head for a 100% click-free seamless loop
      for (let i = 0; i < xfadeSamples; i++) {
        const t = i / xfadeSamples;
        const tailIdx = len - xfadeSamples + i;
        data[i] = data[i] * t + data[tailIdx] * (1 - t);
      }
    }
    return buf;
  }

  private startBufferLoop(
    ctx: AudioContext,
    buffer: AudioBuffer,
    filterType: BiquadFilterType,
    freq: number,
    q: number
  ): LoopTrack {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.value = freq;
    filter.Q.value = q;

    const gain = ctx.createGain();
    gain.gain.value = 0;

    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain!);
    source.start(0, Math.random() * Math.min(2.0, buffer.duration * 0.5));
    return { source, gain, filter };
  }

  private async loadFieldRecordings(): Promise<void> {
    if (!this.ctx || this.disposed) return;

    const fetchDecode = async (url: string): Promise<AudioBuffer | null> => {
      try {
        const res = await fetch(url);
        if (!res.ok) return null;
        const arr = await res.arrayBuffer();
        if (!this.ctx || this.disposed) return null;
        return await this.ctx.decodeAudioData(arr);
      } catch {
        return null;
      }
    };

    const base = import.meta.env.BASE_URL;
    const [birdsBuf, riverBuf] = await Promise.all([
      fetchDecode(`${base}assets/audio/songbirds.mp3`),
      fetchDecode(`${base}assets/audio/river_stream.mp3`),
    ]);

    this.loading = false;
    if (!this.ctx || this.disposed) return;

    if (birdsBuf) {
      this.birdsTrack = this.startBufferLoop(this.ctx, birdsBuf, 'highpass', 520, 0.5);
    }
    if (riverBuf) {
      this.riverTrack = this.startBufferLoop(this.ctx, riverBuf, 'lowpass', 2800, 0.45);
    }
    this.loaded = true;
  }

  /**
   * Subtle occasional stereo-panned woodland songbird accent so the birdsong layer
   * feels alive in 3D space across Spring, Summer, and Autumn.
   */
  private triggerDistantBirdAccent(gainScale: number): void {
    if (!this.ctx || !this.masterGain || gainScale < 0.05) return;
    const c = this.ctx;
    let t = c.currentTime + 0.03;

    const pan = c.createStereoPanner();
    pan.pan.value = Math.random() * 1.4 - 0.7;
    const bus = c.createGain();
    bus.gain.value = (0.014 + Math.random() * 0.016) * gainScale;
    pan.connect(bus);
    bus.connect(this.masterGain);

    const base = 2400 + Math.random() * 1600;
    const notes = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < notes; i++) {
      const osc = c.createOscillator();
      const env = c.createGain();
      osc.type = 'sine';
      const dur = 0.055 + Math.random() * 0.07;
      const f0 = base + (Math.random() - 0.4) * 700;
      osc.frequency.setValueAtTime(f0, t);
      osc.frequency.exponentialRampToValueAtTime(f0 * (0.82 + Math.random() * 0.34), t + dur);
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.55, t + dur * 0.25);
      env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(env);
      env.connect(pan);
      osc.start(t);
      osc.stop(t + dur + 0.02);
      t += dur + 0.03 + Math.random() * 0.07;
    }
  }

  public update(
    elapsedTime: number,
    cameraPos: THREE.Vector3,
    season: number,
    windStrength: number
  ): void {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    const winter = THREE.MathUtils.clamp(season - 1.0, 0, 1);
    const windNorm = THREE.MathUtils.clamp(windStrength / 1.2, 0, 1.35);

    // Slow, organic outdoor wind swells (10–18s breathing cycle, never harsh or howling)
    const slowGust = 0.62 + 0.38 * (0.5 + 0.5 * Math.sin(elapsedTime * 0.24) * Math.cos(elapsedTime * 0.13 + 0.7));
    const microSwell = 0.80 + 0.20 * Math.sin(elapsedTime * 0.58 + 1.2);

    // 1. Songbirds: richest in Spring & Summer, gentle in Autumn, quiet in Winter
    const birdSeason =
      season < 0.6
        ? THREE.MathUtils.lerp(1.0, 0.85, season / 0.6)
        : season < 1.1
          ? THREE.MathUtils.lerp(0.85, 0.52, (season - 0.6) / 0.5)
          : Math.max(0, 0.52 * (1 - (season - 1.1) / 0.35));
    const altitudeFade = THREE.MathUtils.clamp(1.0 - (cameraPos.y - 95) / 140, 0.28, 1.0);
    const birdGain = birdSeason * altitudeFade * 0.28;

    if (this.birdsTrack) {
      this.birdsTrack.gain.gain.setTargetAtTime(birdGain, now, 0.4);
    }

    if (birdSeason > 0.2 && now > this.nextChirpAt) {
      this.triggerDistantBirdAccent(birdSeason * altitudeFade);
      this.nextChirpAt = now + 4.0 + Math.random() * 7.0;
    }

    // 2. Soft Broadband Outdoor Wind: gentle breeze in warm seasons, fuller brisk air rush in Winter!
    if (this.lowWindTrack) {
      const lowGain = (0.045 + winter * 0.15) * (0.45 + 0.65 * windNorm) * slowGust;
      this.lowWindTrack.gain.gain.setTargetAtTime(lowGain, now, 0.55);
      // Keep cutoff smoothly in warm outdoor air range (180..410 Hz) with low Q = zero whistling
      this.lowWindTrack.filter.frequency.setTargetAtTime(
        180 + winter * 110 + windNorm * 95 * slowGust,
        now,
        0.6
      );
    }

    if (this.canopyWhisperTrack) {
      // Soft rustle through foliage in warm seasons -> airy pine-needle whisper in Winter
      const whisperGain = (0.032 + winter * 0.068) * (0.40 + 0.70 * windNorm) * slowGust * microSwell;
      this.canopyWhisperTrack.gain.gain.setTargetAtTime(whisperGain, now, 0.45);
      this.canopyWhisperTrack.filter.frequency.setTargetAtTime(
        920 + winter * 520 + windNorm * 320 * slowGust,
        now,
        0.55
      );
    }

    // 3. Spatial River Stream: gentle babbling water near the valley river
    if (this.riverTrack) {
      const riverX = getRiverCenterX(cameraPos.z);
      const horizDist = Math.abs(cameraPos.x - riverX);
      const vertDist = Math.max(0, cameraPos.y - WATER_LEVEL);
      const dist = Math.hypot(horizDist, vertDist * 1.45);
      const riverProx = 1.0 - THREE.MathUtils.smoothstep(dist, 22, 230);
      const riverGain = riverProx * (0.24 - winter * 0.07);
      this.riverTrack.gain.gain.setTargetAtTime(riverGain, now, 0.35);
      this.riverTrack.filter.frequency.setTargetAtTime(1000 + riverProx * 2100, now, 0.35);
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.enabled = false;
    this.clearUnlockListeners();
    const stopTrack = (t: LoopTrack | null) => {
      if (!t) return;
      try {
        t.source.stop();
        t.source.disconnect();
        t.filter.disconnect();
        t.gain.disconnect();
      } catch {
        // ignore
      }
    };
    stopTrack(this.birdsTrack);
    stopTrack(this.riverTrack);
    stopTrack(this.lowWindTrack);
    stopTrack(this.canopyWhisperTrack);
    this.birdsTrack = null;
    this.riverTrack = null;
    this.lowWindTrack = null;
    this.canopyWhisperTrack = null;
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.masterGain = null;
  }
}
