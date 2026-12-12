import { describe, expect, test } from "bun:test";
import { Game, NotImplemented, NullGfx, NullHost, type GamePack } from "@cactusquid/runner";
import { FrameLoop, GM_ERROR_DIALOG_PREFIX, gmCursorToCss, listenKeyboard, listenPointer, PlaybackQueue, PointerLockTracker, showError, UNSLEPT_REFRESH_MS } from "./index.ts";

class MiniTarget {
  private readonly listeners = new Map<string, Set<(e: any) => void>>();
  addEventListener(type: string, fn: (e: any) => void): void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(fn);
  }
  removeEventListener(type: string, fn: (e: any) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type: string, event: any): void {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
}

describe("web host fixes (items 14-17)", () => {
  test("14. gmCursorToCss maps GM cursor constants to CSS cursors", () => {
    expect(gmCursorToCss(0)).toBe("default");
    expect(gmCursorToCss(-1)).toBe("none");
    expect(gmCursorToCss(-3)).toBe("crosshair");
    expect(gmCursorToCss(-11)).toBe("wait");
    expect(gmCursorToCss(-21)).toBe("pointer");
  });

  test("16. F5 and F11 reach the game while F12 stays with the browser", () => {
    const win = new MiniTarget();
    const prevWindow = (globalThis as any).window;
    (globalThis as any).window = win;
    const pressed: number[] = [];
    try {
      const stop = listenKeyboard({
        keyDown: (vk) => pressed.push(vk),
        keyUp: () => {},
        clearInput: () => {},
      });
      for (const code of ["F5", "F11", "F12"]) {
        win.dispatch("keydown", {
          code,
          key: code,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
          repeat: false,
          preventDefault() {},
        });
      }
      stop();
    } finally {
      (globalThis as any).window = prevWindow;
    }
    // vk_f5 = 116, vk_f11 = 122; F12 (123) is kept for browser devtools.
    expect(pressed).toEqual([116, 122]);
  });

  test("15 & 16. pointer lock requests on click, scales deltas, and pointercancel/lostpointercapture release buttons", () => {
    const win = new MiniTarget();
    const canvas = Object.assign(new MiniTarget(), {
      lockRequested: false,
      requestPointerLock() {
        this.lockRequested = true;
      },
      setPointerCapture() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 960 }),
    });
    const doc = { pointerLockElement: null as any };
    const prevWindow = (globalThis as any).window;
    const prevDocument = (globalThis as any).document;
    (globalThis as any).window = win;
    (globalThis as any).document = doc;

    const events: string[] = [];
    try {
      const stop = listenPointer(
        canvas as unknown as HTMLCanvasElement,
        {
          windowSize: () => [640, 480],
          mouseMove: (x, y) => events.push(`move:${x},${y}`),
          mouseMoveDelta: (dx, dy) => events.push(`delta:${dx},${dy}`),
          mouseDown: (b) => events.push(`down:${b}`),
          mouseUp: (b) => events.push(`up:${b}`),
          mouseWheelUp: () => {},
          mouseWheelDown: () => {},
        },
        () => true,
      );

      // Click requests pointer lock and presses button 1.
      canvas.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 20, clientY: 40, preventDefault() {} });
      expect(canvas.lockRequested).toBe(true);
      expect(events).toEqual(["move:10,20", "down:1"]);

      // pointercancel releases held button 1.
      win.dispatch("pointercancel", {});
      expect(events).toEqual(["move:10,20", "down:1", "up:1"]);

      // lostpointercapture releases held button 2.
      canvas.dispatch("pointerdown", { button: 2, pointerId: 2, clientX: 20, clientY: 40, preventDefault() {} });
      canvas.dispatch("lostpointercapture", {});
      expect(events.slice(-2)).toEqual(["down:2", "up:2"]);

      // A second button pressed and released while the first is held arrives as `pointermove`
      // (aim with right, shoot with left): each change reaches the game once.
      const before = events.length;
      canvas.dispatch("pointerdown", { button: 2, pointerId: 3, clientX: 20, clientY: 40, preventDefault() {} });
      win.dispatch("pointermove", { button: 0, buttons: 3, clientX: 20, clientY: 40, target: canvas });
      win.dispatch("pointermove", { button: -1, buttons: 3, clientX: 22, clientY: 40, target: canvas });
      win.dispatch("pointermove", { button: 0, buttons: 2, clientX: 22, clientY: 40, target: canvas });
      win.dispatch("pointerup", { button: 2, pointerId: 3, clientX: 22, clientY: 40 });
      expect(events.slice(before).filter((e) => !e.startsWith("move:"))).toEqual(["down:2", "down:1", "up:1", "up:2"]);
      // The position reaches the game before the button change of the same event.
      expect(events.slice(before, before + 4)).toEqual(["move:10,20", "down:2", "move:10,20", "down:1"]);

      // Buttons pressed away from the canvas are not the game's, even while another pointer holds one on it.
      canvas.dispatch("pointerdown", { button: 0, pointerId: 4, clientX: 20, clientY: 40, preventDefault() {} });
      const idle = events.length;
      win.dispatch("pointermove", { button: 2, buttons: 3, clientX: 20, clientY: 40, target: win });
      expect(events.slice(idle).filter((e) => !e.startsWith("move:"))).toEqual([]);
      win.dispatch("pointerup", { button: 0, pointerId: 4, clientX: 20, clientY: 40 });

      // Under pointer lock (scale=2), movementX=10, movementY=-6 -> delta (5, -3).
      doc.pointerLockElement = canvas;
      win.dispatch("pointermove", { movementX: 10, movementY: -6 });
      expect(events[events.length - 1]).toBe("delta:5,-3");

      stop();
    } finally {
      (globalThis as any).window = prevWindow;
      (globalThis as any).document = prevDocument;
    }
  });

  test("17. showError places error element below the canvas, not over it", () => {
    const inserted: any[] = [];
    const parent = { style: { display: "", flexDirection: "" } };
    const canvas = {
      parentElement: parent,
      style: { flex: "", minHeight: "", height: "" },
      after(el: any) {
        inserted.push(el);
      },
    };
    const prevDocument = (globalThis as any).document;
    (globalThis as any).document = {
      createElement: (tag: string) => ({ tag, textContent: "", style: { cssText: "" } }),
    };
    try {
      showError(canvas as unknown as HTMLCanvasElement, new Error("boom"));
    } finally {
      (globalThis as any).document = prevDocument;
    }
    expect(inserted).toHaveLength(1);
    expect(inserted[0].textContent).toContain("boom");
    expect(inserted[0].style.cssText).not.toContain("position:absolute");
    expect(parent.style.display).toBe("flex");
    expect(parent.style.flexDirection).toBe("column");
  });

  test("T9-8. PointerLockTracker ignores one-off warps, locks on continuous warps, and releases when warps stop", () => {
    const tracker = new PointerLockTracker(250);

    // One-off warp (e.g. Xwung spawn recenter) does not take pointer lock.
    tracker.onTick(0);
    tracker.onWarp(0);
    expect(tracker.wantsLock(10)).toBe(false);
    // Even a second warp in the same tick does not count as continuous.
    tracker.onWarp(10);
    expect(tracker.wantsLock(20)).toBe(false);

    // Another one-off warp much later (> 250ms) still does not lock.
    tracker.onTick(500);
    tracker.onWarp(500);
    expect(tracker.wantsLock(510)).toBe(false);

    // Continuous per-step warps across distinct ticks enable pointer lock.
    tracker.onTick(516);
    tracker.onWarp(516);
    expect(tracker.wantsLock(520)).toBe(true);
    expect(tracker.onTick(532)).toBe(false);
    tracker.onWarp(532);
    expect(tracker.wantsLock(540)).toBe(true);

    // Stopping warps for > 250ms drops wantsLock and signals release on the next active tick.
    expect(tracker.wantsLock(800)).toBe(false);
    expect(tracker.onTick(800)).toBe(true);
    // Subsequent ticks do not re-signal release.
    expect(tracker.onTick(816)).toBe(false);
  });

  test("T10. error dialog opens through HostPort.errorDialog for both runtime errors and show_error", () => {
    const pack: GamePack = {
      format: 1,
      gmVersion: "7.0",
      settings: { startFullscreen: false, interpolate: false, showCursor: true, displayErrors: true, abortOnError: false, raw: [] },
      atlas: [],
      sprites: [],
      backgrounds: [],
      sounds: [],
      fonts: [],
      paths: [],
      timelines: [],
      scripts: [],
      objects: [
        {
          name: "objErr",
          sprite: -1,
          solid: false,
          visible: true,
          depth: 0,
          persistent: false,
          parent: -1,
          mask: -1,
          events: [
            {
              type: 0,
              subtype: 0,
              actions: [
                {
                  libId: 1, id: 603, kind: 7, execType: 2, question: false, not: false, relative: false, appliesTo: -1,
                  function: "", code: "", args: ['x = 1 + "oops"'], argKinds: [],
                },
                {
                  libId: 1, id: 603, kind: 7, execType: 2, question: false, not: false, relative: false, appliesTo: -1,
                  function: "", code: "", args: ['show_error("custom box", false)'], argKinds: [],
                },
              ],
            },
          ],
        },
      ],
      rooms: [
        {
          name: "rm0",
          caption: "",
          width: 320,
          height: 240,
          speed: 30,
          persistent: false,
          bgColor: 0,
          drawBgColor: true,
          enableViews: false,
          creationCode: "",
          backgrounds: [],
          views: [],
          instances: [{ id: 100001, object: 0, x: 0, y: 0, creationCode: "" }],
          tileCount: 0,
          tiles: [],
        },
      ],
      roomOrder: [0],
      constants: [],
      includedFiles: [],
      music: [],
      unsupported: [],
    };
    const logged: string[] = [];
    const host = new NullHost();
    host.errorDialog = (text, abort) => {
      logged.push(`${GM_ERROR_DIALOG_PREFIX}${abort ? " (fatal)" : ""}\n${text}`);
    };
    const game = new Game(pack, { gfx: new NullGfx(), host, errorDialog: true });
    game.start();
    expect(logged).toHaveLength(2);
    expect(logged[0]).toContain(GM_ERROR_DIALOG_PREFIX);
    expect(logged[0]).toContain("ERROR in");
    expect(logged[1]).toContain("custom box");
  });

  test("T10. execute_program with wait=false throws NotImplemented when the host rejects non-blocking launch", () => {
    const pack: GamePack = {
      format: 1,
      gmVersion: "7.0",
      settings: { startFullscreen: false, interpolate: false, showCursor: true, displayErrors: true, abortOnError: false, raw: [] },
      atlas: [],
      sprites: [],
      backgrounds: [],
      sounds: [],
      fonts: [],
      paths: [],
      timelines: [],
      scripts: [],
      objects: [
        {
          name: "objLaunch",
          sprite: -1,
          solid: false,
          visible: true,
          depth: 0,
          persistent: false,
          parent: -1,
          mask: -1,
          events: [
            {
              type: 0,
              subtype: 0,
              actions: [{
                libId: 1, id: 603, kind: 7, execType: 2, question: false, not: false, relative: false, appliesTo: -1,
                function: "", code: "", args: ['execute_program("child.exe", "", 0)'], argKinds: [],
              }],
            },
          ],
        },
      ],
      rooms: [
        {
          name: "rm0",
          caption: "",
          width: 320,
          height: 240,
          speed: 30,
          persistent: false,
          bgColor: 0,
          drawBgColor: true,
          enableViews: false,
          creationCode: "",
          backgrounds: [],
          views: [],
          instances: [{ id: 100001, object: 0, x: 0, y: 0, creationCode: "" }],
          tileCount: 0,
          tiles: [],
        },
      ],
      roomOrder: [0],
      constants: [],
      includedFiles: [],
      music: [],
      unsupported: [],
    };
    const host = new NullHost();
    host.executeProgram = (_prog, _arg, wait) => {
      if (!wait) throw new NotImplemented("execute_program with wait=false");
      return true;
    };
    const game = new Game(pack, { gfx: new NullGfx(), host, errorDialog: true });
    // NotImplemented must escape errorDialog handling rather than being swallowed.
    expect(() => game.start()).toThrow(NotImplemented);
  });
});

describe("PlaybackQueue time-based screen_refresh pacing", () => {
  test("a single un-slept screen_refresh presents immediately without holding", () => {
    const q = new PlaybackQueue<string, string>();
    const shown: string[] = [];
    q.items.push({ kind: "ops", data: "f1", present: true, refresh: true });
    expect(q.isWaiting()).toBe(false);
    expect(q.pendingWaitMs()).toBe(0);
    const res = q.advance(0, { onOps: (d) => shown.push(d), onSnapshot: (d) => shown.push(d) });
    expect(res.waiting).toBe(false);
    expect(res.consumedMs).toBe(0);
    expect(shown).toEqual(["f1"]);
  });

  test("a 100-refresh un-slept burst (Arcade I fade) plays in 100 * UNSLEPT_REFRESH_MS at both 60 Hz and 144 Hz", () => {
    const runAtFps = (fps: number) => {
      const q = new PlaybackQueue<number, number>();
      const executed: number[] = [];
      let shownAtTick: number[] = [];
      let finishedAtMs = -1;
      for (let i = 1; i <= 100; i++) {
        q.items.push({ kind: "ops", data: i, present: true, refresh: true });
      }
      let done = false;
      q.items.push({ kind: "action", fn: () => { done = true; } });
      expect(q.isWaiting()).toBe(true);
      expect(q.pendingWaitMs()).toBeCloseTo(100 * UNSLEPT_REFRESH_MS, 5);

      // Initial present at t = 0
      let r = q.advance(0, { onOps: (d) => executed.push(d), onSnapshot: (d) => executed.push(d) });
      expect(r.waiting).toBe(true);
      shownAtTick.push(executed[executed.length - 1]!);

      let clockMs = 0;
      const dt = 1000 / fps;
      while (r.waiting) {
        clockMs += dt;
        r = q.advance(dt, { onOps: (d) => executed.push(d), onSnapshot: (d) => executed.push(d) });
        if (r.presented) shownAtTick.push(executed[executed.length - 1]!);
        if (!r.waiting) finishedAtMs = clockMs - (dt - r.consumedMs);
      }
      return { executedCount: executed.length, shownTicks: shownAtTick.length, finishedAtMs, done };
    };

    const at60 = runAtFps(60);
    const at144 = runAtFps(144);
    expect(at60.done).toBe(true);
    expect(at144.done).toBe(true);
    expect(at60.executedCount).toBe(100);
    expect(at144.executedCount).toBe(100);
    // Exact elapsed playback duration is 100 * UNSLEPT_REFRESH_MS at both display rates.
    expect(at60.finishedAtMs).toBeCloseTo(100 * UNSLEPT_REFRESH_MS, 5);
    expect(at144.finishedAtMs).toBeCloseTo(100 * UNSLEPT_REFRESH_MS, 5);
    // At 60 Hz intermediate frames are skipped on presentation; at 144 Hz more frames are shown.
    expect(at144.shownTicks).toBeGreaterThan(at60.shownTicks);
  });

  test("slept refresh loops (both refresh-then-sleep and sleep-then-refresh) advance strictly by sleep ms", () => {
    // Pattern 1: Norrland / Trash / Xwung (screen_refresh(); sleep(25);)
    const q1 = new PlaybackQueue<number, number>();
    const waited1: number[] = [];
    for (let i = 1; i <= 10; i++) {
      q1.items.push({ kind: "ops", data: i, present: true, refresh: true });
      q1.items.push({ kind: "wait", ms: 25 });
    }
    expect(q1.pendingWaitMs()).toBe(250);
    let total1 = 0;
    let r1 = q1.advance(0, { onOps: () => {}, onSnapshot: () => {}, onWait: (ms) => waited1.push(ms) });
    while (r1.waiting) {
      r1 = q1.advance(16, { onOps: () => {}, onSnapshot: () => {}, onWait: (ms) => waited1.push(ms) });
      total1 += r1.consumedMs;
      expect(r1.sleepConsumedMs).toBeCloseTo(r1.consumedMs, 6);
    }
    expect(total1).toBeCloseTo(250, 5);
    expect(waited1.reduce((a, b) => a + b, 0)).toBeCloseTo(250, 5);

    // Pattern 2: Seizuredome (draw; sleep(10); screen_refresh();)
    const q2 = new PlaybackQueue<number, number>();
    const waited2: number[] = [];
    for (let i = 1; i <= 10; i++) {
      q2.items.push({ kind: "ops", data: i, present: false, refresh: false });
      q2.items.push({ kind: "wait", ms: 10 });
      q2.items.push({ kind: "ops", data: i, present: true, refresh: true });
    }
    expect(q2.pendingWaitMs()).toBe(100);
    let total2 = 0;
    let r2 = q2.advance(0, { onOps: () => {}, onSnapshot: () => {}, onWait: (ms) => waited2.push(ms) });
    while (r2.waiting) {
      r2 = q2.advance(7, { onOps: () => {}, onSnapshot: () => {}, onWait: (ms) => waited2.push(ms) });
      total2 += r2.consumedMs;
      expect(r2.sleepConsumedMs).toBeCloseTo(r2.consumedMs, 6);
    }
    expect(total2).toBeCloseTo(100, 5);
    expect(waited2.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 5);
  });

  test("5 un-slept refreshes per step (This Is Infinity) fit inside 40 Hz and 60 Hz step budgets", () => {
    expect(5 * UNSLEPT_REFRESH_MS).toBeLessThan(1000 / 60);
    const q = new PlaybackQueue<number, number>();
    const waited: number[] = [];
    for (let i = 1; i <= 5; i++) {
      q.items.push({ kind: "ops", data: i, present: true, refresh: true });
    }
    let r = q.advance(0, { onOps: () => {}, onSnapshot: () => {}, onWait: (ms) => waited.push(ms) });
    expect(r.waiting).toBe(true);
    r = q.advance(1000 / 60, { onOps: () => {}, onSnapshot: () => {}, onWait: (ms) => waited.push(ms) });
    expect(r.waiting).toBe(false);
    expect(r.consumedMs).toBeCloseTo(5 * UNSLEPT_REFRESH_MS, 5);
    expect(r.sleepConsumedMs).toBe(0);
    expect(waited).toEqual([]);
  });
});

describe("FrameLoop chronological step and burst presentation (fake clock)", () => {
  function runBurstSim(roomSpeed: number, displayFps: number, seconds: number, refreshesPerStep = 5) {
    const q = new PlaybackQueue<number, number>();
    const loop = new FrameLoop();
    let steps = 0;
    let shown = 0;
    const hist: Record<number, number> = {};
    const dt = 1000 / displayFps;
    const totalFrames = Math.round(seconds * displayFps);

    const hooks = {
      roomSpeed: () => roomSpeed,
      isStopped: () => false,
      isBlocked: () => false,
      step: () => {
        steps++;
        for (let i = 1; i <= refreshesPerStep; i++) {
          q.items.push({ kind: "ops", data: i, present: true, refresh: true });
        }
      },
      isPlaybackWaiting: () => q.isWaiting(),
      advancePlayback: (ms: number) =>
        q.advance(ms, {
          onOps: (d, present) => {
            if (present) shown = d;
          },
          onSnapshot: (d) => {
            shown = d;
          },
        }),
    };

    for (let f = 0; f < totalFrames; f++) {
      loop.tick(dt, hooks);
      hist[shown] = (hist[shown] ?? 0) + 1;
    }
    return { steps, totalFrames, hist, share5: (hist[5] ?? 0) / totalFrames, share1: (hist[1] ?? 0) / totalFrames };
  }

  test("5-refresh burst holds frame 5 for the rest of the step at 40 Hz and 60 Hz rooms across 60 Hz and 144 Hz displays", () => {
    // 40 Hz room @ 60 Hz: 25 ms step, 16.67 ms display (3-frame beat -> 2/3 frame 5, 1/3 frame 4, 0% frame 1).
    const r40_60 = runBurstSim(40, 60, 4);
    expect(r40_60.steps).toBe(160);
    expect(r40_60.share5).toBeCloseTo(2 / 3, 5);
    expect(r40_60.share1).toBe(0);

    // Averaged across 100 uniform starting phases (0..24.75 ms) in a 40 Hz room at 60 Hz, frame 5's
    // share converges to the exact continuous-time share (25 - 4 * 2.5) / 25 = 0.60.
    let phaseSum5 = 0;
    for (let i = 0; i < 100; i++) {
      const offset = i * 0.25;
      const q = new PlaybackQueue<number, number>();
      const loop = new FrameLoop();
      let shown = 0;
      const hooks = {
        roomSpeed: () => 40,
        isStopped: () => false,
        isBlocked: () => false,
        step: () => {
          for (let j = 1; j <= 5; j++) q.items.push({ kind: "ops", data: j, present: true, refresh: true });
        },
        isPlaybackWaiting: () => q.isWaiting(),
        advancePlayback: (ms: number) =>
          q.advance(ms, {
            onOps: (d, p) => {
              if (p) shown = d;
            },
            onSnapshot: (d) => {
              shown = d;
            },
          }),
      };
      if (offset > 0) loop.tick(offset, hooks);
      let f5 = 0;
      for (let f = 0; f < 60; f++) {
        loop.tick(1000 / 60, hooks);
        if (shown === 5) f5++;
      }
      phaseSum5 += f5 / 60;
    }
    expect(phaseSum5 / 100).toBeCloseTo(0.6, 2);

    // 40 Hz room @ 144 Hz: 18 evenly spaced phase samples -> 11/18 = 61.1% frame 5 (theory 60%, idle floor 50%).
    const r40_144 = runBurstSim(40, 144, 4);
    expect(r40_144.steps).toBe(160);
    expect(r40_144.share5).toBeCloseTo(11 / 18, 5);
    expect(r40_144.hist[1]).toBeGreaterThan(0);
    expect(r40_144.hist[2]).toBeGreaterThan(0);
    expect(r40_144.hist[3]).toBeGreaterThan(0);
    expect(r40_144.hist[4]).toBeGreaterThan(0);

    // 60 Hz room @ 60 Hz: 1:1 lockstep completes each step's burst inside its display frame -> 100% frame 5, 0% frame 1.
    const r60_60 = runBurstSim(60, 60, 4);
    expect(r60_60.steps).toBe(240);
    expect(r60_60.share5).toBe(1);
    expect(r60_60.share1).toBe(0);

    // 60 Hz room @ 144 Hz: 12 evenly spaced phase samples -> 5/12 = 41.7% frame 5 (theory 40%, idle floor 25%).
    const r60_144 = runBurstSim(60, 144, 4);
    expect(r60_144.steps).toBe(240);
    expect(r60_144.share5).toBeCloseTo(5 / 12, 5);
    expect(r60_144.hist[1]).toBeGreaterThan(0);
    expect(r60_144.hist[4]).toBeGreaterThan(0);
  });

  test("switching from a 40 Hz room or arbitrary mid-burst phase to a 60 Hz room on a 60 Hz display aligns to 100% frame 5", () => {
    for (const initialOffsetMs of [0, 1.5, 4, 7, 11, 14]) {
      const q = new PlaybackQueue<number, number>();
      const loop = new FrameLoop();
      let shown = 0;
      const dt = 1000 / 60;
      const hooks = {
        roomSpeed: () => 60,
        isStopped: () => false,
        isBlocked: () => false,
        step: () => {
          for (let i = 1; i <= 5; i++) q.items.push({ kind: "ops", data: i, present: true, refresh: true });
        },
        isPlaybackWaiting: () => q.isWaiting(),
        advancePlayback: (ms: number) =>
          q.advance(ms, {
            onOps: (d, present) => {
              if (present) shown = d;
            },
            onSnapshot: (d) => {
              shown = d;
            },
          }),
      };

      if (initialOffsetMs > 0) loop.tick(initialOffsetMs, hooks);
      // Settle 2 frames at 60 Hz, then every frame must show frame 5 (never locked to an earlier burst frame).
      loop.tick(dt, hooks);
      loop.tick(dt, hooks);
      let f5 = 0;
      for (let f = 0; f < 60; f++) {
        loop.tick(dt, hooks);
        if (shown === 5) f5++;
      }
      expect(f5).toBe(60);
    }
  });

  test("100-refresh fade with deferred child launch takes 100 * UNSLEPT_REFRESH_MS at both 60 Hz and 144 Hz", () => {
    const runFade = (fps: number) => {
      const q = new PlaybackQueue<number, number>();
      const loop = new FrameLoop();
      let blocked = false;
      let launchedAtMs = -1;
      let steps = 0;
      const dt = 1000 / fps;
      let clockMs = 0;

      const hooks = {
        roomSpeed: () => 60,
        isStopped: () => false,
        isBlocked: () => blocked,
        step: () => {
          steps++;
          if (steps === 1) {
            for (let i = 1; i <= 100; i++) q.items.push({ kind: "ops", data: i, present: true, refresh: true });
            blocked = true;
          }
        },
        isPlaybackWaiting: () => q.isWaiting(),
        advancePlayback: (ms: number) => q.advance(ms, { onOps: () => {}, onSnapshot: () => {} }),
        onPlaybackIdle: () => {
          if (blocked && launchedAtMs < 0) {
            launchedAtMs = clockMs;
            return true;
          }
          return false;
        },
      };

      for (let f = 0; f < fps && launchedAtMs < 0; f++) {
        clockMs += dt;
        loop.tick(dt, hooks);
      }
      return { steps, launchedAtMs };
    };

    const at60 = runFade(60);
    const at144 = runFade(144);
    expect(at60.steps).toBe(1);
    expect(at144.steps).toBe(1);
    expect(at60.launchedAtMs).toBeGreaterThanOrEqual(100 * UNSLEPT_REFRESH_MS - 1e-6);
    expect(at60.launchedAtMs).toBeLessThanOrEqual(100 * UNSLEPT_REFRESH_MS + 1000 / 60 + 1e-6);
    expect(at144.launchedAtMs).toBeGreaterThanOrEqual(100 * UNSLEPT_REFRESH_MS - 1e-6);
    expect(at144.launchedAtMs).toBeLessThanOrEqual(100 * UNSLEPT_REFRESH_MS + 1000 / 144 + 1e-6);
  });

  test("single un-slept refresh per step costs nothing and sleep-paired refreshes consume exact sleep ms without catch-up debt", () => {
    const single60 = runBurstSim(60, 60, 2, 1);
    const single144 = runBurstSim(60, 144, 2, 1);
    expect(single60.steps).toBe(120);
    expect(single144.steps).toBe(120);
    expect(single60.share1).toBe(1);
    expect(single144.share1).toBe(1);

    // Sleep-paired loop: 10 refreshes x 25 ms sleep = 250 ms; must not cause catch-up steps afterward.
    const q = new PlaybackQueue<number, number>();
    const loop = new FrameLoop();
    let steps = 0;
    let sleepConsumed = 0;
    const hooks = {
      roomSpeed: () => 60,
      isStopped: () => false,
      isBlocked: () => false,
      step: () => {
        steps++;
        if (steps === 1) {
          for (let i = 1; i <= 10; i++) {
            q.items.push({ kind: "ops", data: i, present: true, refresh: true });
            q.items.push({ kind: "wait", ms: 25 });
          }
        } else {
          q.items.push({ kind: "ops", data: steps, present: true, refresh: false });
        }
      },
      isPlaybackWaiting: () => q.isWaiting(),
      advancePlayback: (ms: number) => q.advance(ms, { onOps: () => {}, onSnapshot: () => {} }),
      onSleepConsumed: (ms: number) => {
        sleepConsumed += ms;
      },
    };
    // 15 frames at 60 Hz = 250 ms exactly: step 1's sleep finishes cleanly, no catch-up steps.
    for (let f = 0; f < 15; f++) loop.tick(1000 / 60, hooks);
    expect(sleepConsumed).toBeCloseTo(250, 5);
    expect(steps).toBe(1);
    // Next 60 frames (1 s) run at 60 steps/s.
    for (let f = 0; f < 60; f++) loop.tick(1000 / 60, hooks);
    expect(steps).toBe(61);
  });

  test("jittered 60 Hz display (±3%) stays 1:1 on a 60 Hz 5-refresh room and synchronous stop skips post-step advance", () => {
    const q = new PlaybackQueue<number, number>();
    const loop = new FrameLoop();
    let steps = 0;
    let shown = 0;
    const hooks = {
      roomSpeed: () => 60,
      isStopped: () => false,
      isBlocked: () => false,
      step: () => {
        steps++;
        for (let i = 1; i <= 5; i++) q.items.push({ kind: "ops", data: i, present: true, refresh: true });
      },
      isPlaybackWaiting: () => q.isWaiting(),
      advancePlayback: (ms: number) =>
        q.advance(ms, {
          onOps: (d, p) => {
            if (p) shown = d;
          },
          onSnapshot: (d) => {
            shown = d;
          },
        }),
    };
    const deltas = [16.3, 17.0, 16.5, 16.9, 16.4, 16.8];
    let f5 = 0;
    for (let i = 0; i < 60; i++) {
      loop.tick(deltas[i % deltas.length]!, hooks);
      if (shown === 5) f5++;
    }
    expect(steps).toBe(60);
    expect(f5).toBe(60);

    // Synchronous game_end() inside step() sets isStopped() -> advancePlayback must not be called afterward.
    const loop2 = new FrameLoop();
    let stopped = false;
    let advanceCalls = 0;
    loop2.tick(1000 / 60, {
      roomSpeed: () => 60,
      isStopped: () => stopped,
      isBlocked: () => stopped,
      step: () => {
        stopped = true;
      },
      isPlaybackWaiting: () => false,
      advancePlayback: () => {
        advanceCalls++;
        return { waiting: false, consumedMs: 0, sleepConsumedMs: 0 };
      },
    });
    expect(advanceCalls).toBe(0);
  });

  test("neon's >5% jitter sequence [16.6667, 17.6, 16.6667, 15.7333] runs phase-locked 1 step/frame at 60 steps/s, not 75", () => {
    const seq = [1000 / 60, 17.6, 1000 / 60, 2000 / 60 - 17.6]; // exact 60.00 Hz mean (sum = 66.6667 ms)
    for (const refreshesPerStep of [0, 5]) {
      const q = new PlaybackQueue<number, number>();
      const loop = new FrameLoop();
      let steps = 0;
      let shown = 0;
      let zeroStepFrames = 0;
      let multiStepFrames = 0;
      let frame5Count = 0;
      const hooks = {
        roomSpeed: () => 60,
        isStopped: () => false,
        isBlocked: () => false,
        step: () => {
          steps++;
          for (let i = 1; i <= refreshesPerStep; i++) {
            q.items.push({ kind: "ops", data: i, present: true, refresh: true });
          }
        },
        isPlaybackWaiting: () => q.isWaiting(),
        advancePlayback: (ms: number) =>
          q.advance(ms, {
            onOps: (d, p) => {
              if (p) shown = d;
            },
            onSnapshot: (d) => {
              shown = d;
            },
          }),
      };

      let elapsedMs = 0;
      for (let i = 0; i < 60; i++) {
        const dt = seq[i % seq.length]!;
        elapsedMs += dt;
        const s0 = steps;
        loop.tick(dt, hooks);
        const ran = steps - s0;
        if (ran === 0) zeroStepFrames++;
        if (ran >= 2) multiStepFrames++;
        if (shown === 5) frame5Count++;
      }
      expect(elapsedMs).toBeCloseTo(1000, 5);
      expect(steps).toBe(60);

      // Over 10 seconds (600 ticks): still exact 600 steps, zero irregular frames, 100% frame 5 on bursts.
      for (let i = 0; i < 540; i++) {
        const dt = seq[i % seq.length]!;
        elapsedMs += dt;
        const s0 = steps;
        loop.tick(dt, hooks);
        const ran = steps - s0;
        if (ran === 0) zeroStepFrames++;
        if (ran >= 2) multiStepFrames++;
        if (shown === 5) frame5Count++;
      }
      expect(elapsedMs).toBeCloseTo(10000, 4);
      expect(steps).toBe(600);
      expect(zeroStepFrames).toBe(0);
      expect(multiStepFrames).toBe(0);
      if (refreshesPerStep === 5) expect(frame5Count).toBe(600);
    }
  });

  test("random jitter (1%, 5%, 10%, 25%) around 60 Hz and 144 Hz stays within 1 step of elapsed*speed across 20/30/40/60 Hz rooms, and 1:1 <5% jitter stays strictly 1 step/frame", () => {
    // Deterministic xorshift32 PRNG for reproducible fake-clock jitter runs.
    const makeRng = (seed: number) => {
      let s = seed >>> 0;
      return () => {
        s ^= s << 13;
        s ^= s >>> 17;
        s ^= s << 5;
        return ((s >>> 0) / 0x100000000) * 2 - 1; // [-1, 1)
      };
    };

    const runJittered = (
      displayFps: number,
      roomSpeed: number,
      jitterFrac: number,
      mode: "timestamp" | "interval",
      refreshesPerStep: number,
      seed: number,
    ) => {
      const rand = makeRng(seed);
      const nominalDisplayMs = 1000 / displayFps;
      const totalFrames = displayFps * 10; // 10 seconds
      const q = new PlaybackQueue<number, number>();
      const loop = new FrameLoop();
      let steps = 0;
      let shown = 0;
      let zeroStepFrames = 0;
      let multiStepFrames = 0;
      let frame5Count = 0;

      const hooks = {
        roomSpeed: () => roomSpeed,
        isStopped: () => false,
        isBlocked: () => false,
        step: () => {
          steps++;
          for (let i = 1; i <= refreshesPerStep; i++) {
            q.items.push({ kind: "ops", data: i, present: true, refresh: true });
          }
        },
        isPlaybackWaiting: () => q.isWaiting(),
        advancePlayback: (ms: number) =>
          q.advance(ms, {
            onOps: (d, p) => {
              if (p) shown = d;
            },
            onSnapshot: (d) => {
              shown = d;
            },
          }),
      };

      let elapsedMs = 0;
      let prevTimeMs = 0;
      for (let f = 1; f <= totalFrames; f++) {
        let dt: number;
        if (mode === "timestamp") {
          // Real-display timestamp jitter: each vsync timestamp jitters by ±(jitterFrac/2) around
          // the ideal grid so every dt = t[f] - t[f-1] has jitter within ±jitterFrac.
          const t = f * nominalDisplayMs + rand() * (jitterFrac * 0.5) * nominalDisplayMs;
          dt = Math.max(0.1, t - prevTimeMs);
          prevTimeMs = t;
        } else {
          // Independent per-interval jitter: dt = nominal * (1 + U(-jitterFrac, +jitterFrac)).
          dt = nominalDisplayMs * (1 + rand() * jitterFrac);
        }
        elapsedMs += dt;
        const before = steps;
        loop.tick(dt, hooks);
        const ran = steps - before;
        if (ran === 0) zeroStepFrames++;
        if (ran >= 2) multiStepFrames++;
        if (shown === 5) frame5Count++;
      }

      const expected = (elapsedMs * roomSpeed) / 1000;
      return { steps, expected, diff: Math.abs(steps - expected), zeroStepFrames, multiStepFrames, frame5Count, totalFrames };
    };

    let seed = 0x51a7c0de;
    for (const displayFps of [60, 144]) {
      for (const roomSpeed of [20, 30, 40, 60]) {
        for (const jitterFrac of [0.01, 0.05, 0.1, 0.25]) {
          for (const mode of ["timestamp", "interval"] as const) {
            for (const refreshes of [0, 5]) {
              const res = runJittered(displayFps, roomSpeed, jitterFrac, mode, refreshes, seed++);
              expect(res.diff).toBeLessThanOrEqual(1 + 1e-6);
            }
          }
        }
      }
    }

    // At 1:1 (60 Hz display on a 60 Hz room) when jitter is under 5% (1% and 4.9%),
    // every single display frame runs exactly 1 step (no 0-step or 2-step frames) and completes the 5-refresh burst.
    for (const jitterFrac of [0.01, 0.049]) {
      for (const refreshes of [0, 5]) {
        const res = runJittered(60, 60, jitterFrac, "timestamp", refreshes, seed++);
        expect(res.diff).toBeLessThanOrEqual(1);
        expect(res.zeroStepFrames).toBe(0);
        expect(res.multiStepFrames).toBe(0);
        expect(res.steps).toBe(res.totalFrames);
        if (refreshes === 5) expect(res.frame5Count).toBe(res.totalFrames);
      }
    }
  });

  test("single 100 ms hitch matches the old loop's catch-up bound and hidden tab (5 s) does not fast-forward", () => {
    // The old loop capped catch-up at MAX_CATCH_UP_MS = 250 ms per tick, so a 100 ms hitch runs
    // at most ceil(100 / (1000 / roomSpeed)) steps (2, 3, 4, 6 for 20, 30, 40, 60 Hz) and a 5 s
    // hidden tab runs at most floor(250 / (1000 / roomSpeed)) steps (15 at 60 Hz, not 300).
    for (const roomSpeed of [20, 30, 40, 60]) {
      const loop = new FrameLoop();
      let steps = 0;
      const hooks = {
        roomSpeed: () => roomSpeed,
        isStopped: () => false,
        isBlocked: () => false,
        step: () => {
          steps++;
        },
        isPlaybackWaiting: () => false,
        advancePlayback: () => ({ waiting: false, consumedMs: 0, sleepConsumedMs: 0 }),
      };
      // Prime 10 steady frames at 60 Hz.
      for (let i = 0; i < 10; i++) loop.tick(1000 / 60, hooks);
      const beforeHitch = steps;
      loop.tick(100, hooks);
      const hitchSteps = steps - beforeHitch;
      const oldMaxFor100ms = Math.ceil((100 * roomSpeed) / 1000);
      expect(hitchSteps).toBeLessThanOrEqual(oldMaxFor100ms);
      expect(hitchSteps).toBeGreaterThanOrEqual(Math.floor((100 * roomSpeed) / 1000));

      // Hidden tab: 5000 ms tick must not fast-forward 5 * roomSpeed steps; capped at 250 ms.
      const beforeHide = steps;
      loop.tick(5000, hooks);
      const hideSteps = steps - beforeHide;
      expect(hideSteps).toBeLessThanOrEqual(Math.ceil((250 * roomSpeed) / 1000));
      expect(hideSteps).toBeLessThan(roomSpeed); // far below 5 * roomSpeed

      // After returning from hidden tab, 1:1 60 Hz room resumes steady 1 step/frame with no drift.
      if (roomSpeed === 60) {
        const afterHide = steps;
        for (let i = 0; i < 60; i++) loop.tick(1000 / 60, hooks);
        expect(steps - afterHide).toBe(60);
      }
    }
  });

  test("room-speed change (40 Hz -> 60 Hz), mid-frame sleep, and 100-refresh fade realign without catch-up bursts", () => {
    // 1. Room-speed change 40 Hz -> 60 Hz on a 60 Hz display realigns to 1 step/frame and 100% frame 5.
    {
      const q = new PlaybackQueue<number, number>();
      const loop = new FrameLoop();
      let speed = 40;
      let steps = 0;
      let shown = 0;
      const dt = 1000 / 60;
      const hooks = {
        roomSpeed: () => speed,
        isStopped: () => false,
        isBlocked: () => false,
        step: () => {
          steps++;
          if (steps === 15) speed = 60;
          for (let i = 1; i <= 5; i++) q.items.push({ kind: "ops", data: i, present: true, refresh: true });
        },
        isPlaybackWaiting: () => q.isWaiting(),
        advancePlayback: (ms: number) =>
          q.advance(ms, {
            onOps: (d, p) => {
              if (p) shown = d;
            },
            onSnapshot: (d) => {
              shown = d;
            },
          }),
      };
      for (let i = 0; i < 30; i++) loop.tick(dt, hooks); // crosses step 15 mid-phase and settles
      const before = steps;
      let f5 = 0;
      for (let i = 0; i < 60; i++) {
        const s0 = steps;
        loop.tick(dt, hooks);
        expect(steps - s0).toBe(1);
        if (shown === 5) f5++;
      }
      expect(steps - before).toBe(60);
      expect(f5).toBe(60);
    }

    // 2. Sleep ending partway through a 60 Hz frame (25 ms sleep) realigns to next display frame, no catch-up burst.
    {
      const q = new PlaybackQueue<number, number>();
      const loop = new FrameLoop();
      let steps = 0;
      const dt = 1000 / 60;
      const hooks = {
        roomSpeed: () => 60,
        isStopped: () => false,
        isBlocked: () => false,
        step: () => {
          steps++;
          if (steps === 1) {
            q.items.push({ kind: "ops", data: 1, present: true, refresh: true });
            q.items.push({ kind: "wait", ms: 25 });
          } else {
            q.items.push({ kind: "ops", data: steps, present: true, refresh: false });
          }
        },
        isPlaybackWaiting: () => q.isWaiting(),
        advancePlayback: (ms: number) => q.advance(ms, { onOps: () => {}, onSnapshot: () => {} }),
      };
      loop.tick(dt, hooks); // step 1 starts, consumes 16.67 ms of 25 ms sleep
      expect(steps).toBe(1);
      loop.tick(dt, hooks); // finishes remaining 8.33 ms sleep partway through tick -> realigns to next frame
      expect(steps).toBe(1);
      for (let i = 0; i < 60; i++) {
        const s0 = steps;
        loop.tick(dt, hooks);
        expect(steps - s0).toBe(1);
      }
      expect(steps).toBe(61);
    }

    // 3. Long un-slept 100-refresh fade (250 ms) that continues stepping afterward does not burst catch-up steps.
    {
      const q = new PlaybackQueue<number, number>();
      const loop = new FrameLoop();
      let steps = 0;
      const dt = 1000 / 60;
      const hooks = {
        roomSpeed: () => 60,
        isStopped: () => false,
        isBlocked: () => false,
        step: () => {
          steps++;
          if (steps === 1) {
            for (let i = 1; i <= 100; i++) q.items.push({ kind: "ops", data: i, present: true, refresh: true });
          }
        },
        isPlaybackWaiting: () => q.isWaiting(),
        advancePlayback: (ms: number) => q.advance(ms, { onOps: () => {}, onSnapshot: () => {} }),
      };
      // 15 frames at 60 Hz = 250 ms finishes the 100-refresh fade.
      for (let i = 0; i < 15; i++) loop.tick(dt, hooks);
      expect(steps).toBe(1);
      // Next frame runs exactly 1 step (no 15-step catch-up burst!).
      loop.tick(dt, hooks);
      expect(steps).toBe(2);
    }
  });

  test("phase-locked 1:1 pacing under ±1, 4, 5, 10 and 25% timestamp jitter at 60/60, 30/30 and 40/40", () => {
    const makeRng = (seed: number) => {
      let s = seed >>> 0;
      return () => {
        s ^= s << 13;
        s ^= s >>> 17;
        s ^= s << 5;
        return ((s >>> 0) / 0x100000000) * 2 - 1;
      };
    };

    const runTimestampJitter = (
      speed: number,
      jitterFrac: number,
      amplitudeMode: "dt" | "timestamp",
      refreshesPerStep: number,
      seed: number,
    ) => {
      const rand = makeRng(seed);
      const nom = 1000 / speed;
      const totalFrames = speed * 10; // 10 seconds
      const q = new PlaybackQueue<number, number>();
      const loop = new FrameLoop();
      let steps = 0;
      let shown = 0;
      let zeroStepFrames = 0;
      let multiStepFrames = 0;
      let irregAfterWarmup = 0;
      let frame5Count = 0;
      const hooks = {
        roomSpeed: () => speed,
        isStopped: () => false,
        isBlocked: () => false,
        step: () => {
          steps++;
          for (let i = 1; i <= refreshesPerStep; i++) {
            q.items.push({ kind: "ops", data: i, present: true, refresh: true });
          }
        },
        isPlaybackWaiting: () => q.isWaiting(),
        advancePlayback: (ms: number) =>
          q.advance(ms, {
            onOps: (d, p) => {
              if (p) shown = d;
            },
            onSnapshot: (d) => {
              shown = d;
            },
          }),
      };

      let elapsedMs = 0;
      let prevTimeMs = amplitudeMode === "timestamp" ? rand() * jitterFrac * nom : 0;
      const posAmp = amplitudeMode === "dt" ? jitterFrac * 0.5 : jitterFrac;
      for (let f = 1; f <= totalFrames; f++) {
        const t = f * nom + rand() * posAmp * nom;
        const dt = Math.max(0.1, t - prevTimeMs);
        prevTimeMs = t;
        elapsedMs += dt;
        const s0 = steps;
        loop.tick(dt, hooks);
        const ran = steps - s0;
        if (ran === 0) zeroStepFrames++;
        if (ran >= 2) multiStepFrames++;
        if (f > 16 && ran !== 1) irregAfterWarmup++;
        if (shown === 5) frame5Count++;
      }
      const expected = (elapsedMs * speed) / 1000;
      const trueRateDiffFrames = Math.floor(Math.abs(expected - totalFrames));
      return {
        steps,
        expected,
        diff: Math.abs(steps - expected),
        irreg: zeroStepFrames + multiStepFrames,
        irregAfterWarmup,
        trueRateDiffFrames,
        frame5Count,
        totalFrames,
      };
    };

    // Bounded-dt timestamp jitter (dt varies by ±1, 4, 5, 10, 25% around nominal):
    // 0 irregular frames up to ±10%; at ±25% at most 4 during the 16-frame cold-start warmup and 0 afterward.
    let seed = 0x20260001;
    for (const speed of [60, 30, 40]) {
      for (const jitterFrac of [0.01, 0.04, 0.05, 0.1, 0.25]) {
        for (const refreshes of [0, 5]) {
          for (let trial = 0; trial < 5; trial++) {
            const res = runTimestampJitter(speed, jitterFrac, "dt", refreshes, seed++);
            expect(res.diff).toBeLessThanOrEqual(1 + 1e-6);
            const warmupBound = jitterFrac <= 0.1 ? 0 : 4;
            expect(res.irreg).toBeLessThanOrEqual(res.trueRateDiffFrames + warmupBound);
            expect(res.irregAfterWarmup).toBe(0);
            if (refreshes === 5 && jitterFrac <= 0.1) {
              expect(res.frame5Count).toBe(res.totalFrames);
            }
          }
        }
      }
    }

    // Full timestamp-position jitter (t[f] itself varies by ±1, 4, 5, 10, 25%, so dt varies up to ±50%):
    // still phase-locked after warmup with at most 6 irregular frames total across 10 s (warmup + at most 1 compensating frame).
    for (const speed of [60, 30, 40]) {
      for (const jitterFrac of [0.01, 0.04, 0.05, 0.1, 0.25]) {
        for (let trial = 0; trial < 5; trial++) {
          const res = runTimestampJitter(speed, jitterFrac, "timestamp", 0, seed++);
          expect(res.diff).toBeLessThanOrEqual(1 + 1e-6);
          const bound = jitterFrac <= 0.01 ? 0 : jitterFrac <= 0.1 ? 4 : 6;
          expect(res.irreg).toBeLessThanOrEqual(res.trueRateDiffFrames + bound);
        }
      }
    }
  });

  test("slow drift (59.94 Hz and 60.05 Hz against a 60-step room for 60 s) has at most one irregular frame per beat period", () => {
    const makeRng = (seed: number) => {
      let s = seed >>> 0;
      return () => {
        s ^= s << 13;
        s ^= s >>> 17;
        s ^= s << 5;
        return ((s >>> 0) / 0x100000000) * 2 - 1;
      };
    };

    const runDrift = (displayHz: number, seconds: number, jitterFrac: number, seed: number) => {
      const totalFrames = Math.round(displayHz * seconds);
      const nom = 1000 / displayHz;
      const rand = makeRng(seed);
      const loop = new FrameLoop();
      let steps = 0;
      let elapsedMs = 0;
      let zeroStepFrames = 0;
      let multiStepFrames = 0;
      const irregIndices: number[] = [];
      const hooks = {
        roomSpeed: () => 60,
        isStopped: () => false,
        isBlocked: () => false,
        step: () => {
          steps++;
        },
        isPlaybackWaiting: () => false,
        advancePlayback: () => ({ waiting: false, consumedMs: 0, sleepConsumedMs: 0 }),
      };

      let prev = 0;
      for (let f = 1; f <= totalFrames; f++) {
        const dt =
          jitterFrac === 0
            ? nom
            : (() => {
                const t = f * nom + rand() * (jitterFrac * 0.5) * nom;
                const d = Math.max(0.1, t - prev);
                prev = t;
                return d;
              })();
        elapsedMs += dt;
        const s0 = steps;
        loop.tick(dt, hooks);
        const ran = steps - s0;
        if (ran === 0) {
          zeroStepFrames++;
          irregIndices.push(f);
        } else if (ran >= 2) {
          multiStepFrames++;
          irregIndices.push(f);
        }
      }
      const expected = (elapsedMs * 60) / 1000;
      const beatPeriodFrames = displayHz / Math.abs(displayHz - 60);
      const minGap =
        irregIndices.length >= 2
          ? Math.min(...irregIndices.slice(1).map((v, i) => v - irregIndices[i]!))
          : Infinity;
      return { steps, expected, zeroStepFrames, multiStepFrames, irregIndices, beatPeriodFrames, minGap };
    };

    // 59.94 Hz vs 60 Hz for 60 s: beat period is 999 frames -> 3 doubled frames, 0 skipped frames.
    const ntsc = runDrift(59.94, 60, 0, 1);
    expect(Math.abs(ntsc.steps - ntsc.expected)).toBeLessThanOrEqual(1);
    expect(ntsc.zeroStepFrames).toBe(0);
    expect(ntsc.multiStepFrames).toBeLessThanOrEqual(Math.ceil(60 * Math.abs(60 - 59.94)));
    expect(ntsc.multiStepFrames).toBe(3);
    expect(ntsc.minGap).toBeGreaterThanOrEqual(Math.floor(ntsc.beatPeriodFrames));

    // 60.05 Hz vs 60 Hz for 60 s: beat period is 1201 frames -> 3 skipped frames, 0 doubled frames.
    const fast = runDrift(60.05, 60, 0, 2);
    expect(Math.abs(fast.steps - fast.expected)).toBeLessThanOrEqual(1);
    expect(fast.multiStepFrames).toBe(0);
    expect(fast.zeroStepFrames).toBeLessThanOrEqual(Math.ceil(60 * Math.abs(60.05 - 60)));
    expect(fast.zeroStepFrames).toBe(3);
    expect(fast.minGap).toBeGreaterThanOrEqual(Math.floor(fast.beatPeriodFrames));

    // Even with ±10% timestamp jitter on top of 59.94 / 60.05 Hz, no boundary chatter occurs.
    const ntscJitter = runDrift(59.94, 60, 0.1, 42);
    expect(Math.abs(ntscJitter.steps - ntscJitter.expected)).toBeLessThanOrEqual(1);
    expect(ntscJitter.zeroStepFrames).toBe(0);
    expect(ntscJitter.multiStepFrames).toBeLessThanOrEqual(4);

    const fastJitter = runDrift(60.05, 60, 0.1, 43);
    expect(Math.abs(fastJitter.steps - fastJitter.expected)).toBeLessThanOrEqual(1);
    expect(fastJitter.multiStepFrames).toBe(0);
    expect(fastJitter.zeroStepFrames).toBeLessThanOrEqual(4);
  });

  test("75 Hz display against a 60-step room is detected as non-matching within 6 frames, and isolated dropped frames do not break 1:1 lock", () => {
    const noopHooks = (onStep: () => void) => ({
      roomSpeed: () => 60,
      isStopped: () => false,
      isBlocked: () => false,
      step: onStep,
      isPlaybackWaiting: () => false,
      advancePlayback: () => ({ waiting: false, consumedMs: 0, sleepConsumedMs: 0 }),
    });

    // 1. Cold start at 75 Hz against 60 Hz: detected immediately (frame 1) and runs exact 600 steps over 750 frames.
    {
      const loop = new FrameLoop();
      let steps = 0;
      let firstMismatchFrame = -1;
      let falseMatches = 0;
      const hooks = noopHooks(() => {
        steps++;
      });
      for (let f = 1; f <= 750; f++) {
        loop.tick(1000 / 75, hooks);
        if (!loop.isRateMatching(60) && firstMismatchFrame < 0) firstMismatchFrame = f;
        if (loop.isRateMatching(60)) falseMatches++;
      }
      expect(firstMismatchFrame).toBe(1);
      expect(falseMatches).toBe(0);
      expect(steps).toBe(600);
    }

    // 2. Switching mid-run from steady 60 Hz (20 frames) to 75 Hz: detected within 6 frames (5 with 1-trimmed mean of 16).
    {
      const loop = new FrameLoop();
      let steps = 0;
      const hooks = noopHooks(() => {
        steps++;
      });
      for (let f = 0; f < 20; f++) loop.tick(1000 / 60, hooks);
      expect(loop.isRateMatching(60)).toBe(true);

      let switchDetectFrame = -1;
      for (let f = 1; f <= 60; f++) {
        loop.tick(1000 / 75, hooks);
        if (switchDetectFrame < 0 && !loop.isRateMatching(60)) switchDetectFrame = f;
        if (switchDetectFrame > 0) expect(loop.isRateMatching(60)).toBe(false);
      }
      expect(switchDetectFrame).toBeGreaterThan(0);
      expect(switchDetectFrame).toBeLessThanOrEqual(6);
    }

    // 3. 60 Hz display with a dropped frame (2 * nominal) every 37th frame: only the 16 dropped frames run 2 steps.
    {
      const loop = new FrameLoop();
      let steps = 0;
      let zero = 0;
      let multi = 0;
      const hooks = noopHooks(() => {
        steps++;
      });
      for (let i = 0; i < 600; i++) {
        const dt = i % 37 === 36 ? 2000 / 60 : 1000 / 60;
        const s0 = steps;
        loop.tick(dt, hooks);
        const ran = steps - s0;
        if (ran === 0) zero++;
        if (ran >= 2) multi++;
        expect(loop.isRateMatching(60)).toBe(true);
      }
      expect(zero).toBe(0);
      expect(multi).toBe(16);
      expect(steps).toBe(616);
    }
  });
});
