import { describe, expect, test } from "bun:test";
import { fixturePack, global, run } from "./fixture.ts";
import { Game, NullGfx, type Gfx } from "./index.ts";

interface QuadCall {
  id: number;
  sx: number; sy: number; sw: number; sh: number;
  x0: number; y0: number; x1: number; y1: number; x2: number; y2: number; x3: number; y3: number;
  c0: number; c1: number; c2: number; c3: number;
  alpha: number;
}

// Whatever this recorder does not define falls through to NullGfx, so the port can grow.
interface RecordingGfx extends Gfx {}
class RecordingGfx {
  private readonly inner = new NullGfx();
  readonly log: string[] = [];
  readonly surfaceQuadCalls: QuadCall[] = [];
  readonly copies: [number, number, number, number, number, number, number, number][] = [];
  readonly views: [number, number, number, number, number, number, number, number, number][] = [];
  readonly clears: [number, number, number | null][] = [];

  get surfaceTarget(): number | null {
    return this.inner.surfaceTarget;
  }

  frameBegin(): void {
    this.inner.frameBegin();
    this.surfaceQuadCalls.length = 0;
  }

  setView(x: number, y: number, w: number, h: number, px: number, py: number, pw: number, ph: number, angle: number): void {
    this.views.push([x, y, w, h, px, py, pw, ph, angle]);
    this.log.push(`view(${x},${y},${w},${h})`);
  }

  clear(color: number, alpha: number): void {
    this.inner.clear(color);
    this.clears.push([color, alpha, this.inner.surfaceTarget]);
    this.log.push(`clear(${color},${alpha},target=${this.inner.surfaceTarget})`);
  }

  setBlendMode(): void {}
  setInterpolation(): void {}
  quad(): void {
    this.inner.quad();
  }
  frameEnd(): void {
    this.inner.frameEnd();
  }

  surfaceCreate(id: number, width: number, height: number): void {
    this.inner.surfaceCreate(id, width, height);
    this.log.push(`create(${id},${width},${height})`);
  }

  surfaceFree(id: number): void {
    this.inner.surfaceFree(id);
    this.log.push(`free(${id})`);
  }

  surfaceSetTarget(id: number): void {
    this.inner.surfaceSetTarget(id);
    this.log.push(`setTarget(${id})`);
  }

  surfaceResetTarget(): void {
    this.inner.surfaceResetTarget();
    this.log.push("resetTarget");
  }

  surfaceQuad(
    id: number,
    sx: number, sy: number, sw: number, sh: number,
    x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number,
    c0: number, c1: number, c2: number, c3: number,
    alpha: number,
  ): void {
    this.inner.surfaceQuad();
    this.surfaceQuadCalls.push({ id, sx, sy, sw, sh, x0, y0, x1, y1, x2, y2, x3, y3, c0, c1, c2, c3, alpha });
  }

  surfaceCopy(dstId: number, dx: number, dy: number, srcId: number, sx: number, sy: number, w: number, h: number): void {
    this.inner.surfaceCopy(dstId, dx, dy, srcId);
    this.copies.push([dstId, dx, dy, srcId, sx, sy, w, h]);
  }

  surfaceGetPixel(id: number, x: number, y: number): number {
    return this.inner.surfaceGetPixel(id, x, y);
  }
}
Object.setPrototypeOf(RecordingGfx.prototype, NullGfx.prototype);

describe("surfaces", () => {
  test("lifecycle: create, exists, dimensions, free, invalid ids", () => {
    const g = run(`
      s = surface_create(128, 64)
      global.id = s
      global.ex1 = surface_exists(s)
      global.w1 = surface_get_width(s)
      global.h1 = surface_get_height(s)
      global.bad_create = surface_create(0, 32)
      global.bad_neg = surface_create(-4, 10)
      surface_free(s)
      surface_free(s)
      surface_free(999)
      global.ex2 = surface_exists(s)
      global.w2 = surface_get_width(s)
      global.h2 = surface_get_height(s)
    `);
    expect(global(g, "id")).toBe(0);
    expect(global(g, "ex1")).toBe(1);
    expect(global(g, "w1")).toBe(128);
    expect(global(g, "h1")).toBe(64);
    expect(global(g, "bad_create")).toBe(-1);
    expect(global(g, "bad_neg")).toBe(-1);
    expect(global(g, "ex2")).toBe(0);
    expect(global(g, "w2")).toBe(-1);
    expect(global(g, "h2")).toBe(-1);
  });

  test("surface_set_target, surface_reset_target, and freeing active target", () => {
    const gfx = new RecordingGfx();
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              s = surface_create(200, 100)
              surface_set_target(s)
              draw_clear_alpha(c_red, 0.5)
              surface_set_target(999)
              surface_reset_target()
              surface_set_target(s)
              surface_free(s)
            `,
          },
        },
      },
      rooms: { r: { width: 320, height: 240, instances: [["o", 0, 0]] } },
    });
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    expect(g.surfaces.target).toBeNull();
    expect(gfx.surfaceTarget).toBeNull();
    // Each draw of the room ends by mapping the whole window again, hence the first and last line.
    expect(gfx.log).toEqual([
      "view(0,0,320,240)",
      "create(0,200,100)",
      "setTarget(0)",
      `clear(${0x0000ff},0.5,target=0)`,
      "resetTarget",
      "view(0,0,320,240)",
      "setTarget(0)",
      "resetTarget",
      "view(0,0,320,240)",
      "free(0)",
      "view(0,0,320,240)",
      "clear(0,1,target=null)",
      "view(0,0,320,240)",
    ]);
  });

  test("draw_clear, draw_clear_alpha, surface_getpixel, and draw_getpixel", () => {
    const g = run(`
      s = surface_create(32, 32)
      surface_set_target(s)
      draw_clear(c_lime)
      global.p_in = draw_getpixel(5, 5)
      surface_reset_target()
      global.p_surf = surface_getpixel(s, 10, 10)
      global.p_oob = surface_getpixel(s, 32, 0)
      global.p_neg = surface_getpixel(s, -1, 0)
      global.p_miss = surface_getpixel(999, 0, 0)
      surface_set_target(s)
      draw_clear_alpha(c_blue, 0.25)
      surface_reset_target()
      global.p_blue = surface_getpixel(s, 0, 0)
    `);
    expect(global(g, "p_in")).toBe(0x00ff00);
    expect(global(g, "p_surf")).toBe(0x00ff00);
    expect(global(g, "p_oob")).toBe(0);
    expect(global(g, "p_neg")).toBe(0x00ff00);
    expect(global(g, "p_miss")).toBe(0);
    expect(global(g, "p_blue")).toBe(0xff0000);

    // draw_getpixel on the screen backbuffer reads through Gfx.screenRead (0 under NullGfx).
    const screenG = run(`global.p = draw_getpixel(0, 0)`);
    expect(global(screenG, "p")).toBe(0);
  });

  test("surface_copy and surface_copy_part", () => {
    const gfx = new RecordingGfx();
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              a = surface_create(64, 32)
              b = surface_create(128, 128)
              surface_set_target(a)
              draw_clear(c_red)
              surface_reset_target()
              surface_copy(b, 10, 20, a)
              surface_copy_part(b, 4, 8, a, 2, 3, 16, 12)
              surface_copy(999, 0, 0, a)
              surface_copy(b, 0, 0, 999)
              global.px = surface_getpixel(b, 10, 20)
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    expect(gfx.copies).toEqual([
      [1, 10, 20, 0, 0, 0, 64, 32],
      [1, 4, 8, 0, 2, 3, 16, 12],
    ]);
    expect(global(g, "px")).toBe(0x0000ff);
  });

  test("draw_surface variants emit expected geometry and ignore freed surfaces", () => {
    const gfx = new RecordingGfx();
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `s = surface_create(40, 20)`,
            draw: `
              draw_surface(s, 10, 15)
              draw_surface_ext(s, 100, 50, 2, 3, 90, c_red, 0.5)
              draw_surface_stretched(s, 0, 0, 80, 60)
              draw_surface_stretched_ext(s, 5, 5, 20, 10, c_blue, 0.25)
              draw_surface_part(s, 4, 2, 10, 8, 30, 40)
              draw_surface_part_ext(s, 4, 2, 10, 8, 30, 40, 2, 0.5, c_lime, 0.75)
              draw_surface_general(s, 1, 2, 10, 5, 20, 30, 1, 1, 0, c_red, c_lime, c_blue, c_white, 0.8)
              surface_free(s)
              draw_surface(s, 0, 0)
              draw_surface_ext(s, 0, 0, 1, 1, 0, c_white, 1)
              draw_surface_stretched(s, 0, 0, 10, 10)
              draw_surface_part(s, 0, 0, 10, 10, 0, 0)
              draw_surface_tiled(s, 0, 0)
            `,
          },
        },
      },
      rooms: { r: { width: 320, height: 240, instances: [["o", 0, 0]] } },
    });
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    expect(gfx.surfaceQuadCalls.length).toBe(7);

    // draw_surface(s, 10, 15)
    expect(gfx.surfaceQuadCalls[0]).toEqual({
      id: 0, sx: 0, sy: 0, sw: 40, sh: 20,
      x0: 10, y0: 15, x1: 50, y1: 15, x2: 50, y2: 35, x3: 10, y3: 35,
      c0: 0xffffff, c1: 0xffffff, c2: 0xffffff, c3: 0xffffff, alpha: 1,
    });

    // draw_surface_ext(s, 100, 50, 2, 3, 90, c_red, 0.5) — 90 deg CCW around top-left (100, 50)
    const ext = gfx.surfaceQuadCalls[1]!;
    expect(ext.x0).toBeCloseTo(100);
    expect(ext.y0).toBeCloseTo(50);
    expect(ext.x1).toBeCloseTo(100);
    expect(ext.y1).toBeCloseTo(50 - 80);
    expect(ext.x2).toBeCloseTo(100 + 60);
    expect(ext.y2).toBeCloseTo(50 - 80);
    expect(ext.x3).toBeCloseTo(100 + 60);
    expect(ext.y3).toBeCloseTo(50);
    expect(ext.c0).toBe(0x0000ff);
    expect(ext.alpha).toBe(0.5);

    // draw_surface_stretched(s, 0, 0, 80, 60)
    const stretched = gfx.surfaceQuadCalls[2]!;
    expect([stretched.x0, stretched.y0, stretched.x2, stretched.y2]).toEqual([0, 0, 80, 60]);

    // draw_surface_stretched_ext
    const stretchedExt = gfx.surfaceQuadCalls[3]!;
    expect([stretchedExt.x0, stretchedExt.y0, stretchedExt.x2, stretchedExt.y2]).toEqual([5, 5, 25, 15]);
    expect(stretchedExt.c0).toBe(0xff0000);
    expect(stretchedExt.alpha).toBe(0.25);

    // draw_surface_part
    const part = gfx.surfaceQuadCalls[4]!;
    expect([part.sx, part.sy, part.sw, part.sh]).toEqual([4, 2, 10, 8]);
    expect([part.x0, part.y0, part.x2, part.y2]).toEqual([30, 40, 40, 48]);

    // draw_surface_part_ext
    const partExt = gfx.surfaceQuadCalls[5]!;
    expect([partExt.x0, partExt.y0, partExt.x2, partExt.y2]).toEqual([30, 40, 50, 44]);
    expect(partExt.c0).toBe(0x00ff00);
    expect(partExt.alpha).toBe(0.75);

    // draw_surface_general
    const gen = gfx.surfaceQuadCalls[6]!;
    expect([gen.c0, gen.c1, gen.c2, gen.c3, gen.alpha]).toEqual([0x0000ff, 0x00ff00, 0xff0000, 0xffffff, 0.8]);
  });

  test("draw_surface_tiled and draw_surface_tiled_ext tile across room and guard non-positive scale", () => {
    const gfx = new RecordingGfx();
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `s = surface_create(50, 50)`,
            draw: `
              draw_surface_tiled(s, 10, 10)
              draw_surface_tiled_ext(s, 0, 0, 0, 1, c_white, 1)
            `,
          },
        },
      },
      rooms: { r: { width: 100, height: 100, instances: [["o", 0, 0]] } },
    });
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    g.step();
    // Offset (10, 10) wraps to (-40, -40), so tiles at -40, 10, 60 in both axes = 3 * 3 = 9 quads.
    expect(gfx.surfaceQuadCalls.length).toBe(9);
    expect(gfx.surfaceQuadCalls[0]!.x0).toBe(-40);
    expect(gfx.surfaceQuadCalls[0]!.y0).toBe(-40);
    expect(gfx.surfaceQuadCalls[8]!.x0).toBe(60);
    expect(gfx.surfaceQuadCalls[8]!.y0).toBe(60);
  });

  test("surface contents persist across steps and room changes", () => {
    const g = new Game(
      fixturePack({
        objects: {
          o: {
            persistent: true,
            events: {
              create: `
                global.s = surface_create(16, 16)
                surface_set_target(global.s)
                draw_clear(c_yellow)
                surface_reset_target()
              `,
              step: `
                if room = r1 room_goto(r2)
                else global.after_px = surface_getpixel(global.s, 4, 4)
              `,
            },
          },
        },
        rooms: {
          r1: { instances: [["o", 0, 0]] },
          r2: {},
        },
      }),
      { gfx: new NullGfx(), seed: 1 },
    );
    g.start();
    g.step();
    g.step();
    expect(g.surfaces.exists(0)).toBe(true);
    expect(global(g, "after_px")).toBe(0x00ffff);
  });
});
