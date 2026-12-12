import { describe, expect, test } from "bun:test";
import { fixturePack } from "./fixture.ts";
import { Game } from "./game.ts";
import { NullGfx, NullHost } from "./ports.ts";
import { GmlError, NotImplemented } from "./values.ts";

class FramebufferGfx extends NullGfx {
  readonly fb: Uint8Array;
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    super();
    this.fb = new Uint8Array(width * height * 4);
  }
  fillRect(x: number, y: number, w: number, h: number, r: number, g: number, b: number, a: number): void {
    for (let yy = y; yy < y + h; yy++) {
      for (let xx = x; xx < x + w; xx++) {
        const i = (yy * this.width + xx) * 4;
        this.fb[i] = r;
        this.fb[i + 1] = g;
        this.fb[i + 2] = b;
        this.fb[i + 3] = a;
      }
    }
  }
  override screenRead(x: number, y: number, w: number, h: number): Uint8Array {
    const out = new Uint8Array(w * h * 4);
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        const sx = x + col;
        const sy = y + row;
        const dst = (row * w + col) * 4;
        if (sx >= 0 && sy >= 0 && sx < this.width && sy < this.height) {
          const src = (sy * this.width + sx) * 4;
          out[dst] = this.fb[src]!;
          out[dst + 1] = this.fb[src + 1]!;
          out[dst + 2] = this.fb[src + 2]!;
          out[dst + 3] = this.fb[src + 3]!;
        }
      }
    }
    return out;
  }
}

const gval = (g: Game, name: string) => g.globals[name];

describe("T9 runner fixes (round 3)", () => {
  test("4a. room_set_* and room_add mutate per-game rooms without leaking into shared pack", () => {
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              room_set_width(r1, 123);
              room_set_height(r1, 456);
              room_set_caption(r1, "changed");
              global.added = room_add();
              room_set_width(global.added, 777);
            `,
          },
        },
      },
      rooms: {
        r0: { width: 320, height: 240, instances: [["o", 0, 0]] },
        r1: { width: 640, height: 480 },
      },
    });

    const g1 = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g1.start();
    expect(g1.rooms.get(1)!.width).toBe(123);
    expect(g1.rooms.get(1)!.height).toBe(456);
    expect(g1.rooms.get(1)!.caption).toBe("changed");
    expect(g1.rooms.get(gval(g1, "added") as number)!.width).toBe(777);

    // Original pack and a second Game sharing it are untouched.
    expect(pack.rooms[1]!.width).toBe(640);
    expect(pack.rooms[1]!.height).toBe(480);
    expect(pack.rooms.length).toBe(2);
    const g2 = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    expect(g2.rooms.get(1)!.width).toBe(640);
    expect(g2.rooms.get(2)).toBeNull();
  });

  test("4b. game_restart clears instances, stored rooms and globals while keeping resources and 3D state (OpenGMK game.rs:1838)", () => {
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              if (!variable_global_exists("ran")) {
                global.ran = 1;
                d3d_start();
                room_set_width(r0, 500);
                global.p = path_add();
                global.surf = surface_create(16, 16);
              }
            `,
          },
        },
      },
      rooms: { r0: { width: 320, height: 240, instances: [["o", 0, 0]] } },
    });

    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    const pathId = gval(g, "p") as number;
    const surfId = gval(g, "surf") as number;
    expect(g.d3d.active).toBe(true);
    expect(g.rooms.get(0)!.width).toBe(500);

    g.requestRestart();
    g.step();
    // Globals were cleared and recreated on restart, while GM 6/7/8 keeps 3D, surfaces, paths, and rooms.
    expect(g.d3d.active).toBe(true);
    expect(g.rooms.get(0)!.width).toBe(500);
    expect(g.paths.get(pathId)).not.toBeNull();
    expect(g.surfaces.exists(surfId)).toBe(true);
  });

  test("5. unimplemented GM 6/7 built-in variables throw NotImplemented even with displayErrors=false or zeroUninitializedVars=true", () => {
    const make = (code: string, extraSettings?: { displayErrors?: boolean; abortOnError?: boolean; zeroUninitializedVars?: boolean }) => {
      const pack = fixturePack({
        objects: { o: { events: { create: code } } },
        rooms: { r: { instances: [["o", 0, 0]] } },
      });
      if (extraSettings) Object.assign(pack.settings, extraSettings);
      return new Game(pack, { gfx: new NullGfx(), seed: 1 });
    };

    // Unimplemented built-in global variable (read & write) throws NotImplemented, never swallowed.
    expect(() => make("global.x = transition_steps;", { displayErrors: false, abortOnError: false }).start()).toThrow(NotImplemented);
    expect(() => make("transition_kind = 1;", { displayErrors: false, abortOnError: false }).start()).toThrow(NotImplemented);
    expect(() => make("global.x = debug_mode;", { zeroUninitializedVars: true }).start()).toThrow(NotImplemented);

    // Unimplemented built-in instance variable via dot throws NotImplemented.
    expect(() => make("global.x = o.image_single;", { displayErrors: false, abortOnError: false }).start()).toThrow(NotImplemented);

    // Ordinary undefined user variable still throws GmlError (and is swallowed when displayErrors=false).
    expect(() => make("global.x = totally_unknown_user_var;").start()).toThrow(GmlError);
    expect(() => make("global.x = totally_unknown_user_var;", { displayErrors: false, abortOnError: false }).start()).not.toThrow();
  });

  test("6. paths: negative-speed start anchor, zero non-reversed branch, stop position 1, and solid collision revert", () => {
    const pack = fixturePack({
      sprites: [
        {
          name: "s_box",
          width: 16,
          height: 16,
          originX: 0,
          originY: 0,
          bbox: { left: 0, right: 15, top: 0, bottom: 15 },
          precise: false,
          frames: [{ page: 0, x: 0, y: 0, w: 16, h: 16 }],
          masks: [],
        },
      ],
      objects: {
        wall: { solid: true, sprite: 0 },
        negStop: {
          events: {
            create: `
              var p;
              p = path_add();
              path_set_closed(p, false);
              path_add_point(p, 10, 20, 100);
              path_add_point(p, 110, 20, 100);
              path_start(p, -60, path_action_stop, true);
            `,
          },
        },
        zeroHit: {
          events: {
            create: `
              var p;
              p = path_add();
              path_set_closed(p, false);
              path_add_point(p, 0, 0, 100);
              path_add_point(p, 100, 0, 100);
              path_start(p, -50, path_action_reverse, true);
            `,
          },
        },
        solidMover: {
          sprite: 0,
          events: {
            create: `
              var p;
              p = path_add();
              path_set_closed(p, false);
              path_add_point(p, 0, 0, 100);
              path_add_point(p, 100, 0, 100);
              path_start(p, 20, path_action_stop, true);
            `,
            "collision:wall": "global.hit = 1;",
          },
        },
      },
      rooms: {
        r: {
          instances: [
            ["negStop", 0, 0],
            ["zeroHit", 0, 0],
            ["solidMover", 0, 0],
            ["wall", 20, 0],
          ],
        },
      },
    });

    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    const negStop = g.room.all[0]!;
    const zeroHit = g.room.all[1]!;
    const solidMover = g.room.all[2]!;

    // Negative speed start stores path_xstart = inst.x (110) directly (OpenGMK gml/kernel.rs:4832).
    expect(negStop.path_xstart).toBe(110);

    // Step 1: negStop moves 1.0 -> 0.4; zeroHit moves 1.0 -> 0.5; solidMover hits wall at x=20 and reverts path_position to 0.
    g.step();
    expect(negStop.path_position).toBeCloseTo(0.4, 8);
    expect(zeroHit.path_position).toBeCloseTo(0.5, 8);
    expect(gval(g, "hit")).toBe(1);
    expect(solidMover.path_position).toBeCloseTo(0, 8);

    // Step 2: negStop reaches -0.2 (< 0) with stop -> OpenGMK sets path_position = 1, path_index = -1.
    // zeroHit reaches exact 0.0 -> OpenGMK tests `new_position < 0` (false), so reversed=false -> speed becomes -50!
    g.step();
    expect(negStop.path_index).toBe(-1);
    expect(negStop.path_position).toBe(1);
    expect(zeroHit.path_speed).toBe(-50);
  });

  test("7. sprite_add_from_screen updates precise masks on packed sprites; readClampedScreen matches OpenGMK clamping", () => {
    const gfx = new FramebufferGfx(8, 8);
    // Right half (x = 4..7) is opaque red; left half is transparent.
    gfx.fillRect(4, 0, 4, 8, 255, 0, 0, 255);

    // Packed precise 8x8 sprite whose frame 0 is solid ONLY on left half (x = 0..3).
    const leftMask = new Uint8Array(8);
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 4; x++) {
        const bit = y * 8 + x;
        leftMask[bit >> 3] = leftMask[bit >> 3]! | (1 << (bit & 7));
      }
    }
    const leftMaskB64 = Buffer.from(leftMask).toString("base64");

    const pack = fixturePack({
      sprites: [
        {
          name: "sprPacked",
          width: 8,
          height: 8,
          originX: 0,
          originY: 0,
          bbox: { left: 0, right: 3, top: 0, bottom: 7 },
          precise: true,
          frames: [{ page: 0, x: 0, y: 0, w: 8, h: 8 }],
          masks: [leftMaskB64],
        },
      ],
      objects: {
        target: { sprite: 0 },
        probe: {
          events: {
            create: `
              sprite_add_from_screen(sprPacked, 0, 0, 8, 8, false, false);
              // Switch target to appended frame 1 (solid on right half x = 4..7).
              target.image_index = 1;
              global.hit_left = position_meeting(1, 2, target);
              global.hit_right = position_meeting(6, 2, target);
              // Negative origin clamping matches OpenGMK: x = max(0, -4) = 0, w = min(6, 8 - 0) = 6.
              global.neg_spr = sprite_create_from_screen(-4, 0, 6, 4, 0, 0, 0, 1, 0, 0);
              global.neg_w = sprite_get_width(global.neg_spr);
            `,
          },
        },
      },
      rooms: {
        r: {
          width: 8,
          height: 8,
          instances: [
            ["target", 0, 0],
            ["probe", 0, 0],
          ],
        },
      },
    });

    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    expect(gval(g, "hit_left")).toBe(0);
    expect(gval(g, "hit_right")).toBe(1);
    expect(gval(g, "neg_w")).toBe(6);
  });

  test("9. window_set_fullscreen routes to HostPort and window_get_fullscreen reflects host state", () => {
    const host = new NullHost();
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              global.fs0 = window_get_fullscreen();
              window_set_fullscreen(1);
              global.fs1 = window_get_fullscreen();
              window_set_fullscreen(0);
              global.fs2 = window_get_fullscreen();
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });

    const g = new Game(pack, { gfx: new NullGfx(), host, seed: 1 });
    g.start();
    expect(gval(g, "fs0")).toBe(0);
    expect(gval(g, "fs1")).toBe(1);
    expect(gval(g, "fs2")).toBe(0);
    expect(host.fullscreen).toBe(false);

    // If the host leaves/enters fullscreen externally (e.g. Escape), window_get_fullscreen reflects it.
    host.fullscreen = true;
    expect(g.host.isFullscreen()).toBe(true);
  });
});
