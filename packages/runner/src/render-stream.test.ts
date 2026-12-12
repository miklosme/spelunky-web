import { describe, expect, test } from "bun:test";
import { fixturePack, global } from "./fixture.ts";
import { Game, NullGfx } from "./index.ts";

class SpyGfx extends NullGfx {
  readonly log: string[] = [];

  override screenRefresh(): void {
    super.screenRefresh();
    this.log.push(`refresh(target=${this.surfaceTarget})`);
  }
  override surfaceSetTarget(id: number): void {
    super.surfaceSetTarget(id);
    this.log.push(`setTarget(${id})`);
  }
  override surfaceResetTarget(): void {
    super.surfaceResetTarget();
    this.log.push("resetTarget");
  }
  override surfaceGetPixel(id: number, x: number, y: number): number {
    this.log.push(`getPixel(${id},${x},${y})`);
    return super.surfaceGetPixel(id, x, y);
  }
}

describe("render-stream runner semantics", () => {
  test("screen_redraw into a surface does not call screenRefresh", () => {
    const gfx = new SpyGfx();
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              set_automatic_draw(false)
              s = surface_create(160, 120)
              surface_set_target(s)
              screen_redraw()
              surface_reset_target()
              screen_redraw()
            `,
          },
        },
      },
      rooms: { r: { width: 320, height: 240, instances: [["o", 0, 0]] } },
    });
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    expect(gfx.refreshes).toBe(1);
    expect(gfx.log).toEqual(["setTarget(0)", "resetTarget", "refresh(target=null)"]);
  });

  test("surface_getpixel clamps negative x and y to 0", () => {
    const gfx = new SpyGfx();
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              s = surface_create(16, 16)
              surface_set_target(s)
              draw_clear(c_red)
              surface_reset_target()
              global.a = surface_getpixel(s, -5, -3)
              global.b = surface_getpixel(s, -1, 4)
              global.c = surface_getpixel(s, 4, -2)
              global.d = surface_getpixel(s, 16, 0)
              global.e = surface_getpixel(s, 0, 16)
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    expect(global(g, "a")).toBe(0x0000ff);
    expect(global(g, "b")).toBe(0x0000ff);
    expect(global(g, "c")).toBe(0x0000ff);
    expect(global(g, "d")).toBe(0);
    expect(global(g, "e")).toBe(0);
    expect(gfx.log).toEqual([
      "setTarget(0)",
      "resetTarget",
      "getPixel(0,0,0)",
      "getPixel(0,0,4)",
      "getPixel(0,4,0)",
    ]);
  });

  test("NullGfx implements screenRead, imageCreate, imageFree, and setWindowColor", () => {
    const gfx = new NullGfx();
    const bytes = gfx.screenRead(0, 0, 4, 3);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.length).toBe(4 * 3 * 4);
    expect(bytes.every((b) => b === 0)).toBe(true);

    const img = new Uint8Array(16);
    gfx.imageCreate(0, 2, 2, img);
    expect(gfx.images.get(0)).toEqual({ width: 2, height: 2, rgba: img });
    gfx.imageFree(0);
    expect(gfx.images.has(0)).toBe(false);

    gfx.setWindowColor(0x123456);
    expect(gfx.windowColor).toBe(0x123456);
  });
});
