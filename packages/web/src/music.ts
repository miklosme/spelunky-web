import {
  musicBaseKey,
  SPECTRUM_WINDOW,
  type MusicPort,
  type PackMusic,
  type PackMusicMeta,
} from "@cactusquid/runner";

const MODULE_EXTS = new Set([".xm", ".mod", ".it", ".s3m", ".mtm", ".umx", ".mo3"]);
const STREAM_EXTS = new Set([".mp3", ".ogg", ".wav"]);

const OPENMPT_RENDER_STEREOSEPARATION_PERCENT = 2;
const SCRIPT_BUFFER_FRAMES = 2048;
const SPECTRUM_BINS = 512;
const FFT_SIZE = SPECTRUM_BINS * 2; // 1024

// Precomputed radix-2 FFT tables (1024-point) and FMOD_DSP_FFT_WINDOW functions.
const FFT_BITREV = new Uint16Array(FFT_SIZE);
const FFT_COS = new Float32Array(SPECTRUM_BINS);
const FFT_SIN = new Float32Array(SPECTRUM_BINS);
{
  const bits = Math.round(Math.log2(FFT_SIZE));
  for (let i = 0; i < FFT_SIZE; i++) {
    let rev = 0;
    for (let b = 0; b < bits; b++) rev = (rev << 1) | ((i >> b) & 1);
    FFT_BITREV[i] = rev;
  }
  for (let k = 0; k < SPECTRUM_BINS; k++) {
    const angle = (-2 * Math.PI * k) / FFT_SIZE;
    FFT_COS[k] = Math.cos(angle);
    FFT_SIN[k] = Math.sin(angle);
  }
}

interface WindowTable {
  weights: Float32Array;
  sum: number;
}

function buildWindowTable(type: number): WindowTable {
  const weights = new Float32Array(FFT_SIZE);
  const denom = FFT_SIZE - 1;
  const twoPi = (2 * Math.PI) / denom;
  let sum = 0;
  for (let n = 0; n < FFT_SIZE; n++) {
    let w: number;
    switch (type) {
      case SPECTRUM_WINDOW.RECT:
        w = 1;
        break;
      case SPECTRUM_WINDOW.TRIANGLE:
        w = 1 - Math.abs((n - denom / 2) / (denom / 2));
        break;
      case SPECTRUM_WINDOW.HAMMING:
        w = 0.54 - 0.46 * Math.cos(twoPi * n);
        break;
      case SPECTRUM_WINDOW.HANNING:
        w = 0.5 * (1 - Math.cos(twoPi * n));
        break;
      case SPECTRUM_WINDOW.BLACKMAN:
        w = 0.42 - 0.5 * Math.cos(twoPi * n) + 0.08 * Math.cos(2 * twoPi * n);
        break;
      case SPECTRUM_WINDOW.BLACKMANHARRIS:
        w =
          0.35875 -
          0.48829 * Math.cos(twoPi * n) +
          0.14128 * Math.cos(2 * twoPi * n) -
          0.01168 * Math.cos(3 * twoPi * n);
        break;
      default:
        w = 0.54 - 0.46 * Math.cos(twoPi * n);
        break;
    }
    weights[n] = w;
    sum += w;
  }
  return { weights, sum };
}

const WINDOW_TABLES: readonly WindowTable[] = [
  buildWindowTable(SPECTRUM_WINDOW.RECT),
  buildWindowTable(SPECTRUM_WINDOW.TRIANGLE),
  buildWindowTable(SPECTRUM_WINDOW.HAMMING),
  buildWindowTable(SPECTRUM_WINDOW.HANNING),
  buildWindowTable(SPECTRUM_WINDOW.BLACKMAN),
  buildWindowTable(SPECTRUM_WINDOW.BLACKMANHARRIS),
];

/**
 * Computes a 512-bin linear magnitude spectrum in `[0, 1]` from 1024 time-domain samples
 * using the requested `FMOD_DSP_FFT_WINDOW` function and coherent-gain normalization
 * (so a full-scale 0 dBFS bin-centered sine wave maps to 1.0, matching FMOD's [0, 1] scale
 * with no temporal smoothing).
 */
export function computeWindowedSpectrum(
  samples: Float32Array,
  windowType: number,
  out: Float32Array,
  re: Float32Array,
  im: Float32Array,
): void {
  const table = WINDOW_TABLES[windowType] ?? WINDOW_TABLES[SPECTRUM_WINDOW.HAMMING]!;
  const weights = table.weights;
  for (let i = 0; i < FFT_SIZE; i++) {
    const rev = FFT_BITREV[i]!;
    re[rev] = (samples[i] ?? 0) * weights[i]!;
    im[rev] = 0;
  }
  for (let len = 2; len <= FFT_SIZE; len <<= 1) {
    const half = len >> 1;
    const step = FFT_SIZE / len;
    for (let i = 0; i < FFT_SIZE; i += len) {
      for (let k = 0; k < half; k++) {
        const tw = k * step;
        const wr = FFT_COS[tw]!;
        const wi = FFT_SIN[tw]!;
        const a = i + k;
        const b = a + half;
        const tr = wr * re[b]! - wi * im[b]!;
        const ti = wr * im[b]! + wi * re[b]!;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
      }
    }
  }
  const invSum = table.sum > 0 ? 1 / table.sum : 0;
  out[0] = clamp(Math.hypot(re[0]!, im[0]!) * invSum, 0, 1);
  const scale = 2 * invSum;
  for (let k = 1; k < SPECTRUM_BINS; k++) {
    out[k] = clamp(Math.hypot(re[k]!, im[k]!) * scale, 0, 1);
  }
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8");

function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot).toLowerCase() : "";
}

export function isModuleFile(name: string): boolean {
  return MODULE_EXTS.has(extOf(name));
}

export function isStreamFile(name: string): boolean {
  return STREAM_EXTS.has(extOf(name));
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// ---- libopenmpt WASM bindings ------------------------------------------------------------------

interface RawOpenMpt {
  _malloc(bytes: number): number;
  _free(ptr: number): void;
  _openmpt_get_library_version(): number;
  _openmpt_module_create_from_memory(data: number, size: number, logFunc: number, user: number, ctls: number): number;
  _openmpt_module_destroy(mod: number): void;
  _openmpt_module_read_float_stereo(mod: number, sampleRate: number, count: number, left: number, right: number): number;
  _openmpt_module_set_repeat_count(mod: number, repeatCount: number): number;
  _openmpt_module_set_render_param(mod: number, param: number, value: number): number;
  _openmpt_module_get_duration_seconds(mod: number): number;
  _openmpt_module_get_position_seconds(mod: number): number;
  _openmpt_module_set_position_seconds(mod: number, seconds: number): number;
  _openmpt_module_set_position_order_row(mod: number, order: number, row: number): number;
  _openmpt_module_get_current_order(mod: number): number;
  _openmpt_module_get_current_pattern(mod: number): number;
  _openmpt_module_get_current_row(mod: number): number;
  _openmpt_module_get_current_tempo(mod: number): number;
  _openmpt_module_get_current_tempo2(mod: number): number;
  _openmpt_module_get_current_speed(mod: number): number;
  _openmpt_module_get_current_playing_channels(mod: number): number;
  _openmpt_module_get_num_orders(mod: number): number;
  _openmpt_module_get_num_patterns(mod: number): number;
  _openmpt_module_get_num_channels(mod: number): number;
  _openmpt_module_get_num_instruments(mod: number): number;
  _openmpt_module_get_num_samples(mod: number): number;
  _openmpt_module_get_pattern_num_rows(mod: number, pattern: number): number;
  _openmpt_module_get_metadata(mod: number, keyPtr: number): number;
  _openmpt_free_string(strPtr: number): void;
}

/** A decoded tracker module backed by libopenmpt WASM. */
export class OpenMptModule {
  private destroyed = false;
  private scratchFrames = 0;
  private leftPtr = 0;
  private rightPtr = 0;

  constructor(
    private readonly raw: RawOpenMpt,
    private readonly memory: WebAssembly.Memory,
    private readonly ptr: number,
  ) {}

  renderFloatStereo(sampleRate: number, frames: number, leftOut: Float32Array, rightOut: Float32Array): number {
    if (this.destroyed || frames <= 0) return 0;
    if (frames > this.scratchFrames) {
      if (this.leftPtr) this.raw._free(this.leftPtr);
      if (this.rightPtr) this.raw._free(this.rightPtr);
      this.leftPtr = this.raw._malloc(frames * 4);
      this.rightPtr = this.raw._malloc(frames * 4);
      this.scratchFrames = frames;
    }
    const rendered = this.raw._openmpt_module_read_float_stereo(this.ptr, sampleRate, frames, this.leftPtr, this.rightPtr);
    if (rendered > 0) {
      const f32 = new Float32Array(this.memory.buffer);
      leftOut.set(f32.subarray(this.leftPtr >>> 2, (this.leftPtr >>> 2) + rendered));
      rightOut.set(f32.subarray(this.rightPtr >>> 2, (this.rightPtr >>> 2) + rendered));
    }
    return rendered;
  }

  setRepeatCount(count: number): void {
    if (!this.destroyed) this.raw._openmpt_module_set_repeat_count(this.ptr, count);
  }

  setStereoSeparation(percent: number): void {
    if (!this.destroyed) {
      this.raw._openmpt_module_set_render_param(
        this.ptr,
        OPENMPT_RENDER_STEREOSEPARATION_PERCENT,
        Math.round(clamp(percent, 0, 200)),
      );
    }
  }

  getDurationSeconds(): number {
    return this.destroyed ? 0 : this.raw._openmpt_module_get_duration_seconds(this.ptr);
  }

  getPositionSeconds(): number {
    return this.destroyed ? 0 : this.raw._openmpt_module_get_position_seconds(this.ptr);
  }

  setPositionSeconds(seconds: number): void {
    if (!this.destroyed) this.raw._openmpt_module_set_position_seconds(this.ptr, Math.max(0, seconds));
  }

  setPositionOrderRow(order: number, row: number): void {
    if (!this.destroyed) this.raw._openmpt_module_set_position_order_row(this.ptr, Math.max(0, Math.trunc(order)), Math.max(0, Math.trunc(row)));
  }

  getCurrentOrder(): number {
    return this.destroyed ? 0 : this.raw._openmpt_module_get_current_order(this.ptr);
  }

  getCurrentPattern(): number {
    return this.destroyed ? 0 : this.raw._openmpt_module_get_current_pattern(this.ptr);
  }

  getCurrentRow(): number {
    return this.destroyed ? 0 : this.raw._openmpt_module_get_current_row(this.ptr);
  }

  getCurrentBpm(): number {
    if (this.destroyed) return 125;
    const t2 = this.raw._openmpt_module_get_current_tempo2(this.ptr);
    if (t2 > 0) return t2;
    const t1 = this.raw._openmpt_module_get_current_tempo(this.ptr);
    return t1 > 0 ? t1 : 125;
  }

  getCurrentSpeed(): number {
    if (this.destroyed) return 6;
    const s = this.raw._openmpt_module_get_current_speed(this.ptr);
    return s > 0 ? s : 6;
  }

  getCurrentPlayingChannels(): number {
    return this.destroyed ? 0 : this.raw._openmpt_module_get_current_playing_channels(this.ptr);
  }

  getNumOrders(): number {
    return this.destroyed ? 0 : this.raw._openmpt_module_get_num_orders(this.ptr);
  }

  getNumPatterns(): number {
    return this.destroyed ? 0 : this.raw._openmpt_module_get_num_patterns(this.ptr);
  }

  getNumChannels(): number {
    return this.destroyed ? 0 : this.raw._openmpt_module_get_num_channels(this.ptr);
  }

  getNumInstruments(): number {
    return this.destroyed ? 0 : this.raw._openmpt_module_get_num_instruments(this.ptr);
  }

  getNumSamples(): number {
    return this.destroyed ? 0 : this.raw._openmpt_module_get_num_samples(this.ptr);
  }

  getPatternNumRows(pattern: number): number {
    return this.destroyed ? 0 : this.raw._openmpt_module_get_pattern_num_rows(this.ptr, pattern);
  }

  getMetadata(key: string): string {
    if (this.destroyed) return "";
    const encoded = textEncoder.encode(key);
    const keyPtr = this.raw._malloc(encoded.length + 1);
    const u8 = new Uint8Array(this.memory.buffer);
    u8.set(encoded, keyPtr);
    u8[keyPtr + encoded.length] = 0;
    const valPtr = this.raw._openmpt_module_get_metadata(this.ptr, keyPtr);
    this.raw._free(keyPtr);
    if (!valPtr) return "";
    const mem = new Uint8Array(this.memory.buffer);
    let end = valPtr;
    while (end < mem.length && mem[end] !== 0) end++;
    const result = textDecoder.decode(mem.subarray(valPtr, end));
    this.raw._openmpt_free_string(valPtr);
    return result;
  }

  /** Maps libopenmpt's module type string to FMOD's FMUSIC_TYPES enum. */
  getType(): number {
    switch (this.getMetadata("type").toLowerCase()) {
      case "mod":
        return 1;
      case "s3m":
        return 2;
      case "xm":
        return 3;
      case "it":
        return 4;
      case "mid":
      case "midi":
        return 5;
      default:
        return 0;
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.leftPtr) {
      this.raw._free(this.leftPtr);
      this.leftPtr = 0;
    }
    if (this.rightPtr) {
      this.raw._free(this.rightPtr);
      this.rightPtr = 0;
    }
    this.scratchFrames = 0;
    this.raw._openmpt_module_destroy(this.ptr);
  }
}

/** An initialized libopenmpt WebAssembly runtime. */
export class LibOpenMpt {
  constructor(
    private readonly raw: RawOpenMpt,
    private readonly memory: WebAssembly.Memory,
  ) {}

  get version(): number {
    return this.raw._openmpt_get_library_version();
  }

  createModule(bytes: Uint8Array): OpenMptModule | null {
    if (bytes.length === 0) return null;
    const ptr = this.raw._malloc(bytes.length);
    if (!ptr) return null;
    new Uint8Array(this.memory.buffer, ptr, bytes.length).set(bytes);
    const modPtr = this.raw._openmpt_module_create_from_memory(ptr, bytes.length, 0, 0, 0);
    this.raw._free(ptr);
    if (!modPtr) return null;
    return new OpenMptModule(this.raw, this.memory, modPtr);
  }
}

/** Instantiates the vendored libopenmpt Emscripten JS + WASM without relying on globals or Node fs. */
export async function initLibOpenMpt(
  jsText: string,
  wasmBytes: ArrayBuffer | Uint8Array,
  timeoutMs: number = DEFAULT_MUSIC_OPENMPT_INIT_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<LibOpenMpt> {
  if (signal?.aborted) {
    throw signal.reason ?? new MusicFetchError("Aborted", false);
  }
  let wasmMem: WebAssembly.Memory | null = null;
  const bytes = wasmBytes instanceof Uint8Array ? wasmBytes : new Uint8Array(wasmBytes);
  const mod: Record<string, unknown> = {};
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      signal?.removeEventListener("abort", onAbort);
    };
    const finish = (err?: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err !== undefined) reject(err);
      else resolve();
    };
    const onAbort = () => {
      finish(signal?.reason ?? new MusicFetchError("Aborted", false));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      timer = setTimeout(() => {
        finish(new MusicFetchError(`libopenmpt start-up timed out after ${timeoutMs}ms`, false));
      }, timeoutMs);
    }
    mod.instantiateWasm = (imports: WebAssembly.Imports, receive: (inst: WebAssembly.Instance) => void) => {
      WebAssembly.instantiate(bytes, imports).then(
        (res) => {
          if (settled) return;
          for (const v of Object.values(res.instance.exports)) {
            if (v instanceof WebAssembly.Memory) {
              wasmMem = v;
              break;
            }
          }
          receive(res.instance);
        },
        (err) => finish(err),
      );
      return {};
    };
    mod.onRuntimeInitialized = () => finish();
    mod.onAbort = (reason: unknown) => finish(new Error(`libopenmpt abort: ${String(reason)}`));
    const dummyRequire = (id: string) =>
      id === "crypto" || id === "node:crypto"
        ? { randomFillSync: (view: Uint8Array) => crypto.getRandomValues(view) }
        : {};
    try {
      new Function("libopenmpt", "require", "__dirname", jsText)(mod, dummyRequire, "/");
    } catch (err) {
      finish(err);
    }
  });
  if (!wasmMem) throw new Error("libopenmpt WASM did not export linear memory");
  return new LibOpenMpt(mod as unknown as RawOpenMpt, wasmMem);
}

/** Default stall timeout (ms) when a music fetch makes no progress (no headers or no body bytes). */
export const DEFAULT_MUSIC_STALL_TIMEOUT_MS = 5000;
/**
 * Default minimum sustained download throughput (bytes/second) checked over each stall window once
 * the response body starts streaming. Catches trickling responses (e.g. a few bytes every few
 * seconds) while leaving healthy slow links (e.g. Slow 3G ~50 KB/s) unaffected; small files that
 * finish before the first window elapses always succeed regardless of size.
 */
export const DEFAULT_MUSIC_MIN_BYTES_PER_SEC = 8192;
/** Default retry count for transient music fetch failures or stalls before failing the track. */
export const DEFAULT_MUSIC_MAX_RETRIES = 1;
/** Default timeout (ms) for Web Audio `decodeAudioData` on a fetched stream track. */
export const DEFAULT_MUSIC_DECODE_TIMEOUT_MS = 10000;
/** Default timeout (ms) for initializing the libopenmpt WASM module player. */
export const DEFAULT_MUSIC_OPENMPT_INIT_TIMEOUT_MS = 10000;

class MusicFetchError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "MusicFetchError";
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new MusicFetchError("Aborted", false));
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(signal.reason ?? new MusicFetchError("Aborted", false));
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

function invokeSafe<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return fn();
  } catch (err) {
    return Promise.reject(err);
  }
}

function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    // Prevent unhandled rejection if `promise` later rejects after immediate abort.
    promise.catch(() => {});
    return Promise.reject(signal.reason ?? new MusicFetchError("Aborted", false));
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
      finishReject(signal?.reason ?? new MusicFetchError("Aborted", false));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      timer = setTimeout(() => {
        finishReject(new MusicFetchError(timeoutMessage, false));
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
    throw new MusicFetchError("Aborted", false);
  }
  const controller = new AbortController();
  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new MusicFetchError("Aborted", false));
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
        controller.abort(new MusicFetchError(`Stalled after ${stallTimeoutMs}ms`, true));
      }, stallTimeoutMs);
    }
  };

  try {
    armTimer();
    const res = await raceWithAbort(fetchFn(url, { signal: controller.signal }), controller.signal);
    if (!res.ok) {
      clearTimer();
      void res.body?.cancel?.().catch(() => {});
      const retryable = res.status === 408 || res.status === 429 || res.status >= 500;
      throw new MusicFetchError(`HTTP ${res.status}`, retryable);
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
              new MusicFetchError(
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

    const buf = await raceWithAbort(res.arrayBuffer(), controller.signal);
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
    if (externalSignal?.aborted) throw new MusicFetchError("Aborted", false);
    try {
      return await fetchBytesOnce(url, fetchFn, stallTimeoutMs, minBytesPerSec, externalSignal);
    } catch (err) {
      lastError = err;
      if (externalSignal?.aborted) throw err;
      const retryable = err instanceof MusicFetchError ? err.retryable : true;
      if (!retryable || attempt + 1 >= attempts) throw err;
    }
  }
  throw lastError;
}

// Cache the initialized libopenmpt runtime per URL so switching games on the site reuses it.
const openmptCache = new Map<string, Promise<LibOpenMpt>>();

async function loadLibOpenMptFromUrl(
  baseUrl: string,
  fetchFn: typeof fetch,
  stallTimeoutMs: number,
  minBytesPerSec: number,
  maxRetries: number,
  initTimeoutMs: number,
  useCache: boolean,
  signal?: AbortSignal,
): Promise<LibOpenMpt> {
  const norm = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  const run = async () => {
    const fetchSignal = useCache ? undefined : signal;
    const [jsBytes, wasmBytes] = await Promise.all([
      fetchBytesWithRetry(`${norm}libopenmpt.js`, fetchFn, stallTimeoutMs, minBytesPerSec, maxRetries, fetchSignal),
      fetchBytesWithRetry(`${norm}libopenmpt.wasm`, fetchFn, stallTimeoutMs, minBytesPerSec, maxRetries, fetchSignal),
    ]);
    return initLibOpenMpt(textDecoder.decode(jsBytes), wasmBytes, initTimeoutMs, fetchSignal);
  };
  if (!useCache) return run();
  let pending = openmptCache.get(norm);
  if (!pending) {
    pending = run();
    pending.catch(() => openmptCache.delete(norm));
    openmptCache.set(norm, pending);
  }
  return signal ? raceWithAbort(pending, signal) : pending;
}

// ---- WebMusic (browser + headless testable MusicPort) ------------------------------------------

export type PreloadedMusicAsset =
  | { kind: "module"; bytes: Uint8Array; file: string }
  | { kind: "stream"; buffer: AudioBuffer; file: string };

interface LogicalTrack {
  unloaded: boolean;
  playing: boolean;
  paused: boolean;
  loop: boolean;
  volume: number;
  fadeStart: number;
  fadeTarget: number;
  fadeDuration: number;
  fadeElapsed: number;
  fading: boolean;
  pan: number;
  panSeparation: number;
  frequency: number;
  position: number;
  order: number;
}

interface ManifestEntry {
  name: string;
  file: string;
  kind: "module" | "stream";
  url: string;
  meta?: PackMusicMeta;
}

interface ActiveTrack {
  kind: "module" | "stream";
  entry: ManifestEntry | null;
  asset: PreloadedMusicAsset | null;
  meta: PackMusicMeta | null;
  ready: boolean;
  failed: boolean;
  unloaded: boolean;
  hold: boolean;
  loadStarted: boolean;
  mod: OpenMptModule | null;
  source: AudioBufferSourceNode | null;
  processor: ScriptProcessorNode | null;
  gain: GainNode | null;
  panNode: StereoPannerNode | null;
  playing: boolean;
  paused: boolean;
  loop: boolean;
  volume: number;
  fadeStart: number;
  fadeTarget: number;
  fadeDuration: number;
  fadeElapsed: number;
  fading: boolean;
  pan: number;
  panSeparation: number;
  frequency: number;
  // Stream playback position tracking (in seconds), also holds pending seek before bytes arrive.
  streamStartTime: number;
  streamOffset: number;
  /** Pending tracker order seek issued before module bytes arrive. */
  pendingOrder: number | null;
  /** Event-time shadow state when a `sleep` wait is ahead of this event's calls. */
  logical: LogicalTrack | null;
}

export interface WebMusicLoadOptions {
  /** Shared AudioContext (typically from `WebAudio`), or null for headless tests. */
  context: AudioContext | null;
  /** Base URL where `libopenmpt.js` and `libopenmpt.wasm` are hosted (default `"./libopenmpt/"`). */
  libopenmptUrl?: string;
  /** Optional custom fetch function (defaults to global `fetch`). */
  fetchFn?: typeof fetch;
  /** Optional custom libopenmpt loader (defaults to fetching from `libopenmptUrl`). */
  loadOpenMpt?: () => Promise<LibOpenMpt>;
  /** Stall timeout in ms with no network progress before aborting a fetch attempt (default 5000). */
  stallTimeoutMs?: number;
  /** Minimum sustained download rate (bytes/s) per stall window to abort trickling bodies (default 8192). */
  minBytesPerSec?: number;
  /** Number of retries for transient fetch failures or stalls (default 1). */
  maxRetries?: number;
  /** Timeout in ms for `AudioContext.decodeAudioData` on a fetched stream (default 10000). */
  decodeTimeoutMs?: number;
  /** Timeout in ms for initializing the libopenmpt WASM module player (default 10000). */
  openmptInitTimeoutMs?: number;
  /** Optional hook called when a music or libopenmpt asset fails to load. */
  onLoadError?: (url: string, error: unknown) => void;
}

interface LazyConfig {
  manifest: Map<string, ManifestEntry>;
  manifestOrder: ManifestEntry[];
  libopenmptUrl: string;
  fetchFn: typeof fetch;
  customFetch: boolean;
  loadOpenMpt: (() => Promise<LibOpenMpt>) | null;
  stallTimeoutMs: number;
  minBytesPerSec: number;
  maxRetries: number;
  decodeTimeoutMs: number;
  openmptInitTimeoutMs: number;
  onLoadError: ((url: string, error: unknown) => void) | null;
}

/**
 * Browser `MusicPort`: plays tracker modules (`.xm`, `.mod`, `.it`, `.s3m`, ...) via vendored
 * libopenmpt WASM and stream formats (`.mp3`, `.ogg`, `.wav`) via Web Audio `AudioBufferSourceNode`,
 * routed through per-track Gain + StereoPanner into a shared Master Gain and per-channel
 * AnalyserNodes for windowed stereo FFT spectrum analysis.
 *
 * Files declared in `pack.music` are loaded lazily when the game calls `load()`, and `libopenmpt`
 * is fetched only when a module is first loaded.
 */
export class WebMusic implements MusicPort {
  private nextHandle = 1;
  private readonly tracks = new Map<number, ActiveTrack>();
  private readonly manifest: Map<string, ManifestEntry>;
  private readonly manifestOrder: ManifestEntry[];
  private readonly inflight = new Map<string, Promise<PreloadedMusicAsset | null>>();
  private readonly attemptedFiles = new Set<string>();
  private readonly loadQueue: { handle: number; track: ActiveTrack; entry: ManifestEntry }[] = [];
  private readonly prefetchQueue: ManifestEntry[] = [];
  private loadFetching = false;
  private prefetchFetching = false;
  private prefetchTriggered = false;
  private readonly libopenmptUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly customFetch: boolean;
  private readonly loadOpenMptFn: (() => Promise<LibOpenMpt>) | null;
  private readonly stallTimeoutMs: number;
  private readonly minBytesPerSec: number;
  private readonly maxRetries: number;
  private readonly decodeTimeoutMs: number;
  private readonly openmptInitTimeoutMs: number;
  private readonly onLoadError: ((url: string, error: unknown) => void) | null;
  private readonly closeController = new AbortController();
  private openmptPromise: Promise<LibOpenMpt | null> | null = null;
  private closed = false;
  private readonly masterGain: GainNode | null;
  private readonly splitter: ChannelSplitterNode | null;
  private readonly analyserLeft: AnalyserNode | null;
  private readonly analyserRight: AnalyserNode | null;
  private readonly timeLeft = new Float32Array(FFT_SIZE);
  private readonly timeRight = new Float32Array(FFT_SIZE);
  private readonly timeMono = new Float32Array(FFT_SIZE);
  private readonly fftRe = new Float32Array(FFT_SIZE);
  private readonly fftIm = new Float32Array(FFT_SIZE);
  private readonly spectrumCache = new Map<number, Float32Array>();
  private readonly spectrumBuffers = new Map<number, Float32Array>();
  private readonly headlessLeft = new Float32Array(SCRIPT_BUFFER_FRAMES);
  private readonly headlessRight = new Float32Array(SCRIPT_BUFFER_FRAMES);
  private masterVolume = 1;
  private spectrumDirty = true;
  private spectrumTime = -1;
  private defer: ((action: () => void) => boolean) | null = null;
  private pendingWaitMsFn: (() => number) | null = null;
  private pendingActions = 0;
  private logicalWaitSeenMs = 0;
  private logicalMasterVolume: number | null = null;

  constructor(
    private readonly assets: Map<string, PreloadedMusicAsset>,
    private openmpt: LibOpenMpt | null,
    private readonly context: AudioContext | null,
    lazy?: LazyConfig,
  ) {
    this.manifest = lazy?.manifest ?? new Map();
    this.manifestOrder = lazy?.manifestOrder ?? [];
    this.libopenmptUrl = lazy?.libopenmptUrl ?? "./libopenmpt/";
    this.fetchFn = lazy?.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.customFetch = lazy?.customFetch ?? false;
    this.loadOpenMptFn = lazy?.loadOpenMpt ?? null;
    this.stallTimeoutMs = lazy?.stallTimeoutMs ?? DEFAULT_MUSIC_STALL_TIMEOUT_MS;
    this.minBytesPerSec = lazy?.minBytesPerSec ?? DEFAULT_MUSIC_MIN_BYTES_PER_SEC;
    this.maxRetries = lazy?.maxRetries ?? DEFAULT_MUSIC_MAX_RETRIES;
    this.decodeTimeoutMs = lazy?.decodeTimeoutMs ?? DEFAULT_MUSIC_DECODE_TIMEOUT_MS;
    this.openmptInitTimeoutMs = lazy?.openmptInitTimeoutMs ?? DEFAULT_MUSIC_OPENMPT_INIT_TIMEOUT_MS;
    this.onLoadError = lazy?.onLoadError ?? null;
    if (context) {
      this.masterGain = context.createGain();
      this.masterGain.gain.value = 1;
      this.masterGain.connect(context.destination);
      if (typeof context.createChannelSplitter === "function") {
        this.splitter = context.createChannelSplitter(2);
        this.analyserLeft = context.createAnalyser();
        this.analyserRight = context.createAnalyser();
        this.analyserLeft.fftSize = FFT_SIZE;
        this.analyserRight.fftSize = FFT_SIZE;
        this.analyserLeft.smoothingTimeConstant = 0;
        this.analyserRight.smoothingTimeConstant = 0;
        this.masterGain.connect(this.splitter);
        this.splitter.connect(this.analyserLeft, 0);
        this.splitter.connect(this.analyserRight, 1);
      } else {
        this.splitter = null;
        this.analyserLeft = context.createAnalyser();
        this.analyserLeft.fftSize = FFT_SIZE;
        this.analyserLeft.smoothingTimeConstant = 0;
        this.analyserRight = null;
        this.masterGain.connect(this.analyserLeft);
      }
    } else {
      this.masterGain = null;
      this.splitter = null;
      this.analyserLeft = null;
      this.analyserRight = null;
    }
  }

  /**
   * Registers the pack's music manifest without fetching any audio or WASM at boot.
   * Individual tracks (and libopenmpt for modules) are fetched on demand when `load()` is called.
   */
  static async load(
    entries: readonly PackMusic[] | undefined,
    packBaseUrl: string,
    options: WebMusicLoadOptions,
  ): Promise<WebMusic> {
    const list = entries ?? [];
    const manifest = new Map<string, ManifestEntry>();
    const manifestOrder: ManifestEntry[] = [];
    const seenFiles = new Set<string>();
    const base = packBaseUrl.endsWith("/") ? packBaseUrl : `${packBaseUrl}/`;
    for (const entry of list) {
      const kind: "module" | "stream" | null = isModuleFile(entry.file)
        ? "module"
        : isStreamFile(entry.file)
          ? "stream"
          : null;
      if (!kind) continue;
      const item: ManifestEntry = {
        name: entry.name,
        file: entry.file,
        kind,
        url: `${base}music/${encodeURIComponent(entry.file)}`,
        meta: entry.meta,
      };
      manifest.set(musicBaseKey(entry.file), item);
      manifest.set(musicBaseKey(entry.name), item);
      if (!seenFiles.has(entry.file)) {
        seenFiles.add(entry.file);
        manifestOrder.push(item);
      }
    }
    return new WebMusic(new Map(), null, options.context, {
      manifest,
      manifestOrder,
      libopenmptUrl: options.libopenmptUrl ?? "./libopenmpt/",
      fetchFn: options.fetchFn ?? globalThis.fetch.bind(globalThis),
      customFetch: Boolean(options.fetchFn),
      loadOpenMpt: options.loadOpenMpt ?? null,
      stallTimeoutMs: options.stallTimeoutMs ?? DEFAULT_MUSIC_STALL_TIMEOUT_MS,
      minBytesPerSec: options.minBytesPerSec ?? DEFAULT_MUSIC_MIN_BYTES_PER_SEC,
      maxRetries: options.maxRetries ?? DEFAULT_MUSIC_MAX_RETRIES,
      decodeTimeoutMs: options.decodeTimeoutMs ?? DEFAULT_MUSIC_DECODE_TIMEOUT_MS,
      openmptInitTimeoutMs: options.openmptInitTimeoutMs ?? DEFAULT_MUSIC_OPENMPT_INIT_TIMEOUT_MS,
      onLoadError: options.onLoadError ?? null,
    });
  }

  /**
   * Hooks music mutations into a presentation queue so calls made after `sleep` run once the wait
   * elapses. Passing `getPendingWaitMs` also lets in-event queries (`getVolume`, `isFading`,
   * `getPosition`, `isPlaying`) project forward by the queued wait time.
   */
  setDefer(fn: ((action: () => void) => boolean) | null, getPendingWaitMs?: () => number): void {
    this.defer = fn;
    this.pendingWaitMsFn = getPendingWaitMs ?? null;
    if (!fn) this.clearLogical();
  }

  private hasQueuedPlayback(): boolean {
    return this.pendingActions > 0 || (this.pendingWaitMsFn?.() ?? 0) > 0;
  }

  private clearLogical(): void {
    this.logicalWaitSeenMs = 0;
    this.logicalMasterVolume = null;
    for (const t of this.tracks.values()) t.logical = null;
  }

  private trackDuration(t: ActiveTrack): number {
    if (t.mod) return t.mod.getDurationSeconds();
    if (t.asset?.kind === "stream") return t.asset.buffer.duration;
    return t.meta?.duration ?? 0;
  }

  private audiblePosition(t: ActiveTrack): number {
    if (t.mod) return t.mod.getPositionSeconds();
    if (t.asset?.kind === "stream") return this.streamCurrentPosition(t);
    return t.streamOffset;
  }

  private ensureLogical(t: ActiveTrack): LogicalTrack {
    if (!t.logical) {
      t.logical = {
        unloaded: false,
        playing: t.playing,
        paused: t.paused,
        loop: t.loop,
        volume: t.volume,
        fadeStart: t.fadeStart,
        fadeTarget: t.fadeTarget,
        fadeDuration: t.fadeDuration,
        fadeElapsed: t.fadeElapsed,
        fading: t.fading,
        pan: t.pan,
        panSeparation: t.panSeparation,
        frequency: t.frequency,
        position: this.audiblePosition(t),
        order: t.mod?.getCurrentOrder() ?? t.pendingOrder ?? 0,
      };
    }
    return t.logical;
  }

  private syncLogical(): void {
    const waitMs = this.pendingWaitMsFn?.() ?? 0;
    if (this.pendingActions === 0 && waitMs === 0) {
      this.clearLogical();
      return;
    }
    const deltaMs = waitMs - this.logicalWaitSeenMs;
    if (deltaMs > 0) {
      const dt = deltaMs / 1000;
      for (const t of this.tracks.values()) {
        const l = this.ensureLogical(t);
        if (l.unloaded) continue;
        if (l.playing && !l.paused) {
          const dur = this.trackDuration(t);
          const nextPos = l.position + dt * (l.frequency / 44100);
          if (dur > 0) {
            if (l.loop) {
              l.position = nextPos % dur;
            } else if (nextPos >= dur) {
              l.position = dur;
              l.playing = false;
              l.paused = false;
            } else {
              l.position = nextPos;
            }
          } else {
            l.position = nextPos;
          }
        }
        if (l.fading) {
          l.fadeElapsed += dt;
          if (l.fadeElapsed >= l.fadeDuration) {
            l.volume = l.fadeTarget;
            l.fading = false;
          } else {
            const frac = l.fadeElapsed / l.fadeDuration;
            l.volume = l.fadeStart + (l.fadeTarget - l.fadeStart) * frac;
          }
        }
      }
      this.logicalWaitSeenMs = waitMs;
    }
  }

  private deferAction(fn: () => void): boolean {
    if (!this.defer) return false;
    const queued = this.defer(() => {
      this.pendingActions = Math.max(0, this.pendingActions - 1);
      fn();
      if (this.pendingActions === 0 && (this.pendingWaitMsFn?.() ?? 0) === 0) {
        this.clearLogical();
      }
    });
    if (queued) this.pendingActions++;
    return queued;
  }

  load(filename: string): number {
    if (!filename) return 0;
    const key = musicBaseKey(filename);
    const asset = this.assets.get(key) ?? null;
    const entry = this.manifest.get(key) ?? null;
    if (!asset && !entry) return 0;

    const kind = asset ? asset.kind : entry!.kind;
    let mod: OpenMptModule | null = null;
    let ready = false;
    if (asset) {
      if (asset.kind === "module") {
        if (this.openmpt) {
          try {
            mod = this.openmpt.createModule(asset.bytes);
          } catch (error) {
            if (!this.closed) {
              console.warn(`Music ${asset.file} could not be created:`, error);
              this.onLoadError?.(entry?.url ?? asset.file, error);
            }
            return 0;
          }
          if (!mod) return 0;
          ready = true;
        } else if (!entry) {
          return 0;
        }
      } else {
        ready = true;
      }
    }

    let gain: GainNode | null = null;
    let panNode: StereoPannerNode | null = null;
    if (this.context && this.masterGain) {
      gain = this.context.createGain();
      gain.gain.value = 1;
      panNode = this.context.createStereoPanner();
      panNode.pan.value = 0;
      gain.connect(panNode);
      panNode.connect(this.masterGain);
    }

    const handle = this.nextHandle++;
    const track: ActiveTrack = {
      kind,
      entry,
      asset,
      meta: entry?.meta ?? null,
      ready,
      failed: false,
      unloaded: false,
      hold: false,
      loadStarted: ready,
      mod,
      source: null,
      processor: null,
      gain,
      panNode,
      playing: false,
      paused: false,
      loop: false,
      volume: 1,
      fadeStart: 1,
      fadeTarget: 1,
      fadeDuration: 0,
      fadeElapsed: 0,
      fading: false,
      pan: 0,
      panSeparation: 1,
      frequency: 44100,
      streamStartTime: 0,
      streamOffset: 0,
      pendingOrder: null,
      logical: null,
    };
    this.tracks.set(handle, track);
    if (!ready && entry) {
      if (this.inflight.has(entry.file)) {
        void this.startTrackLoad(handle, track, entry);
      } else if (!this.loadFetching) {
        // Explicit loads never wait behind an unrelated background prefetch in flight.
        this.loadFetching = true;
        void this.startTrackLoad(handle, track, entry).finally(() => {
          this.loadFetching = false;
          this.drainFetchQueue();
        });
      } else {
        this.loadQueue.push({ handle, track, entry });
      }
    }
    // Accepted difference: when a file is listed in `pack.music`, `load()` returns a positive
    // handle synchronously so the game does not stall on boot. If the async fetch, decode, or
    // libopenmpt start-up later fails, the game's load-time missing-file GML branch cannot run
    // retroactively; the hold releases and the track stays silent while subsequent DLL calls
    // observe `isLoaded(handle) === false`.
    return handle;
  }

  private hasActiveHold(): boolean {
    for (const t of this.tracks.values()) {
      if (t.hold && !t.ready && !t.failed && !t.unloaded) return true;
    }
    return false;
  }

  /**
   * True while the game has played, resumed, sought, or queried a track whose bytes are still
   * fetching or decoding. Called by the host frame loop after the first frame is drawn; the first
   * call also starts background prefetching of any remaining pack tracks.
   */
  isWaiting(): boolean {
    if (!this.prefetchTriggered && !this.closed) {
      this.prefetchTriggered = true;
      this.schedulePrefetch();
    }
    return this.hasActiveHold();
  }

  /** Promotes and holds a pending track handle until its fetch/decode settles. */
  holdHandle(handle: number): void {
    const t = this.tracks.get(handle);
    if (t) this.holdTrack(handle, t);
  }

  /** True only when `handle` is live and its audio bytes have finished fetching and decoding. */
  isReady(handle: number): boolean {
    const t = this.tracks.get(handle);
    if (!t || !t.ready || t.failed || t.unloaded) return false;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical?.unloaded) return false;
    }
    return true;
  }

  /** True when `handle` is live and its bytes are still fetching or decoding. */
  isPending(handle: number): boolean {
    const t = this.tracks.get(handle);
    if (!t || t.ready || t.failed || t.unloaded) return false;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical?.unloaded) return false;
    }
    return true;
  }

  private holdTrack(handle: number, t: ActiveTrack): void {
    if (t.ready || t.failed || t.unloaded) return;
    t.hold = true;
    if (!t.loadStarted && t.entry) {
      const idx = this.loadQueue.findIndex((item) => item.handle === handle);
      if (idx >= 0) this.loadQueue.splice(idx, 1);
      void this.startTrackLoad(handle, t, t.entry).finally(() => {
        this.drainFetchQueue();
      });
    }
  }

  private schedulePrefetch(): void {
    const queued = new Set<string>();
    for (const item of this.loadQueue) queued.add(item.entry.file);
    for (const entry of this.prefetchQueue) queued.add(entry.file);
    for (const entry of this.manifestOrder) {
      if (
        this.assets.has(musicBaseKey(entry.file)) ||
        this.inflight.has(entry.file) ||
        this.attemptedFiles.has(entry.file) ||
        queued.has(entry.file)
      ) {
        continue;
      }
      this.prefetchQueue.push(entry);
      queued.add(entry.file);
    }
    this.drainFetchQueue();
  }

  private drainFetchQueue(): void {
    if (this.closed) return;
    if (!this.loadFetching) {
      while (this.loadQueue.length > 0) {
        const item = this.loadQueue.shift()!;
        if (item.track.unloaded || item.track.failed || item.track.ready || item.track.loadStarted) continue;
        this.loadFetching = true;
        void this.startTrackLoad(item.handle, item.track, item.entry).finally(() => {
          this.loadFetching = false;
          this.drainFetchQueue();
        });
        break;
      }
    }
    // Launch speculative background prefetches only when no explicit load or held track is active.
    if (!this.prefetchFetching && !this.loadFetching && !this.hasActiveHold()) {
      while (this.prefetchQueue.length > 0) {
        const entry = this.prefetchQueue.shift()!;
        if (
          this.assets.has(musicBaseKey(entry.file)) ||
          this.inflight.has(entry.file) ||
          this.attemptedFiles.has(entry.file)
        ) {
          continue;
        }
        this.prefetchFetching = true;
        void this.prefetchEntry(entry).finally(() => {
          this.prefetchFetching = false;
          this.drainFetchQueue();
        });
        break;
      }
    }
  }

  private async prefetchEntry(entry: ManifestEntry): Promise<void> {
    await Promise.all([
      entry.kind === "module" ? this.ensureOpenMpt() : Promise.resolve(null),
      this.fetchAsset(entry),
    ]);
  }

  private startTrackLoad(handle: number, t: ActiveTrack, entry: ManifestEntry): Promise<void> {
    t.loadStarted = true;
    return this.loadTrackAsync(handle, t, entry);
  }

  private ensureOpenMpt(): Promise<LibOpenMpt | null> {
    if (this.openmpt) return Promise.resolve(this.openmpt);
    if (!this.openmptPromise) {
      const useCache =
        !this.customFetch &&
        this.stallTimeoutMs === DEFAULT_MUSIC_STALL_TIMEOUT_MS &&
        this.minBytesPerSec === DEFAULT_MUSIC_MIN_BYTES_PER_SEC &&
        this.maxRetries === DEFAULT_MUSIC_MAX_RETRIES &&
        this.openmptInitTimeoutMs === DEFAULT_MUSIC_OPENMPT_INIT_TIMEOUT_MS;
      const loader = this.loadOpenMptFn
        ? raceWithTimeout(
            invokeSafe(() => this.loadOpenMptFn!()),
            this.openmptInitTimeoutMs,
            `libopenmpt start-up timed out after ${this.openmptInitTimeoutMs}ms`,
            this.closeController.signal,
          )
        : loadLibOpenMptFromUrl(
            this.libopenmptUrl,
            this.fetchFn,
            this.stallTimeoutMs,
            this.minBytesPerSec,
            this.maxRetries,
            this.openmptInitTimeoutMs,
            useCache,
            this.closeController.signal,
          );
      this.openmptPromise = loader.then(
        (lib) => {
          this.openmpt = lib;
          return lib;
        },
        (err) => {
          if (!this.closed) {
            console.warn(`libopenmpt (${this.libopenmptUrl}) could not be loaded:`, err);
            this.onLoadError?.(this.libopenmptUrl, err);
          }
          this.openmptPromise = null;
          return null;
        },
      );
    }
    return this.openmptPromise;
  }

  private fetchAsset(entry: ManifestEntry): Promise<PreloadedMusicAsset | null> {
    const existing = this.assets.get(musicBaseKey(entry.file));
    if (existing) return Promise.resolve(existing);
    let pending = this.inflight.get(entry.file);
    if (!pending) {
      this.attemptedFiles.add(entry.file);
      pending = (async () => {
        try {
          const bytes = await fetchBytesWithRetry(
            entry.url,
            this.fetchFn,
            this.stallTimeoutMs,
            this.minBytesPerSec,
            this.maxRetries,
            this.closeController.signal,
          );
          if (this.closed) return null;
          let asset: PreloadedMusicAsset | null = null;
          if (entry.kind === "module") {
            asset = { kind: "module", bytes, file: entry.file };
          } else if (entry.kind === "stream" && this.context) {
            const decoded = await raceWithTimeout(
              invokeSafe(() => this.context!.decodeAudioData(bytes.slice().buffer)),
              this.decodeTimeoutMs,
              `Decoding ${entry.name} timed out after ${this.decodeTimeoutMs}ms`,
              this.closeController.signal,
            );
            if (this.closed) return null;
            asset = { kind: "stream", buffer: decoded, file: entry.file };
          }
          if (asset) {
            this.assets.set(musicBaseKey(entry.file), asset);
          }
          return asset;
        } catch (error) {
          if (!this.closed) {
            console.warn(`Music ${entry.name} (${entry.url}) could not be loaded:`, error);
            this.onLoadError?.(entry.url, error);
          }
          return null;
        } finally {
          this.inflight.delete(entry.file);
        }
      })();
      this.inflight.set(entry.file, pending);
    }
    return pending;
  }

  private async loadTrackAsync(handle: number, t: ActiveTrack, entry: ManifestEntry): Promise<void> {
    const failTrack = (error?: unknown) => {
      if (error !== undefined && !this.closed) {
        console.warn(`Music ${entry.name} (${entry.url}) could not be loaded:`, error);
        this.onLoadError?.(entry.url, error);
      }
      // Late failure (network, decode, or module load after `load()` returned a handle):
      // release the hold and leave the track silent; subsequent DLL calls see `isLoaded() === false`.
      t.failed = true;
      t.hold = false;
      t.playing = false;
      t.paused = false;
    };

    const [openmpt, asset] = await Promise.all([
      entry.kind === "module" ? this.ensureOpenMpt() : Promise.resolve(null),
      this.fetchAsset(entry),
    ]);
    if (this.closed || t.unloaded || this.tracks.get(handle) !== t) return;
    if (!asset || (asset.kind === "module" && !openmpt)) {
      failTrack();
      return;
    }

    t.asset = asset;
    try {
      if (asset.kind === "module") {
        const mod = openmpt!.createModule(asset.bytes);
        if (!mod) {
          failTrack(new Error(`libopenmpt could not load module ${entry.name}`));
          return;
        }
        t.mod = mod;
        mod.setRepeatCount(t.loop ? -1 : 0);
        mod.setStereoSeparation(t.panSeparation * 100);
        if (t.pendingOrder !== null) {
          mod.setPositionOrderRow(t.pendingOrder, 0);
          t.pendingOrder = null;
        } else if (t.streamOffset > 0) {
          mod.setPositionSeconds(t.streamOffset);
        }
        t.ready = true;
        t.hold = false;
        if (t.playing && !t.paused) {
          this.startModuleProcessor(t);
        }
      } else if (asset.kind === "stream") {
        t.ready = true;
        t.hold = false;
        if (t.playing && !t.paused) {
          this.startStreamSource(t, t.streamOffset);
        }
      }
      this.spectrumDirty = true;
    } catch (error) {
      failTrack(error);
    }
  }

  unload(handle: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    if (this.deferAction(() => this.unloadNow(handle))) {
      this.syncLogical();
      const l = this.ensureLogical(t);
      l.unloaded = true;
      l.playing = false;
      l.paused = false;
      l.fading = false;
      return;
    }
    this.unloadNow(handle);
  }

  private unloadNow(handle: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    t.unloaded = true;
    t.hold = false;
    this.teardownPlayback(t);
    t.mod?.destroy();
    t.mod = null;
    t.gain?.disconnect();
    t.panNode?.disconnect();
    this.tracks.delete(handle);
    this.spectrumDirty = true;
  }

  /**
   * True while `handle` refers to a live track (ready or still fetching/decoding) and has not
   * failed or been unloaded — matches Game Maker's synchronous `load()` contract. Use `isReady()`
   * / `isPending()` when distinguishing fetched/decoded tracks from pending loads.
   */
  isLoaded(handle: number): boolean {
    const t = this.tracks.get(handle);
    if (!t || t.failed || t.unloaded) return false;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical?.unloaded) return false;
    }
    return true;
  }

  play(handle: number, loop: boolean): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical?.unloaded) return;
    }
    if (this.deferAction(() => this.playNow(handle, loop))) {
      const l = this.ensureLogical(t);
      l.loop = loop;
      l.playing = true;
      l.paused = false;
      l.position = 0;
      l.order = 0;
      return;
    }
    this.playNow(handle, loop);
  }

  private playNow(handle: number, loop: boolean): void {
    const t = this.tracks.get(handle);
    if (!t || t.failed || t.unloaded) return;
    this.teardownPlayback(t);
    t.loop = loop;
    t.playing = true;
    t.paused = false;
    t.streamOffset = 0;
    t.pendingOrder = null;
    this.spectrumDirty = true;

    if (!t.ready || !t.asset) {
      this.holdTrack(handle, t);
      return;
    }
    if (t.asset.kind === "module" && t.mod) {
      t.mod.setRepeatCount(loop ? -1 : 0);
      t.mod.setPositionSeconds(0);
      t.mod.setStereoSeparation(t.panSeparation * 100);
      this.startModuleProcessor(t);
    } else if (t.asset.kind === "stream") {
      this.startStreamSource(t, 0);
    }
  }

  stop(handle: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical?.unloaded) return;
    }
    if (this.deferAction(() => this.stopNow(handle))) {
      const l = this.ensureLogical(t);
      l.playing = false;
      l.paused = false;
      l.position = 0;
      l.order = 0;
      return;
    }
    this.stopNow(handle);
  }

  private stopNow(handle: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    this.teardownPlayback(t);
    t.playing = false;
    t.paused = false;
    t.hold = false;
    t.streamOffset = 0;
    t.pendingOrder = null;
    if (t.mod) t.mod.setPositionSeconds(0);
    this.spectrumDirty = true;
  }

  pause(handle: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical?.unloaded) return;
    }
    if (this.deferAction(() => this.pauseNow(handle))) {
      const l = this.ensureLogical(t);
      if (l.playing && !l.paused) l.paused = true;
      return;
    }
    this.pauseNow(handle);
  }

  private pauseNow(handle: number): void {
    const t = this.tracks.get(handle);
    if (!t || !t.playing || t.paused) return;
    if (t.asset?.kind === "stream") {
      t.streamOffset = this.streamCurrentPosition(t);
      this.stopStreamSource(t);
    }
    t.paused = true;
    t.hold = false;
    this.spectrumDirty = true;
  }

  resume(handle: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical?.unloaded) return;
    }
    if (this.deferAction(() => this.resumeNow(handle))) {
      const l = this.ensureLogical(t);
      if (l.paused) {
        l.paused = false;
      } else if (!l.playing) {
        l.playing = true;
        l.paused = false;
        l.position = 0;
        l.order = 0;
      }
      return;
    }
    this.resumeNow(handle);
  }

  private resumeNow(handle: number): void {
    const t = this.tracks.get(handle);
    if (!t || t.failed || t.unloaded) return;
    if (t.paused) {
      t.paused = false;
      this.spectrumDirty = true;
      if (!t.ready || !t.asset) {
        this.holdTrack(handle, t);
        return;
      }
      if (t.asset.kind === "stream") {
        this.startStreamSource(t, t.streamOffset);
      } else if (t.asset.kind === "module" && !t.processor) {
        this.startModuleProcessor(t);
      }
    } else if (!t.playing) {
      this.playNow(handle, t.loop);
    }
  }

  isPlaying(handle: number): boolean {
    const t = this.tracks.get(handle);
    if (!t) return false;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical) return !t.logical.unloaded && t.logical.playing && !t.logical.paused;
    }
    return t.playing && !t.paused;
  }

  isPaused(handle: number): boolean {
    const t = this.tracks.get(handle);
    if (!t) return false;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical) return !t.logical.unloaded && t.logical.playing && t.logical.paused;
    }
    return t.playing && t.paused;
  }

  isLooping(handle: number): boolean {
    const t = this.tracks.get(handle);
    if (!t) return false;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical) return !t.logical.unloaded && t.logical.loop;
    }
    return t.loop;
  }

  setLooping(handle: number, loop: boolean): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical?.unloaded) return;
    }
    if (this.deferAction(() => this.setLoopingNow(handle, loop))) {
      this.ensureLogical(t).loop = loop;
      return;
    }
    this.setLoopingNow(handle, loop);
  }

  private setLoopingNow(handle: number, loop: boolean): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    t.loop = loop;
    if (t.mod) t.mod.setRepeatCount(loop ? -1 : 0);
    if (t.source) t.source.loop = loop;
  }

  setVolume(handle: number, volume: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical?.unloaded) return;
    }
    const clamped = clamp(volume, 0, 1);
    if (this.deferAction(() => this.setVolumeNow(handle, clamped))) {
      const l = this.ensureLogical(t);
      l.volume = clamped;
      l.fading = false;
      return;
    }
    this.setVolumeNow(handle, clamped);
  }

  private setVolumeNow(handle: number, volume: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    t.volume = volume;
    t.fading = false;
    if (t.gain) t.gain.gain.value = t.volume;
  }

  getVolume(handle: number): number {
    const t = this.tracks.get(handle);
    if (!t) return 0;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical) return t.logical.unloaded ? 0 : t.logical.volume;
    }
    return t.volume;
  }

  fadeVolume(handle: number, targetVolume: number, durationMs: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical?.unloaded) return;
    }
    const target = clamp(targetVolume, 0, 1);
    if (this.deferAction(() => this.fadeVolumeNow(handle, target, durationMs))) {
      const l = this.ensureLogical(t);
      if (durationMs <= 0) {
        l.volume = target;
        l.fading = false;
      } else {
        l.fadeStart = l.volume;
        l.fadeTarget = target;
        l.fadeDuration = durationMs / 1000;
        l.fadeElapsed = 0;
        l.fading = true;
      }
      return;
    }
    this.fadeVolumeNow(handle, target, durationMs);
  }

  private fadeVolumeNow(handle: number, target: number, durationMs: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    if (durationMs <= 0) {
      t.volume = target;
      t.fading = false;
      if (t.gain) t.gain.gain.value = t.volume;
      return;
    }
    t.fadeStart = t.volume;
    t.fadeTarget = target;
    t.fadeDuration = durationMs / 1000;
    t.fadeElapsed = 0;
    t.fading = true;
  }

  isFading(handle: number): boolean {
    const t = this.tracks.get(handle);
    if (!t) return false;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical) return !t.logical.unloaded && t.logical.fading;
    }
    return t.fading;
  }

  setPan(handle: number, pan: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical?.unloaded) return;
    }
    const clamped = clamp(pan, -1, 1);
    if (this.deferAction(() => this.setPanNow(handle, clamped))) {
      this.ensureLogical(t).pan = clamped;
      return;
    }
    this.setPanNow(handle, clamped);
  }

  private setPanNow(handle: number, pan: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    t.pan = pan;
    if (t.panNode) t.panNode.pan.value = t.pan;
  }

  getPan(handle: number): number {
    const t = this.tracks.get(handle);
    if (!t) return 0;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical) return t.logical.unloaded ? 0 : t.logical.pan;
    }
    return t.pan;
  }

  setFrequency(handle: number, hz: number): void {
    const t = this.tracks.get(handle);
    if (!t || !Number.isFinite(hz) || hz <= 0) return;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical?.unloaded) return;
    }
    if (this.deferAction(() => this.setFrequencyNow(handle, hz))) {
      this.ensureLogical(t).frequency = hz;
      return;
    }
    this.setFrequencyNow(handle, hz);
  }

  private setFrequencyNow(handle: number, hz: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    if (t.asset?.kind === "stream" && t.playing && !t.paused) {
      t.streamOffset = this.streamCurrentPosition(t);
      if (this.context) t.streamStartTime = this.context.currentTime;
    }
    t.frequency = hz;
    if (t.source) t.source.playbackRate.value = hz / 44100;
  }

  getFrequency(handle: number): number {
    const t = this.tracks.get(handle);
    if (!t) return 44100;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical) return t.logical.unloaded ? 44100 : t.logical.frequency;
    }
    return t.frequency;
  }

  setMasterVolume(volume: number): void {
    const clamped = clamp(volume, 0, 1);
    if (this.deferAction(() => this.setMasterVolumeNow(clamped))) {
      this.syncLogical();
      this.logicalMasterVolume = clamped;
      return;
    }
    this.setMasterVolumeNow(clamped);
  }

  private setMasterVolumeNow(volume: number): void {
    this.masterVolume = volume;
    if (this.masterGain) this.masterGain.gain.value = this.masterVolume;
  }

  getMasterVolume(): number {
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (this.logicalMasterVolume !== null) return this.logicalMasterVolume;
    }
    return this.masterVolume;
  }

  getDuration(handle: number): number {
    const t = this.tracks.get(handle);
    if (!t || t.failed || t.unloaded) return 0;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical?.unloaded) return 0;
    }
    if (!t.ready && t.meta?.duration === undefined) {
      this.holdTrack(handle, t);
    }
    return this.trackDuration(t);
  }

  getPosition(handle: number): number {
    const t = this.tracks.get(handle);
    if (!t || t.failed || t.unloaded) return 0;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical) return t.logical.unloaded ? 0 : t.logical.position;
    }
    if (!t.ready) this.holdTrack(handle, t);
    return this.audiblePosition(t);
  }

  setPosition(handle: number, seconds: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical?.unloaded) return;
    }
    const pos = Math.max(0, seconds);
    if (this.deferAction(() => this.setPositionNow(handle, pos))) {
      const dur = this.trackDuration(t);
      this.ensureLogical(t).position = dur > 0 ? Math.min(pos, dur) : pos;
      return;
    }
    this.setPositionNow(handle, pos);
  }

  private setPositionNow(handle: number, pos: number): void {
    const t = this.tracks.get(handle);
    if (!t || t.failed || t.unloaded) return;
    if (t.mod) {
      t.mod.setPositionSeconds(pos);
    } else if (t.asset?.kind === "stream") {
      const dur = t.asset.buffer.duration;
      t.streamOffset = dur > 0 ? Math.min(pos, dur) : 0;
      if (t.playing && !t.paused) {
        this.stopStreamSource(t);
        this.startStreamSource(t, t.streamOffset);
      }
    } else {
      const dur = t.meta?.duration ?? 0;
      t.streamOffset = dur > 0 ? Math.min(pos, dur) : pos;
      t.pendingOrder = null;
      this.holdTrack(handle, t);
    }
  }

  getOrder(handle: number): number {
    const t = this.tracks.get(handle);
    if (!t || t.failed || t.unloaded) return 0;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical) return t.logical.unloaded ? 0 : t.logical.order;
    }
    if (!t.ready) this.holdTrack(handle, t);
    return t.mod ? t.mod.getCurrentOrder() : (t.pendingOrder ?? 0);
  }

  setOrder(handle: number, order: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical?.unloaded) return;
    }
    const ord = Math.max(0, Math.trunc(order));
    if (this.deferAction(() => this.setOrderNow(handle, ord))) {
      this.ensureLogical(t).order = ord;
      return;
    }
    this.setOrderNow(handle, ord);
  }

  private setOrderNow(handle: number, order: number): void {
    const t = this.tracks.get(handle);
    if (!t || t.failed || t.unloaded) return;
    if (t.mod) {
      t.mod.setPositionOrderRow(order, 0);
    } else {
      t.pendingOrder = order;
      t.streamOffset = 0;
      this.holdTrack(handle, t);
    }
  }

  getPattern(handle: number): number {
    const t = this.tracks.get(handle);
    if (!t || t.failed || t.unloaded) return 0;
    if (!t.ready) this.holdTrack(handle, t);
    return t.mod?.getCurrentPattern() ?? 0;
  }

  getRow(handle: number): number {
    const t = this.tracks.get(handle);
    if (!t || t.failed || t.unloaded) return 0;
    if (!t.ready) this.holdTrack(handle, t);
    return t.mod?.getCurrentRow() ?? 0;
  }

  getBpm(handle: number): number {
    const t = this.tracks.get(handle);
    if (!t || t.failed || t.unloaded) return 125;
    if (!t.ready && t.meta?.bpm === undefined) this.holdTrack(handle, t);
    return t.mod ? t.mod.getCurrentBpm() : (t.meta?.bpm ?? 125);
  }

  getSpeed(handle: number): number {
    const t = this.tracks.get(handle);
    if (!t || t.failed || t.unloaded) return 6;
    if (!t.ready && t.meta?.speed === undefined) this.holdTrack(handle, t);
    return t.mod ? t.mod.getCurrentSpeed() : (t.meta?.speed ?? 6);
  }

  getNumOrders(handle: number): number {
    const t = this.tracks.get(handle);
    if (!t || t.failed || t.unloaded) return 0;
    if (!t.ready && t.meta?.numOrders === undefined) this.holdTrack(handle, t);
    return t.mod ? t.mod.getNumOrders() : (t.meta?.numOrders ?? 0);
  }

  getNumPatterns(handle: number): number {
    const t = this.tracks.get(handle);
    if (!t || t.failed || t.unloaded) return 0;
    if (!t.ready && t.meta?.numPatterns === undefined) this.holdTrack(handle, t);
    return t.mod ? t.mod.getNumPatterns() : (t.meta?.numPatterns ?? 0);
  }

  getNumChannels(handle: number): number {
    const t = this.tracks.get(handle);
    if (!t || t.failed || t.unloaded) return 0;
    if (!t.ready && t.meta?.numChannels === undefined) this.holdTrack(handle, t);
    return t.mod ? t.mod.getNumChannels() : (t.meta?.numChannels ?? 0);
  }

  getSpectrum(band: number, channel = -1, window: number = SPECTRUM_WINDOW.HAMMING): number {
    let anyReadyPlaying = false;
    for (const [h, t] of this.tracks) {
      if (t.unloaded || t.failed) continue;
      if (t.playing && !t.paused) {
        if (!t.ready) this.holdTrack(h, t);
        else anyReadyPlaying = true;
      }
    }
    if (!this.analyserLeft) return 0;
    const idx = Math.trunc(band);
    if (idx < 0 || idx >= SPECTRUM_BINS) return 0;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      const master = this.logicalMasterVolume ?? this.masterVolume;
      if (master <= 0) return 0;
      let anyPlaying = false;
      for (const t of this.tracks.values()) {
        if (t.failed || t.unloaded) continue;
        const l = t.logical;
        if (l ? !l.unloaded && l.playing && !l.paused && t.ready : t.playing && !t.paused && t.ready) {
          anyPlaying = true;
          break;
        }
      }
      if (this.tracks.size > 0 && !anyPlaying) return 0;
    } else if (this.tracks.size > 0 && !anyReadyPlaying) {
      // Never return stale samples left in the AnalyserNode ring buffer from a previously stopped
      // track when no ready track is currently playing (e.g. on the step that starts a hold).
      return 0;
    }
    const now = this.context ? this.context.currentTime : 0;
    if (this.spectrumDirty || now !== this.spectrumTime) {
      this.analyserLeft.getFloatTimeDomainData(this.timeLeft);
      if (this.analyserRight) {
        this.analyserRight.getFloatTimeDomainData(this.timeRight);
      } else {
        this.timeRight.set(this.timeLeft);
      }
      this.spectrumCache.clear();
      this.spectrumTime = now;
      this.spectrumDirty = false;
    }
    const ch = channel === 0 ? 0 : channel === 1 ? 1 : -1;
    const win = window >= 0 && window <= 5 ? Math.trunc(window) : SPECTRUM_WINDOW.HAMMING;
    const key = (ch + 1) * 8 + win;
    let bins = this.spectrumCache.get(key);
    if (!bins) {
      let input: Float32Array;
      if (ch === 0) {
        input = this.timeLeft;
      } else if (ch === 1) {
        input = this.timeRight;
      } else {
        for (let i = 0; i < FFT_SIZE; i++) {
          this.timeMono[i] = 0.5 * (this.timeLeft[i]! + this.timeRight[i]!);
        }
        input = this.timeMono;
      }
      bins = this.spectrumBuffers.get(key);
      if (!bins) {
        bins = new Float32Array(SPECTRUM_BINS);
        this.spectrumBuffers.set(key, bins);
      }
      computeWindowedSpectrum(input, win, bins, this.fftRe, this.fftIm);
      this.spectrumCache.set(key, bins);
    }
    return bins[idx]!;
  }

  tick(dtSeconds: number): void {
    if (dtSeconds <= 0) return;
    this.spectrumDirty = true;
    for (const t of this.tracks.values()) {
      // Advance fades on ready (already-playing) tracks even while another track holds,
      // while deferring a held track's own fade until its audio starts playing.
      if (t.fading && (!t.hold || t.ready)) {
        t.fadeElapsed += dtSeconds;
        if (t.fadeElapsed >= t.fadeDuration) {
          t.volume = t.fadeTarget;
          t.fading = false;
        } else {
          const frac = t.fadeElapsed / t.fadeDuration;
          t.volume = t.fadeStart + (t.fadeTarget - t.fadeStart) * frac;
        }
        if (t.gain) t.gain.gain.value = t.volume;
      }
      // In headless tests (no AudioContext), step ready tracks directly so order, row, position
      // and end-of-track progress deterministically with game steps.
      if (!this.context && t.playing && !t.paused && t.mod) {
        let remaining = Math.max(1, Math.round(dtSeconds * t.frequency));
        while (remaining > 0 && t.playing) {
          const chunk = Math.min(remaining, SCRIPT_BUFFER_FRAMES);
          const rendered = t.mod.renderFloatStereo(44100, chunk, this.headlessLeft, this.headlessRight);
          if (rendered < chunk) {
            t.playing = false;
            t.paused = false;
            break;
          }
          remaining -= rendered;
        }
      } else if (!this.context && t.playing && !t.paused && t.asset?.kind === "stream") {
        const dur = t.asset.buffer.duration;
        const next = t.streamOffset + dtSeconds * (t.frequency / 44100);
        if (dur > 0) {
          if (t.loop) {
            t.streamOffset = next % dur;
          } else if (next >= dur) {
            t.streamOffset = 0;
            t.playing = false;
            t.paused = false;
          } else {
            t.streamOffset = next;
          }
        } else {
          t.streamOffset = next;
        }
      }
    }
    if (this.pendingActions === 0 && (this.pendingWaitMsFn?.() ?? 0) === 0) {
      this.clearLogical();
    }
  }

  close(): void {
    this.closed = true;
    this.closeController.abort(new MusicFetchError("Closed", false));
    this.defer = null;
    this.pendingWaitMsFn = null;
    this.pendingActions = 0;
    this.loadFetching = false;
    this.prefetchFetching = false;
    this.loadQueue.length = 0;
    this.prefetchQueue.length = 0;
    this.clearLogical();
    for (const handle of [...this.tracks.keys()]) this.unloadNow(handle);
    this.masterGain?.disconnect();
    this.splitter?.disconnect();
    this.analyserLeft?.disconnect();
    this.analyserRight?.disconnect();
    this.spectrumCache.clear();
    this.masterVolume = 1;
    this.spectrumDirty = true;
  }

  getPatternLength(handle: number): number {
    const t = this.tracks.get(handle);
    if (!t || t.failed || t.unloaded) return 0;
    if (!t.ready && t.meta?.firstPatternRows === undefined) this.holdTrack(handle, t);
    return t.mod ? t.mod.getPatternNumRows(t.mod.getCurrentPattern()) : (t.meta?.firstPatternRows ?? 0);
  }

  getNumInstruments(handle: number): number {
    const t = this.tracks.get(handle);
    if (!t || t.failed || t.unloaded) return 0;
    if (!t.ready && t.meta?.numInstruments === undefined) this.holdTrack(handle, t);
    return t.mod ? t.mod.getNumInstruments() : (t.meta?.numInstruments ?? 0);
  }

  getNumSamples(handle: number): number {
    const t = this.tracks.get(handle);
    if (!t || t.failed || t.unloaded) return 0;
    if (!t.ready && t.meta?.numSamples === undefined) this.holdTrack(handle, t);
    return t.mod ? t.mod.getNumSamples() : (t.meta?.numSamples ?? 0);
  }

  setPanSeparation(handle: number, separation: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical?.unloaded) return;
    }
    const clamped = clamp(separation, 0, 2);
    if (this.deferAction(() => this.setPanSeparationNow(handle, clamped))) {
      this.ensureLogical(t).panSeparation = clamped;
      return;
    }
    this.setPanSeparationNow(handle, clamped);
  }

  private setPanSeparationNow(handle: number, separation: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    t.panSeparation = separation;
    t.mod?.setStereoSeparation(t.panSeparation * 100);
  }

  getType(handle: number): number {
    const t = this.tracks.get(handle);
    if (!t || t.failed || t.unloaded) return 0;
    if (!t.ready && t.meta?.type === undefined) this.holdTrack(handle, t);
    return t.mod ? t.mod.getType() : (t.meta?.type ?? 0);
  }

  getPlayingChannels(handle: number): number {
    const t = this.tracks.get(handle);
    if (!t) return 0;
    if (this.hasQueuedPlayback()) {
      this.syncLogical();
      if (t.logical) {
        if (t.logical.unloaded || !t.logical.playing || t.logical.paused) return 0;
        if (t.mod) return t.mod.getCurrentPlayingChannels();
        return t.kind === "stream" ? 1 : 0;
      }
    }
    if (!t.playing || t.paused) return 0;
    if (t.mod) return t.mod.getCurrentPlayingChannels();
    return t.kind === "stream" ? 1 : 0;
  }

  // ---- internal playback helpers ---------------------------------------------------------------

  private startModuleProcessor(t: ActiveTrack): void {
    if (!this.context || !t.gain || !t.mod) return;
    const proc = this.context.createScriptProcessor(SCRIPT_BUFFER_FRAMES, 0, 2);
    const ctx = this.context;
    proc.onaudioprocess = (ev) => {
      const left = ev.outputBuffer.getChannelData(0);
      const right = ev.outputBuffer.getChannelData(1);
      if (!t.playing || t.paused || !t.mod) {
        left.fill(0);
        right.fill(0);
        return;
      }
      const renderRate = clamp(Math.round(ctx.sampleRate * (44100 / Math.max(1000, t.frequency))), 8000, 192000);
      const rendered = t.mod.renderFloatStereo(renderRate, left.length, left, right);
      if (rendered < left.length) {
        left.fill(0, rendered);
        right.fill(0, rendered);
        t.playing = false;
        t.paused = false;
        this.stopModuleProcessor(t);
      }
    };
    proc.connect(t.gain);
    t.processor = proc;
  }

  private stopModuleProcessor(t: ActiveTrack): void {
    if (!t.processor) return;
    t.processor.onaudioprocess = null;
    t.processor.disconnect();
    t.processor = null;
  }

  private startStreamSource(t: ActiveTrack, offsetSeconds: number): void {
    if (!this.context || !t.gain || t.asset?.kind !== "stream") return;
    const src = this.context.createBufferSource();
    src.buffer = t.asset.buffer;
    src.loop = t.loop;
    src.playbackRate.value = t.frequency / 44100;
    src.connect(t.gain);
    const dur = t.asset.buffer.duration;
    const startAt = dur > 0 ? clamp(offsetSeconds, 0, dur) : 0;
    t.streamOffset = startAt;
    t.streamStartTime = this.context.currentTime;
    src.onended = () => {
      if (t.source !== src) return;
      t.source = null;
      t.playing = false;
      t.paused = false;
      t.streamOffset = 0;
    };
    src.start(0, startAt);
    t.source = src;
  }

  private stopStreamSource(t: ActiveTrack): void {
    if (!t.source) return;
    const src = t.source;
    t.source = null;
    src.onended = null;
    try {
      src.stop();
    } catch {
      // Source may already have ended.
    }
    src.disconnect();
  }

  private teardownPlayback(t: ActiveTrack): void {
    this.stopModuleProcessor(t);
    this.stopStreamSource(t);
  }

  private streamCurrentPosition(t: ActiveTrack): number {
    if (t.asset?.kind !== "stream") return t.streamOffset;
    if (!t.playing || t.paused || !this.context) return t.streamOffset;
    const elapsed = (this.context.currentTime - t.streamStartTime) * (t.frequency / 44100);
    const pos = t.streamOffset + Math.max(0, elapsed);
    const dur = t.asset.buffer.duration;
    if (dur <= 0) return 0;
    return t.loop ? pos % dur : Math.min(pos, dur);
  }
}
