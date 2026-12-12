import type { AudioPort, PackSound } from "@cactusquid/runner";
import {
  buildEffectChain,
  createReverbImpulse,
  SE_FLANGER,
  SE_REVERB,
  type EffectChain,
  type FxAudioContext,
  type FxAudioNode,
  type FxGainNode,
} from "./audio-fx.ts";
import {
  createMidiWorkerScript,
  createMidiWorkletScript,
  parseMidi,
  parseSoundFont,
  renderMidiLoopToPcm,
  renderMidiToPcm,
  type ParsedMidi,
  type SoundFont,
} from "./midi.ts";

/** Sound kind 1 in Game Maker: background music, of which only one plays at a time. */
const KIND_BACKGROUND = 1;
/** Extra tail rendered past a one-shot MIDI file's last event so note releases and reverb ring out. */
export const MIDI_TAIL_SEC = 2.0;
/**
 * Maximum time (ms) `WebAudio.isWaiting()` holds the frame loop while a played MIDI is still
 * fetching/initializing. After this limit gameplay resumes and the MIDI starts as soon as ready.
 */
export const MIDI_HOLD_TIMEOUT_MS = 10_000;
/**
 * Default minimum sustained download throughput (bytes/second) checked over each stall window once
 * a response body starts streaming. Matches `music.ts` (8 KiB/s): catches trickling responses while
 * waiting patiently for slow healthy links (e.g. Slow 3G ~50 KB/s); small files completing before
 * the first window elapses always succeed regardless of size.
 */
export const DEFAULT_AUDIO_MIN_BYTES_PER_SEC = 8192;
/** Default stall timeout (ms) when an ordinary sound fetch makes no progress (no headers or body bytes). */
export const DEFAULT_SOUND_STALL_TIMEOUT_MS = 5000;
/** Default retry count for transient ordinary sound fetch failures or stalls before starting with that sound silent. */
export const DEFAULT_SOUND_MAX_RETRIES = 1;
/** Default timeout (ms) for Web Audio `decodeAudioData` on a fetched sound before starting with that sound silent. */
export const DEFAULT_SOUND_DECODE_TIMEOUT_MS = 10_000;
/** Default timeout (ms) for registering the flanger AudioWorklet module before falling back to feedforward comb. */
export const DEFAULT_FLANGER_WORKLET_TIMEOUT_MS = 5000;
/** Default stall timeout (ms) when a SoundFont or MIDI fetch makes no progress (no headers or body bytes). */
export const DEFAULT_MIDI_STALL_TIMEOUT_MS = 5000;
/** Default retry count for transient SoundFont or MIDI fetch failures or stalls before failing playback. */
export const DEFAULT_MIDI_MAX_RETRIES = 1;
/** Default timeout (ms) for registering the in-memory MIDI AudioWorklet module before falling back. */
export const DEFAULT_MIDI_WORKLET_TIMEOUT_MS = 5000;
/** Default timeout (ms) for AudioWorklet/Worker SoundFont parse handshake before falling back. */
export const DEFAULT_MIDI_INIT_TIMEOUT_MS = 10_000;
/** Default timeout (ms) waiting for the first or any subsequent PCM chunk from the MIDI Worker before falling back. */
export const DEFAULT_MIDI_CHUNK_TIMEOUT_MS = 5000;
/** Target amount of streamed fallback PCM kept scheduled ahead on the audio thread. */
const FALLBACK_SCHEDULE_AHEAD_SEC = 4.0;
/** Small lead (s) when scheduling multi-chunk fallback audio on a running AudioContext so chunk seams stay sample-exact. */
const FALLBACK_START_LEAD_SEC = 0.02;

class AudioFetchError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "AudioFetchError";
  }
}

function invokeSafe<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return fn();
  } catch (err) {
    return Promise.reject(err);
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(signal.reason ?? new AudioFetchError("Aborted", false));
  }
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(signal.reason ?? new AudioFetchError("Aborted", false));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (err) => {
        cleanup();
        reject(err);
      },
    );
  });
}

function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    promise.catch(() => {});
    return Promise.reject(signal.reason ?? new AudioFetchError("Aborted", false));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      signal?.removeEventListener("abort", onAbort);
    };
    const finishResolve = (value: T) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const finishReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const onAbort = () => {
      finishReject(signal?.reason ?? new AudioFetchError("Aborted", false));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      timer = setTimeout(() => {
        finishReject(new AudioFetchError(timeoutMessage, false));
      }, timeoutMs);
    }
    promise.then(finishResolve, finishReject);
  });
}

async function fetchBytesOnce(
  url: string,
  fetchFn: typeof fetch,
  stallTimeoutMs: number,
  minBytesPerSec: number,
  externalSignal?: AbortSignal,
): Promise<Uint8Array> {
  if (externalSignal?.aborted) {
    throw new AudioFetchError("Aborted", false);
  }
  const controller = new AbortController();
  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new AudioFetchError("Aborted", false));
  };
  externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

  let timer: ReturnType<typeof setTimeout> | null = null;
  let progressTimer: ReturnType<typeof setInterval> | null = null;
  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const clearProgressTimer = () => {
    if (progressTimer !== null) {
      clearInterval(progressTimer);
      progressTimer = null;
    }
  };
  const armTimer = () => {
    clearTimer();
    if (stallTimeoutMs > 0 && Number.isFinite(stallTimeoutMs)) {
      timer = setTimeout(() => {
        controller.abort(new AudioFetchError(`Stalled after ${stallTimeoutMs}ms`, true));
      }, stallTimeoutMs);
    }
  };

  try {
    armTimer();
    const res = await raceWithAbort(invokeSafe(() => fetchFn(url, { signal: controller.signal })), controller.signal);
    if (!res.ok) {
      clearTimer();
      void res.body?.cancel?.().catch(() => {});
      const retryable = res.status === 408 || res.status === 429 || res.status >= 500;
      throw new AudioFetchError(`HTTP ${res.status}`, retryable);
    }

    // Headers arrived: reset stall timer while reading the response stream.
    armTimer();
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      let windowBytes = 0;
      if (
        stallTimeoutMs > 0 &&
        Number.isFinite(stallTimeoutMs) &&
        minBytesPerSec > 0 &&
        Number.isFinite(minBytesPerSec)
      ) {
        const minBytesPerWindow = Math.max(1, Math.ceil((minBytesPerSec * stallTimeoutMs) / 1000));
        progressTimer = setInterval(() => {
          if (windowBytes < minBytesPerWindow) {
            controller.abort(
              new AudioFetchError(
                `Transfer too slow: ${windowBytes} bytes in ${stallTimeoutMs}ms (min ${minBytesPerWindow})`,
                true,
              ),
            );
          } else {
            windowBytes = 0;
          }
        }, stallTimeoutMs);
      }
      try {
        while (true) {
          const { done, value } = await raceWithAbort(reader.read(), controller.signal);
          if (done) break;
          if (value && value.byteLength > 0) {
            armTimer();
            windowBytes += value.byteLength;
            chunks.push(value);
            total += value.byteLength;
          }
        }
      } catch (err) {
        void reader.cancel().catch(() => {});
        throw err;
      } finally {
        clearProgressTimer();
        reader.releaseLock();
      }
      if (chunks.length === 1) return chunks[0]!;
      const out = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return out;
    }

    const buf = await raceWithAbort(invokeSafe(() => res.arrayBuffer()), controller.signal);
    return new Uint8Array(buf);
  } finally {
    clearTimer();
    clearProgressTimer();
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
}

async function fetchBytesWithRetry(
  url: string,
  fetchFn: typeof fetch,
  stallTimeoutMs: number,
  minBytesPerSec: number,
  maxRetries: number,
  externalSignal?: AbortSignal,
): Promise<Uint8Array> {
  let lastError: unknown;
  const attempts = 1 + Math.max(0, Math.trunc(maxRetries));
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (externalSignal?.aborted) throw new AudioFetchError("Aborted", false);
    try {
      return await fetchBytesOnce(url, fetchFn, stallTimeoutMs, minBytesPerSec, externalSignal);
    } catch (err) {
      lastError = err;
      if (externalSignal?.aborted) throw err;
      const retryable = err instanceof AudioFetchError ? err.retryable : true;
      if (!retryable || attempt + 1 >= attempts) throw err;
    }
  }
  throw lastError;
}

export interface VoiceEffectRoute {
  readonly chain: EffectChain;
  readonly gate: FxGainNode;
  /** Immediately silences and disposes the voice's effect chain (DirectSound `Stop()` semantics). */
  stop(): void;
}

/**
 * Wires a single playing buffer or generator through a per-voice DirectSound DMO effect chain
 * into `dest`:
 * `source -> chain (DMO FX + 16-bit hard clip) -> gate -> dest (SetVolume -> SetPan -> Master)`.
 *
 * In DirectSound (`IDirectSoundBuffer8::SetFX` + `DSBCAPS_CTRLFX`), effects belong to the
 * secondary buffer and process only while that buffer plays:
 * - Calling `Stop()` immediately halts the buffer and its DMO chain (no tail rings out).
 * - When a non-looping buffer reaches the end of its PCM data, playback stops at `duration`
 *   without extending silence to ring out effect tails; `gate` cuts sample-accurately at
 *   `startTime + duration` so Web Audio's Convolver/Delay nodes do not ring past buffer end.
 */
export function createVoiceEffectRoute(
  ctx: FxAudioContext,
  effects: number,
  reverbImpulse: AudioBuffer | undefined,
  source: FxAudioNode,
  dest: FxAudioNode,
  loop: boolean,
  startTime: number,
  duration: number,
): VoiceEffectRoute | null {
  const chain = buildEffectChain(ctx, effects, reverbImpulse);
  if (!chain) return null;
  const gate = ctx.createGain();
  gate.gain.value = 1;
  if (!loop && duration >= 0 && gate.gain.setValueAtTime) {
    gate.gain.setValueAtTime(0, startTime + duration);
  }
  source.connect(chain.input);
  chain.output.connect(gate);
  gate.connect(dest);

  let disposed = false;
  return {
    chain,
    gate,
    stop() {
      if (disposed) return;
      disposed = true;
      try {
        gate.gain.cancelScheduledValues?.(0);
        gate.gain.value = 0;
      } catch {
        // Context closed
      }
      try {
        gate.disconnect?.();
      } catch {
        // Already disconnected
      }
      chain.dispose();
    },
  };
}

interface Voice {
  loop: boolean;
  route: VoiceEffectRoute | null;
  stop(): void;
}

interface PendingMidiPlay {
  sound: number;
  loop: boolean;
  cancelled: boolean;
  startedAt: number;
  hold: boolean;
  onCancel?: () => void;
}

interface MidiLoopRange {
  start: number;
  end: number;
}

interface FallbackStreamChunk {
  startFrame: number;
  left: Float32Array;
  right: Float32Array;
}

interface FallbackStreamListener {
  onChunk(): void;
  onComplete(): void;
  onError(): void;
}

interface FallbackStreamJob {
  id: number;
  key: string;
  sound: number;
  loop: boolean;
  sampleRate: number;
  totalFrames: number;
  loopFrames: number;
  chunks: FallbackStreamChunk[];
  done: boolean;
  failed: boolean;
  cancelled: boolean;
  buffer: AudioBuffer | null;
  loopRange: MidiLoopRange | undefined;
  firstChunkReady: Promise<boolean>;
  resolveFirstChunk: (ok: boolean) => void;
  firstChunkSettled: boolean;
  pendingCount: number;
  chunkTimer: ReturnType<typeof setTimeout> | null;
  listeners: Set<FallbackStreamListener>;
}

type MidiMode = "uninit" | "worklet" | "fallback" | "failed";

export interface WebAudioOptions {
  /** URL of the General MIDI SoundFont (.sf2) used to synthesize `.mid` sounds (defaults to `"./soundfont/gm-subset.sf2"`). */
  soundfontUrl?: string;
  /** URL of the DirectSound flanger AudioWorklet module (defaults to `"./audio-fx/flanger-worklet.js"`). */
  flangerWorkletUrl?: string;
  /** Maximum ms to wait for flanger AudioWorklet registration before falling back to feedforward comb (defaults to `DEFAULT_FLANGER_WORKLET_TIMEOUT_MS`). */
  flangerWorkletTimeoutMs?: number;
  /** Stall timeout (ms) for ordinary sound fetches with no progress (defaults to `DEFAULT_SOUND_STALL_TIMEOUT_MS`). */
  soundStallTimeoutMs?: number;
  /** Minimum sustained download throughput (bytes/sec) for ordinary sound fetches (defaults to `DEFAULT_AUDIO_MIN_BYTES_PER_SEC`). */
  soundMinBytesPerSec?: number;
  /** Retry count for transient ordinary sound fetch errors/stalls (defaults to `DEFAULT_SOUND_MAX_RETRIES`). */
  soundMaxRetries?: number;
  /** Maximum ms to wait for Web Audio `decodeAudioData` on a fetched sound (defaults to `DEFAULT_SOUND_DECODE_TIMEOUT_MS`). */
  soundDecodeTimeoutMs?: number;
  /** Maximum ms `isWaiting()` holds while a played MIDI is still loading (defaults to `MIDI_HOLD_TIMEOUT_MS`). */
  midiHoldTimeoutMs?: number;
  /** Stall timeout (ms) for SoundFont and MIDI fetches with no progress (defaults to `DEFAULT_MIDI_STALL_TIMEOUT_MS`). */
  midiStallTimeoutMs?: number;
  /** Minimum sustained download throughput (bytes/sec) for SoundFont and MIDI fetches (defaults to `DEFAULT_AUDIO_MIN_BYTES_PER_SEC`). */
  midiMinBytesPerSec?: number;
  /** Retry count for transient SoundFont and MIDI fetch errors/stalls (defaults to `DEFAULT_MIDI_MAX_RETRIES`). */
  midiMaxRetries?: number;
  /** Maximum ms to wait for MIDI AudioWorklet module registration before falling back (defaults to `midiInitTimeoutMs` if provided, else `DEFAULT_MIDI_WORKLET_TIMEOUT_MS`). */
  midiWorkletTimeoutMs?: number;
  /** Maximum ms to wait for AudioWorklet/Worker SoundFont init handshake before falling back (defaults to `DEFAULT_MIDI_INIT_TIMEOUT_MS`). */
  midiInitTimeoutMs?: number;
  /** Maximum ms to wait for each Worker MIDI PCM chunk (first or subsequent) before falling back (defaults to `midiInitTimeoutMs` if provided, else `DEFAULT_MIDI_CHUNK_TIMEOUT_MS`). */
  midiChunkTimeoutMs?: number;
  /** Optional custom AudioContext (for headless unit tests). */
  context?: AudioContext;
  /** Optional custom fetch function (for headless unit tests). */
  fetch?: typeof fetch;
  /** Optional clock in ms (for headless unit tests). */
  now?: () => number;
  /** Optional AudioWorkletNode factory (for headless unit tests). */
  createWorkletNode?: (ctx: AudioContext, name: string, options?: AudioWorkletNodeOptions) => AudioWorkletNode;
  /** Optional Web Worker factory for the non-AudioWorklet fallback (for headless unit tests; `null` disables Worker). */
  createWorker?: ((script: string) => Worker) | null;
}

const soundfontBytesCache = new Map<string, Promise<Uint8Array>>();
const parsedSoundfontCache = new WeakMap<Uint8Array, SoundFont>();

function fetchSoundFontBytes(
  url: string,
  fetchFn: typeof fetch,
  stallTimeoutMs: number,
  minBytesPerSec: number,
  maxRetries: number,
  useCache: boolean,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (useCache) {
    let cached = soundfontBytesCache.get(url);
    if (!cached) {
      cached = fetchBytesWithRetry(url, fetchFn, stallTimeoutMs, minBytesPerSec, maxRetries, undefined).catch(
        (error) => {
          soundfontBytesCache.delete(url);
          throw error;
        },
      );
      soundfontBytesCache.set(url, cached);
    }
    return signal ? raceWithAbort(cached, signal) : cached;
  }
  return fetchBytesWithRetry(url, fetchFn, stallTimeoutMs, minBytesPerSec, maxRetries, signal);
}

function getParsedSoundFont(bytes: Uint8Array): SoundFont {
  let sf = parsedSoundfontCache.get(bytes);
  if (!sf) {
    sf = parseSoundFont(bytes);
    parsedSoundfontCache.set(bytes, sf);
  }
  return sf;
}

/**
 * Plays the pack's sounds with Web Audio. Normal sounds overlap freely, even with themselves;
 * background music is exclusive.
 *
 * `.mid` sounds are NEVER synthesized on the start-up path: they are synthesized in real time
 * on the audio thread via an `AudioWorklet` (`gm-midi-voice`) using the vendored General MIDI
 * SoundFont. When `AudioWorklet` is unavailable (e.g. plain HTTP on a LAN address), a Web Worker
 * streams chunks from the same `MidiSynthStream` DSP so playback begins as soon as the first
 * chunk (~0.5 s) is ready while producing bit-for-bit identical samples to the AudioWorklet for
 * both looping and one-shot playback (including the full 2.0 s one-shot release/effect tail).
 *
 * `isPlaying()` state semantics for started MIDI sounds (matching Game Maker 6/7 where a started
 * MIDI reports playing until finished, stopped, or failed):
 * - Pending (within `midiHoldTimeoutMs`): `isWaiting() === true`, `isPlaying() === true`.
 * - Timed-out (`midiHoldTimeoutMs` elapsed, setup still running and will start when ready):
 *   `isWaiting() === false`, `isPlaying() === true` (prevents `if (!sound_isplaying(s)) sound_loop(s)`
 *   from re-triggering holds every step; bounded fetch/init timeouts guarantee hung setups settle to Failed).
 * - Failed (fetch stalled/errored, parse failed, engine init failed, or voice creation failed):
 *   settled immediately -> `isWaiting() === false`, `isPlaying() === false`.
 * - Stopped (`stop`, `stopAll`, background replacement, loop restart, or `close`):
 *   cancelled immediately -> `isWaiting() === false`, `isPlaying() === false`.
 */
export class WebAudio implements AudioPort {
  readonly context: AudioContext;
  private readonly master: GainNode;
  private readonly buffers: (AudioBuffer | null)[] = [];
  private readonly midiUrls: (string | null)[] = [];
  private readonly midiParsed: (ParsedMidi | null)[] = [];
  private readonly midiParsePromises: (Promise<ParsedMidi | null> | null)[] = [];
  private readonly midiFailed = new Set<number>();
  private readonly midiLoopBuffers: (AudioBuffer | null)[] = [];
  private readonly midiLoopRanges: (MidiLoopRange | undefined)[] = [];
  private readonly midiOneShotBuffers: (AudioBuffer | null)[] = [];
  private readonly pendingMidi: PendingMidiPlay[][] = [];
  private readonly gains: (GainNode | null)[] = [];
  private fxCtx: FxAudioContext | null = null;
  private reverbImpulse: AudioBuffer | undefined;
  private readonly voices: Voice[][] = [];
  private readonly warned = new Set<number>();
  private readonly pendingPlay = new Set<number>();
  private defer: ((fn: () => void) => boolean) | null = null;
  private readonly detach: () => void;

  private readonly fetchFn: typeof fetch;
  private readonly useDefaultFetch: boolean;
  private readonly nowFn: () => number;
  private readonly createWorkletNodeFn: (ctx: AudioContext, name: string, options?: AudioWorkletNodeOptions) => AudioWorkletNode;
  private readonly createWorkerFn: ((script: string) => Worker) | null;
  private readonly flangerWorkletTimeoutMs: number;
  private readonly soundStallTimeoutMs: number;
  private readonly soundMinBytesPerSec: number;
  private readonly soundMaxRetries: number;
  private readonly soundDecodeTimeoutMs: number;
  private readonly midiHoldTimeoutMs: number;
  private readonly midiStallTimeoutMs: number;
  private readonly midiMinBytesPerSec: number;
  private readonly midiMaxRetries: number;
  private readonly midiWorkletTimeoutMs: number;
  private readonly midiInitTimeoutMs: number;
  private readonly midiChunkTimeoutMs: number;
  private readonly soundfontUrl: string;

  private hasMidi = false;
  private midiMode: MidiMode = "uninit";
  private midiEnginePromise: Promise<MidiMode> | null = null;
  private midiFallbackPromise: Promise<boolean> | null = null;
  private midiPrefetchStarted = false;
  private prefetchRaf = 0;
  private sfBytes: Uint8Array | null = null;
  private midiWorker: Worker | null = null;
  private midiWorkerNextId = 1;
  private readonly midiStreamJobs = new Map<string, FallbackStreamJob>();
  private readonly midiStreamJobsById = new Map<number, FallbackStreamJob>();
  private closed = false;
  private readonly closeController = new AbortController();
  private readonly closeHooks = new Set<() => void>();

  private constructor(
    private readonly sounds: (PackSound | null)[],
    options?: WebAudioOptions,
  ) {
    this.context = options?.context ?? new AudioContext({ latencyHint: "interactive" });
    this.fetchFn = options?.fetch ?? globalThis.fetch.bind(globalThis);
    this.useDefaultFetch = !options?.fetch;
    this.nowFn = options?.now ?? (() => performance.now());
    this.createWorkletNodeFn =
      options?.createWorkletNode ??
      ((ctx, name, opts) => new AudioWorkletNode(ctx, name, opts));
    this.createWorkerFn =
      options?.createWorker !== undefined
        ? options.createWorker
        : typeof Worker === "function" && typeof Blob === "function" && typeof URL?.createObjectURL === "function"
          ? (script: string) => {
              const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
              try {
                return new Worker(url);
              } finally {
                URL.revokeObjectURL(url);
              }
            }
          : null;
    this.flangerWorkletTimeoutMs = options?.flangerWorkletTimeoutMs ?? DEFAULT_FLANGER_WORKLET_TIMEOUT_MS;
    this.soundStallTimeoutMs = options?.soundStallTimeoutMs ?? DEFAULT_SOUND_STALL_TIMEOUT_MS;
    this.soundMinBytesPerSec = options?.soundMinBytesPerSec ?? DEFAULT_AUDIO_MIN_BYTES_PER_SEC;
    this.soundMaxRetries = options?.soundMaxRetries ?? DEFAULT_SOUND_MAX_RETRIES;
    this.soundDecodeTimeoutMs = options?.soundDecodeTimeoutMs ?? DEFAULT_SOUND_DECODE_TIMEOUT_MS;
    this.midiHoldTimeoutMs = options?.midiHoldTimeoutMs ?? MIDI_HOLD_TIMEOUT_MS;
    this.midiStallTimeoutMs = options?.midiStallTimeoutMs ?? DEFAULT_MIDI_STALL_TIMEOUT_MS;
    this.midiMinBytesPerSec = options?.midiMinBytesPerSec ?? DEFAULT_AUDIO_MIN_BYTES_PER_SEC;
    this.midiMaxRetries = options?.midiMaxRetries ?? DEFAULT_MIDI_MAX_RETRIES;
    this.midiInitTimeoutMs = options?.midiInitTimeoutMs ?? DEFAULT_MIDI_INIT_TIMEOUT_MS;
    this.midiWorkletTimeoutMs =
      options?.midiWorkletTimeoutMs ?? options?.midiInitTimeoutMs ?? DEFAULT_MIDI_WORKLET_TIMEOUT_MS;
    this.midiChunkTimeoutMs =
      options?.midiChunkTimeoutMs ?? options?.midiInitTimeoutMs ?? DEFAULT_MIDI_CHUNK_TIMEOUT_MS;
    this.soundfontUrl = options?.soundfontUrl ?? "./soundfont/gm-subset.sf2";

    this.master = this.context.createGain();
    this.master.connect(this.context.destination);

    sounds.forEach((_, i) => {
      this.voices[i] = [];
      this.buffers[i] = null;
      this.midiUrls[i] = null;
      this.midiParsed[i] = null;
      this.midiParsePromises[i] = null;
      this.midiLoopBuffers[i] = null;
      this.midiLoopRanges[i] = undefined;
      this.midiOneShotBuffers[i] = null;
      this.pendingMidi[i] = [];
      this.gains[i] = null;
    });

    if (typeof window !== "undefined" && typeof document !== "undefined") {
      // Browsers keep audio suspended until the player interacts with the page.
      // Guard against closed AudioContexts so resume/suspend never produce unhandled rejections.
      const safeResume = () => {
        if (this.closed || this.isContextClosed()) return;
        try {
          const p = this.context.resume();
          if (p && typeof p.catch === "function") void p.catch(() => {});
        } catch {
          // Context already closed or unavailable
        }
      };
      const safeSuspend = () => {
        if (this.closed || this.isContextClosed()) return;
        try {
          const p = this.context.suspend();
          if (p && typeof p.catch === "function") void p.catch(() => {});
        } catch {
          // Context already closed or unavailable
        }
      };
      const unlock = () => safeResume();
      const visibility = () => (document.hidden ? safeSuspend() : safeResume());
      window.addEventListener("keydown", unlock);
      window.addEventListener("pointerdown", unlock);
      document.addEventListener("visibilitychange", visibility);
      this.detach = () => {
        window.removeEventListener("keydown", unlock);
        window.removeEventListener("pointerdown", unlock);
        document.removeEventListener("visibilitychange", visibility);
      };
    } else {
      this.detach = () => {};
    }
  }

  private isContextClosed(): boolean {
    return (this.context as { state?: AudioContextState }).state === "closed";
  }

  private initEffects(workletReady: boolean): void {
    const ctx = this.context;
    const createWorkletNode = this.createWorkletNodeFn;
    const fxCtx: FxAudioContext = {
      get sampleRate() { return ctx.sampleRate; },
      get currentTime() { return ctx.currentTime; },
      createGain: () => ctx.createGain(),
      createDelay: (max) => ctx.createDelay(max),
      createOscillator: () => ctx.createOscillator(),
      createConvolver: () => ctx.createConvolver(),
      createBuffer: (ch, len, sr) => ctx.createBuffer(ch, len, sr),
      createChannelSplitter: (n) => ctx.createChannelSplitter(n),
      createChannelMerger: (n) => ctx.createChannelMerger(n),
      createPeriodicWave: (r, im) => ctx.createPeriodicWave(r, im),
      createWaveShaper: () => ctx.createWaveShaper(),
      ...(workletReady ? { createWorkletNode: (name: string, opts?: AudioWorkletNodeOptions) => createWorkletNode(ctx, name, opts) } : {}),
    };
    this.fxCtx = fxCtx;

    if (this.sounds.some((s) => s && (s.effects & SE_REVERB) !== 0)) {
      this.reverbImpulse = createReverbImpulse(fxCtx);
    }

    this.sounds.forEach((s, i) => {
      if (!s) return void (this.gains[i] = null);
      const gain = ctx.createGain();
      gain.gain.value = s.volume;
      const pan = ctx.createStereoPanner();
      pan.pan.value = s.pan;
      gain.connect(pan).connect(this.master);
      this.gains[i] = gain;
    });
  }

  /**
   * Fetches and decodes non-MIDI sounds of a pack found under `baseUrl`.
   * `.mid` sounds are registered for off-startup real-time AudioWorklet synthesis so the first
   * frame is never blocked on MIDI synthesis or SoundFont loading.
   *
   * Every network fetch, decode, and AudioWorklet registration is bounded so a stalled sound or
   * effect module never blocks the game from starting: stalled fetches retry once, slow healthy
   * links are waited for, failed sounds start silent with a warning naming the URL, and a failed
   * flanger worklet falls back to the feedforward comb.
   */
  static async load(sounds: (PackSound | null)[], baseUrl: string, options?: WebAudioOptions): Promise<WebAudio> {
    const audio = new WebAudio(sounds, options);
    const hasFlanger = sounds.some((s) => s && (s.effects & SE_FLANGER) !== 0);

    const loadFlangerWorklet = async (): Promise<boolean> => {
      if (!hasFlanger || !audio.context.audioWorklet || audio.closed || audio.isContextClosed()) {
        return false;
      }
      const workletUrl = options?.flangerWorkletUrl ?? "./audio-fx/flanger-worklet.js";
      try {
        await raceWithTimeout(
          invokeSafe(() => audio.context.audioWorklet.addModule(workletUrl)),
          audio.flangerWorkletTimeoutMs,
          `Flanger AudioWorklet (${workletUrl}) registration timed out after ${audio.flangerWorkletTimeoutMs}ms`,
          audio.closeController.signal,
        );
        return !audio.closed && !audio.isContextClosed();
      } catch (error) {
        if (!audio.closed) {
          console.warn(`Flanger AudioWorklet (${workletUrl}) could not be loaded; using feedforward fallback:`, error);
        }
        return false;
      }
    };

    const [workletReady] = await Promise.all([
      loadFlangerWorklet(),
      Promise.all(
        sounds.map(async (s, i) => {
          if (!s?.file || audio.closed || audio.isContextClosed()) return;
          const url = `${baseUrl}sounds/${encodeURIComponent(s.file)}`;
          if (/\.midi?$/i.test(s.file)) {
            audio.midiUrls[i] = url;
            audio.hasMidi = true;
            return;
          }
          if (!/\.(wav|mp3|ogg)$/i.test(s.file)) return;
          try {
            const bytes = await fetchBytesWithRetry(
              url,
              audio.fetchFn,
              audio.soundStallTimeoutMs,
              audio.soundMinBytesPerSec,
              audio.soundMaxRetries,
              audio.closeController.signal,
            );
            if (audio.closed || audio.isContextClosed()) return;
            const arrayBuffer =
              bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
                ? (bytes.buffer as ArrayBuffer)
                : bytes.slice().buffer;
            const decoded = await raceWithTimeout(
              invokeSafe(() => audio.context.decodeAudioData(arrayBuffer)),
              audio.soundDecodeTimeoutMs,
              `Sound decode timed out after ${audio.soundDecodeTimeoutMs}ms`,
              audio.closeController.signal,
            );
            if (audio.closed || audio.isContextClosed()) return;
            audio.buffers[i] = decoded;
          } catch (error) {
            if (!audio.closed) {
              console.warn(`Sound ${s.name} (${url}) could not be loaded:`, error);
              audio.warned.add(i);
            }
          }
        }),
      ),
    ]);

    audio.initEffects(workletReady);

    // Schedule background MIDI SoundFont + small `.mid` prefetch after the first frame paints.
    if (audio.hasMidi && !audio.closed && typeof requestAnimationFrame === "function") {
      audio.prefetchRaf = requestAnimationFrame(() => {
        audio.prefetchRaf = 0;
        audio.startMidiPrefetch();
      });
    }
    return audio;
  }

  /**
   * True while the game has played a MIDI sound whose SoundFont, worklet, or `.mid` bytes (or
   * first fallback stream chunk) are still loading (bounded by `midiHoldTimeoutMs`, after which
   * gameplay resumes and the MIDI starts as soon as ready). Also starts post-first-frame prefetch
   * of MIDI assets on first call.
   */
  isWaiting(): boolean {
    if (this.closed) return false;
    if (this.hasMidi && !this.midiPrefetchStarted) {
      this.startMidiPrefetch();
    }
    const now = this.nowFn();
    let waiting = false;
    for (const list of this.pendingMidi) {
      if (!list || list.length === 0) continue;
      for (const p of list) {
        if (p.cancelled || !p.hold) continue;
        if (now - p.startedAt >= this.midiHoldTimeoutMs) {
          // Hold limit reached: release the frame loop; the MIDI still starts once ready unless it fails/stops.
          p.hold = false;
          continue;
        }
        waiting = true;
      }
    }
    return waiting;
  }

  private startMidiPrefetch(): void {
    if (this.midiPrefetchStarted || this.closed || this.isContextClosed() || !this.hasMidi) return;
    this.midiPrefetchStarted = true;
    void this.ensureMidiEngine().then((mode) => {
      if (this.closed || this.isContextClosed() || mode === "failed") return;
      // Prefetch and parse all `.mid` files (a few KB each) in pack order so subsequent room
      // transitions start playing immediately with zero fetch delay.
      for (let i = 0; i < this.midiUrls.length; i++) {
        if (this.midiUrls[i] && !this.midiParsed[i] && !this.midiParsePromises[i] && !this.midiFailed.has(i)) {
          void this.ensureMidiParsed(i);
        }
      }
    });
  }

  private ensureMidiEngine(): Promise<MidiMode> {
    if (this.closed || this.isContextClosed()) return Promise.resolve("failed");
    if (this.midiMode !== "uninit") return Promise.resolve(this.midiMode);
    if (this.midiEnginePromise) return this.midiEnginePromise;

    this.midiEnginePromise = (async (): Promise<MidiMode> => {
      const sfPromise = fetchSoundFontBytes(
        this.soundfontUrl,
        this.fetchFn,
        this.midiStallTimeoutMs,
        this.midiMinBytesPerSec,
        this.midiMaxRetries,
        this.useDefaultFetch,
        this.closeController.signal,
      );
      // Observe rejections early so returning before awaiting sfPromise (e.g. on close) never rejects unhandled.
      sfPromise.catch(() => {});

      try {
        const workletAvailable = Boolean(this.context.audioWorklet) && !this.isContextClosed();

        if (workletAvailable) {
          const moduleAbort = new AbortController();
          const onCloseAbort = () => moduleAbort.abort(this.closeController.signal.reason);
          this.closeController.signal.addEventListener("abort", onCloseAbort, { once: true });

          const registerWorklet = async (): Promise<boolean> => {
            const workletScript = createMidiWorkletScript();
            let blobUrl: string | null = null;
            try {
              const target =
                typeof Blob === "function" && typeof URL?.createObjectURL === "function"
                  ? (blobUrl = URL.createObjectURL(new Blob([workletScript], { type: "text/javascript" })))
                  : workletScript;
              await raceWithTimeout(
                invokeSafe(() => this.context.audioWorklet.addModule(target)),
                this.midiWorkletTimeoutMs,
                `MIDI AudioWorklet registration timed out after ${this.midiWorkletTimeoutMs}ms`,
                moduleAbort.signal,
              );
              return !this.closed && !this.isContextClosed();
            } catch (error) {
              if (!this.closed && !moduleAbort.signal.aborted) {
                console.warn("MIDI AudioWorklet could not be registered; using fallback renderer:", error);
              }
              return false;
            } finally {
              if (blobUrl) URL.revokeObjectURL(blobUrl);
            }
          };

          let moduleLoaded = false;
          let sfBytes: Uint8Array;
          try {
            [moduleLoaded, sfBytes] = await Promise.all([registerWorklet(), sfPromise]);
          } finally {
            moduleAbort.abort(new AudioFetchError("Worklet registration cancelled", false));
            this.closeController.signal.removeEventListener("abort", onCloseAbort);
          }

          if (this.closed || this.isContextClosed()) return "failed";
          this.sfBytes = sfBytes;

          if (moduleLoaded) {
            try {
              await new Promise<void>((resolve, reject) => {
                const bankNode = this.createWorkletNodeFn(this.context, "gm-midi-bank");
                let settled = false;
                let timer: ReturnType<typeof setTimeout> | null = null;
                const finish = (err?: unknown) => {
                  if (settled) return;
                  settled = true;
                  if (timer !== null) {
                    clearTimeout(timer);
                    timer = null;
                  }
                  this.closeHooks.delete(onClose);
                  bankNode.port.onmessage = null;
                  if ("onprocessorerror" in bankNode) {
                    (bankNode as { onprocessorerror: ((ev: Event) => void) | null }).onprocessorerror = null;
                  }
                  try {
                    bankNode.disconnect();
                  } catch {
                    // Already disconnected
                  }
                  if (err !== undefined) reject(err);
                  else resolve();
                };
                const onClose = () => finish();
                this.closeHooks.add(onClose);
                if (this.midiInitTimeoutMs > 0 && Number.isFinite(this.midiInitTimeoutMs)) {
                  timer = setTimeout(() => {
                    finish(new Error(`MIDI AudioWorklet init timed out after ${this.midiInitTimeoutMs}ms`));
                  }, this.midiInitTimeoutMs);
                }
                bankNode.port.onmessage = (ev) => {
                  if (ev.data?.type === "ready") finish();
                  else finish(new Error(ev.data?.message ?? "SoundFont parse failed in AudioWorklet"));
                };
                if ("onprocessorerror" in bankNode) {
                  (bankNode as { onprocessorerror: ((ev: Event) => void) | null }).onprocessorerror = () => {
                    finish(new Error("MIDI AudioWorklet processor error during SoundFont init"));
                  };
                }
                try {
                  const copy = sfBytes.slice().buffer;
                  bankNode.port.postMessage({ type: "loadSf2", buffer: copy }, [copy]);
                } catch (err) {
                  finish(err);
                }
              });
              if (this.closed || this.isContextClosed()) return "failed";
              this.midiMode = "worklet";
              return "worklet";
            } catch (error) {
              if (!this.closed) {
                console.warn("MIDI AudioWorklet SoundFont init failed; using fallback renderer:", error);
              }
            }
          }
        } else {
          const sfBytes = await sfPromise;
          if (this.closed || this.isContextClosed()) return "failed";
          this.sfBytes = sfBytes;
        }

        // Fallback path when AudioWorklet is unavailable or failed: try Worker once, then main-thread PCM.
        return await this.initFallbackEngine();
      } catch (error) {
        if (!this.closed) {
          console.warn(`MIDI SoundFont (${this.soundfontUrl}) could not be loaded:`, error);
        }
        this.midiMode = "failed";
        return "failed";
      }
    })();

    return this.midiEnginePromise;
  }

  private async initFallbackEngine(): Promise<MidiMode> {
    if (this.closed || this.isContextClosed() || !this.sfBytes) {
      this.midiMode = "failed";
      return "failed";
    }
    if (this.createWorkerFn && !this.midiWorker) {
      try {
        await this.initFallbackWorker(this.sfBytes);
      } catch (error) {
        if (!this.closed) {
          console.warn("MIDI Worker fallback failed; using on-demand PCM fallback:", error);
        }
        this.terminateWorker();
      }
    }
    if (this.closed || this.isContextClosed()) return "failed";
    if (!this.midiWorker) {
      // Main-thread fallback is the final route: validate SoundFont parse once now so corrupt
      // SoundFonts settle to `"failed"` immediately instead of failing on every subsequent play.
      try {
        getParsedSoundFont(this.sfBytes);
      } catch (error) {
        if (!this.closed) {
          console.warn(`MIDI SoundFont (${this.soundfontUrl}) could not be parsed:`, error);
        }
        this.midiMode = "failed";
        return "failed";
      }
    }
    this.midiMode = "fallback";
    return "fallback";
  }

  private fallbackFromWorklet(): Promise<boolean> {
    if (this.closed || this.isContextClosed() || !this.sfBytes) {
      this.midiMode = "failed";
      return Promise.resolve(false);
    }
    if (this.midiMode === "fallback") return Promise.resolve(true);
    if (this.midiMode === "failed") return Promise.resolve(false);
    if (this.midiFallbackPromise) return this.midiFallbackPromise;
    this.midiFallbackPromise = this.initFallbackEngine().then((mode) => mode === "fallback");
    return this.midiFallbackPromise;
  }

  private terminateWorker(): void {
    const worker = this.midiWorker;
    if (!worker) return;
    this.midiWorker = null;
    worker.onmessage = null;
    worker.onerror = null;
    if ("onmessageerror" in worker) {
      (worker as { onmessageerror: ((ev: MessageEvent) => void) | null }).onmessageerror = null;
    }
    try {
      worker.terminate();
    } catch {
      // Already terminated
    }
  }

  private retireBrokenWorker(reason: string, alreadyWarned = false): void {
    if (!alreadyWarned && !this.closed) {
      console.warn(`MIDI Worker failed (${reason}); falling back to main-thread PCM renderer`);
    }
    this.terminateWorker();
    this.failAllStreamJobs(reason);
  }

  private initFallbackWorker(sfBytes: Uint8Array): Promise<void> {
    const worker = this.createWorkerFn!(createMidiWorkerScript());
    this.midiWorker = worker;
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const cleanup = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        this.closeHooks.delete(onClose);
      };
      const finish = (err?: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        worker.onmessage = null;
        worker.onerror = null;
        if ("onmessageerror" in worker) {
          (worker as { onmessageerror: ((ev: MessageEvent) => void) | null }).onmessageerror = null;
        }
        if (err !== undefined) reject(err);
        else resolve();
      };
      const onClose = () => finish();
      this.closeHooks.add(onClose);
      if (this.midiInitTimeoutMs > 0 && Number.isFinite(this.midiInitTimeoutMs)) {
        timer = setTimeout(() => {
          finish(new Error(`MIDI Worker init timed out after ${this.midiInitTimeoutMs}ms`));
        }, this.midiInitTimeoutMs);
      }
      worker.onerror = (err) => {
        finish(err ?? new Error("MIDI Worker error during init"));
      };
      if ("onmessageerror" in worker) {
        (worker as { onmessageerror: ((ev: MessageEvent) => void) | null }).onmessageerror = () => {
          finish(new Error("MIDI Worker message deserialization error during init"));
        };
      }
      worker.onmessage = (ev) => {
        const msg = ev.data;
        if (!msg || settled) return;
        if (msg.type === "sf2Ready") {
          settled = true;
          cleanup();
          worker.onmessage = (e) => this.handleWorkerMessage(e.data);
          worker.onerror = () => this.retireBrokenWorker("MIDI worker crashed");
          if ("onmessageerror" in worker) {
            (worker as { onmessageerror: ((ev: MessageEvent) => void) | null }).onmessageerror = () =>
              this.retireBrokenWorker("MIDI worker message error");
          }
          resolve();
        } else if (msg.type === "sf2Error") {
          finish(new Error(msg.message ?? "SoundFont load failed in Worker"));
        }
      };
      try {
        const copy = sfBytes.slice().buffer;
        worker.postMessage({ type: "loadSf2", buffer: copy }, [copy]);
      } catch (err) {
        finish(err);
      }
    });
  }

  private clearJobChunkTimer(job: FallbackStreamJob): void {
    if (job.chunkTimer !== null) {
      clearTimeout(job.chunkTimer);
      job.chunkTimer = null;
    }
  }

  private armJobChunkTimer(job: FallbackStreamJob): void {
    this.clearJobChunkTimer(job);
    if (job.done || job.failed || job.cancelled) return;
    if (this.midiChunkTimeoutMs > 0 && Number.isFinite(this.midiChunkTimeoutMs)) {
      job.chunkTimer = setTimeout(() => {
        job.chunkTimer = null;
        if (job.done || job.failed || job.cancelled || this.closed) return;
        const def = this.sounds[job.sound];
        const url = this.midiUrls[job.sound] ?? def?.file ?? "no data";
        const stage = job.firstChunkSettled ? `chunk ${job.chunks.length}` : "first chunk";
        const reason = `MIDI sound ${def?.name ?? job.sound} (${url}) Worker timed out waiting for ${stage} after ${this.midiChunkTimeoutMs}ms`;
        console.warn(`${reason}; trying main-thread PCM fallback`);
        this.retireBrokenWorker(reason, true);
      }, this.midiChunkTimeoutMs);
    }
  }

  private handleWorkerMessage(msg: {
    type: string;
    id?: number;
    chunkIndex?: number;
    startFrame?: number;
    frameCount?: number;
    totalFrames?: number;
    loopFrames?: number;
    sampleRate?: number;
    loop?: boolean;
    done?: boolean;
    left?: ArrayBuffer;
    right?: ArrayBuffer;
    message?: string;
  }): void {
    if (!msg || msg.id === undefined) return;
    const job = this.midiStreamJobsById.get(msg.id);
    if (!job || job.cancelled || job.failed || job.done) return;

    if (this.closed || this.isContextClosed()) {
      this.finishStreamJobError(job, null);
      return;
    }

    if (msg.type === "streamError") {
      const def = this.sounds[job.sound];
      const url = this.midiUrls[job.sound] ?? def?.file ?? "no data";
      console.warn(`MIDI sound ${def?.name ?? job.sound} (${url}) worker stream failed:`, msg.message);
      this.finishStreamJobError(job, msg.message ?? "Worker stream error");
      return;
    }

    if (msg.type !== "streamChunk" || !msg.left || !msg.right || !msg.sampleRate) {
      return;
    }

    const left = new Float32Array(msg.left);
    const right = new Float32Array(msg.right);
    job.sampleRate = msg.sampleRate;
    job.totalFrames = msg.totalFrames ?? job.totalFrames;
    job.loopFrames = msg.loopFrames ?? job.loopFrames;
    job.chunks.push({
      startFrame: msg.startFrame ?? 0,
      left,
      right,
    });

    if (msg.done) {
      this.clearJobChunkTimer(job);
      try {
        const total = Math.max(1, job.totalFrames);
        const buf = this.context.createBuffer(2, total, job.sampleRate);
        const ch0 = buf.getChannelData(0);
        const ch1 = buf.getChannelData(1);
        for (const chunk of job.chunks) {
          ch0.set(chunk.left, chunk.startFrame);
          ch1.set(chunk.right, chunk.startFrame);
        }
        job.buffer = buf;
        job.chunks.length = 0;
        job.done = true;
        if (job.loop) {
          const range: MidiLoopRange = {
            start: job.loopFrames / job.sampleRate,
            end: (job.loopFrames * 2) / job.sampleRate,
          };
          job.loopRange = range;
          this.midiLoopBuffers[job.sound] = buf;
          this.midiLoopRanges[job.sound] = range;
        } else {
          this.midiOneShotBuffers[job.sound] = buf;
        }
      } catch (err) {
        if (!this.closed) {
          const def = this.sounds[job.sound];
          const url = this.midiUrls[job.sound] ?? def?.file ?? "no data";
          console.warn(`MIDI sound ${def?.name ?? job.sound} (${url}) buffer assembly failed:`, err);
        }
        this.finishStreamJobError(job, String(err));
        return;
      }

      this.midiStreamJobs.delete(job.key);
      this.midiStreamJobsById.delete(job.id);
      if (!job.firstChunkSettled) {
        job.firstChunkSettled = true;
        job.resolveFirstChunk(true);
      }
      for (const listener of [...job.listeners]) listener.onComplete();
      job.listeners.clear();
      return;
    }

    if (!job.firstChunkSettled) {
      job.firstChunkSettled = true;
      job.resolveFirstChunk(true);
    }
    this.armJobChunkTimer(job);
    for (const listener of [...job.listeners]) listener.onChunk();
  }

  private finishStreamJobError(job: FallbackStreamJob, _reason: string | null): void {
    if (job.done || job.failed || job.cancelled) return;
    this.clearJobChunkTimer(job);
    job.failed = true;
    job.chunks.length = 0;
    this.midiStreamJobs.delete(job.key);
    this.midiStreamJobsById.delete(job.id);
    if (!job.firstChunkSettled) {
      job.firstChunkSettled = true;
      job.resolveFirstChunk(false);
    }
    for (const listener of [...job.listeners]) listener.onError();
    job.listeners.clear();
  }

  private cancelStreamJob(job: FallbackStreamJob): void {
    if (job.done || job.failed || job.cancelled) return;
    this.clearJobChunkTimer(job);
    job.cancelled = true;
    job.chunks.length = 0;
    this.midiStreamJobs.delete(job.key);
    this.midiStreamJobsById.delete(job.id);
    if (!job.firstChunkSettled) {
      job.firstChunkSettled = true;
      job.resolveFirstChunk(false);
    }
    if (this.midiWorker) {
      try {
        this.midiWorker.postMessage({ type: "streamCancel", id: job.id });
      } catch {
        // Worker already terminated
      }
    }
    job.listeners.clear();
  }

  private failAllStreamJobs(reason: string): void {
    for (const job of [...this.midiStreamJobsById.values()]) {
      this.finishStreamJobError(job, reason);
    }
  }

  private getOrStartFallbackStream(sound: number, parsed: ParsedMidi, loop: boolean): FallbackStreamJob {
    const key = `${sound}:${loop ? 1 : 0}`;
    const existing = this.midiStreamJobs.get(key);
    if (existing && !existing.cancelled && !existing.failed) {
      return existing;
    }
    const id = this.midiWorkerNextId++;
    let resolveFirstChunk!: (ok: boolean) => void;
    const firstChunkReady = new Promise<boolean>((resolve) => {
      resolveFirstChunk = resolve;
    });
    const job: FallbackStreamJob = {
      id,
      key,
      sound,
      loop,
      sampleRate: this.context.sampleRate,
      totalFrames: 0,
      loopFrames: 0,
      chunks: [],
      done: false,
      failed: false,
      cancelled: false,
      buffer: null,
      loopRange: undefined,
      firstChunkReady,
      resolveFirstChunk,
      firstChunkSettled: false,
      pendingCount: 0,
      chunkTimer: null,
      listeners: new Set(),
    };
    this.midiStreamJobs.set(key, job);
    this.midiStreamJobsById.set(id, job);
    this.armJobChunkTimer(job);
    try {
      this.midiWorker!.postMessage({
        type: "streamStart",
        id,
        midi: parsed,
        sampleRate: this.context.sampleRate,
        loop,
        tailSec: MIDI_TAIL_SEC,
      });
    } catch (err) {
      if (!this.closed) {
        const def = this.sounds[sound];
        const url = this.midiUrls[sound] ?? def?.file ?? "no data";
        console.warn(`MIDI sound ${def?.name ?? sound} (${url}) Worker streamStart failed:`, err);
      }
      this.finishStreamJobError(job, String(err));
    }
    return job;
  }

  private ensureMidiParsed(sound: number): Promise<ParsedMidi | null> {
    if (this.closed || this.isContextClosed()) return Promise.resolve(null);
    if (this.midiParsed[sound]) return Promise.resolve(this.midiParsed[sound]);
    if (this.midiFailed.has(sound)) return Promise.resolve(null);
    if (this.midiParsePromises[sound]) return this.midiParsePromises[sound]!;

    const url = this.midiUrls[sound];
    if (!url) return Promise.resolve(null);
    const def = this.sounds[sound];

    const promise = (async (): Promise<ParsedMidi | null> => {
      try {
        const bytes = await fetchBytesWithRetry(
          url,
          this.fetchFn,
          this.midiStallTimeoutMs,
          this.midiMinBytesPerSec,
          this.midiMaxRetries,
          this.closeController.signal,
        );
        if (this.closed || this.isContextClosed()) return null;
        const parsed = parseMidi(bytes);
        this.midiParsed[sound] = parsed;
        return parsed;
      } catch (error) {
        if (!this.closed) {
          console.warn(`MIDI sound ${def?.name ?? sound} (${url}) could not be loaded:`, error);
          this.midiFailed.add(sound);
          this.warned.add(sound);
        }
        return null;
      }
    })();

    this.midiParsePromises[sound] = promise;
    return promise;
  }

  private renderMidiFallbackSync(sound: number, parsed: ParsedMidi, loop: boolean): AudioBuffer | null {
    if (this.closed || this.isContextClosed() || !this.sfBytes) return null;
    if (this.midiMode === "failed" || this.midiFailed.has(sound)) return null;
    if (loop && this.midiLoopBuffers[sound]) return this.midiLoopBuffers[sound];
    if (!loop && this.midiOneShotBuffers[sound]) return this.midiOneShotBuffers[sound];
    let sf: SoundFont;
    try {
      sf = getParsedSoundFont(this.sfBytes);
    } catch (error) {
      if (!this.closed) {
        console.warn(`MIDI SoundFont (${this.soundfontUrl}) could not be parsed:`, error);
      }
      this.midiMode = "failed";
      return null;
    }
    try {
      if (loop) {
        const loopPcm = renderMidiLoopToPcm(parsed, sf, this.context.sampleRate);
        if (this.closed || this.isContextClosed()) return null;
        const buf = this.context.createBuffer(2, loopPcm.left.length, loopPcm.sampleRate);
        buf.getChannelData(0).set(loopPcm.left);
        buf.getChannelData(1).set(loopPcm.right);
        this.midiLoopBuffers[sound] = buf;
        this.midiLoopRanges[sound] = {
          start: loopPcm.loopStartFrame / loopPcm.sampleRate,
          end: loopPcm.loopEndFrame / loopPcm.sampleRate,
        };
        return buf;
      }
      // One-shot renders 1 pass + MIDI_TAIL_SEC (2.0 s) so samples match the AudioWorklet identically.
      const pcm = renderMidiToPcm(parsed, sf, this.context.sampleRate, MIDI_TAIL_SEC, 1);
      if (this.closed || this.isContextClosed()) return null;
      const buf = this.context.createBuffer(2, pcm.left.length, pcm.sampleRate);
      buf.getChannelData(0).set(pcm.left);
      buf.getChannelData(1).set(pcm.right);
      this.midiOneShotBuffers[sound] = buf;
      return buf;
    } catch (error) {
      if (!this.closed) {
        const def = this.sounds[sound];
        const url = this.midiUrls[sound] ?? def?.file ?? "no data";
        console.warn(`MIDI sound ${def?.name ?? sound} (${url}) PCM fallback failed:`, error);
        this.midiFailed.add(sound);
        this.warned.add(sound);
      }
      return null;
    }
  }

  /** Hooks audio actions into a presentation queue so sounds after `sleep` fire at the right time. */
  setDefer(fn: ((action: () => void) => boolean) | null): void {
    if (this.closed) return;
    this.defer = fn;
  }

  play(sound: number, loop: boolean): void {
    if (this.closed || this.isContextClosed()) return;
    if (
      this.defer?.(() => {
        this.pendingPlay.delete(sound);
        this.playNow(sound, loop);
      })
    ) {
      this.pendingPlay.add(sound);
      return;
    }
    this.playNow(sound, loop);
  }

  private playNow(sound: number, loop: boolean): void {
    if (this.closed || this.isContextClosed()) return;
    const def = this.sounds[sound];
    if (!def) return;
    if (def.kind === KIND_BACKGROUND) {
      this.sounds.forEach((s, i) => s?.kind === KIND_BACKGROUND && this.stopNow(i));
    } else if (loop) {
      // Looping a sound that already loops restarts it instead of stacking a second copy.
      this.stopNow(sound);
    }

    if (this.midiUrls[sound]) {
      this.playMidiNow(sound, loop);
      return;
    }

    const buffer = this.buffers[sound];
    if (!buffer) {
      if (!this.warned.has(sound)) {
        this.warned.add(sound);
        console.warn(`Sound ${def.name} (${def.file ?? "no data"}) is in a format this port cannot play yet`);
      }
      return;
    }
    this.startBufferVoice(sound, buffer, loop, undefined, undefined);
  }

  private playMidiNow(sound: number, loop: boolean): void {
    const def = this.sounds[sound];
    if (!def || this.closed || this.isContextClosed()) return;
    if (this.midiMode === "failed" || this.midiFailed.has(sound)) {
      if (!this.warned.has(sound)) {
        this.warned.add(sound);
        console.warn(`Sound ${def.name} (${this.midiUrls[sound] ?? def.file ?? "no data"}) could not be played`);
      }
      return;
    }

    // Fast path: engine and parsed MIDI (or cached fallback buffer) are ready -> zero hold.
    const parsedReady = this.midiParsed[sound];
    if (this.midiMode === "worklet" && parsedReady) {
      if (this.startMidiWorkletVoice(sound, parsedReady, loop)) return;
      if (this.closed || this.isContextClosed()) return;
      // Worklet voice creation failed; fall through to the pending path to try fallback once.
    }
    if (this.midiMode === "fallback") {
      const cached = loop ? this.midiLoopBuffers[sound] : this.midiOneShotBuffers[sound];
      if (cached) {
        this.startBufferVoice(sound, cached, loop, loop ? this.midiLoopRanges[sound] : undefined, undefined);
        return;
      }
    }

    // Pending path: hold gameplay via `isWaiting()` until setup + first audio are ready
    // (or until `midiHoldTimeoutMs` expires), then start immediately unless stopped or failed.
    const pending: PendingMidiPlay = {
      sound,
      loop,
      cancelled: false,
      startedAt: this.nowFn(),
      hold: true,
    };
    const list = this.pendingMidi[sound]!;
    list.push(pending);

    const removePending = () => {
      pending.hold = false;
      pending.onCancel = undefined;
      const at = list.indexOf(pending);
      if (at >= 0) list.splice(at, 1);
    };

    void (async () => {
      try {
        const [mode, parsed] = await Promise.all([this.ensureMidiEngine(), this.ensureMidiParsed(sound)]);
        if (pending.cancelled || this.closed || this.isContextClosed()) return;
        if (mode === "failed" || !parsed) {
          if (!this.warned.has(sound)) {
            this.warned.add(sound);
            console.warn(`Sound ${def.name} (${this.midiUrls[sound] ?? def.file ?? "no data"}) could not be played`);
          }
          return;
        }
        if (mode === "worklet") {
          if (this.startMidiWorkletVoice(sound, parsed, loop)) {
            removePending();
            return;
          }
          if (pending.cancelled || this.closed || this.isContextClosed()) return;
          const recovered = await this.fallbackFromWorklet();
          if (pending.cancelled || this.closed || this.isContextClosed() || !recovered) return;
        }

        // Fallback mode: check cache first, then stream from Worker, or render on main thread.
        const cached = loop ? this.midiLoopBuffers[sound] : this.midiOneShotBuffers[sound];
        if (cached) {
          removePending();
          this.startBufferVoice(sound, cached, loop, loop ? this.midiLoopRanges[sound] : undefined, undefined);
          return;
        }

        if (this.midiWorker) {
          const job = this.getOrStartFallbackStream(sound, parsed, loop);
          job.pendingCount++;
          let released = false;
          const releaseWaiter = () => {
            if (released) return;
            released = true;
            job.pendingCount = Math.max(0, job.pendingCount - 1);
            if (!job.done && !job.failed && !job.cancelled && job.pendingCount === 0 && job.listeners.size === 0) {
              this.cancelStreamJob(job);
            }
          };
          pending.onCancel = releaseWaiter;
          let ok = false;
          try {
            ok = await job.firstChunkReady;
          } finally {
            pending.onCancel = undefined;
            if (!released) {
              released = true;
              job.pendingCount = Math.max(0, job.pendingCount - 1);
            }
          }
          if (pending.cancelled || this.closed || this.isContextClosed()) {
            if (!job.done && !job.failed && !job.cancelled && job.pendingCount === 0 && job.listeners.size === 0) {
              this.cancelStreamJob(job);
            }
            return;
          }
          if (ok) {
            removePending();
            this.startMidiFallbackStreamVoice(sound, job, loop);
            return;
          }
        }

        const buf = this.renderMidiFallbackSync(sound, parsed, loop);
        if (pending.cancelled || this.closed || this.isContextClosed() || !buf) return;
        removePending();
        this.startBufferVoice(sound, buf, loop, loop ? this.midiLoopRanges[sound] : undefined, undefined);
      } catch (error) {
        if (!this.closed) {
          console.warn(`MIDI sound ${def.name} (${this.midiUrls[sound] ?? def.file ?? "no data"}) playback failed:`, error);
        }
      } finally {
        // Any failed, aborted, or cancelled setup always settles `pendingMidi` cleanly.
        removePending();
      }
    })();
  }

  private startMidiWorkletVoice(sound: number, parsed: ParsedMidi, loop: boolean): boolean {
    const def = this.sounds[sound];
    const dest = this.gains[sound];
    if (!def || !dest || this.closed || this.isContextClosed()) return false;

    let node: AudioWorkletNode;
    try {
      node = this.createWorkletNodeFn(this.context, "gm-midi-voice", {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          midi: parsed,
          loop,
          tailSec: MIDI_TAIL_SEC,
        },
      });
    } catch (error) {
      if (!this.closed && !this.isContextClosed()) {
        const url = this.midiUrls[sound] ?? def.file ?? "no data";
        console.warn(`MIDI AudioWorklet voice creation failed for ${def.name} (${url}); trying fallback renderer:`, error);
      }
      return false;
    }

    const startTime = this.context.currentTime;
    const duration = loop
      ? 0
      : Math.max(1, Math.ceil((Math.max(0.01, parsed.duration) + MIDI_TAIL_SEC) * this.context.sampleRate)) /
        this.context.sampleRate;
    const effects = def.effects & 31;
    let route: VoiceEffectRoute | null = null;
    if (effects !== 0 && this.fxCtx) {
      try {
        route = createVoiceEffectRoute(this.fxCtx, effects, this.reverbImpulse, node, dest, loop, startTime, duration);
      } catch (error) {
        if (!this.closed) {
          console.warn(`Sound ${def.name} effect chain failed; falling back to dry output:`, error);
        }
        route = null;
      }
    }
    try {
      if (!route) {
        node.connect(dest);
      }
    } catch (error) {
      if (!this.closed && !this.isContextClosed()) {
        const url = this.midiUrls[sound] ?? def.file ?? "no data";
        console.warn(`MIDI AudioWorklet voice connection failed for ${def.name} (${url}); trying fallback renderer:`, error);
      }
      route?.stop();
      try {
        node.port.postMessage("stop");
      } catch {
        // Already closed
      }
      try {
        node.disconnect();
      } catch {
        // Already disconnected
      }
      return false;
    }

    let stopped = false;
    const voices = this.voices[sound]!;
    const voice: Voice = {
      loop,
      route,
      stop() {
        if (stopped) return;
        stopped = true;
        node.port.onmessage = null;
        if ("onprocessorerror" in node) {
          (node as { onprocessorerror: ((ev: Event) => void) | null }).onprocessorerror = null;
        }
        try {
          node.port.postMessage("stop");
        } catch {
          // Already closed
        }
        route?.stop();
        try {
          node.disconnect();
        } catch {
          // Already disconnected
        }
      },
    };
    const endVoice = () => {
      const at = voices.indexOf(voice);
      if (at >= 0) voices.splice(at, 1);
      voice.stop();
    };
    voices.push(voice);
    node.port.onmessage = (ev) => {
      if (ev.data?.type === "ended") {
        endVoice();
      } else if (ev.data?.type === "error") {
        if (!this.closed) {
          const url = this.midiUrls[sound] ?? def.file ?? "no data";
          console.warn(`MIDI AudioWorklet voice error for ${def.name} (${url}):`, ev.data?.message);
        }
        endVoice();
      }
    };
    if ("onprocessorerror" in node) {
      (node as { onprocessorerror: ((ev: Event) => void) | null }).onprocessorerror = () => {
        if (!this.closed) {
          const url = this.midiUrls[sound] ?? def.file ?? "no data";
          console.warn(`MIDI AudioWorklet processor error for ${def.name} (${url})`);
        }
        endVoice();
      };
    }
    return true;
  }

  private startMidiFallbackStreamVoice(sound: number, job: FallbackStreamJob, loop: boolean): void {
    const def = this.sounds[sound];
    const dest = this.gains[sound];
    if (!def || !dest || this.closed || this.isContextClosed()) return;

    // Short MIDI (or already completed stream): play directly from the assembled AudioBuffer with zero seams.
    if (job.done && job.buffer) {
      this.startBufferVoice(sound, job.buffer, loop, loop ? job.loopRange : undefined, undefined);
      return;
    }

    let voiceGain: GainNode;
    let route: VoiceEffectRoute | null = null;
    const sr = job.sampleRate;
    const isRunning = () => (this.context as { state?: AudioContextState }).state === "running";
    let t0 = isRunning() ? this.context.currentTime + FALLBACK_START_LEAD_SEC : this.context.currentTime;
    const totalDurationSec = loop ? 0 : job.totalFrames / sr;
    const effects = def.effects & 31;

    try {
      voiceGain = this.context.createGain();
      voiceGain.gain.value = 1;
      if (effects !== 0 && this.fxCtx) {
        try {
          route = createVoiceEffectRoute(this.fxCtx, effects, this.reverbImpulse, voiceGain, dest, loop, t0, totalDurationSec);
        } catch (error) {
          if (!this.closed) {
            console.warn(`Sound ${def.name} effect chain failed; falling back to dry output:`, error);
          }
          route = null;
        }
      }
      if (!route) {
        voiceGain.connect(dest);
      }
    } catch {
      return;
    }

    const voices = this.voices[sound]!;
    const activeSources = new Set<AudioBufferSourceNode>();
    let nextChunkIndex = 0;
    let scheduledFrames = 0;
    let tailScheduled = false;
    let stopped = false;

    const finishVoice = () => {
      const at = voices.indexOf(voice);
      if (at >= 0) voices.splice(at, 1);
      voice.stop();
    };

    const scheduleFullBufferTail = (
      buf: AudioBuffer,
      totalFrames: number,
      loopRange: MidiLoopRange | undefined,
      loopFrames: number,
    ): boolean => {
      tailScheduled = true;
      if (!loop && scheduledFrames >= totalFrames) {
        if (activeSources.size === 0) finishVoice();
        return true;
      }
      try {
        const src = this.context.createBufferSource();
        src.buffer = buf;
        src.loop = loop;
        if (loop && loopRange) {
          src.loopStart = loopRange.start;
          src.loopEnd = loopRange.end;
        }
        src.connect(voiceGain);
        const offsetFrames =
          loop && scheduledFrames >= totalFrames ? loopFrames : Math.min(scheduledFrames, totalFrames);
        const nominalWhen = t0 + Math.min(scheduledFrames, totalFrames) / sr;
        const when = Math.max(nominalWhen, this.context.currentTime);
        if (
          route &&
          !loop &&
          when > nominalWhen &&
          route.gate.gain.cancelScheduledValues &&
          route.gate.gain.setValueAtTime
        ) {
          route.gate.gain.cancelScheduledValues(0);
          route.gate.gain.setValueAtTime(1, this.context.currentTime);
          route.gate.gain.setValueAtTime(0, when + Math.max(0, totalFrames - offsetFrames) / sr);
        }
        activeSources.add(src);
        src.onended = () => {
          activeSources.delete(src);
          try {
            src.disconnect();
          } catch {
            // Already disconnected
          }
          if (!stopped && !this.closed && !loop && activeSources.size === 0) {
            finishVoice();
          }
        };
        src.start(when, offsetFrames / sr);
        return true;
      } catch {
        return false;
      }
    };

    const scheduleAhead = () => {
      if (stopped || this.closed || this.isContextClosed()) return;

      // Once the Worker finishes assembling the full AudioBuffer, schedule one single node for
      // all remaining audio (and infinite steady-state pass-2 looping when `loop === true`).
      if (job.done && job.buffer && !tailScheduled) {
        if (!scheduleFullBufferTail(job.buffer, job.totalFrames, job.loopRange, job.loopFrames)) {
          if (activeSources.size === 0) finishVoice();
        }
        return;
      }

      // Stream individual chunks while maintaining a bounded lookahead on the audio thread.
      while (
        !job.done &&
        !job.failed &&
        nextChunkIndex < job.chunks.length &&
        (activeSources.size === 0 || t0 + scheduledFrames / sr - this.context.currentTime < FALLBACK_SCHEDULE_AHEAD_SEC)
      ) {
        const chunk = job.chunks[nextChunkIndex++]!;
        try {
          const buf = this.context.createBuffer(2, chunk.left.length, sr);
          buf.getChannelData(0).set(chunk.left);
          buf.getChannelData(1).set(chunk.right);
          const src = this.context.createBufferSource();
          src.buffer = buf;
          src.loop = false;
          src.connect(voiceGain);
          let when = t0 + scheduledFrames / sr;
          if (isRunning() && when < this.context.currentTime) {
            when = this.context.currentTime;
            t0 = when - scheduledFrames / sr;
          }
          scheduledFrames += chunk.left.length;
          activeSources.add(src);
          src.onended = () => {
            activeSources.delete(src);
            try {
              src.disconnect();
            } catch {
              // Already disconnected
            }
            if (stopped || this.closed || this.isContextClosed()) return;
            if (tailScheduled && !loop && activeSources.size === 0) {
              finishVoice();
              return;
            }
            if (job.failed && !tailScheduled && activeSources.size === 0) {
              finishVoice();
              return;
            }
            scheduleAhead();
          };
          src.start(when);
        } catch {
          if (activeSources.size === 0) finishVoice();
          return;
        }
      }
    };

    const listener: FallbackStreamListener = {
      onChunk() {
        scheduleAhead();
      },
      onComplete() {
        scheduleAhead();
      },
      onError: () => {
        if (stopped || tailScheduled) return;
        if (this.closed || this.isContextClosed()) {
          finishVoice();
          return;
        }
        // Mid-stream Worker failure or chunk timeout: try main-thread PCM fallback once to seamlessly
        // finish the sound; if that also fails, stop the voice immediately so `isPlaying` settles false.
        const parsed = this.midiParsed[sound];
        const buf = parsed ? this.renderMidiFallbackSync(sound, parsed, loop) : null;
        if (stopped || this.closed || this.isContextClosed() || !buf) {
          finishVoice();
          return;
        }
        const loopRange = loop ? this.midiLoopRanges[sound] : undefined;
        const loopFrames = loopRange ? Math.round(loopRange.start * buf.sampleRate) : 0;
        if (!scheduleFullBufferTail(buf, buf.length, loopRange, loopFrames)) {
          finishVoice();
        }
      },
    };

    const voice: Voice = {
      loop,
      route,
      stop: () => {
        if (stopped) return;
        stopped = true;
        job.listeners.delete(listener);
        if (!job.done && !job.failed && !job.cancelled && job.pendingCount === 0 && job.listeners.size === 0) {
          this.cancelStreamJob(job);
        }
        for (const src of activeSources) {
          src.onended = null;
          try {
            src.stop();
          } catch {
            // Already stopped
          }
          try {
            src.disconnect();
          } catch {
            // Already disconnected
          }
        }
        activeSources.clear();
        route?.stop();
        try {
          voiceGain.disconnect();
        } catch {
          // Already disconnected
        }
      },
    };

    voices.push(voice);
    job.listeners.add(listener);
    scheduleAhead();
  }

  private startBufferVoice(
    sound: number,
    buffer: AudioBuffer,
    loop: boolean,
    loopRange: MidiLoopRange | undefined,
    oneShotDuration: number | undefined,
  ): void {
    const def = this.sounds[sound];
    const dest = this.gains[sound];
    if (!def || !dest || this.closed || this.isContextClosed()) return;

    let source: AudioBufferSourceNode;
    let route: VoiceEffectRoute | null = null;
    const startTime = this.context.currentTime;
    const duration = !loop && oneShotDuration !== undefined ? oneShotDuration : buffer.duration;
    const effects = def.effects & 31;

    try {
      source = this.context.createBufferSource();
      source.buffer = buffer;
      source.loop = loop;
      if (loop && loopRange) {
        source.loopStart = loopRange.start;
        source.loopEnd = loopRange.end;
      }
      if (effects !== 0 && this.fxCtx) {
        try {
          route = createVoiceEffectRoute(this.fxCtx, effects, this.reverbImpulse, source, dest, loop, startTime, duration);
        } catch (error) {
          if (!this.closed) {
            console.warn(`Sound ${def.name} effect chain failed; falling back to dry output:`, error);
          }
          route = null;
        }
      }
      if (!route) {
        source.connect(dest);
      }
    } catch {
      return;
    }

    let stopped = false;
    const voices = this.voices[sound]!;
    const voice: Voice = {
      loop,
      route,
      stop() {
        if (stopped) return;
        stopped = true;
        source.onended = null;
        route?.stop();
        try {
          source.stop();
        } catch {
          // Already stopped
        }
        try {
          source.disconnect();
        } catch {
          // Already disconnected
        }
      },
    };
    voices.push(voice);
    source.onended = () => {
      const at = voices.indexOf(voice);
      if (at >= 0) voices.splice(at, 1);
      route?.stop();
    };
    try {
      if (!loop && oneShotDuration !== undefined) {
        source.start(startTime, 0, oneShotDuration);
      } else {
        source.start(startTime);
      }
    } catch {
      const at = voices.indexOf(voice);
      if (at >= 0) voices.splice(at, 1);
      voice.stop();
    }
  }

  stop(sound: number): void {
    if (this.closed) return;
    if (this.defer?.(() => this.stopNow(sound))) {
      this.pendingPlay.delete(sound);
      return;
    }
    this.stopNow(sound);
  }

  private stopNow(sound: number): void {
    const pending = this.pendingMidi[sound];
    if (pending && pending.length > 0) {
      for (const p of pending.splice(0)) {
        p.cancelled = true;
        p.hold = false;
        p.onCancel?.();
        p.onCancel = undefined;
      }
    }
    const voices = this.voices[sound];
    if (!voices) return;
    for (const v of voices.splice(0)) {
      v.stop();
    }
  }

  stopAll(): void {
    if (this.closed) return;
    if (this.defer?.(() => this.stopAllNow())) {
      this.pendingPlay.clear();
      return;
    }
    this.stopAllNow();
  }

  private stopAllNow(): void {
    this.voices.forEach((_, i) => this.stopNow(i));
  }

  isPlaying(sound: number): boolean {
    if (this.closed) return false;
    return (
      (this.voices[sound]?.length ?? 0) > 0 ||
      this.pendingPlay.has(sound) ||
      (this.pendingMidi[sound]?.length ?? 0) > 0
    );
  }

  setVolume(sound: number, volume: number): void {
    if (this.closed) return;
    if (this.defer?.(() => this.setVolumeNow(sound, volume))) return;
    this.setVolumeNow(sound, volume);
  }

  private setVolumeNow(sound: number, volume: number): void {
    if (this.closed || this.isContextClosed()) return;
    const gain = this.gains[sound];
    if (gain) gain.gain.value = Math.max(0, Math.min(1, volume));
  }

  /** Stops everything and releases the audio device. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.closeController.abort(new AudioFetchError("Closed", false));
    if (this.prefetchRaf && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.prefetchRaf);
      this.prefetchRaf = 0;
    }
    for (const hook of [...this.closeHooks]) hook();
    this.closeHooks.clear();
    this.failAllStreamJobs("Closed");
    this.terminateWorker();
    this.defer = null;
    this.pendingPlay.clear();
    this.stopAllNow();
    this.detach();
    if (!this.isContextClosed()) {
      try {
        const p = this.context.close();
        if (p && typeof p.catch === "function") void p.catch(() => {});
      } catch {
        // Already closed
      }
    }
  }
}
