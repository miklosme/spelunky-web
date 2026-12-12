/**
 * Web Audio implementations of Game Maker 6/7's five DirectSound DMO effects,
 * using Microsoft DirectX 8/9 DirectSound DMO default parameters (GM never alters them).
 *
 * Bitmask constants (from GM 6/7 & OpenGMK `gml/mappings.rs`):
 * - 1  (`se_chorus`):  DSFXChorus      — WetDryMix 50%, Depth 10%, Feedback 25%, Freq 1.1 Hz, Sin, Delay 16 ms, Phase 90°
 * - 2  (`se_echo`):    DSFXEcho        — WetDryMix 50%, Feedback 50%, LeftDelay 500 ms, RightDelay 500 ms, PanDelay false
 * - 4  (`se_flanger`): DSFXFlanger     — WetDryMix 50%, Depth 100%, Feedback -50%, Freq 0.25 Hz, Sin, Delay 2 ms, Phase 0°
 * - 8  (`se_gargle`):  DSFXGargle      — RateHz 20 Hz, WaveShape Triangle (100% AM between 0.0 and 1.0)
 * - 16 (`se_reverb`):  DSFXWavesReverb — InGain 0 dB, ReverbMix 0 dB, ReverbTime 1000 ms, HighFreqRTRatio 0.001
 */

export const SE_CHORUS = 1;
export const SE_ECHO = 2;
export const SE_FLANGER = 4;
export const SE_GARGLE = 8;
export const SE_REVERB = 16;

/** Exact DirectSound DMO default parameters (Microsoft DirectX 8/9 SDK `dsound.h` / MSDN). */
export const DSFX_DEFAULTS = {
  chorus: {
    wetDryMix: 0.5,       // 50%
    depthSec: 0.0016,     // 10% of 16 ms base delay
    feedback: 0.25,       // 25%
    frequencyHz: 1.1,     // 1.1 Hz
    waveform: "sine" as OscillatorType, // DSFXCHORUS_WAVE_SIN (1)
    delaySec: 0.016,      // 16.0 ms
    phaseDeg: 90,         // DSFXCHORUS_PHASE_90 (3)
  },
  echo: {
    wetDryMix: 0.5,       // 50%
    feedback: 0.5,        // 50%
    leftDelaySec: 0.5,    // 500 ms
    rightDelaySec: 0.5,   // 500 ms
    panDelay: false,      // FALSE
  },
  flanger: {
    wetDryMix: 0.5,       // 50%
    depthSec: 0.0019,     // ~100% of 2 ms base delay (sweeps 0.1..3.9 ms in worklet)
    feedback: -0.5,       // -50%
    frequencyHz: 0.25,    // 0.25 Hz
    waveform: "sine" as OscillatorType, // DSFXFLANGER_WAVE_SIN (1)
    delaySec: 0.002,      // 2.0 ms
    phaseDeg: 0,          // DSFXFLANGER_PHASE_ZERO (2)
  },
  gargle: {
    rateHz: 20,           // 20 Hz
    waveform: "triangle" as OscillatorType, // DSFXGARGLE_WAVE_TRIANGLE (0)
  },
  reverb: {
    inGainDb: 0.0,        // 0.0 dB
    reverbMixDb: 0.0,     // 0.0 dB
    reverbTimeSec: 1.0,   // 1000 ms (RT60)
    highFreqRTRatio: 0.001,
  },
} as const;

/** Minimal Web Audio context subset needed to build effect chains (allows headless unit testing). */
export interface FxAudioParam {
  value: number;
  setValueAtTime?(value: number, startTime: number): FxAudioParam | void;
  cancelScheduledValues?(cancelTime: number): FxAudioParam | void;
}
export interface FxAudioNode {
  connect(dest: FxAudioNode | FxAudioParam, outputIndex?: number, inputIndex?: number): FxAudioNode | void;
  disconnect?(): void;
}
export interface FxGainNode extends FxAudioNode {
  readonly gain: FxAudioParam;
  channelCount?: number;
  channelCountMode?: ChannelCountMode;
  channelInterpretation?: ChannelInterpretation;
}
export interface FxDelayNode extends FxAudioNode {
  readonly delayTime: FxAudioParam;
}
export interface FxOscillatorNode extends FxAudioNode {
  type: OscillatorType;
  readonly frequency: FxAudioParam;
  setPeriodicWave?(wave: PeriodicWave): void;
  start(when?: number): void;
  stop(when?: number): void;
}
export interface FxConvolverNode extends FxAudioNode {
  buffer: AudioBuffer | null;
  normalize?: boolean;
}
export interface FxWorkletNode extends FxAudioNode {
  readonly port?: { postMessage(message: unknown): void };
}
export interface FxWaveShaperNode extends FxAudioNode {
  curve: Float32Array | null;
  oversample?: OverSampleType;
}
export interface FxAudioContext {
  readonly sampleRate: number;
  readonly currentTime?: number;
  createGain(): FxGainNode;
  createDelay(maxDelayTime?: number): FxDelayNode;
  createOscillator(): FxOscillatorNode;
  createConvolver(): FxConvolverNode;
  createBuffer(numberOfChannels: number, length: number, sampleRate: number): AudioBuffer;
  createChannelSplitter?(numberOfOutputs?: number): FxAudioNode;
  createChannelMerger?(numberOfInputs?: number): FxAudioNode;
  createPeriodicWave?(real: Float32Array, imag: Float32Array): PeriodicWave;
  createWorkletNode?(name: string, options?: AudioWorkletNodeOptions): FxWorkletNode;
  createWaveShaper?(): FxWaveShaperNode;
}

/**
 * Hard-clips a sample to 16-bit full scale `[-1, 1]`, matching DirectSound's in-place
 * 16-bit PCM saturation after DMO effect processing (`IMediaObjectInPlace::Process`).
 */
export function hardClip16(x: number): number {
  return x < -1 ? -1 : x > 1 ? 1 : x;
}

/**
 * 2-point WaveShaper curve `[-1, 1]`: bit-exact pass-through inside `[-1, 1]` and hard clip
 * outside `[-1, 1]` (no soft limiter or gain trim), matching DirectSound 16-bit buffer saturation.
 */
export const HARD_CLIP_CURVE = new Float32Array([-1, 1]);

export interface EffectChain {
  input: FxAudioNode;
  output: FxAudioNode;
  dispose(): void;
}

const dbToLinear = (db: number): number => Math.pow(10, db / 20);

/**
 * Generates a deterministic stereo impulse response approximating DSFXWavesReverb
 * from its four documented parameters (`fInGain`, `fReverbMix`, `fReverbTime = 1000 ms`,
 * `fHighFreqRTRatio = 0.001`).
 *
 * Uses a two-band frequency-dependent decay: early reflections stay bright while the
 * diffuse tail splits into a low-frequency band decaying at `reverbTimeSec` (RT60 = 1.0 s)
 * and a high-frequency band decaying at `max(15 ms, reverbTimeSec * highFreqRTRatio)`,
 * capturing the steep high-frequency damping of `fHighFreqRTRatio = 0.001`.
 *
 * Note: The proprietary Waves Audio internal tap delays and crossover topology are
 * undocumented, so the room diffusion density and exact crossover slope remain approximate.
 */
export function createReverbImpulse(ctx: FxAudioContext): AudioBuffer {
  const sr = ctx.sampleRate || 44100;
  const p = DSFX_DEFAULTS.reverb;
  const duration = p.reverbTimeSec;
  const length = Math.max(1, Math.round(sr * duration));
  const buffer = ctx.createBuffer(2, length, sr);

  // RT60 decay rates: e^(-ln(1000) * t / T60) = 0.001 (-60 dB) at t = T60
  const LN1000 = 6.907755278982137;
  const lowDecayRate = LN1000 / duration;
  const highRt60 = Math.max(0.015, duration * p.highFreqRTRatio);
  const highDecayRate = LN1000 / highRt60;

  // 1-pole crossover at ~1.5 kHz separating low-RT60 and high-RT60 bands
  const crossoverHz = 1500;
  const lpAlpha = 1 - Math.exp((-2 * Math.PI * crossoverHz) / sr);

  // Early reflection tap times (seconds) and amplitudes per channel
  const earlyTaps: [number, number][][] = [
    [
      [0.0047, 0.22],
      [0.0113, -0.17],
      [0.0189, 0.13],
      [0.0263, -0.09],
    ],
    [
      [0.0053, -0.22],
      [0.0127, 0.17],
      [0.0199, -0.13],
      [0.0281, 0.09],
    ],
  ];

  let energySum = 0;

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let seed = ch === 0 ? 0x12345678 : 0x9abcdef1;
    let lpState = 0;
    for (let i = 0; i < length; i++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      const white = (seed >>> 0) / 0x80000000 - 1;

      lpState += lpAlpha * (white - lpState);
      const lowBand = lpState;
      const highBand = white - lpState;

      const t = i / sr;
      // Short 3 ms fade-in so late diffuse tail blooms behind the direct signal
      const bloom = t < 0.003 ? t / 0.003 : 1;
      const sample = bloom * (lowBand * Math.exp(-lowDecayRate * t) + highBand * Math.exp(-highDecayRate * t));
      data[i] = sample;
    }

    for (const [tapSec, amp] of earlyTaps[ch]!) {
      const idx = Math.round(tapSec * sr);
      if (idx >= 0 && idx < length) data[idx]! += amp;
    }

    for (let i = 0; i < length; i++) {
      energySum += data[i]! * data[i]!;
    }
  }

  // Calibrate IR energy so convolver.normalize = false with 0 dB dry + 0 dB wet matches
  // a natural 0 dB reverb mix without altering the dry 0 dB gain.
  const rmsPerChannel = Math.sqrt(energySum / 2);
  const scale = rmsPerChannel > 1e-6 ? 0.55 / rmsPerChannel : 1;
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i]! *= scale;
    }
  }
  return buffer;
}

/**
 * DirectSound DSFXChorus with 90° stereo LFO phase between left and right channels
 * (`DSFXCHORUS_PHASE_90`). Base delay is 16 ms (±1.6 ms), well above Web Audio's
 * 128-sample feedback-cycle floor (~2.9 ms at 44.1 kHz).
 */
function buildChorus(ctx: FxAudioContext, oscs: FxOscillatorNode[]): { input: FxAudioNode; output: FxAudioNode } {
  const p = DSFX_DEFAULTS.chorus;
  const input = ctx.createGain();
  // Upmix mono sources to stereo before splitting so both L and R receive the signal.
  input.channelCount = 2;
  input.channelCountMode = "explicit";
  input.channelInterpretation = "speakers";

  const output = ctx.createGain();
  const dry = ctx.createGain();
  const wet = ctx.createGain();
  dry.gain.value = 1 - p.wetDryMix;
  wet.gain.value = p.wetDryMix;

  input.connect(dry);
  dry.connect(output);

  const startTime = ctx.currentTime ?? 0;

  if (ctx.createChannelSplitter && ctx.createChannelMerger) {
    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);
    input.connect(splitter);

    // Left channel: sine LFO (0° phase)
    const delayL = ctx.createDelay(0.05);
    delayL.delayTime.value = p.delaySec;
    const fbL = ctx.createGain();
    fbL.gain.value = p.feedback;
    const lfoL = ctx.createOscillator();
    lfoL.type = p.waveform;
    lfoL.frequency.value = p.frequencyHz;
    const depthL = ctx.createGain();
    depthL.gain.value = p.depthSec;
    lfoL.connect(depthL);
    depthL.connect(delayL.delayTime);

    // Right channel: cosine LFO (90° phase shift via PeriodicWave)
    const delayR = ctx.createDelay(0.05);
    delayR.delayTime.value = p.delaySec;
    const fbR = ctx.createGain();
    fbR.gain.value = p.feedback;
    const lfoR = ctx.createOscillator();
    lfoR.frequency.value = p.frequencyHz;
    if (ctx.createPeriodicWave && lfoR.setPeriodicWave) {
      const phaseRad = (p.phaseDeg * Math.PI) / 180;
      const real = new Float32Array([0, Math.sin(phaseRad)]);
      const imag = new Float32Array([0, Math.cos(phaseRad)]);
      lfoR.setPeriodicWave(ctx.createPeriodicWave(real, imag));
    } else {
      lfoR.type = p.waveform;
    }
    const depthR = ctx.createGain();
    depthR.gain.value = p.depthSec;
    lfoR.connect(depthR);
    depthR.connect(delayR.delayTime);

    lfoL.start(startTime);
    lfoR.start(startTime);
    oscs.push(lfoL, lfoR);

    splitter.connect(delayL, 0);
    delayL.connect(fbL);
    fbL.connect(delayL);
    delayL.connect(merger, 0, 0);

    splitter.connect(delayR, 1);
    delayR.connect(fbR);
    fbR.connect(delayR);
    delayR.connect(merger, 0, 1);

    merger.connect(wet);
    wet.connect(output);
    return { input, output };
  }

  // Fallback for minimal mock contexts without channel splitter/merger
  const delay = ctx.createDelay(0.05);
  delay.delayTime.value = p.delaySec;
  const feedback = ctx.createGain();
  feedback.gain.value = p.feedback;
  const lfo = ctx.createOscillator();
  lfo.type = p.waveform;
  lfo.frequency.value = p.frequencyHz;
  const depth = ctx.createGain();
  depth.gain.value = p.depthSec;
  lfo.connect(depth);
  depth.connect(delay.delayTime);
  lfo.start(startTime);
  oscs.push(lfo);

  input.connect(delay);
  delay.connect(feedback);
  feedback.connect(delay);
  delay.connect(wet);
  wet.connect(output);
  return { input, output };
}

function buildEcho(ctx: FxAudioContext): { input: FxAudioNode; output: FxAudioNode } {
  const p = DSFX_DEFAULTS.echo;
  const input = ctx.createGain();
  const output = ctx.createGain();
  const dry = ctx.createGain();
  const wet = ctx.createGain();
  dry.gain.value = 1 - p.wetDryMix;
  wet.gain.value = p.wetDryMix;

  const delay = ctx.createDelay(2.0);
  delay.delayTime.value = p.leftDelaySec;
  const feedback = ctx.createGain();
  feedback.gain.value = p.feedback;

  input.connect(dry);
  dry.connect(output);
  input.connect(delay);
  delay.connect(feedback);
  feedback.connect(delay);
  delay.connect(wet);
  wet.connect(output);
  return { input, output };
}

/**
 * DirectSound DSFXFlanger (2 ms ± 1.9 ms sweep, -50% feedback, 0.25 Hz sine).
 * Uses an AudioWorkletNode (`dsfx-flanger`) with its own circular delay buffer so
 * Web Audio's 128-sample feedback-cycle clamp (~2.9 ms) does not flatten the sweep.
 * If AudioWorklet is unavailable, falls back to a feedforward comb (no cycle clamp).
 */
function buildFlanger(
  ctx: FxAudioContext,
  oscs: FxOscillatorNode[],
  worklets: FxWorkletNode[],
): { input: FxAudioNode; output: FxAudioNode } {
  const p = DSFX_DEFAULTS.flanger;
  if (ctx.createWorkletNode) {
    try {
      const node = ctx.createWorkletNode("dsfx-flanger", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          wetDryMix: p.wetDryMix,
          delaySec: p.delaySec,
          depthSec: p.depthSec,
          feedback: p.feedback,
          frequencyHz: p.frequencyHz,
          phaseRad: (p.phaseDeg * Math.PI) / 180,
        },
      });
      worklets.push(node);
      return { input: node, output: node };
    } catch (error) {
      console.warn("Flanger AudioWorklet node creation failed; using feedforward fallback:", error);
    }
  }

  // Feedforward fallback when AudioWorklet is unavailable (never creates a feedback cycle
  // around DelayNode, so the 0.1..3.9 ms sweep is still unclamped).
  const input = ctx.createGain();
  const output = ctx.createGain();
  const dry = ctx.createGain();
  const wet = ctx.createGain();
  dry.gain.value = 1 - p.wetDryMix;
  wet.gain.value = -p.wetDryMix; // negative polarity approximates negative feedback notch

  const delay = ctx.createDelay(0.02);
  delay.delayTime.value = p.delaySec;

  const lfo = ctx.createOscillator();
  lfo.type = p.waveform;
  lfo.frequency.value = p.frequencyHz;
  const depth = ctx.createGain();
  depth.gain.value = p.depthSec;
  lfo.connect(depth);
  depth.connect(delay.delayTime);
  lfo.start(ctx.currentTime ?? 0);
  oscs.push(lfo);

  input.connect(dry);
  dry.connect(output);
  input.connect(delay);
  delay.connect(wet);
  wet.connect(output);
  return { input, output };
}

function buildGargle(ctx: FxAudioContext, oscs: FxOscillatorNode[]): { input: FxAudioNode; output: FxAudioNode } {
  const p = DSFX_DEFAULTS.gargle;
  // DirectSound Gargle multiplies input by a 20 Hz triangle wave in [0.0, 1.0].
  const amGain = ctx.createGain();
  amGain.gain.value = 0.5;

  const lfo = ctx.createOscillator();
  lfo.type = p.waveform;
  lfo.frequency.value = p.rateHz;
  const lfoScale = ctx.createGain();
  lfoScale.gain.value = 0.5;
  lfo.connect(lfoScale);
  lfoScale.connect(amGain.gain);
  lfo.start(ctx.currentTime ?? 0);
  oscs.push(lfo);

  return { input: amGain, output: amGain };
}

function buildReverb(
  ctx: FxAudioContext,
  sharedImpulse: AudioBuffer,
): { input: FxAudioNode; output: FxAudioNode } {
  const p = DSFX_DEFAULTS.reverb;
  const input = ctx.createGain();
  input.gain.value = dbToLinear(p.inGainDb); // fInGain = 0 dB -> 1.0
  const output = ctx.createGain();
  const dry = ctx.createGain();
  const wet = ctx.createGain();
  dry.gain.value = 1.0; // 0 dB dry pass-through
  wet.gain.value = dbToLinear(p.reverbMixDb); // fReverbMix = 0 dB -> 1.0

  const convolver = ctx.createConvolver();
  convolver.normalize = false;
  convolver.buffer = sharedImpulse;

  input.connect(dry);
  dry.connect(output);
  input.connect(convolver);
  convolver.connect(wet);
  wet.connect(output);
  return { input, output };
}

/**
 * Builds a serial Web Audio node chain for all DirectSound effect flags set in `effects`.
 * Returns `null` when `effects === 0` (no effects).
 */
export function buildEffectChain(
  ctx: FxAudioContext,
  effects: number,
  reverbImpulse?: AudioBuffer,
): EffectChain | null {
  const mask = effects & 31;
  if (mask === 0) return null;

  const oscs: FxOscillatorNode[] = [];
  const worklets: FxWorkletNode[] = [];
  const stages: { input: FxAudioNode; output: FxAudioNode }[] = [];

  if (mask & SE_CHORUS) stages.push(buildChorus(ctx, oscs));
  if (mask & SE_ECHO) stages.push(buildEcho(ctx));
  if (mask & SE_FLANGER) stages.push(buildFlanger(ctx, oscs, worklets));
  if (mask & SE_GARGLE) stages.push(buildGargle(ctx, oscs));
  if (mask & SE_REVERB) {
    const ir = reverbImpulse ?? createReverbImpulse(ctx);
    stages.push(buildReverb(ctx, ir));
  }

  for (let i = 0; i < stages.length - 1; i++) {
    stages[i]!.output.connect(stages[i + 1]!.input);
  }

  // DirectSound secondary buffers are 16-bit PCM: DMO effects run in-place on each buffer
  // and saturate to [-1, 1] per buffer after effects, before SetVolume/SetPan/mixing.
  let output: FxAudioNode = stages[stages.length - 1]!.output;
  if (ctx.createWaveShaper) {
    const clipper = ctx.createWaveShaper();
    clipper.curve = HARD_CLIP_CURVE;
    clipper.oversample = "none";
    output.connect(clipper);
    output = clipper;
  }

  return {
    input: stages[0]!.input,
    output,
    dispose() {
      for (const osc of oscs) {
        try {
          osc.stop();
        } catch {
          // Already stopped
        }
      }
      oscs.length = 0;
      for (const w of worklets) {
        try {
          w.port?.postMessage("stop");
        } catch {
          // Already closed
        }
      }
      worklets.length = 0;
    },
  };
}
