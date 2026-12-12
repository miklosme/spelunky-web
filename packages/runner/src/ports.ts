import type { AtlasRect } from "./pack.ts";

/** Blend modes of `draw_set_blend_mode`. */
export const BM = { NORMAL: 0, ADD: 1, MAX: 2, SUBTRACT: 3, EXTENDED: 256 } as const;

/**
 * What the runner needs from a renderer. The runner does all Game Maker geometry (origins,
 * scaling, rotation, text layout) and hands over finished quads in room coordinates, in draw
 * order. Colours are Game Maker BGR integers.
 */
export interface Gfx {
  /** Starts a frame for a game window of the given size in game pixels. */
  frameBegin(windowWidth: number, windowHeight: number): void;
  /** Maps the room rectangle `(x, y, w, h)`, rotated by `angle` degrees, onto a port of the window. */
  setView(x: number, y: number, w: number, h: number, portX: number, portY: number, portW: number, portH: number, angle: number): void;
  /** Fills the current port. */
  clear(color: number, alpha: number): void;
  setBlendMode(mode: number): void;
  /** Texture filtering: false is nearest-neighbour, true is linear. */
  setInterpolation(on: boolean): void;
  /**
   * Draws a quad with corners in the order top-left, top-right, bottom-right, bottom-left.
   * `img` is the atlas rectangle to texture it with, or null for a flat colour.
   */
  quad(
    img: AtlasRect | null,
    x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number,
    c0: number, c1: number, c2: number, c3: number,
    alpha: number,
  ): void;
  /** Ends the frame and shows it. */
  frameEnd(): void;
  /** Creates an offscreen render target surface with the given id and pixel dimensions. */
  surfaceCreate(id: number, width: number, height: number): void;
  /** Frees an offscreen surface and its GPU resources. */
  surfaceFree(id: number): void;
  /** Directs subsequent drawing calls to the given surface, with an orthographic projection `(0, 0, w, h)`. */
  surfaceSetTarget(id: number): void;
  /** Restores drawing to the screen. */
  surfaceResetTarget(): void;
  /** Draws a textured quad sampled from a surface sub-rectangle `(sx, sy, sw, sh)`. */
  surfaceQuad(
    id: number,
    sx: number, sy: number, sw: number, sh: number,
    x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number,
    c0: number, c1: number, c2: number, c3: number,
    alpha: number,
  ): void;
  /** Copies a pixel rectangle from `srcId` `(sx, sy, w, h)` to `dstId` `(dx, dy)`. */
  surfaceCopy(dstId: number, dx: number, dy: number, srcId: number, sx: number, sy: number, w: number, h: number): void;
  /** Reads pixel `(x, y)` of surface `id` as a Game Maker BGR integer. */
  surfaceGetPixel(id: number, x: number, y: number): number;
  /** Presents the backbuffer as it stands (`screen_refresh` and `screen_redraw`). */
  screenRefresh(): void;
  /** Holds presentation for `ms` milliseconds (`sleep`). */
  wait(ms: number): void;
  /** Draws a flat-coloured triangle with per-vertex BGR colour and alpha. */
  triangle(
    x0: number, y0: number, c0: number, a0: number,
    x1: number, y1: number, c1: number, a1: number,
    x2: number, y2: number, c2: number, a2: number,
  ): void;
  /** Draws a 1-pixel line segment with per-vertex BGR colour and alpha. */
  line(
    x0: number, y0: number, c0: number, a0: number,
    x1: number, y1: number, c1: number, a1: number,
  ): void;
  /** Draws a single pixel at `(x, y)` with BGR colour and alpha. */
  point(x: number, y: number, c: number, a: number): void;
  /** Reads the window pixels `(x, y, w, h)` as drawn so far, in drawing order, as RGBA bytes, top row first. */
  screenRead(x: number, y: number, w: number, h: number): Uint8Array;
  /** Creates or replaces run-time image `id` from RGBA bytes. An `AtlasRect` with `page: -1 - id` refers to it in `quad`. */
  imageCreate(id: number, width: number, height: number, rgba: Uint8Array): void;
  /** Frees run-time image `id`. */
  imageFree(id: number): void;
  /** Sets the colour (Game Maker BGR) of the window area outside the views' ports (`window_set_color`). */
  setWindowColor(color: number): void;
  /** Enables or disables 3D mode (`d3d_start` / `d3d_end`), also updating depth test and perspective. */
  d3dSetActive(on: boolean): void;
  /** Sets whether `setView` uses perspective projection when 3D mode is active. */
  d3dSetPerspective(on: boolean): void;
  /** Sets depth testing (`d3d_set_hidden`). */
  d3dSetHidden(on: boolean): void;
  /** Sets depth buffer writing (`d3d_set_zwriteenable`). */
  d3dSetZWrite(on: boolean): void;
  /** Sets the Z depth used by subsequent 2D drawing calls when 3D mode is active (`d3d_set_depth`). */
  d3dSetDepth(depth: number): void;
  /** Sets backface culling (`d3d_set_culling`). */
  d3dSetCulling(on: boolean): void;
  /** Sets whether lighting is enabled (`d3d_set_lighting`). */
  d3dSetLighting(on: boolean): void;
  /** Sets smooth/Gouraud shading vs flat shading (`d3d_set_shading`). */
  d3dSetShading(gouraud: boolean): void;
  /** Sets fog state (`d3d_set_fog`). Colour is Game Maker BGR. */
  d3dSetFog(enabled: boolean, color: number, begin: number, end: number): void;
  /** Sets the ambient light colour (Game Maker BGR) (`d3d_light_define_ambient`). */
  d3dSetAmbient(color: number): void;
  /** Defines light `id` (0..7) as point or directional. Colour is Game Maker BGR. */
  d3dSetLight(id: number, isPoint: boolean, x: number, y: number, z: number, range: number, color: number): void;
  /** Enables or disables light `id` (0..7) (`d3d_light_enable`). */
  d3dSetLightEnable(id: number, enabled: boolean): void;
  /** Sets the 4x4 column-major model transform matrix (`d3d_transform_*`). */
  d3dSetModelMatrix(m: Float32Array): void;
  /** Sets the 4x4 column-major view matrix, and optionally projection matrix (`d3d_set_projection*`). */
  d3dSetProjection(view: Float32Array, proj: Float32Array | null): void;
  /** Sets whether textures repeat (`texture_set_repeat`). */
  d3dSetTextureRepeat(repeat: boolean): void;
  /** Sets whether texture colour is modulated by vertex colour (`texture_set_blending`). */
  d3dSetTextureBlend(modulate: boolean): void;
  /** Clears only the depth buffer (when 3D mode is active and a view does not clear colour). */
  d3dClearDepth(): void;
  /**
   * Draws a 3D primitive batch. `prim` is 0=triangles, 1=lines, 2=points.
   * `vertices` has 12 floats per vertex: `[x, y, z, nx, ny, nz, u, v, r, g, b, a]`.
   */
  d3dDraw(img: AtlasRect | null, prim: number, vertices: Float32Array): void;
}

/** What the runner needs from a sound device. Sounds are named by resource index. */
export interface AudioPort {
  play(sound: number, loop: boolean): void;
  stop(sound: number): void;
  stopAll(): void;
  isPlaying(sound: number): boolean;
  setVolume(sound: number, volume: number): void;
}

export const silentAudio: AudioPort = {
  play() {},
  stop() {},
  stopAll() {},
  isPlaying: () => false,
  setVolume() {},
};

/** A renderer that draws nothing; `quads` counts what the last frame asked for. */
export class NullGfx implements Gfx {
  quads = 0;
  triangles = 0;
  lines = 0;
  points = 0;
  frames = 0;
  surfaces = new Map<number, { width: number; height: number; clearColor: number }>();
  surfaceTarget: number | null = null;
  surfaceQuads = 0;
  refreshes = 0;
  waitedMs = 0;
  images = new Map<number, { width: number; height: number; rgba: Uint8Array }>();
  windowColor = 0;
  frameBegin(): void {
    this.quads = 0;
    this.surfaceQuads = 0;
    this.triangles = 0;
    this.lines = 0;
    this.points = 0;
  }
  setView(): void {}
  clear(color: number): void {
    if (this.surfaceTarget !== null) {
      const s = this.surfaces.get(this.surfaceTarget);
      if (s) s.clearColor = color & 0xffffff;
    }
  }
  setBlendMode(): void {}
  setInterpolation(): void {}
  quad(): void {
    this.quads++;
  }
  frameEnd(): void {
    this.frames++;
  }
  surfaceCreate(id: number, width: number, height: number): void {
    this.surfaces.set(id, { width, height, clearColor: 0 });
  }
  surfaceFree(id: number): void {
    if (this.surfaceTarget === id) this.surfaceTarget = null;
    this.surfaces.delete(id);
  }
  surfaceSetTarget(id: number): void {
    if (this.surfaces.has(id)) this.surfaceTarget = id;
  }
  surfaceResetTarget(): void {
    this.surfaceTarget = null;
  }
  surfaceQuad(): void {
    this.quads++;
    this.surfaceQuads++;
  }
  surfaceCopy(dstId: number, _dx: number, _dy: number, srcId: number): void {
    const src = this.surfaces.get(srcId);
    const dst = this.surfaces.get(dstId);
    if (src && dst) dst.clearColor = src.clearColor;
  }
  surfaceGetPixel(id: number, x: number, y: number): number {
    const s = this.surfaces.get(id);
    if (!s) return 0;
    const cx = Math.max(0, x);
    const cy = Math.max(0, y);
    if (cx >= s.width || cy >= s.height) return 0;
    return s.clearColor;
  }
  screenRefresh(): void {
    this.refreshes++;
  }
  wait(ms: number): void {
    if (ms > 0) this.waitedMs += ms;
  }
  triangle(): void {
    this.triangles++;
  }
  line(): void {
    this.lines++;
  }
  point(): void {
    this.points++;
  }
  screenRead(_x: number, _y: number, w: number, h: number): Uint8Array {
    return new Uint8Array(Math.max(0, w) * Math.max(0, h) * 4);
  }
  imageCreate(id: number, width: number, height: number, rgba: Uint8Array): void {
    (this.images ??= new Map()).set(id, { width, height, rgba: new Uint8Array(rgba) });
  }
  imageFree(id: number): void {
    this.images?.delete(id);
  }
  setWindowColor(color: number): void {
    this.windowColor = color & 0xffffff;
  }
  d3dDraws = 0;
  d3dSetActive(_on: boolean): void {}
  d3dSetPerspective(_on: boolean): void {}
  d3dSetHidden(_on: boolean): void {}
  d3dSetZWrite(_on: boolean): void {}
  d3dSetDepth(_depth: number): void {}
  d3dSetCulling(_on: boolean): void {}
  d3dSetLighting(_on: boolean): void {}
  d3dSetShading(_gouraud: boolean): void {}
  d3dSetFog(_enabled: boolean, _color: number, _begin: number, _end: number): void {}
  d3dSetAmbient(_color: number): void {}
  d3dSetLight(_id: number, _isPoint: boolean, _x: number, _y: number, _z: number, _range: number, _color: number): void {}
  d3dSetLightEnable(_id: number, _enabled: boolean): void {}
  d3dSetModelMatrix(_m: Float32Array): void {}
  d3dSetProjection(_view: Float32Array, _proj: Float32Array | null): void {}
  d3dSetTextureRepeat(_repeat: boolean): void {}
  d3dSetTextureBlend(_modulate: boolean): void {}
  d3dClearDepth(): void {}
  d3dDraw(_img: AtlasRect | null, _prim: number, _vertices: Float32Array): void {
    this.d3dDraws++;
  }
}

/** FFT window types matching FMOD Ex's `FMOD_DSP_FFT_WINDOW` enum. */
export const SPECTRUM_WINDOW = {
  RECT: 0,
  TRIANGLE: 1,
  HAMMING: 2,
  HANNING: 3,
  BLACKMAN: 4,
  BLACKMANHARRIS: 5,
} as const;

/**
 * What the runner needs from a tracker / stream music player (for DLL music libraries such as
 * BASS/BGM, FMOD/jbfmod, SuperSound and SXMS). Handles are positive integers returned by `load`;
 * volume is normalized to `[0, 1]`, pan to `[-1, 1]`, and time / duration / position are in
 * seconds unless stated otherwise.
 */
export interface MusicPort {
  /** Loads a music file by filename. Returns a handle >= 1, or 0 on failure. */
  load(filename: string): number;
  /** Unloads a previously loaded track handle. */
  unload(handle: number): void;
  /** True if `handle` refers to a currently loaded track. */
  isLoaded(handle: number): boolean;
  /** Starts playing `handle` from the beginning (or restarts if already playing). */
  play(handle: number, loop: boolean): void;
  /** Stops `handle` and resets its playback position to the start. */
  stop(handle: number): void;
  /** Pauses `handle` without resetting its position. */
  pause(handle: number): void;
  /** Resumes a paused `handle` (or starts it if stopped). */
  resume(handle: number): void;
  /** True if `handle` is actively playing (not stopped and not paused). */
  isPlaying(handle: number): boolean;
  /** True if `handle` is currently paused. */
  isPaused(handle: number): boolean;
  /** True if `handle` is configured to loop. */
  isLooping(handle: number): boolean;
  /** Updates whether `handle` loops when it reaches the end. */
  setLooping(handle: number, loop: boolean): void;
  /** Sets the track's volume in `[0, 1]`. */
  setVolume(handle: number, volume: number): void;
  /** Returns the track's current volume in `[0, 1]`. */
  getVolume(handle: number): number;
  /** Fades the track's volume to `targetVolume` (`[0, 1]`) over `durationMs` milliseconds. */
  fadeVolume(handle: number, targetVolume: number, durationMs: number): void;
  /** True if a volume fade is currently in progress on `handle`. */
  isFading(handle: number): boolean;
  /** Sets stereo pan in `[-1, 1]` (0 = center). */
  setPan(handle: number, pan: number): void;
  /** Returns stereo pan in `[-1, 1]`. */
  getPan(handle: number): number;
  /** Sets playback frequency / sample rate in Hz. */
  setFrequency(handle: number, hz: number): void;
  /** Returns playback frequency / sample rate in Hz. */
  getFrequency(handle: number): number;
  /** Sets master volume in `[0, 1]` across all tracks. */
  setMasterVolume(volume: number): void;
  /** Returns master volume in `[0, 1]`. */
  getMasterVolume(): number;
  /** Returns track duration in seconds, or 0 if unknown. */
  getDuration(handle: number): number;
  /** Returns current playback position in seconds. */
  getPosition(handle: number): number;
  /** Seeks to `seconds` from the start of the track. */
  setPosition(handle: number, seconds: number): void;
  /** Returns current tracker order (song position), or 0. */
  getOrder(handle: number): number;
  /** Seeks to tracker `order`. */
  setOrder(handle: number, order: number): void;
  /** Returns current tracker pattern index, or 0. */
  getPattern(handle: number): number;
  /** Returns current tracker row within the pattern, or 0. */
  getRow(handle: number): number;
  /** Returns current tracker BPM, or 125. */
  getBpm(handle: number): number;
  /** Returns current tracker speed (ticks per row), or 6. */
  getSpeed(handle: number): number;
  /** Returns the number of orders in the module, or 0. */
  getNumOrders(handle: number): number;
  /** Returns the number of patterns in the module, or 0. */
  getNumPatterns(handle: number): number;
  /** Returns the number of channels in the module, or 0. */
  getNumChannels(handle: number): number;
  /**
   * Returns the FFT spectrum magnitude at bin `band` (`0..511`) in `[0, 1]`.
   * `channel`: `-1` (default) for mono mix, `0` for left, `1` for right.
   * `window`: `SPECTRUM_WINDOW` value (default `HAMMING`).
   */
  getSpectrum(band: number, channel?: number, window?: number): number;
  /** Advances any time-based state (such as volume fades) by `dtSeconds`. */
  tick(dtSeconds: number): void;
  /** Stops and unloads all tracks, resetting player state. */
  close(): void;
  /** Returns the number of rows in the current pattern, or 0. */
  getPatternLength(handle: number): number;
  /** Returns the number of instruments in the module, or 0. */
  getNumInstruments(handle: number): number;
  /** Returns the number of samples in the module, or 0. */
  getNumSamples(handle: number): number;
  /** Sets stereo pan separation in `[0, 1]` (0 = mono, 1 = full stereo). */
  setPanSeparation(handle: number, separation: number): void;
  /** Returns the FMOD module type constant (0=none, 1=MOD, 2=S3M, 3=XM, 4=IT, 5=MIDI). */
  getType(handle: number): number;
  /** Returns the number of currently active/playing channels in the module, or 0. */
  getPlayingChannels(handle: number): number;
}

interface SilentTrack {
  filename: string;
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
  frequency: number;
  position: number;
  order: number;
  row: number;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Extracts a lowercased basename from a Game Maker path for case-insensitive music lookup. */
export function musicBaseKey(path: string): string {
  const norm = path.replace(/\\/g, "/");
  const slash = norm.lastIndexOf("/");
  return (slash >= 0 ? norm.slice(slash + 1) : norm).toLowerCase();
}

/**
 * Silent default `MusicPort` for headless runs and tests.
 * Keeps all playback, volume, fade and seek state that games read back. When constructed with a
 * pack's music list, `load` fails (returns 0) for files absent from the pack, matching the original.
 */
export class SilentMusic implements MusicPort {
  private nextHandle = 1;
  private readonly tracks = new Map<number, SilentTrack>();
  private readonly available: Set<string> | null;
  private masterVolume = 1;

  constructor(available?: readonly { name: string; file: string }[]) {
    if (available) {
      this.available = new Set();
      for (const entry of available) {
        this.available.add(musicBaseKey(entry.name));
        this.available.add(musicBaseKey(entry.file));
      }
    } else {
      this.available = null;
    }
  }

  load(filename: string): number {
    if (!filename) return 0;
    if (this.available && !this.available.has(musicBaseKey(filename))) return 0;
    const handle = this.nextHandle++;
    this.tracks.set(handle, {
      filename,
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
      frequency: 44100,
      position: 0,
      order: 0,
      row: 0,
    });
    return handle;
  }

  unload(handle: number): void {
    this.tracks.delete(handle);
  }

  isLoaded(handle: number): boolean {
    return this.tracks.has(handle);
  }

  play(handle: number, loop: boolean): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    t.playing = true;
    t.paused = false;
    t.loop = loop;
    t.position = 0;
    t.order = 0;
    t.row = 0;
  }

  stop(handle: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    t.playing = false;
    t.paused = false;
    t.position = 0;
    t.order = 0;
    t.row = 0;
  }

  pause(handle: number): void {
    const t = this.tracks.get(handle);
    if (!t || !t.playing) return;
    t.paused = true;
  }

  resume(handle: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    if (t.paused) {
      t.paused = false;
    } else if (!t.playing) {
      t.playing = true;
      t.paused = false;
    }
  }

  isPlaying(handle: number): boolean {
    const t = this.tracks.get(handle);
    return !!t && t.playing && !t.paused;
  }

  isPaused(handle: number): boolean {
    const t = this.tracks.get(handle);
    return !!t && t.playing && t.paused;
  }

  isLooping(handle: number): boolean {
    return this.tracks.get(handle)?.loop ?? false;
  }

  setLooping(handle: number, loop: boolean): void {
    const t = this.tracks.get(handle);
    if (t) t.loop = loop;
  }

  setVolume(handle: number, volume: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    t.volume = clamp01(volume);
    t.fading = false;
  }

  getVolume(handle: number): number {
    return this.tracks.get(handle)?.volume ?? 0;
  }

  fadeVolume(handle: number, targetVolume: number, durationMs: number): void {
    const t = this.tracks.get(handle);
    if (!t) return;
    const target = clamp01(targetVolume);
    if (durationMs <= 0) {
      t.volume = target;
      t.fading = false;
      return;
    }
    t.fadeStart = t.volume;
    t.fadeTarget = target;
    t.fadeDuration = durationMs / 1000;
    t.fadeElapsed = 0;
    t.fading = true;
  }

  isFading(handle: number): boolean {
    return this.tracks.get(handle)?.fading ?? false;
  }

  setPan(handle: number, pan: number): void {
    const t = this.tracks.get(handle);
    if (t) t.pan = Math.max(-1, Math.min(1, pan));
  }

  getPan(handle: number): number {
    return this.tracks.get(handle)?.pan ?? 0;
  }

  setFrequency(handle: number, hz: number): void {
    const t = this.tracks.get(handle);
    if (t) t.frequency = hz;
  }

  getFrequency(handle: number): number {
    return this.tracks.get(handle)?.frequency ?? 44100;
  }

  setMasterVolume(volume: number): void {
    this.masterVolume = clamp01(volume);
  }

  getMasterVolume(): number {
    return this.masterVolume;
  }

  getDuration(_handle: number): number {
    return 0;
  }

  getPosition(handle: number): number {
    return this.tracks.get(handle)?.position ?? 0;
  }

  setPosition(handle: number, seconds: number): void {
    const t = this.tracks.get(handle);
    if (t) t.position = Math.max(0, seconds);
  }

  getOrder(handle: number): number {
    return this.tracks.get(handle)?.order ?? 0;
  }

  setOrder(handle: number, order: number): void {
    const t = this.tracks.get(handle);
    if (t) t.order = Math.max(0, Math.trunc(order));
  }

  getPattern(_handle: number): number {
    return 0;
  }

  getRow(handle: number): number {
    return this.tracks.get(handle)?.row ?? 0;
  }

  getBpm(_handle: number): number {
    return 125;
  }

  getSpeed(_handle: number): number {
    return 6;
  }

  getNumOrders(_handle: number): number {
    return 0;
  }

  getNumPatterns(_handle: number): number {
    return 0;
  }

  getNumChannels(_handle: number): number {
    return 0;
  }

  getSpectrum(_band: number, _channel?: number, _window?: number): number {
    return 0;
  }

  tick(dtSeconds: number): void {
    if (dtSeconds <= 0) return;
    for (const t of this.tracks.values()) {
      if (t.playing && !t.paused) t.position += dtSeconds;
      if (t.fading) {
        t.fadeElapsed += dtSeconds;
        if (t.fadeElapsed >= t.fadeDuration) {
          t.volume = t.fadeTarget;
          t.fading = false;
        } else {
          const frac = t.fadeElapsed / t.fadeDuration;
          t.volume = t.fadeStart + (t.fadeTarget - t.fadeStart) * frac;
        }
      }
    }
  }

  close(): void {
    this.tracks.clear();
    this.masterVolume = 1;
  }

  getPatternLength(_handle: number): number {
    return 0;
  }

  getNumInstruments(_handle: number): number {
    return 0;
  }

  getNumSamples(_handle: number): number {
    return 0;
  }

  setPanSeparation(_handle: number, _separation: number): void {}

  getType(_handle: number): number {
    return 0;
  }

  getPlayingChannels(_handle: number): number {
    return 0;
  }
}

/** Persistent storage for files a game writes. Keys are normalized paths; values are latin1 byte strings. */
export interface StoragePort {
  get(key: string): string | null;
  set(key: string, value: string): void;
  delete(key: string): void;
  keys(): string[];
}

/** In-memory storage for headless runs and tests. */
export class MemoryStorage implements StoragePort {
  private readonly data = new Map<string, string>();
  get(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  set(key: string, value: string): void {
    this.data.set(key, value);
  }
  delete(key: string): void {
    this.data.delete(key);
  }
  keys(): string[] {
    return [...this.data.keys()];
  }
}

/** What the runner needs from a clock for `current_time`, date/time variables and `sleep`. */
export interface ClockPort {
  /** Whole milliseconds elapsed since runner start (32-bit unsigned, like Win32 `GetTickCount`). */
  nowMs(): number;
  /** Current date/time used by `current_year` .. `current_second`. */
  date(): Date;
  /** Advances the clock by one room step (`ms` milliseconds). No-op on a real-time clock. */
  step(ms: number): void;
  /** Advances the clock by `ms` whole milliseconds on `sleep(ms)`. */
  sleep(ms: number): void;
  /** Called by a real-time host when `dtMs` of queued sleep time has elapsed on the wall clock. */
  consumeWait?(dtMs: number): void;
}

/** Deterministic clock for headless runs and tests: advances with steps and `sleep`. */
export class DeterministicClock implements ClockPort {
  private elapsedMs = 0;
  private readonly baseEpochMs: number;

  constructor(baseEpochMs = new Date(2020, 0, 1, 0, 0, 0).getTime()) {
    this.baseEpochMs = baseEpochMs;
  }

  nowMs(): number {
    return Math.trunc(this.elapsedMs) >>> 0;
  }

  date(): Date {
    return new Date(this.baseEpochMs + Math.trunc(this.elapsedMs));
  }

  step(ms: number): void {
    if (ms > 0 && Number.isFinite(ms)) this.elapsedMs += ms;
  }

  sleep(ms: number): void {
    if (ms > 0 && Number.isFinite(ms)) this.elapsedMs += Math.trunc(ms);
  }
}

/** Real-time clock for browser runs: whole milliseconds since start, shifted forward by `sleep`. */
export class SystemClock implements ClockPort {
  private readonly startMs = performance.now();
  private sleepOffsetMs = 0;

  nowMs(): number {
    return Math.trunc(performance.now() - this.startMs + this.sleepOffsetMs) >>> 0;
  }

  date(): Date {
    return new Date(Date.now() + this.sleepOffsetMs);
  }

  step(_ms: number): void {}

  sleep(ms: number): void {
    if (ms > 0 && Number.isFinite(ms)) this.sleepOffsetMs += Math.trunc(ms);
  }

  consumeWait(dtMs: number): void {
    if (dtMs > 0 && this.sleepOffsetMs > 0) {
      this.sleepOffsetMs = Math.max(0, this.sleepOffsetMs - dtMs);
    }
  }
}

/** Host window / browser integration: cursor, visibility, pointer lock, fullscreen, debug output and child programs. */
export interface HostPort {
  joystick?(id: number): { axes: readonly number[]; buttons: readonly number[]; pov: number | null } | undefined;
  setCursor(cursor: number): void;
  setVisible(visible: boolean): void;
  requestPointerLock(): void;
  debugMessage(message: string): void;
  /**
   * Launches a child program (`execute_program`). Returns `true` if `prog` mapped to a known
   * program and the launch was accepted (when `wait` is true, the host must call `onDone` when
   * the child finishes); returns `false` if `prog` maps to nothing.
   */
  executeProgram(prog: string, arg: string, wait: boolean, onDone: () => void): boolean;
  setFullscreen(fullscreen: boolean): void;
  isFullscreen(): boolean;
  /** Called when a Game Maker error box opens (`show_error` or a displayed runtime `GmlError`). */
  errorDialog?(text: string, abort: boolean): void;
  /** Shows a blocking yes/no question (`show_question`). */
  showQuestion(text: string): boolean;
  showInfo?(text: string): void;
  /** Prompts for a string (`get_string`). Returns `null` if cancelled. */
  getString(text: string, def: string): string | null;
  /** Prompts for a number (`get_integer`). Returns `null` if cancelled or non-numeric. */
  getInteger(text: string, def: number): number | null;
  /** Prompts for an existing filename to open (`get_open_filename`). Returns `""` if cancelled. */
  getOpenFilename(filter: string, fname: string, existingFiles: readonly string[]): string;
  /** Prompts for a filename to save (`get_save_filename`). Returns `""` if cancelled. */
  getSaveFilename(filter: string, fname: string): string;
}

/** Headless default `HostPort` that records host calls without touching any browser API. */
export class NullHost implements HostPort {
  cursor = 0;
  visible = true;
  fullscreen = false;
  pointerLockRequested = false;
  debugMessages: string[] = [];
  executedPrograms: { prog: string; arg: string; wait: boolean }[] = [];
  errorDialogs: { text: string; abort: boolean }[] = [];
  questionAnswers: boolean[] = [];
  stringAnswers: (string | null)[] = [];
  integerAnswers: (number | null)[] = [];
  openFilenameAnswers: string[] = [];
  saveFilenameAnswers: string[] = [];
  questionCalls: string[] = [];
  stringCalls: { text: string; def: string }[] = [];
  integerCalls: { text: string; def: number }[] = [];
  openFilenameCalls: { filter: string; fname: string; existingFiles: string[] }[] = [];
  saveFilenameCalls: { filter: string; fname: string }[] = [];

  setCursor(cursor: number): void {
    this.cursor = cursor;
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
  }

  requestPointerLock(): void {
    this.pointerLockRequested = true;
  }

  debugMessage(message: string): void {
    this.debugMessages.push(message);
  }

  executeProgram(prog: string, arg: string, wait: boolean, _onDone: () => void): boolean {
    this.executedPrograms.push({ prog, arg, wait });
    return false;
  }

  setFullscreen(fullscreen: boolean): void {
    this.fullscreen = fullscreen;
  }

  isFullscreen(): boolean {
    return this.fullscreen;
  }

  errorDialog(text: string, abort: boolean): void {
    this.errorDialogs.push({ text, abort });
  }

  showQuestion(text: string): boolean {
    this.questionCalls.push(text);
    return this.questionAnswers.shift() ?? false;
  }

  getString(text: string, def: string): string | null {
    this.stringCalls.push({ text, def });
    return this.stringAnswers.length > 0 ? this.stringAnswers.shift()! : null;
  }

  getInteger(text: string, def: number): number | null {
    this.integerCalls.push({ text, def });
    return this.integerAnswers.length > 0 ? this.integerAnswers.shift()! : null;
  }

  getOpenFilename(filter: string, fname: string, existingFiles: readonly string[]): string {
    this.openFilenameCalls.push({ filter, fname, existingFiles: [...existingFiles] });
    return this.openFilenameAnswers.shift() ?? "";
  }

  getSaveFilename(filter: string, fname: string): string {
    this.saveFilenameCalls.push({ filter, fname });
    return this.saveFilenameAnswers.shift() ?? "";
  }
}
