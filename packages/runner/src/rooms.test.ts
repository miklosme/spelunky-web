import { describe, expect, test } from "bun:test";
import { fixturePack, global, run } from "./fixture.ts";
import { Game } from "./game.ts";
import { EV, type AtlasRect, type GamePack, type PackBackground, type PackRoomBackground, type PackTile, type PackView } from "./pack.ts";
import { NullGfx, type Gfx } from "./ports.ts";

interface RecordedQuad {
  img: AtlasRect | null;
  x0: number;
  y0: number;
  x2: number;
  y2: number;
  c0: number;
  c1: number;
  c2: number;
  c3: number;
  alpha: number;
}

interface RecordedView {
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

// Records what the room draws. Whatever it does not record falls through to NullGfx, so the port
// can grow without this test following it.
interface RecordingGfx extends Gfx {}
class RecordingGfx {
  windowW = 0;
  windowH = 0;
  views: RecordedView[] = [];
  clears: { color: number; alpha: number }[] = [];
  quads: RecordedQuad[] = [];

  frameBegin(windowWidth: number, windowHeight: number): void {
    this.windowW = windowWidth;
    this.windowH = windowHeight;
    this.views = [];
    this.clears = [];
    this.quads = [];
  }
  setView(x: number, y: number, w: number, h: number, portX: number, portY: number, portW: number, portH: number, angle: number): void {
    this.views.push({ x, y, w, h, portX, portY, portW, portH, angle });
  }
  clear(color: number, alpha: number): void {
    this.clears.push({ color, alpha });
  }
  setBlendMode(): void {}
  setInterpolation(): void {}
  quad(
    img: AtlasRect | null,
    x0: number, y0: number, _x1: number, _y1: number, x2: number, y2: number, _x3: number, _y3: number,
    c0: number, c1: number, c2: number, c3: number,
    alpha: number,
  ): void {
    this.quads.push({ img, x0, y0, x2, y2, c0, c1, c2, c3, alpha });
  }
  frameEnd(): void {}
}
Object.setPrototypeOf(RecordingGfx.prototype, NullGfx.prototype);

function makeBg(name: string, width: number, height: number, page = 0, x = 0, y = 0): PackBackground {
  return { name, width, height, image: { page, x, y, w: width, h: height } };
}

function makeView(overrides: Partial<PackView> = {}): PackView {
  return {
    visible: false,
    x: 0,
    y: 0,
    w: 320,
    h: 240,
    portX: 0,
    portY: 0,
    portW: 320,
    portH: 240,
    hborder: 32,
    vborder: 32,
    hspeed: -1,
    vspeed: -1,
    follow: -1,
    ...overrides,
  };
}

function makeRoomBg(overrides: Partial<PackRoomBackground> = {}): PackRoomBackground {
  return {
    visible: false,
    foreground: false,
    background: -1,
    x: 0,
    y: 0,
    tileH: false,
    tileV: false,
    hspeed: 0,
    vspeed: 0,
    stretch: false,
    ...overrides,
  };
}

function makeSprite(name: string, w: number, h: number, page = 0, x = 100, y = 0) {
  return {
    name,
    width: w,
    height: h,
    originX: 0,
    originY: 0,
    bbox: { left: 0, right: w - 1, top: 0, bottom: h - 1 },
    precise: false,
    frames: [{ page, x, y, w, h }],
    masks: [],
  };
}

describe("room backgrounds", () => {
  test("draws background layers before instances and foreground layers after instances", () => {
    const pack = fixturePack({
      sprites: [makeSprite("sprObj", 16, 16, 0, 200, 0)],
      objects: { o: { sprite: 0 } },
      rooms: { r: { width: 320, height: 240, instances: [["o", 50, 60]] } },
    });
    pack.backgrounds = [makeBg("bgBack", 64, 64, 0, 0, 0), makeBg("bgFront", 32, 32, 0, 64, 0)];
    pack.rooms[0]!.backgrounds = [
      makeRoomBg({ visible: true, foreground: false, background: 0, x: 10, y: 20 }),
      makeRoomBg({ visible: true, foreground: true, background: 1, x: 5, y: 8 }),
    ];

    const gfx = new RecordingGfx();
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();

    expect(gfx.quads.length).toBe(3);
    // 0: background layer (atlas x=0)
    expect(gfx.quads[0]!.img?.x).toBe(0);
    expect(gfx.quads[0]!.x0).toBe(10);
    expect(gfx.quads[0]!.y0).toBe(20);
    // 1: instance sprite (atlas x=200)
    expect(gfx.quads[1]!.img?.x).toBe(200);
    // 2: foreground layer (atlas x=64)
    expect(gfx.quads[2]!.img?.x).toBe(64);
    expect(gfx.quads[2]!.x0).toBe(5);
    expect(gfx.quads[2]!.y0).toBe(8);
  });

  test("stretched, tiled, and scrolling room backgrounds", () => {
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              global.xs0 = background_xscale[0];
              global.ys0 = background_yscale[0];
              global.bw0 = background_width[0];
              global.bh0 = background_height[0];
            `,
            step: `
              global.bx1 = background_x[1];
              global.by1 = background_y[1];
            `,
          },
        },
      },
      rooms: { r: { width: 128, height: 64, instances: [["o", 0, 0]] } },
    });
    pack.backgrounds = [makeBg("bgStretch", 32, 16, 0, 0, 0), makeBg("bgTile", 64, 32, 0, 32, 0)];
    pack.rooms[0]!.backgrounds = [
      makeRoomBg({ visible: true, background: 0, stretch: true }),
      makeRoomBg({ visible: true, background: 1, x: 10, y: -5, tileH: true, tileV: true, hspeed: 3, vspeed: -2 }),
    ];

    const gfx = new RecordingGfx();
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();

    expect(global(g, "xs0")).toBe(4);
    expect(global(g, "ys0")).toBe(4);
    expect(global(g, "bw0")).toBe(32);
    expect(global(g, "bh0")).toBe(16);
    // First quad is stretched bg0 covering 0..128 x 0..64.
    expect(gfx.quads[0]!.x0).toBe(0);
    expect(gfx.quads[0]!.x2).toBe(128);
    expect(gfx.quads[0]!.y0).toBe(0);
    expect(gfx.quads[0]!.y2).toBe(64);
    // Remaining quads are tiled bg1 covering 128x64 with offset (10, -5):
    // X positions: -54, 10, 74 (3 cols); Y positions: -5, 27, 59 (3 rows) => 9 quads.
    const tiled = gfx.quads.slice(1);
    expect(tiled.length).toBe(9);
    expect(tiled[0]!.x0).toBe(-54);
    expect(tiled[0]!.y0).toBe(-5);

    // After 1 step, bg1 scrolls by (hspeed=3, vspeed=-2) after drawFrame.
    g.step();
    expect(global(g, "bx1")).toBe(10); // during step (before draw+scroll)
    expect(g.room.backgrounds[1]!.x).toBe(13);
    expect(g.room.backgrounds[1]!.y).toBe(-7);
    g.step();
    expect(global(g, "bx1")).toBe(13);
    expect(global(g, "by1")).toBe(-7);
  });

  test("background_* variables and draw_background* / background_get_* functions", () => {
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              background_visible[0] = true;
              background_foreground[0] = false;
              background_index[0] = bg0;
              background_x = 12;
              background_y[0] = 34;
              background_htiled[0] = false;
              background_vtiled[0] = false;
              background_xscale[0] = 2;
              background_yscale[0] = 3;
              background_hspeed[0] = 1.5;
              background_vspeed[0] = -0.5;
              background_blend[0] = c_red;
              background_alpha[0] = 0.5;
              global.exists0 = background_exists(bg0);
              global.exists9 = background_exists(9);
              global.name0 = background_get_name(bg0);
              global.w0 = background_get_width(bg0);
              global.h0 = background_get_height(bg0);
              global.bx = background_x[0];
              global.by = background_y;
              global.blend = background_blend[0];
              global.alpha = background_alpha[0];
            `,
            draw: `
              draw_background(bg0, 1, 2);
              draw_background_ext(bg0, 3, 4, 2, 2, 0, c_blue, 0.25);
              draw_background_stretched(bg0, 5, 6, 80, 40);
              draw_background_stretched_ext(bg0, 7, 8, 40, 20, c_lime, 0.75);
              draw_background_part(bg0, 4, 4, 8, 8, 10, 11);
              draw_background_part_ext(bg0, 4, 4, 8, 8, 12, 13, 2, 3, c_yellow, 0.6);
              draw_background_general(bg0, 2, 2, 10, 10, 14, 15, 1, 1, 0, c_red, c_lime, c_blue, c_white, 0.8);
              draw_background_tiled(bg0, 0, 0);
              draw_background_tiled_ext(bg0, 0, 0, 2, 2, c_aqua, 0.5);
            `,
          },
        },
      },
      rooms: { r: { width: 64, height: 64, instances: [["o", 0, 0]] } },
    });
    pack.backgrounds = [makeBg("bg0", 32, 32, 0, 0, 0)];

    const gfx = new RecordingGfx();
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();

    expect(global(g, "exists0")).toBe(1);
    expect(global(g, "exists9")).toBe(0);
    expect(global(g, "name0")).toBe("bg0");
    expect(global(g, "w0")).toBe(32);
    expect(global(g, "h0")).toBe(32);
    expect(global(g, "bx")).toBe(12);
    expect(global(g, "by")).toBe(34);
    expect(global(g, "blend")).toBe(0x0000ff);
    expect(global(g, "alpha")).toBe(0.5);

    // 1 room bg + 7 direct draw_background* calls + 4 (tiled 64/32=2x2) + 1 (tiled_ext 64/64=1x1) = 13 quads
    expect(gfx.quads.length).toBe(13);
    // draw_background_stretched at index 3: (5,6) size (80,40)
    expect(gfx.quads[3]!.x0).toBe(5);
    expect(gfx.quads[3]!.x2).toBe(85);
    expect(gfx.quads[3]!.y2).toBe(46);
    // draw_background_general at index 7: 4 vertex colors
    expect(gfx.quads[7]!.c0).toBe(0x0000ff);
    expect(gfx.quads[7]!.c1).toBe(0x00ff00);
    expect(gfx.quads[7]!.c2).toBe(0xff0000);
    expect(gfx.quads[7]!.c3).toBe(0xffffff);
    expect(gfx.quads[7]!.img).toEqual({ page: 0, x: 2, y: 2, w: 10, h: 10 });
  });
});

describe("tiles", () => {
  test("room tiles interleave with instances by depth", () => {
    const pack = fixturePack({
      sprites: [makeSprite("sprA", 16, 16, 0, 200, 0)],
      objects: {
        oMid: { sprite: 0, events: { create: "depth = 10;" } },
      },
      rooms: { r: { width: 320, height: 240, instances: [["oMid", 0, 0]] } },
    });
    pack.backgrounds = [makeBg("bgTiles", 64, 64, 0, 0, 0)];
    const tiles: PackTile[] = [
      { id: 10000001, x: 0, y: 0, background: 0, tileX: 0, tileY: 0, width: 16, height: 16, depth: 20 },
      { id: 10000002, x: 16, y: 0, background: 0, tileX: 16, tileY: 0, width: 16, height: 16, depth: 10 },
      { id: 10000003, x: 32, y: 0, background: 0, tileX: 32, tileY: 0, width: 16, height: 16, depth: 0 },
    ];
    pack.rooms[0]!.tiles = tiles;
    pack.rooms[0]!.tileCount = tiles.length;

    const gfx = new RecordingGfx();
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();

    // Draw order: tile depth 20 (atlas x=0), inst depth 10 (atlas x=200), tile depth 10 (atlas x=16), tile depth 0 (atlas x=32)
    expect(gfx.quads.map((q) => q.img?.x)).toEqual([0, 200, 16, 32]);
  });

  test("tile_add, tile_layer_*, tile_get_*, tile_set_*, tile_delete", () => {
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              t1 = tile_add(bg0, 8, 16, 32, 24, 100, 200, 5);
              global.exists1 = tile_exists(t1);
              global.found = tile_layer_find(5, 110, 210);
              global.missed = tile_layer_find(5, 132, 210);
              tile_set_blend(t1, c_red);
              tile_set_alpha(t1, 0.5);
              tile_set_scale(t1, 2, 3);
              tile_set_position(t1, 50, 60);
              tile_set_region(t1, 4, 8, 16, 16);
              tile_set_depth(t1, 12);
              global.gx = tile_get_x(t1);
              global.gy = tile_get_y(t1);
              global.gl = tile_get_left(t1);
              global.gt = tile_get_top(t1);
              global.gw = tile_get_width(t1);
              global.gh = tile_get_height(t1);
              global.gd = tile_get_depth(t1);
              global.gxs = tile_get_xscale(t1);
              global.gys = tile_get_yscale(t1);
              global.gb = tile_get_blend(t1);
              global.ga = tile_get_alpha(t1);
              global.gbg = tile_get_background(t1);
              tile_layer_hide(12);
              global.visHidden = tile_get_visible(t1);
              tile_layer_show(12);
              global.visShown = tile_get_visible(t1);
              tile_layer_shift(12, 10, -5);
              global.shiftedX = tile_get_x(t1);
              global.shiftedY = tile_get_y(t1);
              tile_layer_depth(12, 7);
              global.newDepth = tile_get_depth(t1);
              tile_layer_delete_at(7, 65, 60);
              global.afterDeleteAt = tile_exists(t1);
              t2 = tile_add(bg0, 0, 0, 16, 16, 0, 0, 9);
              tile_layer_delete(9);
              global.afterLayerDelete = tile_exists(t2);
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    pack.backgrounds = [makeBg("bg0", 64, 64)];

    const g = new Game(pack, { gfx: new RecordingGfx(), seed: 1 });
    g.start();

    expect(global(g, "exists1")).toBe(1);
    expect(global(g, "found")).toBeGreaterThan(10_000_000);
    expect(global(g, "missed")).toBe(-1);
    expect(global(g, "gx")).toBe(50);
    expect(global(g, "gy")).toBe(60);
    expect(global(g, "gl")).toBe(4);
    expect(global(g, "gt")).toBe(8);
    expect(global(g, "gw")).toBe(16);
    expect(global(g, "gh")).toBe(16);
    expect(global(g, "gd")).toBe(12);
    expect(global(g, "gxs")).toBe(2);
    expect(global(g, "gys")).toBe(3);
    expect(global(g, "gb")).toBe(0x0000ff);
    expect(global(g, "ga")).toBe(0.5);
    expect(global(g, "gbg")).toBe(0);
    expect(global(g, "visHidden")).toBe(0);
    expect(global(g, "visShown")).toBe(1);
    expect(global(g, "shiftedX")).toBe(60);
    expect(global(g, "shiftedY")).toBe(55);
    expect(global(g, "newDepth")).toBe(7);
    expect(global(g, "afterDeleteAt")).toBe(0);
    expect(global(g, "afterLayerDelete")).toBe(0);
  });
});

describe("views and view events", () => {
  test("assigning view_* before reading updates the view instead of creating an instance variable", () => {
    const g = run(`
      view_enabled = true;
      view_visible[0] = true;
      view_xview[0] = 40;
      view_yview = 50;
      view_wview[0] = 300;
      view_hview[0] = 200;
      view_xport[0] = 10;
      view_yport[0] = 20;
      view_wport[0] = 300;
      view_hport[0] = 200;
      view_angle[0] = 15;
      view_hborder[0] = 64;
      view_vborder[0] = 48;
      view_hspeed[0] = 4;
      view_vspeed[0] = 5;
      view_object[0] = noone;
      global.vx = view_xview[0];
      global.vy = view_yview[0];
      global.ang = view_angle[0];
    `);

    expect(global(g, "vx")).toBe(40);
    expect(global(g, "vy")).toBe(50);
    expect(global(g, "ang")).toBe(15);
    expect(g.room.views[0]!.x).toBe(40);
    expect(g.room.views[0]!.y).toBe(50);
    expect(g.room.views[0]!.angle).toBe(15);
    expect(g.room.all[0]!.vars["view_xview"]).toBeUndefined();
    expect(g.windowSize()).toEqual([310, 220]);
  });

  test("view following respects borders, speeds and room bounds", () => {
    const pack = fixturePack({
      objects: {
        player: { events: {} },
      },
      rooms: { r: { width: 1000, height: 600, instances: [["player", 300, 150]] } },
    });
    pack.rooms[0]!.enableViews = true;
    pack.rooms[0]!.views = [
      makeView({ visible: true, x: 0, y: 0, w: 320, h: 240, hborder: 64, vborder: 48, hspeed: 10, vspeed: -1, follow: 0 }),
    ];

    const g = new Game(pack, { gfx: new RecordingGfx(), seed: 1 });
    g.start();

    // On initial draw: player is at (300, 150), right border = 364 > 320, hspeed = 10 => x moves from 0 to 10.
    expect(g.room.views[0]!.x).toBe(10);
    expect(g.room.views[0]!.y).toBe(0);

    // Move player near right/bottom edge and test instant vspeed=-1 and clamping.
    g.room.all[0]!.x = 990;
    g.room.all[0]!.y = 590;
    g.step();
    expect(g.room.views[0]!.x).toBe(20); // hspeed caps movement to +10
    expect(g.room.views[0]!.y).toBe(360); // vspeed=-1 snaps immediately, clamped to 600 - 240 = 360

    // With hspeed = -1 it snaps to room_width - view_wview = 680.
    g.room.views[0]!.hspeed = -1;
    g.step();
    expect(g.room.views[0]!.x).toBe(680);
  });

  test("multiple views set view_current, pass view_angle, and size window from ports", () => {
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `global.seen = "";`,
            draw: `global.seen += string(view_current) + ",";`,
          },
        },
      },
      rooms: { r: { width: 800, height: 600, instances: [["o", 0, 0]] } },
    });
    pack.rooms[0]!.enableViews = true;
    pack.rooms[0]!.views = [
      makeView({ visible: true, x: 0, y: 0, w: 200, h: 150, portX: 0, portY: 0, portW: 200, portH: 150 }),
      makeView({ visible: false }),
      makeView({ visible: true, x: 100, y: 50, w: 200, h: 150, portX: 200, portY: 50, portW: 200, portH: 150 }),
    ];

    const gfx = new RecordingGfx();
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    g.room.views[2]!.angle = 30;
    g.globals["seen"] = "";
    g.step();

    expect(global(g, "seen")).toBe("0,2,");
    expect(g.rooms.viewCurrent).toBe(0);
    expect(gfx.windowW).toBe(400);
    expect(gfx.windowH).toBe(200);
    // Full-window clear before views, the two visible views, then the whole window reset afterwards.
    expect(gfx.views.length).toBe(4);
    expect(gfx.views[0]).toMatchObject({ x: 0, y: 0, w: 400, h: 200, portX: 0, portY: 0, portW: 400, portH: 200, angle: 0 });
    expect(gfx.views[1]!.angle).toBe(0);
    expect(gfx.views[2]!.angle).toBe(30);
    expect(gfx.views[2]!.portX).toBe(200);
    expect(gfx.views[3]).toMatchObject({ x: 0, y: 0, w: 400, h: 200, portX: 0, portY: 0, portW: 400, portH: 200, angle: 0 });
  });

  test("outside-view (40..47) and view-boundary (50..57) events fire in order including views 6 and 7", () => {
    const pack: GamePack = fixturePack({
      sprites: [makeSprite("sprBox", 20, 20)],
      objects: {
        o: {
          sprite: 0,
          events: { create: `global.log = "";` },
        },
      },
      rooms: { r: { width: 640, height: 480, instances: [["o", 90, 10]] } },
    });
    // View 0: [0,0,100,100] -> instance at (90,10) with bbox [90..109, 10..29] intersects boundary of view 0, not outside.
    // View 7: [200,0,100,100] -> instance is outside view 7 AND intersects/outside view 7 boundary.
    pack.rooms[0]!.enableViews = true;
    pack.rooms[0]!.views = Array.from({ length: 8 }, (_, i) =>
      i === 0
        ? makeView({ visible: true, x: 0, y: 0, w: 100, h: 100 })
        : i === 7
          ? makeView({ visible: true, x: 200, y: 0, w: 100, h: 100 })
          : makeView(),
    );
    const codeAction = (code: string) => ({
      libId: 1, id: 603, kind: 7, execType: 2, question: false, not: false, relative: false, appliesTo: -1,
      function: "", code: "", args: [code], argKinds: [1],
    });
    pack.objects[0]!.events.push(
      { type: EV.OTHER, subtype: 40, actions: [codeAction(`global.log += "out0,";`)] },
      { type: EV.OTHER, subtype: 47, actions: [codeAction(`global.log += "out7,";`)] },
      { type: EV.OTHER, subtype: 50, actions: [codeAction(`global.log += "bnd0,";`)] },
      { type: EV.OTHER, subtype: 57, actions: [codeAction(`global.log += "bnd7,";`)] },
    );

    const g = new Game(pack, { gfx: new RecordingGfx(), seed: 1 });
    g.start();
    g.step();

    // Outside-view events (40..47) run before boundary-view events (50..57).
    expect(global(g, "log")).toBe("out7,bnd0,bnd7,");
  });
});
