import { BM, type AtlasRect, type Gfx } from "@cactusquid/runner";
import { GL3D } from "./gl3d.ts";

const VERTEX_SHADER = `#version 300 es
in vec2 aPosition;
in vec2 aUv;
in vec4 aColor;
uniform mat3 uProjection;
uniform float uPointSize;
out vec2 vUv;
out vec4 vColor;
void main() {
  vUv = aUv;
  vColor = aColor;
  gl_Position = vec4((uProjection * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
  gl_PointSize = uPointSize;
}`;

const FRAGMENT_SHADER = `#version 300 es
precision mediump float;
in vec2 vUv;
in vec4 vColor;
uniform sampler2D uTexture;
out vec4 color;
void main() {
  color = texture(uTexture, vUv) * vColor;
}`;

/** Bytes per vertex: x, y, u, v as floats, then RGBA as four bytes. */
const VERTEX_SIZE = 20;

const TEX_WHITE = 0;
const TEX_ATLAS = 1;
const TEX_IMAGE = 2;
const TEX_SURFACE = 3;

const PRIM_TRIANGLES = 0;
const PRIM_LINES = 1;
const PRIM_POINTS = 2;

/**
 * Assumed time (ms) of one un-slept `screen_refresh()` call.
 *
 * Assumption: all 72 dumps have display synchronization off (`use_synchronization = false`), so
 * Game Maker 6/7 presented immediately without waiting for vblank (Direct3D 8 `Present` with
 * `D3DPRESENT_INTERVAL_IMMEDIATE`; see OpenGMK `gml/kernel.rs:484-518`). On 2005-2008 PCs a
 * 640x480 unsynchronized present cost ~2-3 ms (~330-500 Hz uncapped). At 2.5 ms, Cactus Arcade's
 * 100-refresh launch fade plays in 250 ms at any display rate, and This Is Infinity's 5 refreshes
 * per step total 12.5 ms, staying inside both its 40 Hz (25 ms) and 60 Hz (16.67 ms) room steps.
 */
export const UNSLEPT_REFRESH_MS = 2.5;

export interface PlaybackAdvanceResult {
  /** Whether playback is still holding (more `sleep` or un-slept `screen_refresh` time remains). */
  waiting: boolean;
  /** Total milliseconds consumed from `dtMs` by waits and un-slept refreshes. */
  consumedMs: number;
  /** Milliseconds consumed from `dtMs` specifically by explicit `sleep` waits. */
  sleepConsumedMs: number;
}

export type PlaybackQueueItem<Ops, Snap> =
  | { kind: "ops"; data: Ops; present: boolean; refresh: boolean }
  | { kind: "snapshot"; data: Snap; refresh: boolean }
  | { kind: "wait"; ms: number }
  | { kind: "action"; fn: () => void };

/**
 * Time-based playback queue shared by `WebGLGfx` and unit tests.
 *
 * Explicit `sleep` waits advance by their exact millisecond duration. Consecutive un-slept
 * `screen_refresh` bursts advance by `UNSLEPT_REFRESH_MS` per refresh, independent of the
 * display's refresh rate, so intermediate frames that fall between browser refreshes are executed
 * onto the backbuffer without stalling gameplay.
 */
export class PlaybackQueue<Ops, Snap> {
  items: PlaybackQueueItem<Ops, Snap>[] = [];
  refreshWaitMs = 0;
  inRefreshBurst = false;

  clear(): void {
    this.items = [];
    this.refreshWaitMs = 0;
    this.inRefreshBurst = false;
  }

  /** Whether any `sleep` wait or multi-frame un-slept `screen_refresh` burst is holding playback. */
  isWaiting(): boolean {
    if (this.refreshWaitMs > 0) return true;
    let seenRefresh = this.inRefreshBurst;
    for (const item of this.items) {
      if (item.kind === "wait") return true;
      const isPresent = item.kind === "snapshot" || (item.kind === "ops" && item.present);
      if (isPresent) {
        if (seenRefresh) return true;
        if (item.refresh) seenRefresh = true;
      }
    }
    return false;
  }

  /** Total milliseconds of waits (explicit `sleep` and un-slept `screen_refresh` bursts) pending in the queue. */
  pendingWaitMs(): number {
    let total = this.refreshWaitMs;
    let burstCount = this.inRefreshBurst ? 1 : 0;
    let seenRefresh = this.inRefreshBurst;
    for (const item of this.items) {
      if (item.kind === "wait") {
        total += item.ms;
        seenRefresh = false;
        burstCount = 0;
      } else {
        const isPresent = item.kind === "snapshot" || (item.kind === "ops" && item.present);
        if (isPresent) {
          if (seenRefresh) {
            total += UNSLEPT_REFRESH_MS;
            burstCount++;
          }
          if (item.refresh) {
            seenRefresh = true;
            if (burstCount === 0) burstCount = 1;
          } else {
            seenRefresh = false;
            burstCount = 0;
          }
        }
      }
    }
    if (seenRefresh && burstCount >= 2) total += UNSLEPT_REFRESH_MS;
    return total;
  }

  private hasPresentBeforeWait(): boolean {
    for (const item of this.items) {
      if (item.kind === "wait") return false;
      if (item.kind === "snapshot" || (item.kind === "ops" && item.present)) return true;
    }
    return false;
  }

  private hasWaitAhead(): boolean {
    for (const item of this.items) {
      if (item.kind === "wait") return true;
      if (item.kind === "snapshot" || (item.kind === "ops" && item.present)) return false;
    }
    return false;
  }

  advance(
    dtMs: number,
    handlers: {
      onOps: (data: Ops, present: boolean) => void;
      onSnapshot: (data: Snap) => void;
      onWait?: (stepMs: number) => void;
    },
  ): PlaybackAdvanceResult & { presented: boolean } {
    let remaining = Math.max(0, dtMs);
    let consumedMs = 0;
    let sleepConsumedMs = 0;
    let presented = false;

    const drainRefreshWait = (): boolean => {
      if (this.refreshWaitMs <= 0) return true;
      if (remaining < this.refreshWaitMs) {
        this.refreshWaitMs -= remaining;
        consumedMs += remaining;
        remaining = 0;
        return false;
      }
      const step = this.refreshWaitMs;
      remaining -= step;
      consumedMs += step;
      this.refreshWaitMs = 0;
      return true;
    };

    const scheduleRefreshDwell = (isRefresh: boolean): void => {
      if (!isRefresh) {
        this.inRefreshBurst = false;
        return;
      }
      if (this.hasPresentBeforeWait()) {
        this.inRefreshBurst = true;
        this.refreshWaitMs = UNSLEPT_REFRESH_MS;
      } else if (this.inRefreshBurst && !this.hasWaitAhead()) {
        this.inRefreshBurst = false;
        this.refreshWaitMs = UNSLEPT_REFRESH_MS;
      } else {
        this.inRefreshBurst = false;
      }
    };

    while (true) {
      if (!drainRefreshWait()) {
        return { waiting: true, consumedMs, sleepConsumedMs, presented };
      }
      if (this.items.length === 0) {
        this.inRefreshBurst = false;
        return { waiting: false, consumedMs, sleepConsumedMs, presented };
      }
      const head = this.items[0]!;
      if (head.kind === "ops") {
        this.items.shift();
        handlers.onOps(head.data, head.present);
        if (head.present) {
          presented = true;
          scheduleRefreshDwell(head.refresh);
        }
      } else if (head.kind === "snapshot") {
        this.items.shift();
        handlers.onSnapshot(head.data);
        presented = true;
        scheduleRefreshDwell(head.refresh);
      } else if (head.kind === "action") {
        this.items.shift();
        head.fn();
      } else {
        this.inRefreshBurst = false;
        if (remaining < head.ms) {
          head.ms -= remaining;
          consumedMs += remaining;
          sleepConsumedMs += remaining;
          if (remaining > 0) handlers.onWait?.(remaining);
          return { waiting: true, consumedMs, sleepConsumedMs, presented };
        }
        const step = head.ms;
        remaining -= step;
        consumedMs += step;
        sleepConsumedMs += step;
        this.items.shift();
        if (step > 0) handlers.onWait?.(step);
      }
    }
  }
}

/** Maximum elapsed time (ms) caught up in game steps on a single tick, matching `Game.advance`. */
const MAX_CATCH_UP_MS = 250;
/** Fraction of a room step within which the smoothed display interval matches the room's rate (1:1 lockstep). */
const STEP_SNAP = 0.05;
/** Number of recent display frame intervals averaged (1-trimmed mean) to decide whether the display matches room speed. */
const RATE_WINDOW = 16;
/**
 * Minimum fraction of a step remaining in a 1:1 display frame after a spilled un-slept refresh
 * burst finishes to start the next step immediately instead of deferring it to the next display
 * frame. 0.75 keeps a 5-refresh burst (12.5 ms at 60 Hz) completing inside its display frame.
 */
const DEFER_BURST_FRACTION = 0.75;
/** Rounding guard (ms) so floating-point frame deltas landing on a step boundary stay at the end of the finished step. */
const STEP_EPS_MS = 1e-6;

export interface FrameLoopHooks {
  /** Current room speed in steps per second. */
  roomSpeed(): number;
  /** Whether the host has stopped (e.g. `game_end()` finished and disposed GPU state). */
  isStopped(): boolean;
  /** Whether the game cannot advance further (`ended || waitingForProgram`). */
  isBlocked(): boolean;
  /** Runs one game step (`game.step()`). */
  step(): void;
  /** Whether the playback queue is currently waiting on a `sleep` or un-slept refresh burst. */
  isPlaybackWaiting(): boolean;
  /** Advances recorded playback by up to `dtMs` milliseconds. */
  advancePlayback(dtMs: number): PlaybackAdvanceResult;
  /** Called whenever explicit `sleep` wait time is consumed. */
  onSleepConsumed?(ms: number): void;
  /** Called when playback is idle; return `true` if the host stopped or handed off (e.g. end or child launch). */
  onPlaybackIdle?(): boolean;
  /** Called once per tick before stepping (e.g. pointer-lock heartbeat). */
  onBeforeStep?(): void;
}

/**
 * Chronological step and playback scheduler for the browser frame loop.
 *
 * Within each display interval `[0, dtMs]`, recorded `sleep` waits and un-slept `screen_refresh`
 * bursts advance first and count against the current step's `1000 / room_speed` budget (clamped
 * at 0 for explicit `sleep`s and multi-step fades so waits longer than a step never build catch-up
 * debt). Otherwise elapsed time is strictly conserved: `steps * stepMs - stepCountdownMs === elapsed`
 * with `-stepMs < stepCountdownMs <= stepMs`, so `steps` stays within one of `elapsed * room_speed`
 * under arbitrary display jitter. Whether the display matches the room's rate is decided from a
 * smoothed display interval (a 1-trimmed mean over the last `RATE_WINDOW` non-hitch frames) rather
 * than a single frame's delta; while matched, ticks stay phase-locked at 1 step per display frame
 * and absorb any slow rate difference with a single skipped or doubled frame per beat period.
 */
export class FrameLoop {
  /**
   * Signed milliseconds remaining until the next step begins.
   * Positive while waiting inside a step; negative (bounded above `-stepMs`) when a phase-locked
   * 1:1 tick deferred a second step (or a partial step after a spilled burst) to the start of the
   * next display frame.
   */
  stepCountdownMs = 0;
  private lastRoomSpeed = 0;
  private pendingRealign = false;
  private stepPlaybackMs = 0;
  private inStep = false;
  private dtWindow: number[] = [];

  /** Resets accumulated step countdown and rate history (e.g. after returning from a child program). */
  reset(): void {
    this.stepCountdownMs = 0;
    this.lastRoomSpeed = 0;
    this.pendingRealign = false;
    this.stepPlaybackMs = 0;
    this.inStep = false;
    this.dtWindow = [];
  }

  /**
   * Smoothed display frame interval (ms) over up to `RATE_WINDOW` recent non-hitch frames.
   * For 3 or more samples, drops the single minimum and single maximum (1-trimmed mean): equals
   * the median at 3 samples (immune to a single odd startup offset), ignores an isolated dropped
   * frame or hitch, and closely preserves the telescoping sum for timestamp-jittered displays.
   */
  smoothedDisplayIntervalMs(): number {
    const n = this.dtWindow.length;
    if (n === 0) return 0;
    if (n === 1) return this.dtWindow[0]!;
    if (n === 2) return (this.dtWindow[0]! + this.dtWindow[1]!) * 0.5;
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < n; i++) {
      const d = this.dtWindow[i]!;
      sum += d;
      if (d < min) min = d;
      if (d > max) max = d;
    }
    return (sum - min - max) / (n - 2);
  }

  /** Whether the smoothed display rate matches `roomSpeed` within `STEP_SNAP`. */
  isRateMatching(roomSpeed: number): boolean {
    const nominal = 1000 / Math.max(1, roomSpeed);
    const est = this.smoothedDisplayIntervalMs();
    return est > 0 && Math.abs(est - nominal) < nominal * STEP_SNAP;
  }

  /** Advances playback and game steps across one display frame of `dtMs` milliseconds. */
  tick(dtMs: number, hooks: FrameLoopHooks): void {
    if (dtMs <= 0) return;

    if (dtMs <= MAX_CATCH_UP_MS) {
      this.dtWindow.push(dtMs);
      if (this.dtWindow.length > RATE_WINDOW) this.dtWindow.shift();
    }

    const speedAtStart = Math.max(1, hooks.roomSpeed());
    if (this.lastRoomSpeed > 0 && speedAtStart !== this.lastRoomSpeed) {
      if (this.stepCountdownMs < 0) this.stepCountdownMs = 0;
      this.pendingRealign = true;
    }
    this.lastRoomSpeed = speedAtStart;

    const wasWaitingAtStart = hooks.isPlaybackWaiting();
    let rem = dtMs;
    if (!wasWaitingAtStart && rem > MAX_CATCH_UP_MS) {
      rem = MAX_CATCH_UP_MS;
      if (this.stepCountdownMs < 0) this.stepCountdownMs = 0;
      this.pendingRealign = true;
    }

    let beforeStepCalled = false;
    let stepsThisTick = 0;

    while (rem > 0) {
      if (hooks.isPlaybackWaiting()) {
        const res = hooks.advancePlayback(rem);
        if (res.sleepConsumedMs > 0) hooks.onSleepConsumed?.(res.sleepConsumedMs);
        const speedNow = Math.max(1, hooks.roomSpeed());
        const nominalNow = 1000 / speedNow;
        this.stepPlaybackMs += res.consumedMs;
        const isLongOrSleepWait =
          !this.inStep || res.sleepConsumedMs > 0 || this.stepPlaybackMs > nominalNow + STEP_EPS_MS;
        if (isLongOrSleepWait) {
          this.stepCountdownMs = Math.max(0, this.stepCountdownMs - res.consumedMs);
          this.pendingRealign = true;
        } else {
          this.stepCountdownMs -= res.consumedMs;
        }
        rem -= res.consumedMs;
        if (res.waiting) return;
        if (hooks.onPlaybackIdle?.()) return;

        // After an explicit sleep, startup wait, or multi-step fade finishes partway through a 1:1
        // display frame, wait until the next display frame boundary so the next step starts on-phase
        // without running catch-up steps.
        if (this.pendingRealign) {
          if (this.isRateMatching(speedNow) && rem < nominalNow - STEP_EPS_MS) {
            this.stepCountdownMs = 0;
            this.pendingRealign = false;
            return;
          }
          if (isLongOrSleepWait && rem > nominalNow) {
            rem = nominalNow;
          } else if (rem > MAX_CATCH_UP_MS) {
            rem = MAX_CATCH_UP_MS;
          }
          this.pendingRealign = false;
        } else if (rem > MAX_CATCH_UP_MS) {
          rem = MAX_CATCH_UP_MS;
        }
        continue;
      }

      if (hooks.isBlocked()) {
        this.stepCountdownMs = 0;
        this.pendingRealign = false;
        this.stepPlaybackMs = 0;
        this.inStep = false;
        return;
      }

      const speedNow = Math.max(1, hooks.roomSpeed());
      const nominal = 1000 / speedNow;
      const rateMatches = this.isRateMatching(speedNow);

      // One-shot phase realignment after a room-speed change, sleep, or tab hide when the display
      // matches the room's rate: drop stale phase once rather than on every jittered frame.
      if (this.pendingRealign && stepsThisTick === 0 && dtMs <= MAX_CATCH_UP_MS) {
        if (rateMatches) {
          this.stepCountdownMs = 0;
        }
        this.pendingRealign = false;
      }

      if (this.stepCountdownMs >= 0 && rem <= this.stepCountdownMs + STEP_EPS_MS) {
        this.stepCountdownMs = Math.max(0, this.stepCountdownMs - rem);
        return;
      }

      // On a phase-locked 1:1 display, carry exact overdue time as a negative countdown into the
      // next tick instead of doubling frames under jitter or discarding/fabricating elapsed time:
      // - After running a step this tick, defer a second step until a full step of debt accrues
      //   (strictly `< nominal`, keeping `|steps - elapsed * roomSpeed| <= 1` and limiting drift
      //   corrections to one doubled frame per beat period).
      // - Right after a spilled un-slept burst finishes mid-tick, defer starting this tick's step
      //   if fewer than `DEFER_BURST_FRACTION` of a step remains so the next burst completes in full.
      const excessMs = rem - this.stepCountdownMs;
      if (rateMatches) {
        if (stepsThisTick > 0 && excessMs < nominal - STEP_EPS_MS) {
          this.stepCountdownMs = -excessMs;
          return;
        }
        if (
          stepsThisTick === 0 &&
          wasWaitingAtStart &&
          excessMs < nominal * DEFER_BURST_FRACTION - STEP_EPS_MS
        ) {
          this.stepCountdownMs = -excessMs;
          return;
        }
      }

      let overdueMs = 0;
      if (this.stepCountdownMs > 0) {
        rem -= this.stepCountdownMs;
      } else {
        overdueMs = this.stepCountdownMs;
      }
      this.stepCountdownMs = 0;

      if (!beforeStepCalled) {
        beforeStepCalled = true;
        hooks.onBeforeStep?.();
      }
      const speedBeforeStep = Math.max(1, hooks.roomSpeed());
      hooks.step();
      stepsThisTick++;
      this.inStep = true;
      this.stepPlaybackMs = 0;
      if (hooks.isStopped()) return;

      const speedAfterStep = Math.max(1, hooks.roomSpeed());
      const stepNominal = 1000 / speedAfterStep;
      if (speedAfterStep !== speedBeforeStep) {
        // Room speed changed inside step(): do not carry overdue debt from the old rate.
        this.lastRoomSpeed = speedAfterStep;
        this.pendingRealign = true;
        this.stepCountdownMs = stepNominal;
      } else {
        this.stepCountdownMs = stepNominal + overdueMs;
      }

      // Advance the newly stepped frame's playback across the remaining time in this display frame.
      const res = hooks.advancePlayback(rem);
      if (res.sleepConsumedMs > 0) hooks.onSleepConsumed?.(res.sleepConsumedMs);
      this.stepPlaybackMs += res.consumedMs;
      const isLongOrSleepWait = res.sleepConsumedMs > 0 || this.stepPlaybackMs > stepNominal + STEP_EPS_MS;
      if (isLongOrSleepWait) {
        this.stepCountdownMs = Math.max(0, this.stepCountdownMs - res.consumedMs);
        this.pendingRealign = true;
      } else {
        this.stepCountdownMs -= res.consumedMs;
      }
      rem -= res.consumedMs;
      if (res.waiting) return;
      if (hooks.onPlaybackIdle?.()) return;
    }
  }
}

interface View {
  x: number;
  y: number;
  w: number;
  h: number;
  portX: number;
  portY: number;
  portW: number;
  portH: number;
  angle: number;
}

interface GpuSurface {
  width: number;
  height: number;
  tex: WebGLTexture | null;
  fbo: WebGLFramebuffer | null;
  depthRbo: WebGLRenderbuffer | null;
}

interface GpuImage {
  width: number;
  height: number;
  rgba: Uint8Array;
  tex: WebGLTexture | null;
}

type Op =
  | { kind: "frameBegin"; windowW: number; windowH: number }
  | { kind: "view"; view: View }
  | { kind: "clear"; color: number; alpha: number }
  | { kind: "blend"; mode: number }
  | { kind: "interp"; linear: boolean }
  | { kind: "draw"; texKind: number; texId: number; prim: number; first: number; count: number }
  | { kind: "surfaceCreate"; id: number; width: number; height: number }
  | { kind: "surfaceFree"; id: number }
  | { kind: "surfaceSetTarget"; id: number }
  | { kind: "surfaceResetTarget" }
  | { kind: "surfaceCopy"; dstId: number; dx: number; dy: number; srcId: number; sx: number; sy: number; w: number; h: number }
  | { kind: "imageCreate"; id: number; width: number; height: number; rgba: Uint8Array }
  | { kind: "imageFree"; id: number }
  | { kind: "windowColor"; color: number }
  | { kind: "d3dActive"; on: boolean }
  | { kind: "d3dPerspective"; on: boolean }
  | { kind: "d3dHidden"; on: boolean }
  | { kind: "d3dZWrite"; on: boolean }
  | { kind: "d3dDepth"; depth: number }
  | { kind: "d3dCulling"; on: boolean }
  | { kind: "d3dLighting"; on: boolean }
  | { kind: "d3dShading"; gouraud: boolean }
  | { kind: "d3dFog"; enabled: boolean; color: number; begin: number; end: number }
  | { kind: "d3dAmbient"; color: number }
  | { kind: "d3dLight"; id: number; isPoint: boolean; x: number; y: number; z: number; range: number; color: number }
  | { kind: "d3dLightEnable"; id: number; enabled: boolean }
  | { kind: "d3dModelMatrix"; m: Float32Array }
  | { kind: "d3dProjection"; view: Float32Array; proj: Float32Array | null }
  | { kind: "d3dTexRepeat"; repeat: boolean }
  | { kind: "d3dTexBlend"; modulate: boolean }
  | { kind: "d3dClearDepth" }
  | { kind: "d3dDraw"; texKind: number; texId: number; ax: number; ay: number; aw: number; ah: number; prim: number; vertices: Float32Array };

interface BackbufferSnapshot {
  tex: WebGLTexture;
  width: number;
  height: number;
  windowColor: number;
}

interface OpsSegment {
  ops: Op[];
  vertices: Uint8Array | null;
}

type QueueItem = PlaybackQueueItem<OpsSegment, BackbufferSnapshot>;

/**
 * Draws the runner's commands with WebGL2 through one ordered command stream.
 * Every drawing, state, surface, image and timing call is recorded in order and executed in order
 * at playback (or flushed on demand for `surfaceGetPixel` / `screenRead`), so surfaces drawn to
 * the screen and later mutated or freed always show the contents they had when drawn.
 */
export class WebGLGfx implements Gfx {
  private gl!: WebGL2RenderingContext;
  private program!: WebGLProgram;
  private uProjection!: WebGLUniformLocation;
  private uPointSize!: WebGLUniformLocation;
  private vbo!: WebGLBuffer;
  private textures: WebGLTexture[] = [];
  private white!: WebGLTexture;
  private nearest!: WebGLSampler;
  private linearSampler!: WebGLSampler;
  private backFbo!: WebGLFramebuffer;
  private backTex!: WebGLTexture;
  private backDepthRbo!: WebGLRenderbuffer;
  private snapshotFbo!: WebGLFramebuffer;
  private presentSnapshot: BackbufferSnapshot | null = null;
  private backW = 0;
  private backH = 0;
  private selfCopyTex: WebGLTexture | null = null;
  private selfCopyW = 0;
  private selfCopyH = 0;
  private readonly gl3d = new GL3D();

  // Record-side staging buffer and metadata (used to compute UVs before playback).
  private buffer = new ArrayBuffer(VERTEX_SIZE * 6 * 1024);
  private floats = new Float32Array(this.buffer);
  private words = new Uint32Array(this.buffer);
  private vertexCount = 0;
  private ops: Op[] = [];
  private current: Extract<Op, { kind: "draw" }> | null = null;
  private readonly queue = new PlaybackQueue<OpsSegment, BackbufferSnapshot>();
  private recBlend: number = BM.NORMAL;
  private recLinear = false;
  private recSurfaces = new Map<number, { width: number; height: number }>();
  private recImages = new Map<number, { width: number; height: number }>();

  // Playback-side GPU state (persists across segments and survives context loss).
  private gpuWindowW = 1;
  private gpuWindowH = 1;
  private gpuView: View = { x: 0, y: 0, w: 1, h: 1, portX: 0, portY: 0, portW: 1, portH: 1, angle: 0 };
  private gpuBlend: number = BM.NORMAL;
  private gpuLinear = false;
  private gpuWindowColor = 0;
  private gpuTargetId: number | null = null;
  private gpuSurfaces = new Map<number, GpuSurface>();
  private gpuImages = new Map<number, GpuImage>();
  private dirty = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly pages: ImageBitmap[],
  ) {
    this.init();
    canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
    canvas.addEventListener("webglcontextrestored", () => {
      this.init();
      this.redraw();
    });
  }

  private init(): void {
    const gl = this.canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, premultipliedAlpha: false });
    if (!gl) throw new Error("This browser does not support WebGL2");
    this.gl = gl;
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "Shader failed to compile");
      return shader;
    };
    const program = gl.createProgram()!;
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX_SHADER));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
    gl.bindAttribLocation(program, 0, "aPosition");
    gl.bindAttribLocation(program, 1, "aUv");
    gl.bindAttribLocation(program, 2, "aColor");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "Program failed to link");
    this.program = program;
    this.uProjection = gl.getUniformLocation(program, "uProjection")!;
    this.uPointSize = gl.getUniformLocation(program, "uPointSize")!;

    this.vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, VERTEX_SIZE, 0);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, VERTEX_SIZE, 8);
    gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, VERTEX_SIZE, 16);

    // Original pixels go to the GPU untouched: no premultiplication, no colour conversion.
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    const texture = (source: ImageBitmap | null) => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      if (source) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
      return t;
    };
    this.textures = this.pages.map(texture);
    this.white = texture(null);
    const sampler = (filter: number) => {
      const s = gl.createSampler()!;
      gl.samplerParameteri(s, gl.TEXTURE_MIN_FILTER, filter);
      gl.samplerParameteri(s, gl.TEXTURE_MAG_FILTER, filter);
      gl.samplerParameteri(s, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.samplerParameteri(s, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return s;
    };
    this.nearest = sampler(gl.NEAREST);
    this.linearSampler = sampler(gl.LINEAR);

    this.backFbo = gl.createFramebuffer()!;
    this.backTex = gl.createTexture()!;
    this.backDepthRbo = gl.createRenderbuffer()!;
    this.snapshotFbo = gl.createFramebuffer()!;
    this.presentSnapshot = null;
    this.queue.items = this.queue.items.filter((item) => item.kind !== "snapshot");
    this.backW = 0;
    this.backH = 0;
    this.selfCopyTex = null;
    this.selfCopyW = 0;
    this.selfCopyH = 0;
    this.gl3d.init(gl);

    // On context restore, re-allocate every live surface FBO (cleared to transparent black, matching
    // GM's volatile VRAM surfaces while keeping ids valid for games that omit surface_exists checks)
    // and re-upload every live run-time image from its retained RGBA bytes (GM managed sprites).
    for (const s of this.gpuSurfaces.values()) {
      const allocated = this.allocSurfaceGpu(s.width, s.height);
      s.tex = allocated.tex;
      s.fbo = allocated.fbo;
      s.depthRbo = allocated.depthRbo;
    }
    for (const img of this.gpuImages.values()) {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, img.width, img.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, img.rgba);
      img.tex = tex;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  private allocSurfaceGpu(width: number, height: number): { tex: WebGLTexture; fbo: WebGLFramebuffer; depthRbo: WebGLRenderbuffer } {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const depthRbo = gl.createRenderbuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, depthRbo);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRbo);
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, width, height);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return { tex, fbo, depthRbo };
  }

  // ---- Gfx recording methods -------------------------------------------------------------------

  frameBegin(windowWidth: number, windowHeight: number): void {
    this.pushOp({ kind: "frameBegin", windowW: windowWidth, windowH: windowHeight });
  }

  setView(x: number, y: number, w: number, h: number, portX: number, portY: number, portW: number, portH: number, angle: number): void {
    this.pushOp({ kind: "view", view: { x, y, w, h, portX, portY, portW, portH, angle } });
  }

  clear(color: number, alpha: number): void {
    this.pushOp({ kind: "clear", color, alpha });
  }

  setBlendMode(mode: number): void {
    if (mode === this.recBlend) return;
    this.recBlend = mode;
    this.pushOp({ kind: "blend", mode });
  }

  setInterpolation(on: boolean): void {
    if (on === this.recLinear) return;
    this.recLinear = on;
    this.pushOp({ kind: "interp", linear: on });
  }

  quad(
    img: AtlasRect | null,
    x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number,
    c0: number, c1: number, c2: number, c3: number,
    alpha: number,
  ): void {
    let texKind = TEX_WHITE;
    let texId = 0;
    let u0 = 0, v0 = 0, u1 = 0, v1 = 0;
    if (img) {
      if (img.page >= 0) {
        const p = this.pages[img.page];
        if (!p) return;
        texKind = TEX_ATLAS;
        texId = img.page;
        u0 = img.x / p.width;
        v0 = img.y / p.height;
        u1 = (img.x + img.w) / p.width;
        v1 = (img.y + img.h) / p.height;
      } else {
        const id = -1 - img.page;
        const dim = this.recImages.get(id);
        if (!dim) return;
        texKind = TEX_IMAGE;
        texId = id;
        u0 = img.x / dim.width;
        v0 = img.y / dim.height;
        u1 = (img.x + img.w) / dim.width;
        v1 = (img.y + img.h) / dim.height;
      }
    }
    const op = this.batch(texKind, texId, PRIM_TRIANGLES, 6);
    const k0 = this.packColor(c0, alpha);
    const k1 = this.packColor(c1, alpha);
    const k2 = this.packColor(c2, alpha);
    const k3 = this.packColor(c3, alpha);
    this.vertex(x0, y0, u0, v0, k0);
    this.vertex(x1, y1, u1, v0, k1);
    this.vertex(x2, y2, u1, v1, k2);
    this.vertex(x0, y0, u0, v0, k0);
    this.vertex(x2, y2, u1, v1, k2);
    this.vertex(x3, y3, u0, v1, k3);
    op.count += 6;
  }

  triangle(
    x0: number, y0: number, c0: number, a0: number,
    x1: number, y1: number, c1: number, a1: number,
    x2: number, y2: number, c2: number, a2: number,
  ): void {
    const op = this.batch(TEX_WHITE, 0, PRIM_TRIANGLES, 3);
    this.vertex(x0, y0, 0, 0, this.packColor(c0, a0));
    this.vertex(x1, y1, 0, 0, this.packColor(c1, a1));
    this.vertex(x2, y2, 0, 0, this.packColor(c2, a2));
    op.count += 3;
  }

  line(
    x0: number, y0: number, c0: number, a0: number,
    x1: number, y1: number, c1: number, a1: number,
  ): void {
    const op = this.batch(TEX_WHITE, 0, PRIM_LINES, 2);
    this.vertex(x0 + 0.5, y0 + 0.5, 0, 0, this.packColor(c0, a0));
    this.vertex(x1 + 0.5, y1 + 0.5, 0, 0, this.packColor(c1, a1));
    op.count += 2;
  }

  point(x: number, y: number, c: number, a: number): void {
    const op = this.batch(TEX_WHITE, 0, PRIM_POINTS, 1);
    this.vertex(x + 0.5, y + 0.5, 0, 0, this.packColor(c, a));
    op.count += 1;
  }

  surfaceCreate(id: number, width: number, height: number): void {
    this.recSurfaces.set(id, { width, height });
    this.pushOp({ kind: "surfaceCreate", id, width, height });
  }

  surfaceFree(id: number): void {
    this.recSurfaces.delete(id);
    this.pushOp({ kind: "surfaceFree", id });
  }

  surfaceSetTarget(id: number): void {
    if (!this.recSurfaces.has(id)) return;
    this.pushOp({ kind: "surfaceSetTarget", id });
  }

  surfaceResetTarget(): void {
    this.pushOp({ kind: "surfaceResetTarget" });
  }

  surfaceQuad(
    id: number,
    sx: number, sy: number, sw: number, sh: number,
    x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number,
    c0: number, c1: number, c2: number, c3: number,
    alpha: number,
  ): void {
    const src = this.recSurfaces.get(id);
    if (!src) return;
    const u0 = sx / src.width;
    const v0 = sy / src.height;
    const u1 = (sx + sw) / src.width;
    const v1 = (sy + sh) / src.height;
    const op = this.batch(TEX_SURFACE, id, PRIM_TRIANGLES, 6);
    const k0 = this.packColor(c0, alpha);
    const k1 = this.packColor(c1, alpha);
    const k2 = this.packColor(c2, alpha);
    const k3 = this.packColor(c3, alpha);
    this.vertex(x0, y0, u0, v0, k0);
    this.vertex(x1, y1, u1, v0, k1);
    this.vertex(x2, y2, u1, v1, k2);
    this.vertex(x0, y0, u0, v0, k0);
    this.vertex(x2, y2, u1, v1, k2);
    this.vertex(x3, y3, u0, v1, k3);
    op.count += 6;
  }

  surfaceCopy(dstId: number, dx: number, dy: number, srcId: number, sx: number, sy: number, w: number, h: number): void {
    if (!this.recSurfaces.has(dstId) || !this.recSurfaces.has(srcId)) return;
    this.pushOp({ kind: "surfaceCopy", dstId, dx, dy, srcId, sx, sy, w, h });
  }

  surfaceGetPixel(id: number, x: number, y: number): number {
    this.flushForRead();
    const s = this.gpuSurfaces.get(id);
    if (!s || !s.fbo) return 0;
    const cx = Math.max(0, Math.trunc(x));
    const cy = Math.max(0, Math.trunc(y));
    if (cx >= s.width || cy >= s.height) return 0;
    const gl = this.gl;
    if (gl.isContextLost()) return 0;
    const px = new Uint8Array(4);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, s.fbo);
    gl.readPixels(cx, cy, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    return px[0]! | (px[1]! << 8) | (px[2]! << 16);
  }

  screenRead(x: number, y: number, w: number, h: number): Uint8Array {
    const rw = Math.max(0, Math.trunc(w));
    const rh = Math.max(0, Math.trunc(h));
    const out = new Uint8Array(rw * rh * 4);
    if (rw === 0 || rh === 0) return out;
    this.flushForRead();
    const gl = this.gl;
    if (gl.isContextLost()) return out;
    this.ensureBackbuffer(this.gpuWindowW, this.gpuWindowH);
    const ix = Math.trunc(x);
    const iy = Math.trunc(y);
    const x0 = Math.max(0, ix);
    const y0 = Math.max(0, iy);
    const x1 = Math.min(this.backW, ix + rw);
    const y1 = Math.min(this.backH, iy + rh);
    const cw = x1 - x0;
    const ch = y1 - y0;
    if (cw <= 0 || ch <= 0) return out;
    const tmp = new Uint8Array(cw * ch * 4);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.backFbo);
    gl.readPixels(x0, this.backH - y1, cw, ch, gl.RGBA, gl.UNSIGNED_BYTE, tmp);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    // WebGL readPixels returns rows bottom-to-top; flip vertically to top-row-first.
    const dstX = x0 - ix;
    const dstY = y0 - iy;
    const rowBytes = cw * 4;
    for (let r = 0; r < ch; r++) {
      const srcOff = (ch - 1 - r) * rowBytes;
      const dstOff = ((dstY + r) * rw + dstX) * 4;
      out.set(tmp.subarray(srcOff, srcOff + rowBytes), dstOff);
    }
    return out;
  }

  imageCreate(id: number, width: number, height: number, rgba: Uint8Array): void {
    const copy = new Uint8Array(rgba);
    this.recImages.set(id, { width, height });
    this.pushOp({ kind: "imageCreate", id, width, height, rgba: copy });
  }

  imageFree(id: number): void {
    this.recImages.delete(id);
    this.pushOp({ kind: "imageFree", id });
  }

  setWindowColor(color: number): void {
    this.pushOp({ kind: "windowColor", color: color & 0xffffff });
  }

  d3dSetActive(on: boolean): void {
    this.pushOp({ kind: "d3dActive", on });
  }

  d3dSetPerspective(on: boolean): void {
    this.pushOp({ kind: "d3dPerspective", on });
  }

  d3dSetHidden(on: boolean): void {
    this.pushOp({ kind: "d3dHidden", on });
  }

  d3dSetZWrite(on: boolean): void {
    this.pushOp({ kind: "d3dZWrite", on });
  }

  d3dSetDepth(depth: number): void {
    this.pushOp({ kind: "d3dDepth", depth });
  }

  d3dSetCulling(on: boolean): void {
    this.pushOp({ kind: "d3dCulling", on });
  }

  d3dSetLighting(on: boolean): void {
    this.pushOp({ kind: "d3dLighting", on });
  }

  d3dSetShading(gouraud: boolean): void {
    this.pushOp({ kind: "d3dShading", gouraud });
  }

  d3dSetFog(enabled: boolean, color: number, begin: number, end: number): void {
    this.pushOp({ kind: "d3dFog", enabled, color: color & 0xffffff, begin, end });
  }

  d3dSetAmbient(color: number): void {
    this.pushOp({ kind: "d3dAmbient", color: color & 0xffffff });
  }

  d3dSetLight(id: number, isPoint: boolean, x: number, y: number, z: number, range: number, color: number): void {
    this.pushOp({ kind: "d3dLight", id, isPoint, x, y, z, range, color: color & 0xffffff });
  }

  d3dSetLightEnable(id: number, enabled: boolean): void {
    this.pushOp({ kind: "d3dLightEnable", id, enabled });
  }

  d3dSetModelMatrix(m: Float32Array): void {
    this.pushOp({ kind: "d3dModelMatrix", m: new Float32Array(m) });
  }

  d3dSetProjection(view: Float32Array, proj: Float32Array | null): void {
    this.pushOp({ kind: "d3dProjection", view: new Float32Array(view), proj: proj ? new Float32Array(proj) : null });
  }

  d3dSetTextureRepeat(repeat: boolean): void {
    this.pushOp({ kind: "d3dTexRepeat", repeat });
  }

  d3dSetTextureBlend(modulate: boolean): void {
    this.pushOp({ kind: "d3dTexBlend", modulate });
  }

  d3dClearDepth(): void {
    this.pushOp({ kind: "d3dClearDepth" });
  }

  d3dDraw(img: AtlasRect | null, prim: number, vertices: Float32Array): void {
    let texKind = TEX_WHITE;
    let texId = 0;
    let ax = 0, ay = 0, aw = 1, ah = 1;
    if (img) {
      if (img.page >= 0) {
        if (!this.pages[img.page]) return;
        texKind = TEX_ATLAS;
        texId = img.page;
      } else {
        const id = -1 - img.page;
        if (!this.recImages.has(id)) return;
        texKind = TEX_IMAGE;
        texId = id;
      }
      ax = img.x;
      ay = img.y;
      aw = img.w;
      ah = img.h;
    }
    this.pushOp({ kind: "d3dDraw", texKind, texId, ax, ay, aw, ah, prim, vertices: new Float32Array(vertices) });
  }

  frameEnd(): void {
    this.seal(true, false);
  }

  screenRefresh(): void {
    this.seal(true, true);
  }

  wait(ms: number): void {
    if (ms <= 0) return;
    if (this.ops.length > 0) this.seal(false, false);
    this.queue.items.push({ kind: "wait", ms });
  }

  /** Whether any `sleep` wait or multi-frame un-slept `screen_refresh` sequence is still holding playback. */
  isWaiting(): boolean {
    return this.queue.isWaiting();
  }

  /** Total milliseconds of waits currently pending in the playback queue. */
  pendingWaitMs(): number {
    return this.queue.pendingWaitMs();
  }

  /** Schedules `fn` at the current point in playback if a `sleep` wait or refresh hold is ahead of it. */
  enqueue(fn: () => void): boolean {
    if (!this.isWaiting()) return false;
    if (this.ops.length > 0) this.seal(false, false);
    this.queue.items.push({ kind: "action", fn });
    return true;
  }

  // ---- Staging helpers -------------------------------------------------------------------------

  private pushOp(op: Op): void {
    this.ops.push(op);
    this.current = null;
  }

  private batch(texKind: number, texId: number, prim: number, verts: number): Extract<Op, { kind: "draw" }> {
    let op = this.current;
    if (!op || op.texKind !== texKind || op.texId !== texId || op.prim !== prim) {
      op = this.current = { kind: "draw", texKind, texId, prim, first: this.vertexCount, count: 0 };
      this.ops.push(op);
    }
    while ((this.vertexCount + verts) * VERTEX_SIZE > this.buffer.byteLength) this.grow();
    return op;
  }

  private packColor(c: number, alpha: number): number {
    const a = Math.max(0, Math.min(255, Math.round(alpha * 255))) << 24;
    // A Game Maker colour is BGR, which is the byte order R, G, B in little-endian memory.
    return ((c & 0xffffff) | a) >>> 0;
  }

  private vertex(x: number, y: number, u: number, v: number, color: number): void {
    const i = this.vertexCount++ * 5;
    this.floats[i] = x;
    this.floats[i + 1] = y;
    this.floats[i + 2] = u;
    this.floats[i + 3] = v;
    this.words[i + 4] = color;
  }

  private grow(): void {
    const next = new ArrayBuffer(this.buffer.byteLength * 2);
    new Uint8Array(next).set(new Uint8Array(this.buffer));
    this.buffer = next;
    this.floats = new Float32Array(next);
    this.words = new Uint32Array(next);
  }

  private seal(present: boolean, refresh: boolean): void {
    const vertices = this.vertexCount > 0 ? new Uint8Array(this.buffer.slice(0, this.vertexCount * VERTEX_SIZE)) : null;
    this.queue.items.push({ kind: "ops", data: { ops: this.ops, vertices }, present, refresh });
    this.ops = [];
    this.vertexCount = 0;
    this.current = null;
    if (present) this.dirty = true;
  }

  private captureBackbufferSnapshot(): BackbufferSnapshot | null {
    const gl = this.gl;
    if (gl.isContextLost() || this.backW === 0 || this.backH === 0) return null;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.backFbo);
    gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 0, 0, this.backW, this.backH, 0);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return { tex, width: this.backW, height: this.backH, windowColor: this.gpuWindowColor };
  }

  private releasePresentSnapshot(): void {
    if (!this.presentSnapshot) return;
    if (!this.gl.isContextLost()) this.gl.deleteTexture(this.presentSnapshot.tex);
    this.presentSnapshot = null;
  }

  /** Executes all recorded GPU ops up to now so synchronous pixel readbacks see them in order. */
  private flushForRead(): void {
    if (this.ops.length > 0) this.seal(false, false);
    if (this.queue.items.length === 0) return;
    if (!this.isWaiting()) {
      for (const item of this.queue.items) {
        if (item.kind === "ops") {
          this.executeOps(item.data);
          if (item.present) {
            this.releasePresentSnapshot();
            this.dirty = true;
          }
        }
      }
      this.queue.items = [];
      return;
    }
    // A sleep wait or multi-frame refresh is pending: snapshot each presented frame before post-hold
    // ops mutate backFbo so earlier frames stay on screen until their turn.
    const remaining: QueueItem[] = [];
    let seenHold = this.queue.refreshWaitMs > 0 || this.queue.inRefreshBurst;
    let hasSnapshotBeforeHold = false;
    for (const item of this.queue.items) {
      if (item.kind === "ops") {
        if (seenHold && !hasSnapshotBeforeHold && !this.presentSnapshot && this.backW > 0 && this.backH > 0) {
          const snap = this.captureBackbufferSnapshot();
          if (snap) this.presentSnapshot = snap;
        }
        this.executeOps(item.data);
        if (item.present) {
          const snap = this.captureBackbufferSnapshot();
          if (snap) {
            remaining.push({ kind: "snapshot", data: snap, refresh: item.refresh });
            if (!seenHold) hasSnapshotBeforeHold = true;
          }
          if (item.refresh) seenHold = true;
        }
      } else {
        if (item.kind === "wait") seenHold = true;
        if (item.kind === "snapshot") {
          if (!seenHold) hasSnapshotBeforeHold = true;
          if (item.refresh) seenHold = true;
        }
        remaining.push(item);
      }
    }
    this.queue.items = remaining;
  }

  // ---- Playback & presentation -----------------------------------------------------------------

  /**
   * Advances recorded `screen_refresh` / `sleep` playback by `dtMs` milliseconds and blits the
   * latest backbuffer to the canvas. Returns whether playback is still holding and how many
   * milliseconds of `dtMs` were consumed.
   */
  advancePlaybackBy(dtMs: number, onWait?: (stepMs: number) => void): PlaybackAdvanceResult {
    const res = this.queue.advance(dtMs, {
      onOps: (seg, present) => {
        this.executeOps(seg);
        if (present) this.releasePresentSnapshot();
      },
      onSnapshot: (snap) => {
        this.releasePresentSnapshot();
        this.presentSnapshot = snap;
      },
      onWait,
    });
    if (res.presented || this.dirty) this.redraw();
    return { waiting: res.waiting, consumedMs: res.consumedMs, sleepConsumedMs: res.sleepConsumedMs };
  }

  /**
   * Advances recorded `screen_refresh` / `sleep` playback by `dtMs` milliseconds and blits the
   * latest backbuffer to the canvas. Returns true while a `sleep` or un-slept `screen_refresh`
   * sequence is still holding the game. When `onWait` is provided, it is called with each chunk
   * of `sleep` wait time consumed in order.
   */
  advancePlayback(dtMs: number, onWait?: (stepMs: number) => void): boolean {
    return this.advancePlaybackBy(dtMs, onWait).waiting;
  }

  /** Puts the latest frame on screen if it has not been shown yet. Call once per display refresh. */
  present(): void {
    this.advancePlayback(0);
  }

  /** Frees the GPU resources. The canvas cannot be drawn to again. */
  dispose(): void {
    const lost = this.gl.isContextLost();
    this.releasePresentSnapshot();
    if (!lost) {
      for (const item of this.queue.items) {
        if (item.kind === "snapshot") this.gl.deleteTexture(item.data.tex);
      }
    }
    this.queue.clear();
    this.ops = [];
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  private ensureBackbuffer(w: number, h: number): void {
    const bw = Math.max(1, Math.round(w));
    const bh = Math.max(1, Math.round(h));
    if (this.backW === bw && this.backH === bh) return;
    const gl = this.gl;
    this.backW = bw;
    this.backH = bh;
    gl.bindTexture(gl.TEXTURE_2D, this.backTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, bw, bh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.backDepthRbo);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, bw, bh);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.backFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.backTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.backDepthRbo);
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, bw, bh);
    gl.depthMask(true);
    gl.clearColor(
      (this.gpuWindowColor & 255) / 255,
      ((this.gpuWindowColor >> 8) & 255) / 255,
      ((this.gpuWindowColor >> 16) & 255) / 255,
      1,
    );
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private ensureSelfCopyTex(w: number, h: number): WebGLTexture {
    const gl = this.gl;
    if (!this.selfCopyTex) this.selfCopyTex = gl.createTexture()!;
    if (this.selfCopyW !== w || this.selfCopyH !== h) {
      this.selfCopyW = w;
      this.selfCopyH = h;
      gl.bindTexture(gl.TEXTURE_2D, this.selfCopyTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
    return this.selfCopyTex;
  }

  private bindTargetAndView(upload2dUniforms: boolean): boolean {
    const gl = this.gl;
    const v = this.gpuView;

    if (this.gpuTargetId !== null) {
      const s = this.gpuSurfaces.get(this.gpuTargetId);
      if (!s || !s.fbo) return false;
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, s.fbo);
      gl.disable(gl.SCISSOR_TEST);
      gl.viewport(0, 0, s.width, s.height);
      if (upload2dUniforms) {
        const cos = Math.cos((v.angle * Math.PI) / 180);
        const sin = Math.sin((v.angle * Math.PI) / 180);
        const sx = 2 / v.w;
        const cx = v.x + v.w / 2;
        const cy = v.y + v.h / 2;
        // Surface FBO row 0 is v = 0 (top), so y increases upward in NDC (+2 / view.h).
        const sy = 2 / v.h;
        gl.uniformMatrix3fv(this.uProjection, false, [
          cos * sx, sin * sy, 0,
          -sin * sx, cos * sy, 0,
          (-cx * cos + cy * sin) * sx, (-cx * sin - cy * cos) * sy, 1,
        ]);
        gl.uniform1f(this.uPointSize, Math.max(1, s.width / v.w));
      }
      return true;
    }

    this.ensureBackbuffer(this.gpuWindowW, this.gpuWindowH);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.backFbo);
    gl.enable(gl.SCISSOR_TEST);
    const px = Math.round(v.portX);
    const py = Math.round(v.portY);
    const pw = Math.round(v.portW);
    const ph = Math.round(v.portH);
    gl.viewport(px, this.backH - py - ph, pw, ph);
    gl.scissor(px, this.backH - py - ph, pw, ph);
    if (upload2dUniforms) {
      const cos = Math.cos((v.angle * Math.PI) / 180);
      const sin = Math.sin((v.angle * Math.PI) / 180);
      const sx = 2 / v.w;
      const cx = v.x + v.w / 2;
      const cy = v.y + v.h / 2;
      // Backbuffer blits bottom-up to the canvas, so y increases downward in NDC (-2 / view.h).
      const sy = -2 / v.h;
      gl.uniformMatrix3fv(this.uProjection, false, [
        cos * sx, sin * sy, 0,
        -sin * sx, cos * sy, 0,
        (-cx * cos + cy * sin) * sx, (-cx * sin - cy * cos) * sy, 1,
      ]);
      gl.uniform1f(this.uPointSize, Math.max(1, v.portW / v.w));
    }
    return true;
  }

  private currentPointSize(): number {
    const v = this.gpuView;
    if (this.gpuTargetId !== null) {
      const s = this.gpuSurfaces.get(this.gpuTargetId);
      return s ? Math.max(1, s.width / v.w) : 1;
    }
    return Math.max(1, v.portW / v.w);
  }

  private applyBlend(gl: WebGL2RenderingContext): void {
    // Game Maker blends straight (not premultiplied) alpha with these Direct3D factors.
    if (this.gpuBlend & BM.EXTENDED) {
      const factors = [0, gl.ZERO, gl.ONE, gl.SRC_COLOR, gl.ONE_MINUS_SRC_COLOR, gl.SRC_ALPHA,
        gl.ONE_MINUS_SRC_ALPHA, gl.DST_ALPHA, gl.ONE_MINUS_DST_ALPHA, gl.DST_COLOR,
        gl.ONE_MINUS_DST_COLOR, gl.SRC_ALPHA_SATURATE];
      gl.blendFunc(factors[(this.gpuBlend >> 4) & 15]!, factors[this.gpuBlend & 15]!);
    } else if (this.gpuBlend === BM.ADD) gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    else if (this.gpuBlend === BM.MAX) gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_COLOR);
    else if (this.gpuBlend === BM.SUBTRACT) gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_COLOR);
    else gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  private executeOps(seg: OpsSegment): void {
    if (seg.ops.length === 0) return;
    const gl = this.gl;
    const lost = gl.isContextLost();

    if (!lost) {
      gl.useProgram(this.program);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      if (seg.vertices) gl.bufferData(gl.ARRAY_BUFFER, seg.vertices, gl.DYNAMIC_DRAW);
      gl.enable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.activeTexture(gl.TEXTURE0);
    }

    let stateDirty = true;
    let currentProg: "2d" | "3d" = "2d";
    for (const op of seg.ops) {
      switch (op.kind) {
        case "frameBegin":
          this.gpuWindowW = op.windowW;
          this.gpuWindowH = op.windowH;
          if (!lost && this.gpuTargetId === null) {
            this.ensureBackbuffer(op.windowW, op.windowH);
            stateDirty = true;
          }
          break;

        case "view":
          this.gpuView = op.view;
          this.gl3d.setView(op.view.x, op.view.y, op.view.w, op.view.h, op.view.angle);
          stateDirty = true;
          break;

        case "blend":
          this.gpuBlend = op.mode;
          break;

        case "interp":
          this.gpuLinear = op.linear;
          break;

        case "windowColor":
          this.gpuWindowColor = op.color;
          this.dirty = true;
          break;

        case "d3dActive":
          this.gl3d.setActive(op.on);
          break;

        case "d3dPerspective":
          this.gl3d.perspective = op.on;
          break;

        case "d3dHidden":
          this.gl3d.hidden = op.on;
          break;

        case "d3dZWrite":
          this.gl3d.zwrite = op.on;
          break;

        case "d3dDepth":
          this.gl3d.depth = op.depth;
          break;

        case "d3dCulling":
          this.gl3d.culling = op.on;
          break;

        case "d3dLighting":
          this.gl3d.lighting = op.on;
          break;

        case "d3dShading":
          this.gl3d.gouraud = op.gouraud;
          break;

        case "d3dFog":
          this.gl3d.setFog(op.enabled, op.color, op.begin, op.end);
          break;

        case "d3dAmbient":
          this.gl3d.setAmbient(op.color);
          break;

        case "d3dLight":
          this.gl3d.setLight(op.id, op.isPoint, op.x, op.y, op.z, op.range, op.color);
          break;

        case "d3dLightEnable":
          this.gl3d.setLightEnable(op.id, op.enabled);
          break;

        case "d3dModelMatrix":
          this.gl3d.modelMatrix = op.m;
          break;

        case "d3dProjection":
          this.gl3d.setProjection(op.view, op.proj);
          break;

        case "d3dTexRepeat":
          this.gl3d.textureRepeat = op.repeat;
          break;

        case "d3dTexBlend":
          this.gl3d.textureBlend = op.modulate;
          break;

        case "d3dClearDepth": {
          if (lost || !this.gl3d.active) break;
          if (stateDirty) {
            if (!this.bindTargetAndView(currentProg === "2d")) break;
            stateDirty = false;
          }
          gl.depthMask(true);
          gl.clear(gl.DEPTH_BUFFER_BIT);
          break;
        }

        case "surfaceCreate": {
          const prev = this.gpuSurfaces.get(op.id);
          if (prev && !lost) {
            if (prev.fbo) gl.deleteFramebuffer(prev.fbo);
            if (prev.tex) gl.deleteTexture(prev.tex);
            if (prev.depthRbo) gl.deleteRenderbuffer(prev.depthRbo);
          }
          if (lost) {
            this.gpuSurfaces.set(op.id, { width: op.width, height: op.height, tex: null, fbo: null, depthRbo: null });
          } else {
            const { tex, fbo, depthRbo } = this.allocSurfaceGpu(op.width, op.height);
            this.gpuSurfaces.set(op.id, { width: op.width, height: op.height, tex, fbo, depthRbo });
            stateDirty = true;
          }
          break;
        }

        case "surfaceFree": {
          const s = this.gpuSurfaces.get(op.id);
          if (s) {
            this.gpuSurfaces.delete(op.id);
            if (!lost) {
              if (s.fbo) gl.deleteFramebuffer(s.fbo);
              if (s.tex) gl.deleteTexture(s.tex);
              if (s.depthRbo) gl.deleteRenderbuffer(s.depthRbo);
            }
          }
          if (this.gpuTargetId === op.id) {
            this.gpuTargetId = null;
            stateDirty = true;
          }
          break;
        }

        case "surfaceSetTarget": {
          const s = this.gpuSurfaces.get(op.id);
          if (s) {
            this.gpuTargetId = op.id;
            this.gpuView = { x: 0, y: 0, w: s.width, h: s.height, portX: 0, portY: 0, portW: s.width, portH: s.height, angle: 0 };
            this.gl3d.setOrtho(0, 0, s.width, s.height, 0);
            stateDirty = true;
          }
          break;
        }

        case "surfaceResetTarget":
          this.gpuTargetId = null;
          this.gpuView = {
            x: 0, y: 0, w: this.gpuWindowW, h: this.gpuWindowH,
            portX: 0, portY: 0, portW: this.gpuWindowW, portH: this.gpuWindowH, angle: 0,
          };
          this.gl3d.setView(0, 0, this.gpuWindowW, this.gpuWindowH, 0);
          stateDirty = true;
          break;

        case "surfaceCopy": {
          if (lost) break;
          const src = this.gpuSurfaces.get(op.srcId);
          const dst = this.gpuSurfaces.get(op.dstId);
          if (!src || !dst || !src.fbo || !dst.tex) break;
          let { dx, dy, sx, sy, w, h } = op;
          if (sx < 0) { dx -= sx; w += sx; sx = 0; }
          if (sy < 0) { dy -= sy; h += sy; sy = 0; }
          if (sx + w > src.width) w = src.width - sx;
          if (sy + h > src.height) h = src.height - sy;
          if (dx < 0) { sx -= dx; w += dx; dx = 0; }
          if (dy < 0) { sy -= dy; h += dy; dy = 0; }
          if (dx + w > dst.width) w = dst.width - dx;
          if (dy + h > dst.height) h = dst.height - dy;
          if (w <= 0 || h <= 0) break;
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, src.fbo);
          gl.bindTexture(gl.TEXTURE_2D, dst.tex);
          if (src === dst) {
            const pixels = new Uint8Array(w * h * 4);
            gl.readPixels(sx, sy, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, dx, dy, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          } else {
            gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, dx, dy, sx, sy, w, h);
          }
          gl.bindTexture(gl.TEXTURE_2D, null);
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
          break;
        }

        case "imageCreate": {
          const existing = this.gpuImages.get(op.id);
          if (lost) {
            this.gpuImages.set(op.id, { width: op.width, height: op.height, rgba: op.rgba, tex: null });
          } else {
            const tex = existing?.tex ?? gl.createTexture()!;
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, op.width, op.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, op.rgba);
            gl.bindTexture(gl.TEXTURE_2D, null);
            this.gpuImages.set(op.id, { width: op.width, height: op.height, rgba: op.rgba, tex });
          }
          break;
        }

        case "imageFree": {
          const img = this.gpuImages.get(op.id);
          if (img) {
            this.gpuImages.delete(op.id);
            if (!lost && img.tex) gl.deleteTexture(img.tex);
          }
          break;
        }

        case "clear": {
          if (lost) break;
          if (stateDirty) {
            if (!this.bindTargetAndView(currentProg === "2d")) break;
            stateDirty = false;
          }
          gl.depthMask(true);
          gl.clearColor((op.color & 255) / 255, ((op.color >> 8) & 255) / 255, ((op.color >> 16) & 255) / 255, op.alpha);
          gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
          break;
        }

        case "draw": {
          if (lost) break;
          const use3d = this.gl3d.needs3dPipeline();
          if (!use3d && currentProg !== "2d") {
            gl.useProgram(this.program);
            gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
            gl.disable(gl.DEPTH_TEST);
            gl.disable(gl.CULL_FACE);
            currentProg = "2d";
            stateDirty = true;
          }
          if (stateDirty) {
            if (!this.bindTargetAndView(!use3d)) break;
            stateDirty = false;
          }
          let tex: WebGLTexture | null | undefined;
          if (op.texKind === TEX_WHITE) {
            tex = this.white;
          } else if (op.texKind === TEX_ATLAS) {
            tex = this.textures[op.texId];
          } else if (op.texKind === TEX_IMAGE) {
            tex = this.gpuImages.get(op.texId)?.tex;
          } else if (op.texKind === TEX_SURFACE) {
            const s = this.gpuSurfaces.get(op.texId);
            if (!s || !s.tex) break;
            if (this.gpuTargetId === op.texId && s.fbo) {
              // Drawing a surface into itself: snapshot to a scratch texture to avoid a WebGL feedback loop.
              const copy = this.ensureSelfCopyTex(s.width, s.height);
              gl.bindFramebuffer(gl.READ_FRAMEBUFFER, s.fbo);
              gl.bindTexture(gl.TEXTURE_2D, copy);
              gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, s.width, s.height);
              gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
              tex = copy;
            } else {
              tex = s.tex;
            }
          }
          if (!tex) break;
          this.applyBlend(gl);
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.bindSampler(0, this.gpuLinear ? this.linearSampler : this.nearest);
          const mode = op.prim === PRIM_LINES ? gl.LINES : op.prim === PRIM_POINTS ? gl.POINTS : gl.TRIANGLES;
          if (use3d) {
            gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
            this.gl3d.draw2d(gl, mode, op.first, op.count, this.gpuTargetId !== null, this.currentPointSize(), op.texKind !== TEX_WHITE);
            currentProg = "3d";
          } else {
            gl.drawArrays(mode, op.first, op.count);
          }
          break;
        }

        case "d3dDraw": {
          if (lost) break;
          if (stateDirty) {
            if (!this.bindTargetAndView(false)) break;
            stateDirty = false;
          }
          let tex: WebGLTexture | null | undefined;
          if (op.texKind === TEX_WHITE) tex = this.white;
          else if (op.texKind === TEX_ATLAS) tex = this.textures[op.texId];
          else if (op.texKind === TEX_IMAGE) tex = this.gpuImages.get(op.texId)?.tex;
          if (!tex) break;
          this.applyBlend(gl);
          gl.bindTexture(gl.TEXTURE_2D, tex);
          // When repeating inside a texture atlas with linear filtering, FRAG_3D performs its own
          // wrapped bilinear blend from exact texel centers, so use nearest sampling here.
          const sampler = this.gpuLinear && !this.gl3d.textureRepeat ? this.linearSampler : this.nearest;
          gl.bindSampler(0, sampler);
          const mode = op.prim === PRIM_LINES ? gl.LINES : op.prim === PRIM_POINTS ? gl.POINTS : gl.TRIANGLES;
          this.gl3d.draw3d(
            gl,
            mode,
            op.vertices,
            this.gpuTargetId !== null,
            this.currentPointSize(),
            op.texKind !== TEX_WHITE,
            op.ax,
            op.ay,
            op.aw,
            op.ah,
            this.gpuLinear,
          );
          currentProg = "3d";
          break;
        }
      }
    }
    if (!lost) {
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    }
  }

  /** Blits the persistent backbuffer (or held pre-wait snapshot) to the canvas, letterboxed with nearest-neighbour scaling. */
  redraw(): void {
    this.dirty = false;
    const gl = this.gl;
    const snap = this.presentSnapshot;
    const srcW = snap ? snap.width : this.backW;
    const srcH = snap ? snap.height : this.backH;
    const winCol = snap ? snap.windowColor : this.gpuWindowColor;
    if (gl.isContextLost() || srcW === 0 || srcH === 0) return;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, cw, ch);
    gl.clearColor(
      (winCol & 255) / 255,
      ((winCol >> 8) & 255) / 255,
      ((winCol >> 16) & 255) / 255,
      1,
    );
    gl.clear(gl.COLOR_BUFFER_BIT);

    const scale = Math.min(cw / srcW, ch / srcH);
    const dstW = Math.round(srcW * scale);
    const dstH = Math.round(srcH * scale);
    const dstX = Math.round((cw - dstW) / 2);
    const dstY = Math.round((ch - dstH) / 2);

    if (snap) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.snapshotFbo);
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, snap.tex, 0);
      gl.blitFramebuffer(0, 0, srcW, srcH, dstX, dstY, dstX + dstW, dstY + dstH, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
    } else {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.backFbo);
      gl.blitFramebuffer(0, 0, srcW, srcH, dstX, dstY, dstX + dstW, dstY + dstH, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
  }
}
