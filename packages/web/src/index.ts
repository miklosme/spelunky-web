import { Game, normalizeProgramPath, NotImplemented, SystemClock, type GamePack, type HostPort } from "@cactusquid/runner";
import { WebAudio } from "./audio.ts";
import { FrameLoop, WebGLGfx } from "./gl.ts";
import { listenKeyboard, listenPointer, PointerLockTracker } from "./input.ts";
import { WebMusic } from "./music.ts";
import { BrowserStorage, storageKeyFor } from "./storage.ts";

export { WebAudio } from "./audio.ts";
export { buildEffectChain, createReverbImpulse, DSFX_DEFAULTS, SE_CHORUS, SE_ECHO, SE_FLANGER, SE_GARGLE, SE_REVERB } from "./audio-fx.ts";
export { parseMidi, parseSoundFont, renderMidiToPcm } from "./midi.ts";
export { FrameLoop, PlaybackQueue, UNSLEPT_REFRESH_MS, WebGLGfx, type FrameLoopHooks, type PlaybackAdvanceResult, type PlaybackQueueItem } from "./gl.ts";
export { listenKeyboard, listenPointer, PointerLockTracker, virtualKey } from "./input.ts";
export { initLibOpenMpt, LibOpenMpt, OpenMptModule, WebMusic } from "./music.ts";
export { BrowserStorage } from "./storage.ts";

/** Prefix logged to `console.error` whenever Game Maker's in-canvas error box opens. */
export const GM_ERROR_DIALOG_PREFIX = "[Game Maker error dialog]";

export interface BootOptions {
  /** The canvas to draw on. Its CSS size is the host's business; its pixel size is managed here. */
  canvas: HTMLCanvasElement;
  /** URL of the folder that holds the pack: `game.json`, the atlas pages, `sounds/` and `music/`. */
  packUrl: string;
  /** Optional base URL whose `music/` folder holds this pack's music (used by bundle children to share music). */
  musicBaseUrl?: string;
  /** URL of the folder holding `libopenmpt.js` and `libopenmpt.wasm` (defaults to `"./libopenmpt/"`). */
  libopenmptUrl?: string;
  /** URL of the General MIDI SoundFont `.sf2` file (defaults to `"./soundfont/gm-subset.sf2"`). */
  soundfontUrl?: string;
  /** Key prefix for persistent per-game browser storage; defaults to the resolved `packUrl` path. */
  storageKey?: string;
  /** Called when the game ends itself. */
  onEnd?: () => void;
  /** Called when the game stops on an error. Without it the error is shown below the canvas. */
  onError?: (error: unknown) => void;
}

export interface RunningGame {
  readonly game: Game;
  /** Stops the game and releases the keyboard, the audio device and the GPU resources. */
  stop(): void;
}

/** Loads a game pack and runs it on a canvas until it ends or `stop` is called. */
export async function boot(options: BootOptions): Promise<RunningGame> {
  const { canvas } = options;
  const base = options.packUrl.endsWith("/") ? options.packUrl : `${options.packUrl}/`;
  const pack = (await fetchOk(`${base}game.json`).then((r) => r.json())) as GamePack;
  if (pack.format !== 1) throw new Error(`Unknown pack format ${pack.format}`);
  const assetBase = pack.assetBase ? resolveAssetBase(base, pack.assetBase) : base;
  const [pages, audio] = await Promise.all([
    Promise.all(
      pack.atlas.map(async (page) => {
        const blob = await fetchOk(assetBase + page.file).then((r) => r.blob());
        // The pixels must reach the GPU exactly as stored.
        return createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
      }),
    ),
    WebAudio.load(pack.sounds, assetBase, { soundfontUrl: options.soundfontUrl }),
  ]);
  const music = await WebMusic.load(pack.music, pack.assetBase ? assetBase : (options.musicBaseUrl ?? base), {
    context: audio.context,
    libopenmptUrl: options.libopenmptUrl,
  });

  const gfx = new WebGLGfx(canvas, pages);
  audio.setDefer((fn) => gfx.enqueue(fn));
  music.setDefer(
    (fn) => gfx.enqueue(fn),
    () => gfx.pendingWaitMs(),
  );
  const onWait = (stepMs: number) => music.tick(stepMs / 1000);
  let stopped = false;
  let pendingEnd = false;
  let frame = 0;
  let activeChild: RunningGame | null = null;
  let activeChildCanvas: HTMLCanvasElement | null = null;
  let pendingLaunch: { pack: string; wait: boolean; onDone: () => void } | null = null;
  let unlistenInput: (() => void)[] = [];
  const cleanup: (() => void)[] = [];
  const stopInput = () => {
    for (const f of unlistenInput) f();
    unlistenInput = [];
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frame);
    pendingLaunch = null;
    activeChild?.stop();
    activeChild = null;
    activeChildCanvas?.remove();
    activeChildCanvas = null;
    stopInput();
    for (const f of cleanup) f();
    if (document.pointerLockElement === canvas) document.exitPointerLock?.();
    music.close();
    audio.close();
    gfx.dispose();
  };
  const finishEnd = () => {
    stop();
    options.onEnd?.();
  };
  const fail = (error: unknown, alreadyLogged = false) => {
    stop();
    if (!alreadyLogged) console.error(error);
    if (options.onError) options.onError(error);
    else showError(canvas, error);
  };
  const baseStorageKey = options.storageKey ?? storageKeyFor(base);
  const storage = new BrowserStorage(baseStorageKey);
  const clock = new SystemClock();
  const pointerLock = new PointerLockTracker();
  const host: HostPort = {
    joystick: (id) => {
      let pad: Gamepad | null | undefined;
      try {
        pad = navigator.getGamepads?.()[id - 1];
      } catch {
        // Embedded documents may lack the browser's gamepad permission.
        return;
      }
      if (!pad) return;
      const buttons = pad.buttons.map(b => b.value);
      const x = Number(!!buttons[15]) - Number(!!buttons[14]);
      const y = Number(!!buttons[13]) - Number(!!buttons[12]);
      const pov = x || y ? (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360 : -1;
      return { buttons, axes: [pad.axes[0] ?? 0, pad.axes[1] ?? 0, (buttons[6] ?? 0) - (buttons[7] ?? 0)], pov };
    },
    setCursor: (cursor) => {
      canvas.style.cursor = gmCursorToCss(cursor);
    },
    setVisible: (visible) => {
      canvas.style.visibility = visible ? "" : "hidden";
    },
    requestPointerLock: () => {
      pointerLock.onWarp(performance.now());
    },
    debugMessage: (message) => {
      console.log(message);
    },
    executeProgram: (prog, _arg, wait, onDone) => {
      const target = pack.programs?.[normalizeProgramPath(prog)];
      if (!target) return false;
      // Non-blocking child execution (running two games concurrently on one canvas) is not
      // implemented; throw explicitly rather than silently pausing the parent.
      if (!wait) throw new NotImplemented("execute_program with wait=false");
      pendingLaunch = { pack: target.pack, wait, onDone };
      return true;
    },
    setFullscreen: (fullscreen) => {
      try {
        if (fullscreen) {
          if (!document.fullscreenElement) {
            const target = canvas.parentElement ?? canvas;
            const res = target.requestFullscreen?.() as unknown as Promise<void> | undefined;
            res?.catch?.(() => {});
          }
        } else if (document.fullscreenElement) {
          const res = document.exitFullscreen?.() as unknown as Promise<void> | undefined;
          res?.catch?.(() => {});
        }
      } catch {
        // Ignore browser rejections (e.g. outside a user gesture).
      }
    },
    isFullscreen: () => Boolean(document.fullscreenElement),
    errorDialog: (text, abort) => {
      console.error(`${GM_ERROR_DIALOG_PREFIX}${abort ? " (fatal)" : ""}\n${text}`);
    },
    showInfo: (text) => window.alert(text),
    showQuestion: (text) => window.confirm(text),
    getString: (text, def) => window.prompt(text, def),
    getInteger: (text, def) => {
      const res = window.prompt(text, String(def));
      if (res === null) return null;
      const trimmed = res.replace(/^[\x01-\x20]+|[\x01-\x20]+$/g, "");
      if (!trimmed || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) return null;
      const n = Number(trimmed);
      return Number.isFinite(n) ? (n === 0 ? 0 : n) : null;
    },
    getOpenFilename: (filter, fname, existingFiles) => {
      const display = existingFiles.map((p) => (p.toLowerCase().startsWith("c:\\game\\") ? p.slice(8) : p));
      const filterDesc = formatFileFilter(filter);
      const header = filterDesc ? `Open file (${filterDesc}):` : "Open file:";
      const list = display.length > 0 ? `\nMatching files:\n${display.join("\n")}` : "\n(No matching stored files)";
      return window.prompt(`${header}${list}`, fname) ?? "";
    },
    getSaveFilename: (filter, fname) => {
      const filterDesc = formatFileFilter(filter);
      const header = filterDesc ? `Save file (${filterDesc}):` : "Save file:";
      return window.prompt(header, fname) ?? "";
    },
  };
  const game = new Game(pack, {
    gfx,
    audio,
    music,
    storage,
    clock,
    host,
    errorDialog: true,
    onEnd: () => {
      if (gfx.isWaiting()) pendingEnd = true;
      else finishEnd();
    },
  });
  (canvas as HTMLCanvasElement & { __gmGame?: Game }).__gmGame = game;
  // Time the frame loop spent holding the game (music/MIDI still loading, `sleep` waits), for the smoke check.
  const hostStats = { musicHoldMs: 0, gfxHoldMs: 0 };
  (canvas as HTMLCanvasElement & { __gmHostStats?: typeof hostStats }).__gmHostStats = hostStats;

  // Keep the canvas at the screen's own resolution, so game pixels scale without blur.
  const resize = (width: number, height: number) => {
    if (canvas.width === width && canvas.height === height) return;
    canvas.width = width;
    canvas.height = height;
    gfx.redraw();
  };
  const observer = new ResizeObserver((entries) => {
    const entry = entries[entries.length - 1]!;
    const device = entry.devicePixelContentBoxSize?.[0];
    if (device) resize(device.inlineSize, device.blockSize);
    else resize(Math.round(entry.contentRect.width * devicePixelRatio), Math.round(entry.contentRect.height * devicePixelRatio));
  });
  try {
    observer.observe(canvas, { box: "device-pixel-content-box" });
  } catch {
    observer.observe(canvas);
  }
  cleanup.push(() => observer.disconnect());
  const box = canvas.getBoundingClientRect();
  resize(Math.max(1, Math.round(box.width * devicePixelRatio)), Math.max(1, Math.round(box.height * devicePixelRatio)));

  const startInput = () => {
    stopInput();
    unlistenInput = [
      listenKeyboard(game),
      listenPointer(canvas, game, () => pointerLock.wantsLock(performance.now())),
    ];
  };
  startInput();

  let last = -1;
  const launchChild = (launch: { pack: string; wait: boolean; onDone: () => void }) => {
    cancelAnimationFrame(frame);
    frame = 0;
    stopInput();
    game.clearInput();
    const childCanvas = document.createElement("canvas");
    activeChildCanvas = childCanvas;
    canvas.style.display = "none";
    canvas.after(childCanvas);
    const childPackUrl = base + launch.pack;
    const resume = () => {
      activeChild = null;
      childCanvas.remove();
      if (activeChildCanvas === childCanvas) activeChildCanvas = null;
      canvas.style.display = "";
      if (document.pointerLockElement === childCanvas) document.exitPointerLock?.();
      if (stopped) return;
      startInput();
      launch.onDone();
      gfx.redraw();
      frameLoop.reset();
      last = -1;
      frame = requestAnimationFrame(tick);
    };
    const onChildError = (error: unknown, alreadyLogged: boolean) => {
      activeChild = null;
      childCanvas.remove();
      if (activeChildCanvas === childCanvas) activeChildCanvas = null;
      canvas.style.display = "";
      if (!stopped) fail(error, alreadyLogged);
    };
    void boot({
      canvas: childCanvas,
      packUrl: childPackUrl,
      musicBaseUrl: base,
      libopenmptUrl: options.libopenmptUrl,
      soundfontUrl: options.soundfontUrl,
      storageKey: baseStorageKey,
      onEnd: resume,
      onError: (error) => onChildError(error, true),
    }).then(
      (running) => {
        if (stopped) {
          running.stop();
          childCanvas.remove();
          return;
        }
        activeChild = running;
      },
      (error) => onChildError(error, false),
    );
  };

  const frameLoop = new FrameLoop();
  const finishIfDone = (): boolean => {
    if (pendingEnd) {
      finishEnd();
      return true;
    }
    if (pendingLaunch) {
      const launch = pendingLaunch;
      pendingLaunch = null;
      launchChild(launch);
      return true;
    }
    return false;
  };
  const loopHooks = {
    roomSpeed: () => game.room.speed,
    isStopped: () => stopped,
    isBlocked: () => stopped || game.ended || game.waitingForProgram,
    step: () => game.step(),
    isPlaybackWaiting: () => gfx.isWaiting(),
    advancePlayback: (ms: number) => gfx.advancePlaybackBy(ms, onWait),
    onSleepConsumed: (ms: number) => {
      hostStats.gfxHoldMs += ms;
      clock.consumeWait(ms);
    },
    onPlaybackIdle: () => finishIfDone(),
    onBeforeStep: () => {
      if (pointerLock.onTick(last) && document.pointerLockElement === canvas) {
        document.exitPointerLock?.();
      }
    },
  };

  try {
    game.start();
    if (!gfx.advancePlayback(0, onWait)) {
      if (finishIfDone()) return { game, stop };
    }
  } catch (error) {
    fail(error);
    return { game, stop };
  }
  const tick = (now: number) => {
    if (stopped) return;
    frame = requestAnimationFrame(tick);
    if (last < 0) {
      last = now;
      return;
    }
    const dtMs = Math.max(0, now - last);
    last = now;
    try {
      if (music.isWaiting() || audio.isWaiting()) {
        // Hold game and presentation while a required music track or a played MIDI is still
        // fetching/decoding, while keeping already-playing tracks' fades advancing in real time.
        hostStats.musicHoldMs += dtMs;
        music.tick(dtMs / 1000);
      } else {
        frameLoop.tick(dtMs, loopHooks);
      }
    } catch (error) {
      fail(error);
    }
  };
  frame = requestAnimationFrame(tick);
  return { game, stop };
}

function resolveAssetBase(base: string, assetBase: string): string {
  const joined = assetBase.startsWith("/") || /^[a-z]+:/i.test(assetBase) ? assetBase : base + assetBase;
  return joined.endsWith("/") ? joined : `${joined}/`;
}

async function fetchOk(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

/** Maps Game Maker `cr_*` cursor constants to CSS cursor values. */
export function gmCursorToCss(cursor: number): string {
  switch (cursor) {
    case -1: return "none";
    case -3: return "crosshair";
    case -4: return "text";
    case -6: return "nesw-resize";
    case -7: return "ns-resize";
    case -8: return "nwse-resize";
    case -9: return "ew-resize";
    case -10: return "n-resize";
    case -11: return "wait";
    case -12: return "grabbing";
    case -13: return "no-drop";
    case -14: return "row-resize";
    case -15: return "col-resize";
    case -16: return "grabbing";
    case -17: return "wait";
    case -18: return "not-allowed";
    case -19: return "progress";
    case -20: return "help";
    case -21: return "pointer";
    case -22: return "move";
    default: return "default";
  }
}

/** Shows an error message below the canvas (never over it), so a game that stops does not just freeze. */
export function showError(canvas: HTMLCanvasElement, error: unknown): void {
  const box = document.createElement("pre");
  box.textContent = `The game stopped.\n\n${error instanceof Error ? error.message : String(error)}`;
  box.style.cssText =
    "flex:0 0 auto;max-height:40%;margin:0;padding:16px 24px;overflow:auto;white-space:pre-wrap;" +
    "border-top:1px solid #444;font:14px/1.5 ui-monospace,monospace;color:#fff;background:#111";
  const parent = canvas.parentElement ?? document.body;
  parent.style.display = "flex";
  parent.style.flexDirection = "column";
  canvas.style.flex = "1 1 0";
  canvas.style.minHeight = "0";
  canvas.style.height = "auto";
  canvas.after(box);
}

/** Formats a GM/Win32 `Label|mask|...` file filter for browser prompt display. */
function formatFileFilter(filter: string): string {
  if (!filter) return "";
  const parts = filter.split("|");
  const out: string[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const label = parts[i]!.trim();
    const mask = parts[i + 1]!.trim();
    if (!mask) continue;
    out.push(label ? `${label}: ${mask}` : mask);
  }
  return out.length > 0 ? out.join(", ") : filter;
}
