/**
 * Pure TypeScript Standard MIDI File (SMF) parser, SoundFont 2 (.sf2) loader, and
 * polyphonic wavetable synthesizer. Runs headless under Bun as well as in the browser
 * (including inside an AudioWorklet or Web Worker via `createMidiEngine`).
 */

export type MidiEventKind =
  | "noteOn"
  | "noteOff"
  | "programChange"
  | "controlChange"
  | "pitchBend";

export interface MidiEvent {
  /** Absolute time in seconds from the start of the sequence. */
  time: number;
  /** Absolute tick from the start of the sequence. */
  tick: number;
  kind: MidiEventKind;
  channel: number;
  /** Note number (noteOn/noteOff), program (programChange), controller (CC), or 14-bit bend (-8192..8191). */
  data1: number;
  /** Velocity (noteOn/noteOff) or controller value (CC). */
  data2: number;
}

export interface ParsedMidi {
  format: number;
  ticksPerQuarter: number;
  /** Exact sequence length in seconds (from tick 0 to the final track event). */
  duration: number;
  events: MidiEvent[];
}

interface RawEvent {
  tick: number;
  order: number;
  type: MidiEventKind | "tempo";
  channel: number;
  data1: number;
  data2: number;
}

/** Parses a Standard MIDI File (Format 0, 1, or 2) into time-stamped channel events. */
export function parseMidi(bytes: Uint8Array): ParsedMidi {
  if (bytes.length < 14) throw new Error("MIDI file too short");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    bytes[0] !== 0x4d || bytes[1] !== 0x54 || bytes[2] !== 0x68 || bytes[3] !== 0x64
  ) {
    throw new Error("Invalid MIDI header (expected MThd)");
  }
  const headerLen = dv.getUint32(4);
  const format = dv.getUint16(8);
  const ntrks = dv.getUint16(10);
  const division = dv.getUint16(12);
  const isSmpte = (division & 0x8000) !== 0;
  const ticksPerQuarter = isSmpte ? 480 : Math.max(1, division);
  const smpteTicksPerSec = isSmpte ? -((division << 16) >> 24) * (division & 0xff) : 0;

  let offset = 8 + headerLen;
  const raw: RawEvent[] = [];
  let order = 0;
  let maxTick = 0;

  for (let t = 0; t < ntrks && offset + 8 <= bytes.length; t++) {
    if (
      bytes[offset] !== 0x4d || bytes[offset + 1] !== 0x54 || bytes[offset + 2] !== 0x72 || bytes[offset + 3] !== 0x6b
    ) {
      throw new Error(`Invalid MIDI track header at offset ${offset}`);
    }
    const trackLen = dv.getUint32(offset + 4);
    let p = offset + 8;
    const end = Math.min(bytes.length, p + trackLen);
    let tick = 0;
    let runningStatus = 0;

    while (p < end) {
      // Variable-length delta time
      let delta = 0;
      for (let i = 0; i < 4 && p < end; i++) {
        const b = bytes[p++]!;
        delta = (delta << 7) | (b & 0x7f);
        if ((b & 0x80) === 0) break;
      }
      tick += delta;
      if (tick > maxTick) maxTick = tick;
      if (p >= end) break;

      let status = bytes[p]!;
      if (status & 0x80) {
        p++;
        if (status < 0xf0) runningStatus = status;
      } else {
        status = runningStatus;
      }

      if (status === 0xff) {
        // Meta event
        const metaType = bytes[p++]!;
        let len = 0;
        for (let i = 0; i < 4 && p < end; i++) {
          const b = bytes[p++]!;
          len = (len << 7) | (b & 0x7f);
          if ((b & 0x80) === 0) break;
        }
        if (metaType === 0x51 && len === 3 && p + 3 <= end) {
          const usPerQuarter = (bytes[p]! << 16) | (bytes[p + 1]! << 8) | bytes[p + 2]!;
          raw.push({ tick, order: order++, type: "tempo", channel: 0, data1: usPerQuarter, data2: 0 });
        }
        p += len;
      } else if (status === 0xf0 || status === 0xf7) {
        // SysEx
        let len = 0;
        for (let i = 0; i < 4 && p < end; i++) {
          const b = bytes[p++]!;
          len = (len << 7) | (b & 0x7f);
          if ((b & 0x80) === 0) break;
        }
        p += len;
      } else {
        const hi = status & 0xf0;
        const ch = status & 0x0f;
        if (hi === 0xc0) {
          const prog = bytes[p++] ?? 0;
          raw.push({ tick, order: order++, type: "programChange", channel: ch, data1: prog, data2: 0 });
        } else if (hi === 0xd0) {
          p++; // channel aftertouch
        } else {
          const d1 = bytes[p++] ?? 0;
          const d2 = bytes[p++] ?? 0;
          if (hi === 0x90) {
            raw.push({
              tick,
              order: order++,
              type: d2 > 0 ? "noteOn" : "noteOff",
              channel: ch,
              data1: d1,
              data2: d2,
            });
          } else if (hi === 0x80) {
            raw.push({ tick, order: order++, type: "noteOff", channel: ch, data1: d1, data2: d2 });
          } else if (hi === 0xb0) {
            raw.push({ tick, order: order++, type: "controlChange", channel: ch, data1: d1, data2: d2 });
          } else if (hi === 0xe0) {
            const bend = ((d2 << 7) | d1) - 8192;
            raw.push({ tick, order: order++, type: "pitchBend", channel: ch, data1: bend, data2: 0 });
          }
        }
      }
    }
    offset = end;
  }

  raw.sort((a, b) => a.tick - b.tick || a.order - b.order);

  // Convert ticks to seconds via tempo map (default 120 BPM = 500,000 us/quarter)
  let usPerQuarter = 500_000;
  let lastTick = 0;
  let lastTime = 0;
  const tickToSec = (tick: number): number => {
    const dt = tick - lastTick;
    if (isSmpte) return lastTime + dt / smpteTicksPerSec;
    return lastTime + (dt * usPerQuarter) / (ticksPerQuarter * 1_000_000);
  };

  const events: MidiEvent[] = [];
  for (const ev of raw) {
    const time = tickToSec(ev.tick);
    lastTime = time;
    lastTick = ev.tick;
    if (ev.type === "tempo") {
      if (ev.data1 > 0) usPerQuarter = ev.data1;
    } else {
      events.push({
        time,
        tick: ev.tick,
        kind: ev.type,
        channel: ev.channel,
        data1: ev.data1,
        data2: ev.data2,
      });
    }
  }
  const duration = tickToSec(maxTick);
  return { format, ticksPerQuarter, duration, events };
}

export interface Sf2Zone {
  keyLo: number;
  keyHi: number;
  velLo: number;
  velHi: number;
  sampleStart: number;
  sampleEnd: number;
  startLoop: number;
  endLoop: number;
  sampleRate: number;
  rootKey: number;
  coarseTune: number;
  fineTune: number;
  scaleTuning: number;
  sampleModes: number;
  attenuationGain: number;
  pan: number;
  // Volume envelope (decay & release are linear in dB per SF2.01)
  delaySec: number;
  attackSec: number;
  holdSec: number;
  decaySec: number;
  sustainCb: number;
  sustainLevel: number;
  releaseSec: number;
  keynumToVolEnvHold: number;
  keynumToVolEnvDecay: number;
  // Low-pass filter
  initialFilterFc: number;
  initialFilterQ: number;
  // Modulation envelope
  modEnvDelaySec: number;
  modEnvAttackSec: number;
  modEnvHoldSec: number;
  modEnvDecaySec: number;
  modEnvSustain: number;
  modEnvReleaseSec: number;
  modEnvToPitch: number;
  modEnvToFilterFc: number;
  // Vibrato & modulation LFOs
  vibLfoDelaySec: number;
  vibLfoFreqHz: number;
  vibLfoToPitch: number;
  modLfoDelaySec: number;
  modLfoFreqHz: number;
  modLfoToPitch: number;
  modLfoToFilterFc: number;
  modLfoToVolume: number;
  // Effects sends (0..1)
  reverbSend: number;
  chorusSend: number;
  exclusiveClass: number;
}

export interface SoundFont {
  /** Normalized float PCM sample pool [-1, 1]. */
  samples: Float32Array;
  /** Keyed by `(bank << 7) | preset`. */
  presets: Map<number, Sf2Zone[]>;
}

export interface RenderedPcm {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  duration: number;
}

export interface RenderedLoopPcm extends RenderedPcm {
  /** Frame index where pass 2 starts (Web Audio `loopStart = loopStartFrame / sampleRate`). */
  loopStartFrame: number;
  /** Frame index where pass 2 ends (Web Audio `loopEnd = loopEndFrame / sampleRate`). */
  loopEndFrame: number;
}

export interface MidiSynthOptions {
  /**
   * When true, renders pass 1 clean (`[0, loopFrames)`), synthesizes pass 2 with carried
   * releases and reverb/chorus sends (`[loopFrames, 2 * loopFrames)`), caches pass 2, and
   * replays pass 2 identically on every subsequent loop wrap forever.
   */
  loop?: boolean;
  /** Trailing release/reverb tail in seconds for non-looping playback (default 0.25). */
  tailSec?: number;
  /** Explicit pass count for non-looping offline renders (default 1; ignored when `loop: true`). */
  passes?: number;
}

export interface MidiSynthStreamInstance {
  readonly sampleRate: number;
  readonly duration: number;
  readonly loopFrames: number;
  readonly totalFrames: number;
  /**
   * Synthesizes the next `outL.length` stereo frames into `(outL, outR)`.
   * Returns `true` while more audio remains (always `true` when looping), or `false` once
   * a finite render has written its final sample (zero-padding any remainder of the buffer).
   */
  render(outL: Float32Array, outR: Float32Array): boolean;
}

interface ChannelState {
  program: number;
  bank: number;
  volume: number;     // CC 7 gain (SF2 concave curve)
  expression: number; // CC 11 gain (SF2 concave curve)
  pan: number;        // CC 10 (-1..1)
  modWheel: number;   // CC 1 (0..127)
  reverbSend: number; // CC 91 (0..127, GS default 40)
  chorusSend: number; // CC 93 (0..127, GS default 0)
  sustain: boolean;   // CC 64
  pitchBend: number;  // semitones (-2..+2)
}

interface SynthVoice {
  channel: number;
  note: number;
  zone: Sf2Zone;
  pos: number;
  velocityGain: number;
  // Volume envelope (attack linear in amplitude; decay/release linear in dB)
  envStage: number; // 0=delay, 1=attack, 2=hold, 3=decay, 4=sustain, 5=release, 6=done
  envTime: number;
  envLevel: number;
  envCb: number;
  holdSec: number;
  decaySec: number;
  // Modulation envelope (linear in 0..1)
  modEnvStage: number;
  modEnvTime: number;
  modEnvLevel: number;
  // LFO state
  voiceTime: number;
  vibPhase: number;
  modPhase: number;
  // 2-pole resonant low-pass filter state
  z1: number;
  z2: number;
  // Smoothed per-voice stereo gains (prevents 1-sample zipper clicks on CC7/CC10/CC11 jumps)
  curGainL: number;
  curGainR: number;
  sustained: boolean;
  released: boolean;
}

/**
 * Self-contained SoundFont 2 parser and streaming polyphonic MIDI synthesizer factory.
 *
 * Keeps zero references to outer module scope so `createMidiEngine.toString()` can be
 * evaluated verbatim inside an `AudioWorklet` or Web `Worker` Blob URL (both unminified and
 * after `Bun.build({ minify: true })`), while sharing the exact same DSP code with direct
 * Bun/TypeScript callers.
 */
export function createMidiEngine() {
  /** Maximum attenuation floor in centibels (SF2.01 §8.1.2 / FluidSynth FLUID_PEAK_ATTENUATION). */
  const SF2_MAX_ATTEN_CB = 960;
  const MAX_VOICES = 64;
  const TWO_PI = Math.PI * 2;
  const BLOCK = 64;

  /**
   * SoundFont 2.01 §9.5.3 concave attenuation curve for unipolar negative modulators
   * (Note-On velocity, CC7 Volume, CC11 Expression), mapping MIDI 0..127 to 960..0 cB.
   */
  function sf2ConcaveAttenCb(val: number): number {
    if (val <= 0) return SF2_MAX_ATTEN_CB;
    if (val >= 127) return 0;
    const cb = -400 * Math.log10(val / 127);
    return Math.min(SF2_MAX_ATTEN_CB, Math.max(0, cb));
  }

  /** Linear amplitude gain for SF2.01 concave attenuation (0 at val=0, 1 at val=127). */
  function sf2ConcaveGain(val: number): number {
    if (val <= 0) return 0;
    if (val >= 127) return 1;
    return Math.pow(10, -sf2ConcaveAttenCb(val) / 200);
  }

  /**
   * C1-continuous soft-knee limiter. Transparent for |x| <= 0.85, then smoothly
   * compresses into (-1, 1) with unit slope at the knee (no discontinuity).
   */
  function softLimit(x: number): number {
    const T = 0.85;
    const ax = Math.abs(x);
    if (ax <= T) return x;
    const limited = T + (1 - T) * Math.tanh((ax - T) / (1 - T));
    return x < 0 ? -limited : limited;
  }

  const timecentsToSec = (tc: number): number => (tc <= -11900 ? 0 : Math.pow(2, tc / 1200));
  const centsToHz = (c: number): number => 8.175798915643707 * Math.pow(2, c / 1200);
  const centibelsToGain = (cb: number): number => (cb <= 0 ? 1 : cb >= SF2_MAX_ATTEN_CB ? 0 : Math.pow(10, -cb / 200));
  const signed16 = (u: number): number => (u >= 0x8000 ? u - 0x10000 : u);

  function fourCC(b: Uint8Array, off: number): string {
    return String.fromCharCode(b[off]!, b[off + 1]!, b[off + 2]!, b[off + 3]!);
  }

  function findRiffChunks(b: Uint8Array, start: number, end: number): Map<string, { off: number; size: number }> {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const map = new Map<string, { off: number; size: number }>();
    let p = start;
    while (p + 8 <= end) {
      const id = fourCC(b, p);
      const size = dv.getUint32(p + 4, true);
      if (id === "LIST") {
        map.set(`LIST:${fourCC(b, p + 8)}`, { off: p + 12, size: size - 4 });
      } else {
        map.set(id, { off: p + 8, size });
      }
      p += 8 + size + (size & 1);
    }
    return map;
  }

  /** Parses a SoundFont 2 (.sf2) file into a ready-to-play wavetable bank. */
  function parseSoundFont(bytes: Uint8Array): SoundFont {
    if (bytes.length < 12 || fourCC(bytes, 0) !== "RIFF" || fourCC(bytes, 8) !== "sfbk") {
      throw new Error("Invalid SoundFont 2 file");
    }
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const top = findRiffChunks(bytes, 12, bytes.length);
    const sdta = top.get("LIST:sdta");
    const pdta = top.get("LIST:pdta");
    if (!sdta || !pdta) throw new Error("SF2 missing sdta or pdta chunk");

    const sdtaChunks = findRiffChunks(bytes, sdta.off, sdta.off + sdta.size);
    const pdtaChunks = findRiffChunks(bytes, pdta.off, pdta.off + pdta.size);
    const smplC = sdtaChunks.get("smpl");
    if (!smplC) throw new Error("SF2 missing smpl chunk");

    const sampleCount = smplC.size >> 1;
    const samples = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      samples[i] = dv.getInt16(smplC.off + i * 2, true) / 32768;
    }

    const readBags = (c: { off: number; size: number }): number[] => {
      const out: number[] = [];
      for (let p = c.off; p < c.off + c.size; p += 4) out.push(dv.getUint16(p, true));
      return out;
    };
    const readGens = (c: { off: number; size: number }): { oper: number; amount: number }[] => {
      const out: { oper: number; amount: number }[] = [];
      for (let p = c.off; p < c.off + c.size; p += 4) {
        out.push({ oper: dv.getUint16(p, true), amount: dv.getUint16(p + 2, true) });
      }
      return out;
    };

    const phdrC = pdtaChunks.get("phdr")!;
    const pbagC = pdtaChunks.get("pbag")!;
    const pgenC = pdtaChunks.get("pgen")!;
    const instC = pdtaChunks.get("inst")!;
    const ibagC = pdtaChunks.get("ibag")!;
    const igenC = pdtaChunks.get("igen")!;
    const shdrC = pdtaChunks.get("shdr")!;

    const pbags = readBags(pbagC);
    const pgens = readGens(pgenC);
    const ibags = readBags(ibagC);
    const igens = readGens(igenC);

    const phdrs: { preset: number; bank: number; bagNdx: number }[] = [];
    for (let p = phdrC.off; p < phdrC.off + phdrC.size; p += 38) {
      phdrs.push({
        preset: dv.getUint16(p + 20, true),
        bank: dv.getUint16(p + 22, true),
        bagNdx: dv.getUint16(p + 24, true),
      });
    }
    const insts: { bagNdx: number }[] = [];
    for (let p = instC.off; p < instC.off + instC.size; p += 22) {
      insts.push({ bagNdx: dv.getUint16(p + 20, true) });
    }
    const shdrs: {
      start: number;
      end: number;
      startLoop: number;
      endLoop: number;
      sampleRate: number;
      originalPitch: number;
      pitchCorrection: number;
    }[] = [];
    for (let p = shdrC.off; p < shdrC.off + shdrC.size; p += 46) {
      shdrs.push({
        start: dv.getUint32(p + 20, true),
        end: dv.getUint32(p + 24, true),
        startLoop: dv.getUint32(p + 28, true),
        endLoop: dv.getUint32(p + 32, true),
        sampleRate: dv.getUint32(p + 36, true),
        originalPitch: bytes[p + 40]!,
        pitchCorrection: dv.getInt8(p + 41),
      });
    }

    const presets = new Map<number, Sf2Zone[]>();

    for (let pi = 0; pi < phdrs.length - 1; pi++) {
      const ph = phdrs[pi]!;
      const pStart = ph.bagNdx;
      const pEnd = phdrs[pi + 1]!.bagNdx;
      const pGlobal = new Map<number, number>();
      const zones: Sf2Zone[] = [];

      for (let bi = pStart; bi < pEnd; bi++) {
        const gList = pgens.slice(pbags[bi]!, pbags[bi + 1]!);
        const instGen = gList.find((g) => g.oper === 41);
        if (!instGen) {
          if (bi === pStart) for (const g of gList) pGlobal.set(g.oper, g.amount);
          continue;
        }
        const pMap = new Map<number, number>(pGlobal);
        for (const g of gList) pMap.set(g.oper, g.amount);
        const pKey = pMap.get(43);
        const pKeyLo = pKey !== undefined ? pKey & 0xff : 0;
        const pKeyHi = pKey !== undefined ? (pKey >> 8) & 0xff : 127;
        const pVel = pMap.get(44);
        const pVelLo = pVel !== undefined ? pVel & 0xff : 0;
        const pVelHi = pVel !== undefined ? (pVel >> 8) & 0xff : 127;

        const instIdx = instGen.amount;
        if (instIdx >= insts.length - 1) continue;
        const iStart = insts[instIdx]!.bagNdx;
        const iEnd = insts[instIdx + 1]!.bagNdx;
        const iGlobal = new Map<number, number>();

        for (let ibi = iStart; ibi < iEnd; ibi++) {
          const igList = igens.slice(ibags[ibi]!, ibags[ibi + 1]!);
          const smpGen = igList.find((g) => g.oper === 53);
          if (!smpGen) {
            if (ibi === iStart) for (const g of igList) iGlobal.set(g.oper, g.amount);
            continue;
          }
          const iMap = new Map<number, number>(iGlobal);
          for (const g of igList) iMap.set(g.oper, g.amount);

          const s = shdrs[smpGen.amount];
          if (!s || s.end <= s.start) continue;

          const iKey = iMap.get(43);
          const keyLo = Math.max(pKeyLo, iKey !== undefined ? iKey & 0xff : 0);
          const keyHi = Math.min(pKeyHi, iKey !== undefined ? (iKey >> 8) & 0xff : 127);
          const iVel = iMap.get(44);
          const velLo = Math.max(pVelLo, iVel !== undefined ? iVel & 0xff : 0);
          const velHi = Math.min(pVelHi, iVel !== undefined ? (iVel >> 8) & 0xff : 127);
          if (keyLo > keyHi || velLo > velHi) continue;

          const addSigned = (oper: number, def: number): number => {
            const iv = iMap.has(oper) ? signed16(iMap.get(oper)!) : def;
            const pv = pMap.has(oper) ? signed16(pMap.get(oper)!) : 0;
            return iv + pv;
          };

          const overRoot = iMap.get(58);
          const rootKey = overRoot !== undefined && overRoot <= 127 ? overRoot : s.originalPitch <= 127 ? s.originalPitch : 60;
          const startOff = addSigned(0, 0) + addSigned(4, 0) * 32768;
          const endOff = addSigned(1, 0) + addSigned(12, 0) * 32768;
          const slOff = addSigned(2, 0) + addSigned(45, 0) * 32768;
          const elOff = addSigned(3, 0) + addSigned(50, 0) * 32768;

          const delaySec = timecentsToSec(addSigned(33, -12000));
          const attackSec = Math.max(0.001, timecentsToSec(addSigned(34, -12000)));
          const holdSec = timecentsToSec(addSigned(35, -12000));
          const decaySec = Math.max(0.001, timecentsToSec(addSigned(36, -12000)));
          const sustainCb = Math.max(0, Math.min(SF2_MAX_ATTEN_CB, addSigned(37, 0)));
          const releaseSec = Math.max(0.005, timecentsToSec(addSigned(38, -12000)));
          const attenCb = Math.max(0, addSigned(48, 0));
          const panRaw = Math.max(-500, Math.min(500, addSigned(17, 0)));

          const modEnvSustainDecrease = Math.max(0, Math.min(1000, addSigned(29, 0)));

          zones.push({
            keyLo,
            keyHi,
            velLo,
            velHi,
            sampleStart: Math.max(0, Math.min(sampleCount - 1, s.start + startOff)),
            sampleEnd: Math.max(1, Math.min(sampleCount, s.end + endOff)),
            startLoop: Math.max(0, Math.min(sampleCount - 1, s.startLoop + slOff)),
            endLoop: Math.max(1, Math.min(sampleCount, s.endLoop + elOff)),
            sampleRate: s.sampleRate || 22050,
            rootKey,
            coarseTune: addSigned(51, 0),
            fineTune: addSigned(52, 0) + s.pitchCorrection,
            scaleTuning: iMap.has(56) ? iMap.get(56)! : 100,
            sampleModes: iMap.get(54) ?? 0,
            // EMU8000 / FluidSynth standard: initialAttenuation is 0.4 * cB (0.04 dB/cB)
            attenuationGain: attenCb <= 0 ? 1 : attenCb >= 1440 ? 0 : Math.pow(10, -attenCb / 500),
            pan: panRaw / 500,
            delaySec,
            attackSec,
            holdSec,
            decaySec,
            sustainCb,
            sustainLevel: centibelsToGain(sustainCb),
            releaseSec,
            keynumToVolEnvHold: addSigned(39, 0),
            keynumToVolEnvDecay: addSigned(40, 0),
            initialFilterFc: Math.max(1500, Math.min(13500, addSigned(8, 13500))),
            initialFilterQ: Math.max(0, Math.min(960, addSigned(9, 0))),
            modEnvDelaySec: timecentsToSec(addSigned(25, -12000)),
            modEnvAttackSec: Math.max(0.001, timecentsToSec(addSigned(26, -12000))),
            modEnvHoldSec: timecentsToSec(addSigned(27, -12000)),
            modEnvDecaySec: Math.max(0.001, timecentsToSec(addSigned(28, -12000))),
            modEnvSustain: 1 - modEnvSustainDecrease / 1000,
            modEnvReleaseSec: Math.max(0.005, timecentsToSec(addSigned(30, -12000))),
            modEnvToPitch: addSigned(7, 0),
            modEnvToFilterFc: addSigned(11, 0),
            vibLfoDelaySec: timecentsToSec(addSigned(23, -12000)),
            vibLfoFreqHz: centsToHz(Math.max(-16000, Math.min(4500, addSigned(24, 0)))),
            vibLfoToPitch: addSigned(6, 0),
            modLfoDelaySec: timecentsToSec(addSigned(21, -12000)),
            modLfoFreqHz: centsToHz(Math.max(-16000, Math.min(4500, addSigned(22, 0)))),
            modLfoToPitch: addSigned(5, 0),
            modLfoToFilterFc: addSigned(10, 0),
            modLfoToVolume: addSigned(13, 0),
            reverbSend: Math.max(0, Math.min(1, addSigned(16, 0) / 1000)),
            chorusSend: Math.max(0, Math.min(1, addSigned(15, 0) / 1000)),
            exclusiveClass: iMap.get(57) ?? 0,
          });
        }
      }

      if (zones.length > 0) {
        presets.set((ph.bank << 7) | ph.preset, zones);
      }
    }

    return { samples, presets };
  }

  /**
   * Streaming polyphonic SF2 MIDI synthesizer producing bit-for-bit identical output to
   * offline `renderMidiToPcm` / `renderMidiLoopToPcm` across arbitrary chunk sizes (including
   * Web Audio's 128-sample AudioWorklet render quantum).
   *
   * Internally steps on the exact `min(BLOCK=64, nextEvFrame)` sub-block boundaries and runs
   * the causal stereo chorus send, Schroeder/Freeverb reverb send, and soft-knee limiter per
   * sub-block into a 64-frame staging buffer. In `loop: true` mode, pass 2 is recorded while
   * streaming so pass 3+ replay pass 2 verbatim with zero synthesis CPU and identical seams.
   */
  class MidiSynthStream implements MidiSynthStreamInstance {
    readonly sampleRate: number;
    readonly duration: number;
    readonly loopFrames: number;
    readonly totalFrames: number;

    midi: ParsedMidi;
    sf: SoundFont;
    loop: boolean;
    passCount: number;
    dt: number;
    masterGain: number;
    maxFcHz: number;
    channels: ChannelState[];
    voices: SynthVoice[];
    evCount: number;
    pass: number;
    evIdx: number;
    frame: number;
    hasReverbSend: boolean;
    hasChorusSend: boolean;

    // 64-frame internal staging buffers (preserves exact sub-block boundaries with zero GC)
    stageL: Float32Array;
    stageR: Float32Array;
    stageRevL: Float32Array;
    stageRevR: Float32Array;
    stageChoL: Float32Array;
    stageChoR: Float32Array;
    stageRead: number;
    stageLen: number;

    // Streaming stereo chorus send state (2 x 90°-phased modulated delay lines)
    choMaxDelay: number;
    choBufL: Float32Array;
    choBufR: Float32Array;
    choBaseDelay: number;
    choDepth: number;
    choLfoInc: number;
    choWetGain: number;
    choW: number;
    choPhase: number;

    // Streaming stereo Schroeder/Freeverb reverb send state (4 combs + 2 allpasses per channel)
    revCombsL: { buf: Float32Array; idx: number; store: number }[];
    revAllL: { buf: Float32Array; idx: number }[];
    revCombsR: { buf: Float32Array; idx: number; store: number }[];
    revAllR: { buf: Float32Array; idx: number }[];

    // Pass 2 cache for looping playback so pass 3+ replay pass 2 sample-for-sample
    loopCacheL: Float32Array | null;
    loopCacheR: Float32Array | null;
    loopReadIdx: number;

    constructor(midi: ParsedMidi, sf: SoundFont, sampleRate = 44100, options?: MidiSynthOptions) {
      this.midi = midi;
      this.sf = sf;
      this.sampleRate = sampleRate;
      this.loop = Boolean(options?.loop);
      this.duration = Math.max(0.01, midi.duration);
      this.passCount = this.loop ? 2 : Math.max(1, Math.floor(options?.passes ?? 1));
      const tailSec = this.loop ? 0 : (options?.tailSec ?? 0.25);
      this.loopFrames = Math.max(1, Math.round(this.duration * sampleRate));
      this.totalFrames =
        this.passCount === 1
          ? Math.max(1, Math.ceil((this.duration + tailSec) * sampleRate))
          : Math.max(1, this.loopFrames * this.passCount + Math.ceil(tailSec * sampleRate));

      this.dt = 1 / sampleRate;
      this.masterGain = 0.45;
      this.maxFcHz = sampleRate * 0.44;
      this.channels = Array.from({ length: 16 }, (_, i) => ({
        program: 0,
        bank: i === 9 ? 128 : 0,
        volume: sf2ConcaveGain(100),
        expression: sf2ConcaveGain(127),
        pan: 0,
        modWheel: 0,
        reverbSend: 40, // GS default CC91 = 40
        chorusSend: 0,  // GS default CC93 = 0
        sustain: false,
        pitchBend: 0,
      }));
      this.voices = [];
      this.evCount = midi.events.length;
      this.pass = 0;
      this.evIdx = 0;
      this.frame = 0;
      this.hasReverbSend = false;
      this.hasChorusSend = false;

      this.stageL = new Float32Array(BLOCK);
      this.stageR = new Float32Array(BLOCK);
      this.stageRevL = new Float32Array(BLOCK);
      this.stageRevR = new Float32Array(BLOCK);
      this.stageChoL = new Float32Array(BLOCK);
      this.stageChoR = new Float32Array(BLOCK);
      this.stageRead = 0;
      this.stageLen = 0;

      // Chorus send state
      this.choMaxDelay = Math.ceil(sampleRate * 0.035) + 4;
      this.choBufL = new Float32Array(this.choMaxDelay);
      this.choBufR = new Float32Array(this.choMaxDelay);
      this.choBaseDelay = 0.012 * sampleRate;
      this.choDepth = 0.002 * sampleRate;
      this.choLfoInc = (TWO_PI * 0.8) / sampleRate;
      this.choWetGain = 0.45;
      this.choW = 0;
      this.choPhase = 0;

      // Reverb send state
      const scale = sampleRate / 44100;
      const combBase = [1116, 1188, 1277, 1356];
      const allpassBase = [556, 441];
      const stereoSpread = 23;
      this.revCombsL = combBase.map((len) => ({
        buf: new Float32Array(Math.max(16, Math.round(len * scale))),
        idx: 0,
        store: 0,
      }));
      this.revAllL = allpassBase.map((len) => ({
        buf: new Float32Array(Math.max(16, Math.round(len * scale))),
        idx: 0,
      }));
      this.revCombsR = combBase.map((len) => ({
        buf: new Float32Array(Math.max(16, Math.round((len + stereoSpread) * scale))),
        idx: 0,
        store: 0,
      }));
      this.revAllR = allpassBase.map((len) => ({
        buf: new Float32Array(Math.max(16, Math.round((len + stereoSpread) * scale))),
        idx: 0,
      }));

      this.loopCacheL = this.loop ? new Float32Array(this.loopFrames) : null;
      this.loopCacheR = this.loop ? new Float32Array(this.loopFrames) : null;
      this.loopReadIdx = 0;
    }

    releaseVoice(v: SynthVoice): void {
      v.released = true;
      if (v.envStage === 0) {
        v.envStage = 6;
      } else if (v.envStage === 1) {
        v.envCb = v.envLevel > 1e-5 ? Math.min(SF2_MAX_ATTEN_CB, -200 * Math.log10(v.envLevel)) : SF2_MAX_ATTEN_CB;
        v.envStage = 5;
        v.envTime = 0;
      } else if (v.envStage < 5) {
        v.envStage = 5;
        v.envTime = 0;
      }
      if (v.modEnvStage < 5) {
        v.modEnvStage = 5;
        v.modEnvTime = 0;
      }
    }

    spawnZoneVoice(chIdx: number, note: number, velocityGain: number, zone: Sf2Zone): void {
      const voices = this.voices;
      if (zone.exclusiveClass > 0) {
        for (let i = 0; i < voices.length; i++) {
          const v = voices[i]!;
          if (v.channel === chIdx && v.zone.exclusiveClass === zone.exclusiveClass && !v.released) {
            this.releaseVoice(v);
          }
        }
      }
      if (voices.length >= MAX_VOICES) {
        let stealIdx = -1;
        for (let i = 0; i < voices.length; i++) {
          if (voices[i]!.released) {
            stealIdx = i;
            break;
          }
        }
        if (stealIdx < 0) stealIdx = 0;
        voices.splice(stealIdx, 1);
      }
      const keyDelta = 60 - note;
      const holdSec = zone.holdSec > 0 ? zone.holdSec * Math.pow(2, (zone.keynumToVolEnvHold * keyDelta) / 1200) : 0;
      const decaySec = Math.max(0.001, zone.decaySec * Math.pow(2, (zone.keynumToVolEnvDecay * keyDelta) / 1200));

      voices.push({
        channel: chIdx,
        note,
        zone,
        pos: zone.sampleStart,
        velocityGain,
        envStage: zone.delaySec > 0 ? 0 : 1,
        envTime: 0,
        envLevel: 0,
        envCb: 0,
        holdSec,
        decaySec,
        modEnvStage: zone.modEnvDelaySec > 0 ? 0 : 1,
        modEnvTime: 0,
        modEnvLevel: 0,
        voiceTime: 0,
        vibPhase: 0,
        modPhase: 0,
        z1: 0,
        z2: 0,
        curGainL: -1,
        curGainR: -1,
        sustained: false,
        released: false,
      });
    }

    triggerNoteOn(chIdx: number, note: number, vel: number): void {
      const ch = this.channels[chIdx]!;
      const presetZones =
        this.sf.presets.get((ch.bank << 7) | ch.program) ??
        this.sf.presets.get(ch.program) ??
        this.sf.presets.get(0);
      if (!presetZones || presetZones.length === 0) return;
      const velocityGain = sf2ConcaveGain(vel);

      let matched = false;
      for (let i = 0; i < presetZones.length; i++) {
        const z = presetZones[i]!;
        if (note >= z.keyLo && note <= z.keyHi && vel >= z.velLo && vel <= z.velHi) {
          matched = true;
          this.spawnZoneVoice(chIdx, note, velocityGain, z);
        }
      }
      if (!matched) {
        // Fallback to nearest key zone if out of range
        let best = presetZones[0]!;
        let bestDist = Infinity;
        for (let i = 0; i < presetZones.length; i++) {
          const z = presetZones[i]!;
          const dist = note < z.keyLo ? z.keyLo - note : note > z.keyHi ? note - z.keyHi : 0;
          if (dist < bestDist) {
            bestDist = dist;
            best = z;
          }
        }
        this.spawnZoneVoice(chIdx, note, velocityGain, best);
      }
    }

    triggerNoteOff(chIdx: number, note: number): void {
      const ch = this.channels[chIdx]!;
      const voices = this.voices;
      for (let i = 0; i < voices.length; i++) {
        const v = voices[i]!;
        if (v.channel === chIdx && v.note === note && !v.released) {
          if (ch.sustain) {
            v.sustained = true;
          } else {
            this.releaseVoice(v);
          }
        }
      }
    }

    applyEvent(ev: MidiEvent): void {
      const ch = this.channels[ev.channel]!;
      switch (ev.kind) {
        case "noteOn":
          this.triggerNoteOn(ev.channel, ev.data1, ev.data2);
          break;
        case "noteOff":
          this.triggerNoteOff(ev.channel, ev.data1);
          break;
        case "programChange":
          ch.program = ev.data1 & 0x7f;
          break;
        case "pitchBend":
          ch.pitchBend = (ev.data1 / 8192) * 2;
          break;
        case "controlChange":
          switch (ev.data1) {
            case 0: // Bank Select MSB
              if (ev.channel !== 9) ch.bank = ev.data2 & 0x7f;
              break;
            // Intentionally ignored to match Microsoft GS Wavetable Synth (`dmsynth.dll` / `gm.dls`):
            // - CC32 (Bank Select LSB): `gm.dls` defines all GM/GS patches at bank LSB 0.
            // - CC98/CC99/CC6 (NRPN + Data Entry): DLS Level 1 implements only GM RPNs.
            case 1: // Modulation Wheel
              ch.modWheel = ev.data2 & 0x7f;
              break;
            case 7: // Volume (SF2 concave curve)
              ch.volume = sf2ConcaveGain(ev.data2 & 0x7f);
              break;
            case 10: // Pan
              ch.pan = (ev.data2 - 64) / 64;
              break;
            case 11: // Expression (SF2 concave curve)
              ch.expression = sf2ConcaveGain(ev.data2 & 0x7f);
              break;
            case 64: { // Sustain pedal
              const on = ev.data2 >= 64;
              if (ch.sustain && !on) {
                for (let i = 0; i < this.voices.length; i++) {
                  const v = this.voices[i]!;
                  if (v.channel === ev.channel && v.sustained && !v.released) {
                    v.sustained = false;
                    this.releaseVoice(v);
                  }
                }
              }
              ch.sustain = on;
              break;
            }
            case 91: // Effects 1 Depth (Reverb Send)
              ch.reverbSend = ev.data2 & 0x7f;
              break;
            case 93: // Effects 3 Depth (Chorus Send)
              ch.chorusSend = ev.data2 & 0x7f;
              break;
            case 120: // All Sound Off
              for (let i = this.voices.length - 1; i >= 0; i--) {
                if (this.voices[i]!.channel === ev.channel) this.voices.splice(i, 1);
              }
              break;
            case 121: // Reset All Controllers
              ch.expression = 1;
              ch.modWheel = 0;
              ch.sustain = false;
              ch.pitchBend = 0;
              break;
            case 123: // All Notes Off
              for (let i = 0; i < this.voices.length; i++) {
                const v = this.voices[i]!;
                if (v.channel === ev.channel && !v.released) {
                  this.releaseVoice(v);
                }
              }
              break;
          }
          break;
      }
    }

    synthNextBlock(): void {
      const events = this.midi.events;
      const sampleRate = this.sampleRate;
      const loopFrames = this.loopFrames;
      const totalFrames = this.totalFrames;
      const frame = this.frame;

      while (this.pass < this.passCount) {
        if (this.evIdx >= this.evCount) {
          this.pass++;
          this.evIdx = 0;
          continue;
        }
        const evFrame = this.pass * loopFrames + Math.floor(events[this.evIdx]!.time * sampleRate);
        if (evFrame > frame) break;
        this.applyEvent(events[this.evIdx++]!);
      }

      const nextEvFrame =
        this.pass < this.passCount && this.evIdx < this.evCount
          ? Math.min(totalFrames, this.pass * loopFrames + Math.floor(events[this.evIdx]!.time * sampleRate))
          : totalFrames;
      const blockEnd = Math.min(totalFrames, nextEvFrame > frame ? Math.min(frame + BLOCK, nextEvFrame) : frame + BLOCK);
      const n = blockEnd - frame;
      const dt = this.dt;
      const blockDt = n * dt;

      const stageL = this.stageL;
      const stageR = this.stageR;
      const stageRevL = this.stageRevL;
      const stageRevR = this.stageRevR;
      const stageChoL = this.stageChoL;
      const stageChoR = this.stageChoR;
      stageL.fill(0, 0, n);
      stageR.fill(0, 0, n);
      stageRevL.fill(0, 0, n);
      stageRevR.fill(0, 0, n);
      stageChoL.fill(0, 0, n);
      stageChoR.fill(0, 0, n);

      const voices = this.voices;
      const channels = this.channels;
      const samples = this.sf.samples;
      const masterGain = this.masterGain;
      const maxFcHz = this.maxFcHz;

      for (let vi = voices.length - 1; vi >= 0; vi--) {
        const v = voices[vi]!;
        const z = v.zone;
        const ch = channels[v.channel]!;

        // Advance Modulation Envelope once per block
        if (v.modEnvStage === 0) {
          v.modEnvTime += blockDt;
          v.modEnvLevel = 0;
          if (v.modEnvTime >= z.modEnvDelaySec) { v.modEnvStage = 1; v.modEnvTime = 0; }
        } else if (v.modEnvStage === 1) {
          v.modEnvTime += blockDt;
          v.modEnvLevel = Math.min(1, v.modEnvTime / z.modEnvAttackSec);
          if (v.modEnvTime >= z.modEnvAttackSec) { v.modEnvStage = z.modEnvHoldSec > 0 ? 2 : 3; v.modEnvTime = 0; }
        } else if (v.modEnvStage === 2) {
          v.modEnvTime += blockDt;
          v.modEnvLevel = 1;
          if (v.modEnvTime >= z.modEnvHoldSec) { v.modEnvStage = 3; v.modEnvTime = 0; }
        } else if (v.modEnvStage === 3) {
          v.modEnvLevel = Math.max(z.modEnvSustain, v.modEnvLevel - blockDt / z.modEnvDecaySec);
          if (v.modEnvLevel <= z.modEnvSustain) { v.modEnvStage = 4; }
        } else if (v.modEnvStage === 5) {
          v.modEnvLevel = Math.max(0, v.modEnvLevel - blockDt / z.modEnvReleaseSec);
          if (v.modEnvLevel <= 0) { v.modEnvStage = 6; }
        }

        // Advance Vibrato & Modulation LFOs once per block
        v.voiceTime += blockDt;
        let vibVal = 0;
        if (v.voiceTime >= z.vibLfoDelaySec) {
          vibVal = Math.sin(v.vibPhase);
          v.vibPhase = (v.vibPhase + TWO_PI * z.vibLfoFreqHz * blockDt) % TWO_PI;
        }
        let modLfoVal = 0;
        if (v.voiceTime >= z.modLfoDelaySec) {
          modLfoVal = Math.sin(v.modPhase);
          v.modPhase = (v.modPhase + TWO_PI * z.modLfoFreqHz * blockDt) % TWO_PI;
        }

        // Pitch modulation (SF2 default modulator: CC1 adds up to 50 cents to vibLfoToPitch)
        const vibPitchCents = vibVal * (z.vibLfoToPitch + (ch.modWheel / 127) * 50);
        const modPitchCents = modLfoVal * z.modLfoToPitch + v.modEnvLevel * z.modEnvToPitch;
        const semitones =
          (v.note - z.rootKey) * (z.scaleTuning / 100) +
          z.coarseTune +
          (z.fineTune + vibPitchCents + modPitchCents) / 100 +
          (v.channel === 9 ? 0 : ch.pitchBend);
        const step = (z.sampleRate / sampleRate) * Math.pow(2, semitones / 12);

        // Volume modulation (SF2.01 §8.1.2 gen 13, modLfoToVolume: positive value means a positive
        // LFO excursion increases volume in centibels; negative value decreases volume).
        const modVolGain = z.modLfoToVolume !== 0 ? Math.pow(10, (modLfoVal * z.modLfoToVolume) / 200) : 1;
        const chGain = ch.volume * ch.expression * v.velocityGain * z.attenuationGain * modVolGain * masterGain;
        const pan = Math.max(-1, Math.min(1, ch.pan + z.pan));
        const panAngle = (pan + 1) * (Math.PI * 0.25);
        const targetGainL = chGain * Math.cos(panAngle);
        const targetGainR = chGain * Math.sin(panAngle);
        let gainL: number;
        let gainR: number;
        let gainStepL = 0;
        let gainStepR = 0;
        if (v.curGainL < 0) {
          gainL = targetGainL;
          gainR = targetGainR;
          v.curGainL = targetGainL;
          v.curGainR = targetGainR;
        } else {
          const smooth = 1 - Math.exp(-blockDt / 0.005);
          const endGainL = v.curGainL + (targetGainL - v.curGainL) * smooth;
          const endGainR = v.curGainR + (targetGainR - v.curGainR) * smooth;
          gainL = v.curGainL;
          gainR = v.curGainR;
          gainStepL = (endGainL - gainL) / n;
          gainStepR = (endGainR - gainR) / n;
          v.curGainL = endGainL;
          v.curGainR = endGainR;
        }

        const revSend = Math.min(1, ch.reverbSend / 127 + z.reverbSend);
        const choSend = Math.min(1, ch.chorusSend / 127 + z.chorusSend);
        if (revSend > 0.001) this.hasReverbSend = true;
        if (choSend > 0.001) this.hasChorusSend = true;

        // Low-pass filter (2-pole biquad, bypassed when fully open and unresonant)
        const fcCents = Math.max(1500, Math.min(13500, z.initialFilterFc + v.modEnvLevel * z.modEnvToFilterFc + modLfoVal * z.modLfoToFilterFc));
        const fcHz = Math.min(maxFcHz, centsToHz(fcCents));
        const filterActive = fcHz < maxFcHz - 10 || z.initialFilterQ > 5;
        let b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
        if (filterActive) {
          const w0 = (TWO_PI * fcHz) / sampleRate;
          const cosW0 = Math.cos(w0);
          const sinW0 = Math.sin(w0);
          const qLin = Math.pow(10, Math.min(240, z.initialFilterQ) / 200) * Math.SQRT1_2;
          const alpha = sinW0 / (2 * Math.max(0.5, qLin));
          const a0Inv = 1 / (1 + alpha);
          b0 = ((1 - cosW0) * 0.5) * a0Inv;
          b1 = (1 - cosW0) * a0Inv;
          b2 = b0;
          a1 = (-2 * cosW0) * a0Inv;
          a2 = (1 - alpha) * a0Inv;
        }

        const loopActive =
          (z.sampleModes === 1 || (z.sampleModes === 3 && !v.released)) && z.endLoop > z.startLoop + 1;
        const loopLen = z.endLoop - z.startLoop;
        const decayCbPerSample = (SF2_MAX_ATTEN_CB / v.decaySec) * dt;
        const releaseCbPerSample = (SF2_MAX_ATTEN_CB / z.releaseSec) * dt;

        let pos = v.pos;
        let stage = v.envStage;
        let envTime = v.envTime;
        let envLevel = v.envLevel;
        let envCb = v.envCb;
        let z1 = v.z1;
        let z2 = v.z2;

        for (let i = 0; i < n; i++) {
          // Advance SF2 AHDSR volume envelope:
          // Attack is linear in amplitude; decay & release are linear in dB (centibels).
          if (stage === 0) {
            envTime += dt;
            envLevel = 0;
            if (envTime >= z.delaySec) { stage = 1; envTime = 0; }
          } else if (stage === 1) {
            envTime += dt;
            envLevel = Math.min(1, envTime / z.attackSec);
            if (envTime >= z.attackSec) {
              envLevel = 1;
              envCb = 0;
              stage = v.holdSec > 0 ? 2 : 3;
              envTime = 0;
            }
          } else if (stage === 2) {
            envTime += dt;
            envLevel = 1;
            if (envTime >= v.holdSec) { stage = 3; envTime = 0; envCb = 0; }
          } else if (stage === 3) {
            envCb += decayCbPerSample;
            if (envCb >= z.sustainCb) {
              envCb = z.sustainCb;
              stage = 4;
            }
            envLevel = envCb >= SF2_MAX_ATTEN_CB ? 0 : Math.pow(10, -envCb / 200);
          } else if (stage === 4) {
            envLevel = z.sustainLevel;
            if (z.sustainCb >= SF2_MAX_ATTEN_CB) { stage = 6; break; }
          } else if (stage === 5) {
            envCb += releaseCbPerSample;
            if (envCb >= SF2_MAX_ATTEN_CB) {
              envLevel = 0;
              stage = 6;
              break;
            }
            envLevel = Math.pow(10, -envCb / 200);
          } else {
            break;
          }

          if (loopActive && pos >= z.endLoop) {
            pos = z.startLoop + ((pos - z.startLoop) % loopLen);
          }
          const i0 = Math.floor(pos);
          if (!loopActive && i0 >= z.sampleEnd - 1) {
            stage = 6;
            break;
          }
          const i1 = loopActive && i0 + 1 >= z.endLoop ? z.startLoop : i0 + 1;
          const frac = pos - i0;
          const s0 = samples[i0]!;
          const s1 = samples[i1]!;
          let raw = s0 + (s1 - s0) * frac;
          if (filterActive) {
            const y = b0 * raw + z1;
            z1 = b1 * raw - a1 * y + z2;
            z2 = b2 * raw - a2 * y;
            raw = y;
          }
          const sample = raw * envLevel;
          const outL = sample * gainL;
          const outR = sample * gainR;
          gainL += gainStepL;
          gainR += gainStepR;
          stageL[i]! += outL;
          stageR[i]! += outR;
          if (revSend > 0.001) {
            stageRevL[i]! += outL * revSend;
            stageRevR[i]! += outR * revSend;
          }
          if (choSend > 0.001) {
            stageChoL[i]! += outL * choSend;
            stageChoR[i]! += outR * choSend;
          }
          pos += step;
        }

        v.pos = pos;
        v.envStage = stage;
        v.envTime = envTime;
        v.envLevel = envLevel;
        v.envCb = envCb;
        v.z1 = z1;
        v.z2 = z2;
        if (stage === 6) voices.splice(vi, 1);
      }

      // Causal stereo chorus send
      const maxDelay = this.choMaxDelay;
      const choLfoInc = this.choLfoInc;
      if (this.hasChorusSend) {
        const bufL = this.choBufL;
        const bufR = this.choBufR;
        const baseDelay = this.choBaseDelay;
        const depth = this.choDepth;
        const wetGain = this.choWetGain;
        let w = this.choW;
        let phase = this.choPhase;
        for (let i = 0; i < n; i++) {
          bufL[w] = stageChoL[i]!;
          bufR[w] = stageChoR[i]!;
          const dL = baseDelay + depth * Math.sin(phase);
          const dR = baseDelay + depth * Math.cos(phase);

          let rL = w - dL;
          if (rL < 0) rL += maxDelay;
          const iL0 = Math.floor(rL);
          const fL = rL - iL0;
          const sL = bufL[iL0]! + (bufL[(iL0 + 1) % maxDelay]! - bufL[iL0]!) * fL;

          let rR = w - dR;
          if (rR < 0) rR += maxDelay;
          const iR0 = Math.floor(rR);
          const fR = rR - iR0;
          const sR = bufR[iR0]! + (bufR[(iR0 + 1) % maxDelay]! - bufR[iR0]!) * fR;

          stageL[i]! += sL * wetGain;
          stageR[i]! += sR * wetGain;
          w = (w + 1) % maxDelay;
          phase += choLfoInc;
        }
        this.choW = w;
        this.choPhase = phase;
      } else {
        this.choW = (this.choW + n) % maxDelay;
        let phase = this.choPhase;
        for (let i = 0; i < n; i++) phase += choLfoInc;
        this.choPhase = phase;
      }

      // Causal stereo Schroeder/Freeverb reverb send
      if (this.hasReverbSend) {
        const feedback = 0.82;
        const damp = 0.25;
        const wetGain = 0.32;
        const combsL = this.revCombsL;
        const allL = this.revAllL;
        const combsR = this.revCombsR;
        const allR = this.revAllR;
        for (let i = 0; i < n; i++) {
          const monoIn = (stageRevL[i]! + stageRevR[i]!) * 0.5;
          let sumL = 0;
          for (let ci = 0; ci < combsL.length; ci++) {
            const c = combsL[ci]!;
            const y = c.buf[c.idx]!;
            c.store = y * (1 - damp) + c.store * damp;
            c.buf[c.idx] = monoIn + c.store * feedback;
            c.idx = (c.idx + 1) % c.buf.length;
            sumL += y;
          }
          for (let ai = 0; ai < allL.length; ai++) {
            const a = allL[ai]!;
            const b = a.buf[a.idx]!;
            const y = -sumL + b;
            a.buf[a.idx] = sumL + b * 0.5;
            a.idx = (a.idx + 1) % a.buf.length;
            sumL = y;
          }

          let sumR = 0;
          for (let ci = 0; ci < combsR.length; ci++) {
            const c = combsR[ci]!;
            const y = c.buf[c.idx]!;
            c.store = y * (1 - damp) + c.store * damp;
            c.buf[c.idx] = monoIn + c.store * feedback;
            c.idx = (c.idx + 1) % c.buf.length;
            sumR += y;
          }
          for (let ai = 0; ai < allR.length; ai++) {
            const a = allR[ai]!;
            const b = a.buf[a.idx]!;
            const y = -sumR + b;
            a.buf[a.idx] = sumR + b * 0.5;
            a.idx = (a.idx + 1) % a.buf.length;
            sumR = y;
          }

          stageL[i]! += sumL * 0.25 * wetGain;
          stageR[i]! += sumR * 0.25 * wetGain;
        }
      }

      // Continuous soft-knee limiter
      for (let i = 0; i < n; i++) {
        stageL[i] = softLimit(stageL[i]!);
        stageR[i] = softLimit(stageR[i]!);
      }

      // Record pass 2 [loopFrames, 2 * loopFrames) for exact looping playback
      if (this.loop && this.loopCacheL && this.loopCacheR) {
        const copyStart = Math.max(frame, loopFrames);
        const copyEnd = Math.min(blockEnd, loopFrames * 2);
        for (let f = copyStart; f < copyEnd; f++) {
          const si = f - frame;
          const ci = f - loopFrames;
          this.loopCacheL[ci] = stageL[si]!;
          this.loopCacheR[ci] = stageR[si]!;
        }
      }

      this.frame = blockEnd;
      this.stageRead = 0;
      this.stageLen = n;
    }

    render(outL: Float32Array, outR: Float32Array): boolean {
      const outLen = outL.length;
      let written = 0;
      while (written < outLen) {
        if (this.stageRead < this.stageLen) {
          const count = Math.min(outLen - written, this.stageLen - this.stageRead);
          const sr = this.stageRead;
          const sL = this.stageL;
          const sR = this.stageR;
          for (let i = 0; i < count; i++) {
            outL[written + i] = sL[sr + i]!;
            outR[written + i] = sR[sr + i]!;
          }
          written += count;
          this.stageRead += count;
          continue;
        }
        if (this.frame < this.totalFrames) {
          this.synthNextBlock();
          continue;
        }
        if (this.loop && this.loopCacheL && this.loopCacheR) {
          if (this.voices.length > 0) this.voices.length = 0;
          const cacheL = this.loopCacheL;
          const cacheR = this.loopCacheR;
          const len = this.loopFrames;
          let ri = this.loopReadIdx;
          while (written < outLen) {
            const count = Math.min(outLen - written, len - ri);
            for (let i = 0; i < count; i++) {
              outL[written + i] = cacheL[ri + i]!;
              outR[written + i] = cacheR[ri + i]!;
            }
            written += count;
            ri += count;
            if (ri >= len) ri = 0;
          }
          this.loopReadIdx = ri;
          return true;
        }
        outL.fill(0, written, outLen);
        outR.fill(0, written, outLen);
        return false;
      }
      return this.loop || this.stageRead < this.stageLen || this.frame < this.totalFrames;
    }
  }

  /**
   * Renders a parsed MIDI sequence to stereo float PCM using the given SoundFont.
   *
   * When `passes > 1`, the sequence is re-triggered back-to-back without resetting active voices
   * or reverb/chorus delay lines, matching Windows' MIDI sequencer restarting the file while the
   * synthesizer keeps sounding across the loop boundary.
   */
  function renderMidiToPcm(
    midi: ParsedMidi,
    sf: SoundFont,
    sampleRate = 44100,
    tailSec = 0.25,
    passes = 1,
  ): RenderedPcm {
    const stream = new MidiSynthStream(midi, sf, sampleRate, { loop: false, tailSec, passes });
    const left = new Float32Array(stream.totalFrames);
    const right = new Float32Array(stream.totalFrames);
    stream.render(left, right);
    return { left, right, sampleRate, duration: stream.duration };
  }

  /**
   * Renders a looping MIDI across two continuous passes (`[0, loopFrames)` clean first pass with
   * no carried tail, `[loopFrames, 2 * loopFrames)` steady-state looped pass with releases and
   * reverb/chorus sends ringing across the wrap). Play from 0 with `loopStart = loopStartFrame / sr`
   * and `loopEnd = loopEndFrame / sr`.
   */
  function renderMidiLoopToPcm(
    midi: ParsedMidi,
    sf: SoundFont,
    sampleRate = 44100,
  ): RenderedLoopPcm {
    const duration = Math.max(0.01, midi.duration);
    const loopFrames = Math.max(1, Math.round(duration * sampleRate));
    const pcm = renderMidiToPcm(midi, sf, sampleRate, 0, 2);
    return {
      ...pcm,
      loopStartFrame: loopFrames,
      loopEndFrame: loopFrames * 2,
    };
  }

  return {
    sf2ConcaveAttenCb,
    sf2ConcaveGain,
    softLimit,
    parseSoundFont,
    MidiSynthStream,
    renderMidiToPcm,
    renderMidiLoopToPcm,
  };
}

const midiEngine = createMidiEngine();

export const sf2ConcaveAttenCb = midiEngine.sf2ConcaveAttenCb;
export const sf2ConcaveGain = midiEngine.sf2ConcaveGain;
export const softLimit = midiEngine.softLimit;
export const parseSoundFont = midiEngine.parseSoundFont;
export const MidiSynthStream = midiEngine.MidiSynthStream;
export const renderMidiToPcm = midiEngine.renderMidiToPcm;
export const renderMidiLoopToPcm = midiEngine.renderMidiLoopToPcm;

/**
 * Generates the self-contained AudioWorklet module source for real-time MIDI synthesis on the
 * Web Audio render thread. Registers:
 * - `"gm-midi-bank"`: receives a transferred SF2 ArrayBuffer and parses it into the worklet scope once.
 * - `"gm-midi-voice"`: synthesizes one MIDI voice (looping or one-shot) in 128-sample quanta.
 */
export function createMidiWorkletScript(): string {
  return `
const { parseSoundFont, MidiSynthStream } = (${createMidiEngine.toString()})();
let sharedSoundFont = null;

class GmMidiBankProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.alive = true;
    this.port.onmessage = (ev) => {
      const msg = ev.data;
      if (msg && msg.type === "loadSf2") {
        try {
          sharedSoundFont = parseSoundFont(new Uint8Array(msg.buffer));
          this.port.postMessage({ type: "ready" });
        } catch (err) {
          this.port.postMessage({ type: "error", message: String(err) });
        }
        this.alive = false;
      }
    };
  }
  process() {
    return this.alive;
  }
}

class GmMidiVoiceProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.alive = true;
    this.ended = false;
    this.synth = null;
    try {
      this.synth = sharedSoundFont && opts.midi
        ? new MidiSynthStream(opts.midi, sharedSoundFont, sampleRate, {
            loop: Boolean(opts.loop),
            tailSec: opts.tailSec ?? 2.0,
          })
        : null;
    } catch (err) {
      this.alive = false;
      this.port.postMessage({ type: "error", message: String(err) });
      return;
    }
    if (!this.synth) {
      this.alive = false;
      this.port.postMessage({ type: "ended" });
    }
    this.port.onmessage = (ev) => {
      if (ev.data === "stop") {
        this.alive = false;
        this.synth = null;
      }
    };
  }
  process(_inputs, outputs) {
    if (!this.alive || !this.synth) return false;
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const outL = output[0];
    const outR = output.length > 1 ? output[1] : outL;
    try {
      const stillGoing = this.synth.render(outL, outR);
      if (!stillGoing && !this.ended) {
        this.ended = true;
        this.alive = false;
        this.synth = null;
        this.port.postMessage({ type: "ended" });
        return false;
      }
      return true;
    } catch (err) {
      this.ended = true;
      this.alive = false;
      this.synth = null;
      this.port.postMessage({ type: "error", message: String(err) });
      return false;
    }
  }
}

registerProcessor("gm-midi-bank", GmMidiBankProcessor);
registerProcessor("gm-midi-voice", GmMidiVoiceProcessor);
`;
}

/**
 * Generates the self-contained Web Worker script used as a fallback only when
 * `AudioContext.audioWorklet` is unavailable (for example over plain non-localhost HTTP).
 * Supports chunked streaming via `MidiSynthStream` (identical samples to the AudioWorklet and
 * offline renderers for both looping and one-shot playback with full release/effect tail) as
 * well as direct full-buffer renders (`renderLoop`, `renderOneShot`).
 */
export function createMidiWorkerScript(): string {
  return `
const { parseSoundFont, MidiSynthStream, renderMidiToPcm, renderMidiLoopToPcm } = (${createMidiEngine.toString()})();
let sf = null;
const activeStreams = new Map();
const DEFAULT_CHUNK_SECS = [0.5, 1, 2, 4, 8];

function cancelStream(id) {
  const job = activeStreams.get(id);
  if (!job) return;
  job.cancelled = true;
  if (job.timer !== null) {
    clearTimeout(job.timer);
    job.timer = null;
  }
  activeStreams.delete(id);
}

function pumpStream(id) {
  const job = activeStreams.get(id);
  if (!job || job.cancelled) return;
  job.timer = null;
  try {
    const remaining = job.stream.totalFrames - job.emitted;
    if (remaining <= 0) {
      activeStreams.delete(id);
      return;
    }
    const sec = job.chunkSecs[Math.min(job.chunkIndex, job.chunkSecs.length - 1)];
    const targetFrames = Math.max(1, Math.round(sec * job.sampleRate));
    const frameCount = Math.min(remaining, targetFrames);
    const left = new Float32Array(frameCount);
    const right = new Float32Array(frameCount);
    job.stream.render(left, right);
    const startFrame = job.emitted;
    const chunkIndex = job.chunkIndex++;
    job.emitted += frameCount;
    const done = job.emitted >= job.stream.totalFrames;
    if (done) activeStreams.delete(id);
    self.postMessage(
      {
        type: "streamChunk",
        id,
        chunkIndex,
        startFrame,
        frameCount,
        totalFrames: job.stream.totalFrames,
        loopFrames: job.stream.loopFrames,
        sampleRate: job.sampleRate,
        loop: job.loop,
        done,
        left: left.buffer,
        right: right.buffer,
      },
      [left.buffer, right.buffer],
    );
    if (!done && !job.cancelled && activeStreams.has(id)) {
      job.timer = setTimeout(() => pumpStream(id), 0);
    }
  } catch (err) {
    activeStreams.delete(id);
    self.postMessage({ type: "streamError", id, message: String(err) });
  }
}

self.onmessage = (ev) => {
  const msg = ev.data;
  if (!msg) return;
  if (msg.type === "loadSf2") {
    try {
      sf = parseSoundFont(new Uint8Array(msg.buffer));
      self.postMessage({ type: "sf2Ready" });
    } catch (err) {
      self.postMessage({ type: "sf2Error", message: String(err) });
    }
    return;
  }
  if (msg.type === "streamCancel") {
    cancelStream(msg.id);
    return;
  }
  if (msg.type === "streamStart") {
    try {
      if (!sf) throw new Error("SoundFont not loaded");
      cancelStream(msg.id);
      const loop = Boolean(msg.loop);
      const tailSec = msg.tailSec ?? 2.0;
      const stream = new MidiSynthStream(msg.midi, sf, msg.sampleRate, { loop, tailSec });
      const chunkSecs = Array.isArray(msg.chunkSecs) && msg.chunkSecs.length > 0 ? msg.chunkSecs : DEFAULT_CHUNK_SECS;
      activeStreams.set(msg.id, {
        stream,
        sampleRate: msg.sampleRate,
        loop,
        chunkSecs,
        chunkIndex: 0,
        emitted: 0,
        cancelled: false,
        timer: null,
      });
      pumpStream(msg.id);
    } catch (err) {
      activeStreams.delete(msg.id);
      self.postMessage({ type: "streamError", id: msg.id, message: String(err) });
    }
    return;
  }
  if (msg.type === "renderLoop") {
    try {
      if (!sf) throw new Error("SoundFont not loaded");
      const pcm = renderMidiLoopToPcm(msg.midi, sf, msg.sampleRate);
      self.postMessage(
        {
          type: "rendered",
          id: msg.id,
          left: pcm.left.buffer,
          right: pcm.right.buffer,
          sampleRate: pcm.sampleRate,
          loopStartFrame: pcm.loopStartFrame,
          loopEndFrame: pcm.loopEndFrame,
        },
        [pcm.left.buffer, pcm.right.buffer],
      );
    } catch (err) {
      self.postMessage({ type: "renderError", id: msg.id, message: String(err) });
    }
    return;
  }
  if (msg.type === "renderOneShot") {
    try {
      if (!sf) throw new Error("SoundFont not loaded");
      const pcm = renderMidiToPcm(msg.midi, sf, msg.sampleRate, msg.tailSec ?? 2.0, 1);
      self.postMessage(
        {
          type: "renderedOneShot",
          id: msg.id,
          left: pcm.left.buffer,
          right: pcm.right.buffer,
          sampleRate: pcm.sampleRate,
          totalFrames: pcm.left.length,
        },
        [pcm.left.buffer, pcm.right.buffer],
      );
    } catch (err) {
      self.postMessage({ type: "renderError", id: msg.id, message: String(err) });
    }
  }
};
`;
}
