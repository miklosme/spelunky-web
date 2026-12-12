import { describe, expect, test } from "bun:test";
import { encodePng } from "../../pack/src/png.ts";
import { fixturePack, global as gval } from "./fixture.ts";
import { Game, NullGfx, type AtlasRect } from "./index.ts";
import { decodeBmp, decodePng, encodeBmp24 } from "./sprites.ts";

/** Recording renderer with a writable software framebuffer for `screenRead`. */
class FramebufferGfx extends NullGfx {
  readonly fb: Uint8Array;
  readonly createdImages = new Map<number, { width: number; height: number; rgba: Uint8Array }>();
  readonly freedImages: number[] = [];
  readonly drawnQuads: { img: AtlasRect | null; x0: number; y0: number }[] = [];

  constructor(
    readonly fbWidth = 64,
    readonly fbHeight = 64,
  ) {
    super();
    this.fb = new Uint8Array(fbWidth * fbHeight * 4);
  }

  fillRect(x0: number, y0: number, w: number, h: number, r: number, g: number, b: number, a = 255): void {
    for (let y = y0; y < y0 + h; y++) {
      if (y < 0 || y >= this.fbHeight) continue;
      for (let x = x0; x < x0 + w; x++) {
        if (x < 0 || x >= this.fbWidth) continue;
        const p = (y * this.fbWidth + x) * 4;
        this.fb[p] = r;
        this.fb[p + 1] = g;
        this.fb[p + 2] = b;
        this.fb[p + 3] = a;
      }
    }
  }

  override screenRead(x: number, y: number, w: number, h: number): Uint8Array {
    const out = new Uint8Array(Math.max(0, w) * Math.max(0, h) * 4);
    for (let row = 0; row < h; row++) {
      const sy = y + row;
      if (sy < 0 || sy >= this.fbHeight) continue;
      for (let col = 0; col < w; col++) {
        const sx = x + col;
        if (sx < 0 || sx >= this.fbWidth) continue;
        const s = (sy * this.fbWidth + sx) * 4;
        const d = (row * w + col) * 4;
        out[d] = this.fb[s]!;
        out[d + 1] = this.fb[s + 1]!;
        out[d + 2] = this.fb[s + 2]!;
        out[d + 3] = this.fb[s + 3]!;
      }
    }
    return out;
  }

  override imageCreate(id: number, width: number, height: number, rgba: Uint8Array): void {
    super.imageCreate(id, width, height, rgba);
    this.createdImages.set(id, { width, height, rgba: new Uint8Array(rgba) });
  }

  override imageFree(id: number): void {
    super.imageFree(id);
    this.freedImages.push(id);
    this.createdImages.delete(id);
  }

  override quad(img: AtlasRect | null = null, x0 = 0, y0 = 0): void {
    super.quad();
    this.drawnQuads.push({ img, x0, y0 });
  }
}

describe("dynamic sprites and screen capture", () => {
  test("sprite_create_from_screen handles GM 6/7 10-arg form, corner transparency, bbox, origin, and drawing", () => {
    const gfx = new FramebufferGfx(32, 32);
    // Fill 10x10 region with grey background (128,128,128), then draw a 4x4 red square at (3,2)-(6,5).
    gfx.fillRect(0, 0, 10, 10, 128, 128, 128, 255);
    gfx.fillRect(3, 2, 4, 4, 255, 0, 0, 255);

    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              global.spr = sprite_create_from_screen(0, 0, 10, 10, 1, 1, 0, 1, 5, 4)
              global.exists = sprite_exists(global.spr)
              global.w = sprite_get_width(global.spr)
              global.h = sprite_get_height(global.spr)
              global.n = sprite_get_number(global.spr)
              global.ox = sprite_get_xoffset(global.spr)
              global.oy = sprite_get_yoffset(global.spr)
              global.bl = sprite_get_bbox_left(global.spr)
              global.br = sprite_get_bbox_right(global.spr)
              global.bt = sprite_get_bbox_top(global.spr)
              global.bb = sprite_get_bbox_bottom(global.spr)
            `,
            draw: `draw_sprite(global.spr, 0, 20, 30)`,
          },
        },
      },
      rooms: { r: { width: 32, height: 32, instances: [["o", 0, 0]] } },
    });

    const g = new Game(pack, { gfx, seed: 1 });
    g.start();

    expect(gval(g, "exists")).toBe(1);
    expect(gval(g, "w")).toBe(10);
    expect(gval(g, "h")).toBe(10);
    expect(gval(g, "n")).toBe(1);
    expect(gval(g, "ox")).toBe(5);
    expect(gval(g, "oy")).toBe(4);
    expect(gval(g, "bl")).toBe(3);
    expect(gval(g, "br")).toBe(6);
    expect(gval(g, "bt")).toBe(2);
    expect(gval(g, "bb")).toBe(5);

    // Uploaded image should have transparent corner pixels and opaque red interior.
    const uploaded = gfx.createdImages.get(0);
    expect(uploaded).toBeDefined();
    expect(uploaded!.rgba[3]).toBe(0); // (0,0) matches bottom-left grey -> transparent
    expect(uploaded!.rgba[(2 * 10 + 3) * 4 + 3]).toBe(255); // (3,2) red -> opaque
    expect(uploaded!.rgba[(2 * 10 + 3) * 4]).toBe(255);
    // Transparent neighbor of (3,2) at (2,2) gets RGB bleed from (3,2) while staying alpha=0.
    expect(uploaded!.rgba[(2 * 10 + 2) * 4]).toBe(255);
    expect(uploaded!.rgba[(2 * 10 + 2) * 4 + 3]).toBe(0);

    // Drawn quad references runtime image page -1 - 0 = -1 at (20-5, 30-4) = (15, 26).
    const q = gfx.drawnQuads.find((d) => d.img && d.img.page === -1);
    expect(q).toBeDefined();
    expect(q!.x0).toBe(15);
    expect(q!.y0).toBe(26);
  });

  test("sprite_create_from_screen smooth=1 softens edge alpha and precise=1 uses per-pixel collision", () => {
    const gfx = new FramebufferGfx(16, 16);
    // Background black, L-shape white pixels: (2,2), (2,3), (3,3) -> (3,2) is transparent inside bbox!
    gfx.fillRect(0, 0, 8, 8, 0, 0, 0, 255);
    gfx.fillRect(2, 2, 1, 1, 255, 255, 255, 255);
    gfx.fillRect(2, 3, 2, 1, 255, 255, 255, 255);

    const pack = fixturePack({
      objects: {
        target: {
          events: {
            create: `
              sprite_index = sprite_create_from_screen(0, 0, 8, 8, 1, 1, 1, 1, 0, 0)
              global.hit_solid = position_meeting(x + 2, y + 2, id)
              global.hit_hole = position_meeting(x + 3, y + 2, id)
              sprite_set_offset(sprite_index, 2, 2)
              global.shifted_hit = position_meeting(x, y, id)
            `,
          },
        },
      },
      rooms: { r: { width: 16, height: 16, instances: [["target", 4, 4]] } },
    });

    const g = new Game(pack, { gfx, seed: 1 });
    g.start();

    expect(gval(g, "hit_solid")).toBe(1);
    expect(gval(g, "hit_hole")).toBe(0);
    expect(gval(g, "shifted_hit")).toBe(1);
    // Pixel (2,2) has 6 transparent neighbors in 3x3 -> alpha = 255 - 6*32 = 63.
    const uploaded = gfx.createdImages.get(0)!;
    expect(uploaded.rgba[(2 * 8 + 2) * 4 + 3]).toBe(255 - 6 * 32);
  });

  test("sprite_add_from_screen (GM 6/7 5-arg) inherits transparency, appends frame, and merges bbox", () => {
    const gfx = new FramebufferGfx(32, 32);
    gfx.fillRect(0, 0, 12, 12, 10, 20, 30, 255);
    gfx.fillRect(1, 1, 2, 2, 200, 100, 50, 255); // frame 0 bbox: 1..2, 1..2

    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              global.step = 0
              global.spr = sprite_create_from_screen(0, 0, 12, 12, 1, 1, 0, 1, 0, 0)
            `,
            step: `
              if (global.step == 0) {
                sprite_add_from_screen(global.spr, 0, 0, 12, 12)
                global.n = sprite_get_number(global.spr)
                global.bl = sprite_get_bbox_left(global.spr)
                global.br = sprite_get_bbox_right(global.spr)
                global.bt = sprite_get_bbox_top(global.spr)
                global.bb = sprite_get_bbox_bottom(global.spr)
                global.step = 1
              }
            `,
          },
        },
      },
      rooms: { r: { width: 32, height: 32, instances: [["o", 0, 0]] } },
    });

    const g = new Game(pack, { gfx, seed: 1 });
    g.start();

    // Update framebuffer for frame 1: pixel at (8,9)
    gfx.fillRect(0, 0, 12, 12, 10, 20, 30, 255);
    gfx.fillRect(8, 9, 1, 1, 0, 255, 0, 255);
    g.step();

    expect(gval(g, "n")).toBe(2);
    expect(gval(g, "bl")).toBe(1);
    expect(gval(g, "br")).toBe(8);
    expect(gval(g, "bt")).toBe(1);
    expect(gval(g, "bb")).toBe(9);
    expect(gfx.createdImages.size).toBe(2);
  });

  test("screen_save, screen_save_part, sprite_add, and sprite_replace round-trip BMP files through FileSystem", () => {
    const gfx = new FramebufferGfx(20, 10);
    gfx.fillRect(0, 0, 20, 10, 10, 20, 30, 255);
    gfx.fillRect(5, 3, 2, 2, 0xaa, 0xbb, 0xcc, 255);

    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              screen_save("pause.bmp")
              global.saved = file_exists("pause.bmp")
              global.s1 = sprite_add(working_directory + "\\pause.bmp", 0, 0, 0, 0, 1, 10, 5)
              global.w1 = sprite_get_width(global.s1)
              global.h1 = sprite_get_height(global.s1)
              global.ox1 = sprite_get_xoffset(global.s1)
              global.oy1 = sprite_get_yoffset(global.s1)

              // Strip split: 20px wide image with imgnumb=2 -> two 10x10 frames
              global.strip = sprite_add("pause.bmp", 2, 0, 0, 0, 1, 0, 0)
              global.strip_w = sprite_get_width(global.strip)
              global.strip_n = sprite_get_number(global.strip)

              // screen_save_part + sprite_replace
              screen_save_part("part.bmp", 5, 3, 4, 4)
              global.rep = sprite_replace(global.s1, "part.bmp", 1, 0, 0, 0, 1, 1, 2)
              global.w2 = sprite_get_width(global.s1)
              global.h2 = sprite_get_height(global.s1)
              global.ox2 = sprite_get_xoffset(global.s1)

              // Missing file returns -1
              global.missing = sprite_add("does_not_exist.bmp", 1, 0, 0, 0, 1, 0, 0)
            `,
          },
        },
      },
      rooms: { r: { width: 20, height: 10, instances: [["o", 0, 0]] } },
    });

    const g = new Game(pack, { gfx, seed: 1 });
    g.start();

    expect(gval(g, "saved")).toBe(1);
    expect(gval(g, "w1")).toBe(20);
    expect(gval(g, "h1")).toBe(10);
    expect(gval(g, "ox1")).toBe(10);
    expect(gval(g, "oy1")).toBe(5);
    expect(gval(g, "strip_w")).toBe(10);
    expect(gval(g, "strip_n")).toBe(2);
    expect(gval(g, "rep")).toBe(0);
    expect(gval(g, "w2")).toBe(4);
    expect(gval(g, "h2")).toBe(4);
    expect(gval(g, "ox2")).toBe(1);
    expect(gval(g, "missing")).toBe(-1);

    // Replaced s1's original image (id 0) was freed, and its new frame has pixel (0,0) = (0xaa, 0xbb, 0xcc).
    expect(gfx.freedImages).toContain(0);
    const s1 = g.sprites.get(gval(g, "s1") as number)!;
    const imgId = -1 - s1.frames[0]!.page;
    const px = gfx.createdImages.get(imgId)!.rgba;
    expect([px[0], px[1], px[2], px[3]]).toEqual([0xaa, 0xbb, 0xcc, 255]);
  });

  test("BMP and PNG codecs round-trip exact RGBA pixels", () => {
    const w = 5;
    const h = 3;
    const rgba = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = (i * 17) & 255;
      rgba[i * 4 + 1] = (i * 37) & 255;
      rgba[i * 4 + 2] = (i * 59) & 255;
      rgba[i * 4 + 3] = 255;
    }

    const bmpDecoded = decodeBmp(encodeBmp24(w, h, rgba));
    expect(bmpDecoded).not.toBeNull();
    expect(bmpDecoded!.width).toBe(w);
    expect(bmpDecoded!.height).toBe(h);
    expect(Array.from(bmpDecoded!.rgba)).toEqual(Array.from(rgba));

    // PNG with alpha
    rgba[3] = 0;
    rgba[7] = 128;
    const pngBytes = encodePng({ width: w, height: h, data: rgba });
    const pngDecoded = decodePng(pngBytes);
    expect(pngDecoded).not.toBeNull();
    expect(pngDecoded!.width).toBe(w);
    expect(pngDecoded!.height).toBe(h);
    expect(Array.from(pngDecoded!.rgba)).toEqual(Array.from(rgba));
  });

  test("sprite_duplicate, sprite_assign, sprite_merge, sprite_delete, and game_restart isolation", () => {
    const gfx = new FramebufferGfx(16, 16);
    gfx.fillRect(0, 0, 8, 8, 255, 0, 0, 255);

    const pack = fixturePack({
      sprites: [
        {
          name: "sprBase",
          width: 16,
          height: 16,
          originX: 2,
          originY: 3,
          bbox: { left: 0, right: 15, top: 0, bottom: 15 },
          precise: false,
          frames: [{ page: 0, x: 0, y: 0, w: 16, h: 16 }],
          masks: [],
        },
      ],
      objects: {
        o: {
          events: {
            step: `
              if (variable_global_exists("did_mutate")) exit
              global.did_mutate = 1
              global.s1 = sprite_create_from_screen(0, 0, 8, 8, 0, 0, 0, 1, 1, 1)
              global.s2 = sprite_duplicate(global.s1)
              sprite_merge(global.s2, global.s1)
              global.s2_n = sprite_get_number(global.s2)
              sprite_delete(global.s1)
              global.s1_exists = sprite_exists(global.s1)
              global.s2_exists = sprite_exists(global.s2)
              sprite_set_offset(sprBase, 9, 9)
              global.base_ox = sprite_get_xoffset(sprBase)
              sprite_assign(sprBase, global.s2)
              global.base_w = sprite_get_width(sprBase)
            `,
          },
        },
      },
      rooms: { r: { width: 16, height: 16, instances: [["o", 0, 0]] } },
    });

    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    g.step();

    expect(gval(g, "s2_n")).toBe(2);
    expect(gval(g, "s1_exists")).toBe(0);
    expect(gval(g, "s2_exists")).toBe(1);
    expect(gval(g, "base_ox")).toBe(9);
    expect(gval(g, "base_w")).toBe(8);

    // Pack was never mutated!
    expect(pack.sprites[0]!.originX).toBe(2);
    expect(pack.sprites[0]!.width).toBe(16);
    expect(pack.sprites.length).toBe(1);

    // GM 6/7/8 keeps dynamic sprites across game_restart() (OpenGMK game.rs:1838-1852).
    g.requestRestart();
    g.step();
    expect(g.sprites.get(0)!.width).toBe(8);
    expect(g.sprites.exists(2)).toBe(true);

    // A fresh Game sharing the same pack sees the untouched original pack sprites.
    const g2 = new Game(pack, { gfx: new FramebufferGfx(16, 16), seed: 1 });
    expect(g2.sprites.get(0)!.originX).toBe(2);
    expect(g2.sprites.get(0)!.width).toBe(16);
    expect(g2.sprites.exists(1)).toBe(false);
  });

  test("draw_getpixel reads BGR pixel from screen via screenRead", () => {
    const gfx = new FramebufferGfx(16, 16);
    gfx.fillRect(4, 5, 1, 1, 0x12, 0x34, 0x56, 255); // BGR = 0x563412

    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `global.col = draw_getpixel(4, 5)`,
          },
        },
      },
      rooms: { r: { width: 16, height: 16, instances: [["o", 0, 0]] } },
    });

    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    expect(gval(g, "col")).toBe(0x563412);
  });
});
