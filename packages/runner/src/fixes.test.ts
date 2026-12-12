import { describe, expect, test } from "bun:test";
import { fixturePack, global } from "./fixture.ts";
import {
  DeterministicClock,
  EV,
  Game,
  GmlError,
  NotImplemented,
  NullGfx,
  NullHost,
  registerBuiltins,
  type AtlasRect,
  type PackSprite,
} from "./index.ts";

class RecordingGfx extends NullGfx {
  clears: number[] = [];
  drawnQuads: { img: AtlasRect | null; x0: number; y0: number; x1: number; y1: number; x2: number; y2: number; x3: number; y3: number }[] = [];
  drawnTriangles: { x0: number; y0: number; x1: number; y1: number; x2: number; y2: number }[] = [];

  override frameBegin(): void {
    super.frameBegin();
    this.clears = [];
    this.drawnQuads = [];
    this.drawnTriangles = [];
  }

  override clear(color: number): void {
    super.clear(color);
    this.clears.push(color);
  }

  override quad(
    img: AtlasRect | null = null,
    x0 = 0, y0 = 0, x1 = 0, y1 = 0, x2 = 0, y2 = 0, x3 = 0, y3 = 0,
  ): void {
    super.quad();
    this.drawnQuads.push({ img, x0, y0, x1, y1, x2, y2, x3, y3 });
  }

  override triangle(
    x0 = 0, y0 = 0, _c0 = 0, _a0 = 0,
    x1 = 0, y1 = 0, _c1 = 0, _a1 = 0,
    x2 = 0, y2 = 0,
  ): void {
    super.triangle();
    this.drawnTriangles.push({ x0, y0, x1, y1, x2, y2 });
  }
}

function makeSprite(name: string, w = 16, h = 16, frames = 1): PackSprite {
  return {
    name,
    width: w,
    height: h,
    originX: 0,
    originY: 0,
    bbox: { left: 0, right: w - 1, top: 0, bottom: h - 1 },
    precise: false,
    frames: Array.from({ length: frames }, (_, i) => ({ page: 0, x: i * w, y: 0, w, h })),
    masks: [],
  };
}

describe("T7 runner fixes", () => {
  test("1. resource-name precedence: objects beat rooms, first wins", () => {
    const pack = fixturePack({
      objects: {
        other_obj: {},
        gameplay: { events: { create: `homing = 42;` } },
        runner: {
          events: {
            create: `
              instance_create(0, 0, gameplay);
              global.res = gameplay;
              global.homing = gameplay.homing;
            `,
          },
        },
      },
      rooms: {
        gameplay: { instances: [["runner", 0, 0]] },
      },
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    expect(global(g, "res")).toBe(1);
    expect(global(g, "homing")).toBe(42);
  });

  test("2. unimplemented GM built-in function throws NotImplemented", () => {
    const pack = fixturePack({
      objects: { o: { events: { create: `highscore_show(1);` } } },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    expect(() => g.start()).toThrow(NotImplemented);
  });

  test("3. merge_color rounds channels instead of truncating", () => {
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              global.mid = merge_color(c_black, c_white, 0.5);
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    // 0.5 * 255 = 127.5 -> rounds to 128 (0x80) per channel
    expect(global(g, "mid")).toBe(0x808080);
  });

  test("4. duplicate built-in registration throws", () => {
    const table: Record<string, number> = { foo: 1 };
    expect(() => registerBuiltins(table, { foo: 2 }, "function")).toThrow(/Duplicate function: foo/);
  });

  test("5. filename_ext and filename_change_ext use last dot in full path", () => {
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              global.e1 = filename_ext("C:\\folder.name\\save");
              global.c1 = filename_change_ext("C:\\folder.name\\save", ".dat");
              global.e2 = filename_ext("C:\\plain\\noext");
              global.c2 = filename_change_ext("C:\\plain\\noext", ".dat");
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    expect(global(g, "e1")).toBe(".name\\save");
    expect(global(g, "c1")).toBe("C:\\folder.dat");
    expect(global(g, "e2")).toBe("");
    expect(global(g, "c2")).toBe("C:\\plain\\noext.dat");
  });

  test("6. action_create_object_motion sets speed/direction before Create; relative action_set_gravity quirk", () => {
    const pack = fixturePack({
      objects: {
        bullet: {
          events: {
            create: `
              global.seen_spd = speed;
              global.seen_dir = direction;
            `,
          },
        },
        spawner: {
          events: {
            create: `
              action_create_object_motion(bullet, 10, 20, 7, 45);
              gravity = 2;
              gravity_direction = 270;
            `,
          },
        },
      },
      rooms: { r: { instances: [["spawner", 0, 0]] } },
    });
    // Add a relative action_set_gravity drag-and-drop action to spawner's Create event.
    pack.objects[1]!.events[0]!.actions.push({
      libId: 1,
      id: 107,
      kind: 0,
      execType: 1,
      question: false,
      not: false,
      relative: true,
      appliesTo: -1,
      function: "action_set_gravity",
      code: "",
      args: ["10", "3"],
      argKinds: [0, 0],
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    expect(global(g, "seen_spd")).toBe(7);
    expect(global(g, "seen_dir")).toBe(45);
    const spawner = g.room.all.find((i) => i.object === 1)!;
    // gravity = 2 + 3 = 5; relative quirk: gravity_direction = dir (10) + new gravity (5) = 15
    expect(spawner.gravity).toBe(5);
    expect(spawner.gravity_direction).toBe(15);
  });

  test("7. view follow clamps to negative origin when view > room, and multi-view clears window colour first", () => {
    const pack = fixturePack({
      objects: {
        player: {
          events: {
            create: `window_set_color(c_red);`,
          },
        },
      },
      rooms: { r: { width: 200, height: 150, instances: [["player", 100, 75]] } },
    });
    pack.rooms[0]!.enableViews = true;
    pack.rooms[0]!.drawBgColor = true;
    pack.rooms[0]!.bgColor = 0x00ff00;
    pack.rooms[0]!.views = [
      {
        visible: true,
        x: 0,
        y: 0,
        w: 300,
        h: 250,
        portX: 0,
        portY: 0,
        portW: 300,
        portH: 250,
        hborder: 32,
        vborder: 32,
        hspeed: -1,
        vspeed: -1,
        follow: 0,
      },
    ];
    const gfx = new RecordingGfx();
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    // View is larger than room: OpenGMK clamps max(0, x) then min(..., room - view) -> negative.
    expect(g.room.views[0]!.x).toBe(-100);
    expect(g.room.views[0]!.y).toBe(-100);
    // First clear is the full window to window_set_color (c_red = 0x0000ff), then view's room bg (0x00ff00).
    expect(gfx.clears[0]).toBe(0x0000ff);
    expect(gfx.clears[1]).toBe(0x00ff00);
  });

  test("8. local mouse events ignore deactivated instances", () => {
    const pack = fixturePack({
      sprites: [makeSprite("sprBox", 40, 40)],
      objects: {
        btn: {
          sprite: 0,
          events: {
            create: `global.clicks = 0;`,
          },
        },
      },
      rooms: { r: { instances: [["btn", 10, 10]] } },
    });
    // Add ev_mouse / ev_left_press (type=6, subtype=4)
    pack.objects[0]!.events.push({
      type: EV.MOUSE,
      subtype: 4,
      actions: [
        {
          libId: 1,
          id: 603,
          kind: 7,
          execType: 2,
          question: false,
          not: false,
          relative: false,
          appliesTo: -1,
          function: "",
          code: "",
          args: ["global.clicks += 1;"],
          argKinds: [1],
        },
      ],
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    g.mouseMove(20, 20);
    g.mouseDown(1);
    g.step();
    expect(global(g, "clicks")).toBe(1);
    g.mouseUp(1);
    g.step();

    // Deactivate instance and click again: must NOT receive local mouse event.
    g.room.all[0]!.active = false;
    g.mouseDown(1);
    g.step();
    expect(global(g, "clicks")).toBe(1);
  });

  test("9. filled rectangles and roundrects leave fractional right/bottom edges unadjusted", () => {
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            draw: `
              draw_rectangle(0, 0, 10.5, 20.25, false);
              draw_roundrect(0, 0, 10.5, 20.5, false);
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    const gfx = new RecordingGfx();
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    expect(gfx.drawnQuads).toHaveLength(1);
    expect(gfx.drawnQuads[0]!.x1).toBe(10.5);
    expect(gfx.drawnQuads[0]!.y2).toBe(20.25);
    // Roundrect center should be (5.25, 10.25), not shifted by +0.5 from an erroneous +1.
    expect(gfx.drawnTriangles.length).toBeGreaterThan(0);
    expect(gfx.drawnTriangles[0]!.x0).toBeCloseTo(5.25, 6);
    expect(gfx.drawnTriangles[0]!.y0).toBeCloseTo(10.25, 6);
  });

  test("10. binary included files preserve their exact bytes via contentBase64", () => {
    const rawBytes = new Uint8Array([0x00, 0x7f, 0x80, 0xff, 0x4d, 0x5a]);
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              var f;
              f = file_bin_open("payload.dll", 0);
              global.sz = file_bin_size(f);
              global.b0 = file_bin_read_byte(f);
              global.b1 = file_bin_read_byte(f);
              global.b2 = file_bin_read_byte(f);
              global.b3 = file_bin_read_byte(f);
              file_bin_close(f);
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    pack.includedFiles = [
      {
        name: "payload.dll",
        exportKind: 2,
        exportFolder: "",
        overwrite: true,
        removeAtEnd: false,
        contentBase64: Buffer.from(rawBytes).toString("base64"),
      },
    ];
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    expect(global(g, "sz")).toBe(6);
    expect(global(g, "b0")).toBe(0x00);
    expect(global(g, "b1")).toBe(0x7f);
    expect(global(g, "b2")).toBe(0x80);
    expect(global(g, "b3")).toBe(0xff);
  });

  test("11. deterministic clock advances with steps and sleep(ms) shifts current_time", () => {
    const clock = new DeterministicClock(new Date(2024, 5, 15, 12, 30, 0).getTime());
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              global.t0 = current_time;
              global.yr = current_year;
              global.mo = current_month;
              global.dy = current_day;
              sleep(500);
              global.t1 = current_time;
            `,
            step: `
              global.t2 = current_time;
            `,
          },
        },
      },
      rooms: { r: { speed: 50, instances: [["o", 0, 0]] } },
    });
    const g = new Game(pack, { gfx: new NullGfx(), clock, seed: 1 });
    g.start();
    expect(global(g, "t0")).toBe(0);
    expect(global(g, "yr")).toBe(2024);
    expect(global(g, "mo")).toBe(6);
    expect(global(g, "dy")).toBe(15);
    expect(global(g, "t1")).toBe(500);
    g.step(); // 1 step at 50 fps = +20 ms
    expect(global(g, "t2")).toBe(520);
  });

  test("12. io_handle throws NotImplemented and show_debug_message calls host port", () => {
    const host = new NullHost();
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `show_debug_message("hello debug");`,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    const g = new Game(pack, { gfx: new NullGfx(), host, seed: 1 });
    g.start();
    expect(host.debugMessages).toEqual(["hello debug"]);

    const pack2 = fixturePack({
      objects: { o: { events: { create: `io_handle();` } } },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    expect(() => new Game(pack2, { gfx: new NullGfx(), seed: 1 }).start()).toThrow(NotImplemented);
  });

  test("13. displayErrors=false ignores GmlError in an event, but NotImplemented always stops", () => {
    const pack = fixturePack({
      objects: {
        bad: {
          events: {
            create: `
              global.before = 1;
              var z;
              z = 1 / 0;
              global.after = 1;
            `,
          },
        },
        good: {
          events: {
            create: `global.good_ran = 1;`,
          },
        },
      },
      rooms: {
        r: {
          instances: [
            ["bad", 0, 0],
            ["good", 0, 0],
          ],
        },
      },
    });
    pack.settings.displayErrors = false;
    pack.settings.abortOnError = false;
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    expect(global(g, "before")).toBe(1);
    expect(g.globals["after"]).toBeUndefined();
    expect(global(g, "good_ran")).toBe(1);

    // abortOnError=true still throws GmlError
    pack.settings.abortOnError = true;
    expect(() => new Game(pack, { gfx: new NullGfx(), seed: 1 }).start()).toThrow(GmlError);

    // NotImplemented always throws even when displayErrors=false and abortOnError=false
    const packMissing = fixturePack({
      objects: { o: { events: { create: `highscore_show(1);` } } },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    packMissing.settings.displayErrors = false;
    packMissing.settings.abortOnError = false;
    expect(() => new Game(packMissing, { gfx: new NullGfx(), seed: 1 }).start()).toThrow(NotImplemented);
  });

  test("14 & 15. window_set_cursor, window_set_visible, window_set_color, cursor_sprite, and pointer lock request", () => {
    const host = new NullHost();
    const gfx = new RecordingGfx();
    const pack = fixturePack({
      sprites: [makeSprite("sprCursor", 16, 16, 2)],
      objects: {
        o: {
          events: {
            create: `
              window_set_cursor(cr_cross);
              window_set_visible(false);
              window_set_color(c_blue);
              cursor_sprite = sprCursor;
              window_mouse_set(320, 240);
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    const g = new Game(pack, { gfx, host, seed: 1 });
    g.start();
    expect(host.cursor).toBe(-3);
    expect(host.visible).toBe(false);
    expect(gfx.windowColor).toBe(0xff0000);
    expect(host.pointerLockRequested).toBe(true);
    // cursor_sprite drawn after room draw events at (320, 240), frame 0
    expect(gfx.drawnQuads).toHaveLength(1);
    expect(gfx.drawnQuads[0]!.x0).toBe(320);
    expect(gfx.drawnQuads[0]!.y0).toBe(240);
    expect(gfx.drawnQuads[0]!.img!.x).toBe(0);
    // First step draws frame 0 then increments cursorSpriteFrame to 1; second step draws frame 1
    g.step();
    expect(gfx.drawnQuads[0]!.img!.x).toBe(0);
    g.step();
    expect(gfx.drawnQuads).toHaveLength(1);
    expect(gfx.drawnQuads[0]!.img!.x).toBe(16);
  });
});
