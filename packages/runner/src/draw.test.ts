import { describe, expect, test } from "bun:test";
import { fixturePack, global } from "./fixture.ts";
import { Game, NullGfx, type AtlasRect, type Gfx, type PackFont, type PackSprite } from "./index.ts";

interface QuadCall {
  img: AtlasRect | null;
  x0: number; y0: number; x1: number; y1: number; x2: number; y2: number; x3: number; y3: number;
  c0: number; c1: number; c2: number; c3: number;
  alpha: number;
}
interface TriCall {
  x0: number; y0: number; c0: number; a0: number;
  x1: number; y1: number; c1: number; a1: number;
  x2: number; y2: number; c2: number; a2: number;
}
interface LineCall {
  x0: number; y0: number; c0: number; a0: number;
  x1: number; y1: number; c1: number; a1: number;
}
interface PointCall {
  x: number; y: number; c: number; a: number;
}

// Whatever this recorder does not define falls through to NullGfx, so the port can grow.
interface RecordingGfx extends Gfx {}
class RecordingGfx {
  quads: QuadCall[] = [];
  triangles: TriCall[] = [];
  lines: LineCall[] = [];
  points: PointCall[] = [];
  interpolation: boolean[] = [];

  frameBegin(): void {
    this.quads = [];
    this.triangles = [];
    this.lines = [];
    this.points = [];
  }
  setView(): void {}
  clear(): void {}
  setBlendMode(): void {}
  setInterpolation(on: boolean): void {
    this.interpolation.push(on);
  }
  quad(
    img: AtlasRect | null,
    x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number,
    c0: number, c1: number, c2: number, c3: number,
    alpha: number,
  ): void {
    this.quads.push({ img, x0, y0, x1, y1, x2, y2, x3, y3, c0, c1, c2, c3, alpha });
  }
  frameEnd(): void {}
  triangle(
    x0: number, y0: number, c0: number, a0: number,
    x1: number, y1: number, c1: number, a1: number,
    x2: number, y2: number, c2: number, a2: number,
  ): void {
    this.triangles.push({ x0, y0, c0, a0, x1, y1, c1, a1, x2, y2, c2, a2 });
  }
  line(
    x0: number, y0: number, c0: number, a0: number,
    x1: number, y1: number, c1: number, a1: number,
  ): void {
    this.lines.push({ x0, y0, c0, a0, x1, y1, c1, a1 });
  }
  point(x: number, y: number, c: number, a: number): void {
    this.points.push({ x, y, c, a });
  }
}
Object.setPrototypeOf(RecordingGfx.prototype, NullGfx.prototype);

function makeSprite(overrides: Partial<PackSprite> = {}): PackSprite {
  return {
    name: "spr_box",
    width: 16,
    height: 12,
    originX: 4,
    originY: 3,
    bbox: { left: 1, right: 14, top: 2, bottom: 10 },
    precise: false,
    frames: [
      { page: 0, x: 10, y: 20, w: 16, h: 12 },
      { page: 0, x: 30, y: 20, w: 16, h: 12 },
    ],
    masks: [],
    ...overrides,
  };
}

function makeFont(): PackFont {
  const glyphs: PackFont["glyphs"] = [];
  // Monospace 8x10 glyphs for ASCII 32..126, except 'W' is 12px wide.
  for (let c = 32; c <= 126; c++) {
    const w = c === 87 ? 12 : 8;
    glyphs[c] = [(c - 32) * 8, 0, w, 10, w, 0];
  }
  return {
    name: "fnt_main",
    image: { page: 0, x: 0, y: 0, w: 1024, h: 16 },
    rangeStart: 32,
    rangeEnd: 126,
    glyphs,
  };
}

function runDraw(
  drawCode: string,
  opts: { create?: string; sprites?: PackSprite[]; fonts?: PackFont[]; roomW?: number; roomH?: number } = {},
): { game: Game; gfx: RecordingGfx } {
  const pack = fixturePack({
    objects: {
      o: {
        sprite: opts.sprites?.length ? 0 : -1,
        events: {
          ...(opts.create ? { create: opts.create } : {}),
          draw: drawCode,
        },
      },
    },
    rooms: { r: { width: opts.roomW ?? 64, height: opts.roomH ?? 48, instances: [["o", 0, 0]] } },
    sprites: opts.sprites ?? [],
  });
  pack.fonts = opts.fonts ?? [];
  const gfx = new RecordingGfx();
  const game = new Game(pack, { gfx, seed: 1 });
  game.start();
  return { game, gfx };
}

describe("2D draw primitives", () => {
  test("draw_rectangle fills inclusive edges and sorts reversed coordinates", () => {
    const { gfx } = runDraw(`
      draw_set_color(c_red)
      draw_set_alpha(0.5)
      draw_rectangle(10, 20, 2, 5, false)
    `);
    expect(gfx.quads).toHaveLength(1);
    const q = gfx.quads[0]!;
    expect(q.img).toBeNull();
    // Sorted [2, 10] x [5, 20] -> inclusive [2, 11] x [5, 21]
    expect([q.x0, q.y0, q.x1, q.y1, q.x2, q.y2, q.x3, q.y3]).toEqual([2, 5, 11, 5, 11, 21, 2, 21]);
    expect([q.c0, q.c1, q.c2, q.c3]).toEqual([0x0000ff, 0x0000ff, 0x0000ff, 0x0000ff]);
    expect(q.alpha).toBe(0.5);
  });

  test("draw_rectangle_color outline emits four coloured edges", () => {
    const { gfx } = runDraw(`
      draw_rectangle_color(1, 2, 10, 20, c_red, c_lime, c_blue, c_white, true)
    `);
    expect(gfx.quads).toHaveLength(0);
    expect(gfx.lines).toHaveLength(4);
    expect(gfx.lines[0]).toMatchObject({ x0: 1, y0: 2, c0: 0x0000ff, x1: 10, y1: 2, c1: 0x00ff00 });
    expect(gfx.lines[1]).toMatchObject({ x0: 10, y0: 2, c0: 0x00ff00, x1: 10, y1: 20, c1: 0xff0000 });
    expect(gfx.lines[2]).toMatchObject({ x0: 10, y0: 20, c0: 0xff0000, x1: 1, y1: 20, c1: 0xffffff });
    expect(gfx.lines[3]).toMatchObject({ x0: 1, y0: 20, c0: 0xffffff, x1: 1, y1: 2, c1: 0x0000ff });
  });

  test("draw_point, draw_point_color, draw_line, draw_line_color", () => {
    const { gfx } = runDraw(`
      draw_set_color(c_yellow)
      draw_set_alpha(0.75)
      draw_point(3, 4)
      draw_point_color(5, 6, c_aqua)
      draw_line(0, 0, 10, 20)
      draw_line_color(1, 2, 3, 4, c_red, c_blue)
    `);
    expect(gfx.points).toEqual([
      { x: 3, y: 4, c: 0x00ffff, a: 0.75 },
      { x: 5, y: 6, c: 0xffff00, a: 0.75 },
    ]);
    expect(gfx.lines).toEqual([
      { x0: 0, y0: 0, c0: 0x00ffff, a0: 0.75, x1: 10, y1: 20, c1: 0x00ffff, a1: 0.75 },
      { x0: 1, y0: 2, c0: 0x0000ff, a0: 0.75, x1: 3, y1: 4, c1: 0xff0000, a1: 0.75 },
    ]);
  });

  test("draw_line_width and draw_line_width_color emit a perpendicular quad", () => {
    const { gfx } = runDraw(`
      draw_line_width_color(0, 10, 20, 10, 4, c_red, c_blue)
      draw_line_width(5, 5, 5, 5, 4)
    `);
    // Zero-length line draws nothing; horizontal line of width 4 spans y in [8, 12]
    expect(gfx.quads).toHaveLength(1);
    const q = gfx.quads[0]!;
    expect([q.x0, q.y0, q.x1, q.y1, q.x2, q.y2, q.x3, q.y3]).toEqual([0, 12, 0, 8, 20, 8, 20, 12]);
    expect([q.c0, q.c1, q.c2, q.c3]).toEqual([0x0000ff, 0x0000ff, 0xff0000, 0xff0000]);
  });

  test("draw_triangle and draw_triangle_color handle filled and outline", () => {
    const { gfx } = runDraw(`
      draw_set_color(c_white)
      draw_triangle(0, 0, 10, 0, 5, 10, false)
      draw_triangle_color(0, 0, 10, 0, 5, 10, c_red, c_lime, c_blue, true)
    `);
    expect(gfx.triangles).toHaveLength(1);
    expect(gfx.lines).toHaveLength(3);
    expect(gfx.lines[0]!.c0).toBe(0x0000ff);
    expect(gfx.lines[1]!.c0).toBe(0x00ff00);
    expect(gfx.lines[2]!.c0).toBe(0xff0000);
  });

  test("draw_circle, draw_ellipse, draw_roundrect and draw_set_circle_precision", () => {
    const { gfx } = runDraw(`
      draw_circle_color(10, 10, 5, c_white, c_black, false)
      draw_set_circle_precision(9)
      draw_ellipse_color(0, 0, 20, 10, c_red, c_blue, true)
      draw_roundrect_color(0, 0, 20, 20, c_white, c_red, false)
    `);
    // Default precision 24 -> 24 triangles for circle
    // Precision 9 rounds down to multiple of 4 -> 8 lines for ellipse
    // Roundrect with precision 8 -> 4 quadrants * (2 + 1) points + 1 close = 13 points -> 12 triangles
    expect(gfx.lines).toHaveLength(8);
    expect(gfx.triangles).toHaveLength(24 + 12);
    expect(gfx.triangles[0]!.c0).toBe(0xffffff);
    expect(gfx.triangles[0]!.c1).toBe(0x000000);
    expect(gfx.lines[0]!.c0).toBe(0xff0000);
  });

  test("draw_arrow draws shaft line and arrowhead triangle", () => {
    const { gfx } = runDraw(`
      draw_set_color(c_lime)
      draw_arrow(0, 0, 30, 0, 12)
      draw_arrow(5, 5, 5, 5, 10)
    `);
    expect(gfx.lines).toHaveLength(1);
    expect(gfx.triangles).toHaveLength(1);
    expect(gfx.triangles[0]).toMatchObject({ x0: 18, y0: 4, x1: 30, y1: 0, x2: 18, y2: -4, c0: 0x00ff00 });
  });

  test("draw_primitive_begin/vertex/end supports all pr_* modes", () => {
    const { gfx } = runDraw(`
      draw_set_color(c_white)
      draw_primitive_begin(pr_pointlist)
        draw_vertex(1, 2)
        draw_vertex_color(3, 4, c_red, 0.5)
      draw_primitive_end()

      draw_primitive_begin(pr_linelist)
        draw_vertex(0, 0); draw_vertex(1, 1); draw_vertex(2, 2); draw_vertex(3, 3); draw_vertex(4, 4)
      draw_primitive_end()

      draw_primitive_begin(pr_linestrip)
        draw_vertex(0, 0); draw_vertex(10, 0); draw_vertex(10, 10)
      draw_primitive_end()

      draw_primitive_begin(pr_trianglelist)
        draw_vertex(0, 0); draw_vertex(5, 0); draw_vertex(5, 5)
      draw_primitive_end()

      draw_primitive_begin(pr_trianglestrip)
        draw_vertex(0, 0); draw_vertex(5, 0); draw_vertex(0, 5); draw_vertex(5, 5)
      draw_primitive_end()

      draw_primitive_begin(pr_trianglefan)
        draw_vertex(0, 0); draw_vertex(5, 0); draw_vertex(5, 5); draw_vertex(0, 5)
      draw_primitive_end()
    `);
    expect(gfx.points).toHaveLength(2);
    expect(gfx.points[1]).toEqual({ x: 3, y: 4, c: 0x0000ff, a: 0.5 });
    // 2 lines from linelist (trailing 5th vertex ignored) + 2 lines from linestrip
    expect(gfx.lines).toHaveLength(4);
    // 1 triangle from list + 2 from strip + 2 from fan
    expect(gfx.triangles).toHaveLength(5);
  });
});

describe("sprite draw variants and getters", () => {
  test("sprite_get_* returns sprite metadata or -1 / '<undefined>' for missing sprites", () => {
    const { game } = runDraw("", {
      sprites: [makeSprite()],
      create: `
        global.name = sprite_get_name(0)
        global.num = sprite_get_number(0)
        global.w = sprite_get_width(0)
        global.h = sprite_get_height(0)
        global.xo = sprite_get_xoffset(0)
        global.yo = sprite_get_yoffset(0)
        global.bl = sprite_get_bbox_left(0)
        global.br = sprite_get_bbox_right(0)
        global.bt = sprite_get_bbox_top(0)
        global.bb = sprite_get_bbox_bottom(0)
        global.missing_w = sprite_get_width(99)
        global.missing_name = sprite_get_name(99)
      `,
    });
    expect(global(game, "name")).toBe("spr_box");
    expect(global(game, "num")).toBe(2);
    expect(global(game, "w")).toBe(16);
    expect(global(game, "h")).toBe(12);
    expect(global(game, "xo")).toBe(4);
    expect(global(game, "yo")).toBe(3);
    expect(global(game, "bl")).toBe(1);
    expect(global(game, "br")).toBe(14);
    expect(global(game, "bt")).toBe(2);
    expect(global(game, "bb")).toBe(10);
    expect(global(game, "missing_w")).toBe(-1);
    expect(global(game, "missing_name")).toBe("<undefined>");
  });

  test("draw_sprite_part, draw_sprite_part_ext and draw_sprite_general clamp to atlas frame", () => {
    const { gfx } = runDraw(
      `
        draw_sprite_part(0, 0, 2, 3, 6, 4, 10, 20)
        draw_sprite_part_ext(0, 1, 10, 0, 20, 12, 0, 0, 2, 1, c_red, 0.5)
        draw_sprite_general(0, 0, 0, 0, 0, 10, 0, 0, 1, 1, 0, c_white, c_white, c_white, c_white, 1)
      `,
      { sprites: [makeSprite()] },
    );
    // 3rd call has width=0 -> draws nothing
    expect(gfx.quads).toHaveLength(2);
    expect(gfx.quads[0]!.img).toEqual({ page: 0, x: 12, y: 23, w: 6, h: 4 });
    expect([gfx.quads[0]!.x0, gfx.quads[0]!.y0, gfx.quads[0]!.x2, gfx.quads[0]!.y2]).toEqual([10, 20, 16, 24]);
    // 2nd call asks for left=10, width=20 on 16px-wide frame -> clamped to w=6, scaled by xs=2 -> 12px wide
    expect(gfx.quads[1]!.img).toEqual({ page: 0, x: 40, y: 20, w: 6, h: 12 });
    expect([gfx.quads[1]!.x0, gfx.quads[1]!.y0, gfx.quads[1]!.x2, gfx.quads[1]!.y2]).toEqual([0, 0, 12, 12]);
    expect(gfx.quads[1]!.alpha).toBe(0.5);
  });

  test("draw_sprite_stretched and draw_sprite_tiled cover expected areas", () => {
    const spr = makeSprite({ originX: 0, originY: 0, width: 32, height: 24 });
    const { gfx } = runDraw(
      `
        draw_sprite_stretched(0, 0, 5, 6, 64, 48)
        draw_sprite_tiled(0, 0, 0, 0)
      `,
      { sprites: [spr], roomW: 64, roomH: 48 },
    );
    // 1 stretched quad + 2x2 = 4 tiled quads
    expect(gfx.quads).toHaveLength(5);
    expect([gfx.quads[0]!.x0, gfx.quads[0]!.y0, gfx.quads[0]!.x2, gfx.quads[0]!.y2]).toEqual([5, 6, 69, 54]);
  });
});

describe("text metrics, text colour gradients, HSV and texture interpolation", () => {
  test("string_width, string_height and _ext measure single, multiline and wrapped text", () => {
    const { game } = runDraw("", {
      fonts: [makeFont()],
      create: `
        draw_set_font(0)
        global.w1 = string_width("AB")
        global.h1 = string_height("AB")
        global.w2 = string_width("A#WW")
        global.h2 = string_height("A#WW")
        global.w_ext = string_width_ext("AA BB CC", 15, 24)
        global.h_ext = string_height_ext("AA BB CC", 15, 24)
        global.w_empty = string_width("")
        global.h_empty = string_height("")
      `,
    });
    expect(global(game, "w1")).toBe(16);
    expect(global(game, "h1")).toBe(10);
    expect(global(game, "w2")).toBe(24);
    expect(global(game, "h2")).toBe(20);
    // "AA" (16) + " " (8) = 24, "BB" wraps to next line, "CC" wraps to 3rd line -> 3 lines * 15 = 45
    expect(global(game, "w_ext")).toBe(16);
    expect(global(game, "h_ext")).toBe(45);
    expect(global(game, "w_empty")).toBe(0);
    expect(global(game, "h_empty")).toBe(0);
  });

  test("string_width with no font uses the default font", () => {
    const { game } = runDraw("", { create: `global.w = string_width("hi"); global.h = string_height("hi")` });
    expect(global(game, "w")).toBeGreaterThan(0);
    expect(global(game, "h")).toBe(18);
  });

  test("draw_text_color interpolates corner colours across the line", () => {
    const { gfx } = runDraw(
      `
        draw_set_font(0)
        draw_text_color(0, 0, "AB", c_black, c_white, c_white, c_black, 0.5)
      `,
      { fonts: [makeFont()] },
    );
    expect(gfx.quads).toHaveLength(2);
    // First glyph covers [0, 0.5] of line width: left=black (0x000000), right=0x808080 (rounded 127.5 -> 128)
    expect(gfx.quads[0]!.c0).toBe(0x000000);
    expect(gfx.quads[0]!.c1).toBe(0x808080);
    expect(gfx.quads[0]!.alpha).toBe(0.5);
    // Second glyph covers [0.5, 1.0]: left=0x808080, right=white (0xffffff)
    expect(gfx.quads[1]!.c0).toBe(0x808080);
    expect(gfx.quads[1]!.c1).toBe(0xffffff);
  });

  test("color_get_hue, color_get_saturation and color_get_value match GM HSV", () => {
    const { game } = runDraw("", {
      create: `
        global.rh = color_get_hue(c_red); global.rs = color_get_saturation(c_red); global.rv = color_get_value(c_red)
        global.gh = color_get_hue(c_lime); global.gs = color_get_saturation(c_lime); global.gv = color_get_value(c_lime)
        global.bh = color_get_hue(c_blue); global.bs = color_get_saturation(c_blue); global.bv = color_get_value(c_blue)
        global.wh = color_get_hue(c_white); global.ws = color_get_saturation(c_white); global.wv = color_get_value(c_white)
        global.kh = color_get_hue(c_black); global.ks = color_get_saturation(c_black); global.kv = color_get_value(c_black)
      `,
    });
    expect([global(game, "rh"), global(game, "rs"), global(game, "rv")]).toEqual([0, 255, 255]);
    expect([global(game, "gh"), global(game, "gs"), global(game, "gv")]).toEqual([85, 255, 255]);
    expect([global(game, "bh"), global(game, "bs"), global(game, "bv")]).toEqual([170, 255, 255]);
    expect([global(game, "wh"), global(game, "ws"), global(game, "wv")]).toEqual([0, 0, 255]);
    expect([global(game, "kh"), global(game, "ks"), global(game, "kv")]).toEqual([0, 0, 0]);
  });

  test("texture_set_interpolation toggles gfx interpolation", () => {
    const { gfx } = runDraw(`
      texture_set_interpolation(true)
      texture_set_interpolation(false)
    `);
    // Initial start() sets pack.settings.interpolate (false), then draw toggles true, false
    expect(gfx.interpolation).toEqual([false, true, false]);
  });
});
