import { describe, expect, test } from "bun:test";
import { fixturePack, global } from "./fixture.ts";
import { Game, NullGfx, type AudioPort, type Gfx, type PackSprite } from "./index.ts";

const SPRITE_1X1: PackSprite = {
  name: "sprDot",
  width: 1,
  height: 1,
  originX: 0,
  originY: 0,
  bbox: { left: 0, top: 0, right: 0, bottom: 0 },
  precise: false,
  frames: [{ page: 0, x: 0, y: 0, w: 1, h: 1 }],
  masks: [],
};

class RecordingGfx extends NullGfx {
  readonly log: string[] = [];

  override quad(): void {
    super.quad();
    this.log.push("quad");
  }
  override frameEnd(): void {
    super.frameEnd();
    this.log.push("frameEnd");
  }
  override screenRefresh(): void {
    super.screenRefresh();
    this.log.push("refresh");
  }
  override wait(ms: number): void {
    super.wait(ms);
    if (ms > 0) this.log.push(`wait:${ms}`);
  }
}

describe("timing and display sequencing", () => {
  test("fade loop produces its draws, refreshes and waits in exact order", () => {
    const gfx = new RecordingGfx();
    const pack = fixturePack({
      sprites: [SPRITE_1X1],
      objects: {
        fader: {
          events: {
            step: `
              repeat (100) {
                draw_sprite_ext(sprDot, 0, 0, 0, 640, 480, 0, c_black, 0.02)
                screen_refresh()
                sleep(3)
              }
            `,
          },
        },
      },
      rooms: { r: { instances: [["fader", 0, 0]] } },
    });
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    gfx.log.length = 0;

    g.step();

    expect(gfx.refreshes).toBe(100);
    expect(gfx.waitedMs).toBe(300);
    // 100 iterations of (quad, refresh, wait:3), followed by the automatic end-of-step frameEnd.
    const expected: string[] = [];
    for (let i = 0; i < 100; i++) expected.push("quad", "refresh", "wait:3");
    expected.push("frameEnd");
    expect(gfx.log).toEqual(expected);
  });

  test("sleep outside any refresh still records the wait, and ignores non-positive values", () => {
    const gfx = new NullGfx();
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              sleep(0)
              sleep(-50)
              sleep(250)
              repeat (180) {
                sleep(3000 / 180)
              }
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();

    expect(gfx.refreshes).toBe(0);
    // OpenGMK rounds sleep duration to integer ms: 250 + 180 * round(3000/180) = 250 + 180 * 17 = 3310.
    expect(gfx.waitedMs).toBe(3310);
  });

  test("screen_redraw runs draw events now and presents", () => {
    const gfx = new RecordingGfx();
    const pack = fixturePack({
      sprites: [SPRITE_1X1],
      objects: {
        painter: {
          events: {
            create: `
              global.draws = 0
              set_automatic_draw(false)
            `,
            step: `
              screen_redraw()
              sleep(1000)
            `,
            draw: `
              global.draws += 1
              draw_sprite(sprDot, 0, 10, 20)
            `,
          },
        },
      },
      rooms: { r: { instances: [["painter", 0, 0]] } },
    });
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    // Automatic draw was turned off in Create, so room load did not draw or present.
    expect(global(g, "draws")).toBe(0);
    expect(gfx.frames).toBe(0);
    expect(gfx.refreshes).toBe(0);

    g.step();
    expect(global(g, "draws")).toBe(1);
    expect(gfx.frames).toBe(0);
    expect(gfx.refreshes).toBe(1);
    expect(gfx.waitedMs).toBe(1000);
    expect(gfx.log).toEqual(["quad", "refresh", "wait:1000"]);
  });

  test("set_automatic_draw toggles end-of-step drawing and persists across steps", () => {
    const gfx = new NullGfx();
    const pack = fixturePack({
      objects: {
        ctrl: {
          events: {
            create: `
              global.draws = 0
              global.phase = 0
              set_automatic_draw(false)
            `,
            step: `
              global.phase += 1
              if global.phase = 2 set_automatic_draw(true)
              if global.phase = 4 set_automatic_draw(false)
            `,
            draw: `global.draws += 1`,
          },
        },
      },
      rooms: { r: { instances: [["ctrl", 0, 0]] } },
    });
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    expect(global(g, "draws")).toBe(0);
    expect(gfx.frames).toBe(0);

    g.step(); // phase 1: autoDraw false
    expect(global(g, "draws")).toBe(0);
    expect(gfx.frames).toBe(0);

    g.step(); // phase 2: autoDraw true
    expect(global(g, "draws")).toBe(1);
    expect(gfx.frames).toBe(1);

    g.step(); // phase 3: autoDraw still true
    expect(global(g, "draws")).toBe(2);
    expect(gfx.frames).toBe(2);

    g.step(); // phase 4: autoDraw false again
    expect(global(g, "draws")).toBe(2);
    expect(gfx.frames).toBe(2);
  });

  test("sounds played between sleeps are emitted in timeline order", () => {
    const timeline: string[] = [];
    // Whatever this recorder does not define falls through to NullGfx, so the port can grow.
    const gfx: Gfx = Object.setPrototypeOf({
      frameBegin() {},
      setView() {},
      clear() {},
      setBlendMode() {},
      setInterpolation() {},
      quad() {
        timeline.push("quad");
      },
      frameEnd() {
        timeline.push("frameEnd");
      },
      screenRefresh() {
        timeline.push("refresh");
      },
      wait(ms: number) {
        if (ms > 0) timeline.push(`wait:${ms}`);
      },
    }, NullGfx.prototype);
    const audio: AudioPort = {
      play(sound, loop) {
        timeline.push(`sound:${sound}:${loop ? "loop" : "once"}`);
      },
      stop(sound) {
        timeline.push(`stop:${sound}`);
      },
      stopAll() {
        timeline.push("stopAll");
      },
      isPlaying: () => false,
      setVolume() {},
    };
    const pack = fixturePack({
      sprites: [SPRITE_1X1],
      objects: {
        seq: {
          events: {
            create: `
              set_automatic_draw(false)
              draw_sprite(sprDot, 0, 0, 0)
              screen_refresh()
              sleep(500)
              sound_play(sndA)
              draw_sprite(sprDot, 0, 1, 0)
              screen_refresh()
              sleep(200)
              sound_play(sndB)
            `,
          },
        },
      },
      rooms: { r: { instances: [["seq", 0, 0]] } },
    });
    pack.sounds = [
      { name: "sndA", kind: 0, file: null, volume: 1, pan: 0, effects: 0 },
      { name: "sndB", kind: 0, file: null, volume: 1, pan: 0, effects: 0 },
    ];
    const g = new Game(pack, { gfx, audio, seed: 1 });
    g.start();

    expect(timeline).toEqual([
      "quad",
      "refresh",
      "wait:500",
      "sound:0:once",
      "quad",
      "refresh",
      "wait:200",
      "sound:1:once",
    ]);
  });
});
