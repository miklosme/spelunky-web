import { describe, expect, test } from "bun:test";
import { fixturePack, global } from "./fixture.ts";
import { getBakedFont } from "./fonts-data.ts";
import { selectGdiRasterSize } from "./fonts.ts";
import { EV, Game, NotImplemented, NullGfx, type AtlasRect, type PackAction, type PackFont } from "./index.ts";
import { rasterizeFontAtlas } from "./ttf.ts";

class SpyGfx extends NullGfx {
  quadList: { img: AtlasRect | null; x0: number; y0: number; x2: number; y2: number }[] = [];
  createdImages: { id: number; width: number; height: number; rgba: Uint8Array }[] = [];

  override frameBegin(): void {
    super.frameBegin();
    this.quadList = [];
  }

  override quad(
    img: AtlasRect | null = null,
    x0 = 0, y0 = 0, _x1 = 0, _y1 = 0, x2 = 0, y2 = 0,
  ): void {
    super.quad();
    this.quadList.push({ img, x0, y0, x2, y2 });
  }

  override imageCreate(id: number, width: number, height: number, rgba: Uint8Array): void {
    super.imageCreate(id, width, height, rgba);
    this.createdImages.push({ id, width, height, rgba: new Uint8Array(rgba) });
  }
}

function makeBakedSystem32(): PackFont {
  const glyphs: PackFont["glyphs"] = new Array(256).fill(null);
  // Matches decompiled/norrland/dump/fonts/font0.json: System 32 (3x native 16px, h=48, A.adv=24, w=adv+1).
  for (let c = 32; c <= 127; c++) {
    const adv = c === 32 ? 12 : c === 73 ? 12 : 24;
    glyphs[c] = [(c - 32) * 26, 0, adv + 1, 48, adv, 0];
  }
  return {
    name: "font0",
    fontName: "System",
    size: 32,
    bold: false,
    italic: false,
    image: { page: 2, x: 10, y: 20, w: 512, h: 245 },
    rangeStart: 32,
    rangeEnd: 127,
    glyphs,
  };
}

function codeAction(code: string): PackAction {
  return {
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
    args: [code],
    argKinds: [0],
  };
}

describe("Windows GDI raster font scaling & baked font reuse", () => {
  test("selectGdiRasterSize matches empirical GM 6/7 baked font sizes", () => {
    expect(selectGdiRasterSize("System", 12)).toEqual({ face: "system", emPx: 13, cellPx: 16, scale: 1 });
    expect(selectGdiRasterSize("System", 16)).toEqual({ face: "system", emPx: 13, cellPx: 16, scale: 1 });
    expect(selectGdiRasterSize("System", 32)).toEqual({ face: "system", emPx: 13, cellPx: 16, scale: 3 });
    expect(selectGdiRasterSize("System", 40)).toEqual({ face: "system", emPx: 13, cellPx: 16, scale: 4 });

    expect(selectGdiRasterSize("Fixedsys", 8)).toEqual({ face: "fixedsys", emPx: 12, cellPx: 15, scale: 1 });
    expect(selectGdiRasterSize("Fixedsys", 12)).toEqual({ face: "fixedsys", emPx: 12, cellPx: 15, scale: 1 });

    expect(selectGdiRasterSize("Terminal", 6)).toEqual({ face: "terminal", emPx: 8, cellPx: 8, scale: 1 });
    expect(selectGdiRasterSize("Terminal", 10)).toEqual({ face: "terminal", emPx: 12, cellPx: 12, scale: 1 });
    expect(selectGdiRasterSize("Terminal", 36)).toEqual({ face: "terminal", emPx: 16, cellPx: 16, scale: 3 });
    expect(selectGdiRasterSize("Terminal", 48)).toEqual({ face: "terminal", emPx: 16, cellPx: 16, scale: 4 });

    expect(selectGdiRasterSize("Small Fonts", 11)).toEqual({ face: "small fonts", emPx: 7, cellPx: 8, scale: 2 });
    expect(selectGdiRasterSize("Small Fonts", 12)).toEqual({ face: "small fonts", emPx: 8, cellPx: 10, scale: 2 });
    expect(selectGdiRasterSize("Small Fonts", 16)).toEqual({ face: "small fonts", emPx: 7, cellPx: 8, scale: 3 });

    // Outline faces return null so they stay on Liberation stand-ins.
    expect(selectGdiRasterSize("Arial", 12)).toBeNull();
    expect(selectGdiRasterSize("Verdana", 10)).toBeNull();
    expect(selectGdiRasterSize("Courier New", 18)).toBeNull();
  });

  test("font_replace reuses baked System 32 glyphs, scales to 16pt (1x) and 40pt (4x), and uses a 1-bit pixel fallback for 128..255", () => {
    const gfx = new SpyGfx();
    const baked = makeBakedSystem32();
    const dummy1: PackFont = { ...baked, name: "font2", fontName: "Terminal", size: 36 };
    const dummy2: PackFont = { ...baked, name: "font4", fontName: "Small Fonts", size: 16 };
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              font_replace(font0, "System", 32, 0, 0, 0, 255)
              font_replace(font4, "System", 16, 0, 0, 0, 255)
              font_replace(font2, "System", 40, 0, 0, 0, 255)
              draw_set_font(font0); global.h32 = string_height("A"); global.w32 = string_width("A"); global.wAe32 = string_width(chr(196))
              draw_set_font(font4); global.h16 = string_height("A"); global.w16 = string_width("A")
              draw_set_font(font2); global.h40 = string_height("A"); global.w40 = string_width("A")
            `,
            draw: `
              draw_set_font(font0)
              draw_text(0, 0, "A" + chr(196))
            `,
          },
        },
      },
      rooms: { r: { width: 640, height: 480, instances: [["o", 0, 0]] } },
    });
    pack.fonts = [baked, dummy1, dummy2];
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();

    // System 32 -> 3x (h=48, A.adv=24); System 16 -> 1x (h=16, A.adv=8); System 40 -> 4x (h=64, A.adv=32).
    expect(global(g, "h32")).toBe(48);
    expect(global(g, "w32")).toBe(24);
    expect(global(g, "h16")).toBe(16);
    expect(global(g, "w16")).toBe(8);
    expect(global(g, "h40")).toBe(64);
    expect(global(g, "w40")).toBe(32);
    expect(Number(global(g, "wAe32"))).toBeGreaterThan(0);

    // Drawing "A" + "Ä": 'A' comes directly from the pack's baked atlas page 2; 'Ä' comes from the runtime pixel fallback.
    expect(gfx.quadList).toHaveLength(2);
    expect(gfx.quadList[0]!.img!.page).toBe(2);
    expect(gfx.quadList[1]!.img!.page).toBeLessThan(0);

    // Runtime fallback atlas is strictly 1-bit monochrome (only alpha 0 or 255, never smooth AA).
    const fallbackImg = gfx.createdImages[0]!;
    let nonBinary = 0;
    for (let i = 3; i < fallbackImg.rgba.length; i += 4) {
      const a = fallbackImg.rgba[i]!;
      if (a !== 0 && a !== 255) nonBinary++;
    }
    expect(nonBinary).toBe(0);
  });

  test("font_replace within the baked range uploads no extra GPU image", () => {
    const gfx = new SpyGfx();
    const baked = makeBakedSystem32();
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `font_replace(font0, "System", 32, 0, 0, 32, 127)`,
          },
        },
      },
      rooms: { r: { width: 320, height: 240, instances: [["o", 0, 0]] } },
    });
    pack.fonts = [baked];
    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    expect(gfx.createdImages).toHaveLength(0);
  });
});

describe("small-text rasterizer (thin-stem preservation & 1-bit GDI mode)", () => {
  test("Arial 10pt preserves vertical stems on narrow letters and uses 1-bit monochrome alpha", () => {
    const r = rasterizeFontAtlas(getBakedFont("sansRegular"), {
      name: "arial10",
      fontName: "Arial",
      size: 10,
      bold: false,
      italic: false,
      rangeStart: 32,
      rangeEnd: 127,
    });
    // Every alpha pixel at 10pt is strictly 0 or 255.
    for (let i = 3; i < r.rgba.length; i += 4) {
      const a = r.rgba[i]!;
      expect(a === 0 || a === 255).toBe(true);
    }
    // Check that narrow stem glyphs ('i', 'l', 't', 'f', 'r') have continuous vertical ink.
    for (const ch of ["i", "l", "t", "f", "r", "o"]) {
      const g = r.font.glyphs[ch.charCodeAt(0)]!;
      expect(g).not.toBeNull();
      const [gx, gy, gw, gh] = g;
      let litRows = 0;
      for (let y = 0; y < gh; y++) {
        let rowHasInk = false;
        for (let x = 0; x < gw; x++) {
          if (r.rgba[((gy + y) * r.width + (gx + x)) * 4 + 3]! === 255) {
            rowHasInk = true;
            break;
          }
        }
        if (rowHasInk) litRows++;
      }
      expect(litRows).toBeGreaterThanOrEqual(6);
    }
  });
});

describe("unused dialog settings throw NotImplemented", () => {
  test("message_text_charset, message_input_font, and message_input_color throw NotImplemented", () => {
    for (const call of [
      `message_text_charset(0, 1)`,
      `message_input_font("Arial", 10, c_black, 0)`,
      `message_input_color(c_white)`,
    ]) {
      const pack = fixturePack({
        objects: { o: { events: { create: call } } },
        rooms: { r: { instances: [["o", 0, 0]] } },
      });
      const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
      expect(() => g.start()).toThrow(NotImplemented);
    }
  });
});

describe("Game Maker 6/7 error box, error_occurred / error_last, and error scopes", () => {
  test("GmlError with errorDialog=true opens GM error box with Abort and Ignore; Ignore continues, Abort ends", () => {
    const makeErrPack = () =>
      fixturePack({
        objects: {
          o: {
            events: {
              create: `global.steps = 0; global.x = unknown_var_xyz + 1`,
              step: `global.steps += 1`,
            },
          },
        },
        rooms: { r: { width: 640, height: 480, instances: [["o", 0, 0]] } },
      });

    // Ignore path: game continues after clicking Ignore.
    const g1 = new Game(makeErrPack(), { gfx: new SpyGfx(), seed: 1, errorDialog: true });
    g1.start();
    expect(g1.dialogs.isOpen).toBe(true);
    expect(g1.dialogs.active?.kind).toBe("error");
    expect(g1.dialogs.active?.text).toContain("ERROR in");
    expect(g1.dialogs.active?.text).toContain("action number 1");
    expect(g1.dialogs.active?.text).toContain("unknown_var_xyz");
    expect(g1.dialogs.buttons.map((b) => b.label)).toEqual(["Abort", "Ignore"]);
    expect(g1.errorOccurred).toBe(true);
    expect(g1.errorLast).toContain("unknown_var_xyz");

    const ignoreBtn = g1.dialogs.buttons.find((b) => b.action === "ignore")!;
    g1.mouseMove(ignoreBtn.rect.x + 5, ignoreBtn.rect.y + 5);
    g1.mouseDown(1);
    g1.mouseUp(1);
    expect(g1.dialogs.isOpen).toBe(false);
    expect(g1.ended).toBe(false);
    g1.step();
    expect(global(g1, "steps")).toBe(1);

    // Abort path: clicking Abort ends the game.
    let ended = 0;
    const g2 = new Game(makeErrPack(), { gfx: new SpyGfx(), seed: 1, errorDialog: true, onEnd: () => ended++ });
    g2.start();
    const abortBtn = g2.dialogs.buttons.find((b) => b.action === "abort")!;
    g2.mouseMove(abortBtn.rect.x + 5, abortBtn.rect.y + 5);
    g2.mouseDown(1);
    g2.mouseUp(1);
    expect(g2.dialogs.isOpen).toBe(false);
    expect(g2.ended).toBe(true);
    expect(ended).toBe(1);
  });

  test("abortOnError=true shows only Abort button (ERROR in for runtime GML errors, FATAL ERROR in for show_error(true)); displayErrors=false ends silently", () => {
    const pack = fixturePack({
      objects: { o: { events: { create: `global.x = 1 / 0` } } },
      rooms: { r: { width: 640, height: 480, instances: [["o", 0, 0]] } },
    });
    pack.settings.displayErrors = true;
    pack.settings.abortOnError = true;
    const g1 = new Game(pack, { gfx: new SpyGfx(), seed: 1, errorDialog: true });
    g1.start();
    expect(g1.dialogs.isOpen).toBe(true);
    // GM 6/7 runtime GML errors pass abort=false to ShowFormattedError (0x52cb56), then escalate abort in ShowError (0x541405).
    expect(g1.dialogs.active?.text).toContain("ERROR in");
    expect(g1.dialogs.active?.text).not.toContain("FATAL ERROR in");
    expect(g1.dialogs.buttons.map((b) => b.label)).toEqual(["Abort"]);
    g1.keyDown(13);
    expect(g1.ended).toBe(true);

    // show_error(..., true) formats with FATAL ERROR in (0x564534 -> 0x541570).
    const fatalPack = fixturePack({
      objects: { o: { events: { create: `show_error("boom", true)` } } },
      rooms: { r: { width: 640, height: 480, instances: [["o", 0, 0]] } },
    });
    const gf = new Game(fatalPack, { gfx: new SpyGfx(), seed: 1, errorDialog: true });
    gf.start();
    expect(gf.dialogs.isOpen).toBe(true);
    expect(gf.dialogs.active?.text).toContain("FATAL ERROR in");
    expect(gf.dialogs.buttons.map((b) => b.label)).toEqual(["Abort"]);
    gf.keyDown(13);
    expect(gf.ended).toBe(true);

    // displayErrors=false + abortOnError=true ends without opening a dialog.
    pack.settings.displayErrors = false;
    const g2 = new Game(pack, { gfx: new SpyGfx(), seed: 1, errorDialog: true });
    g2.start();
    expect(g2.dialogs.isOpen).toBe(false);
    expect(g2.ended).toBe(true);
    expect(g2.errorOccurred).toBe(true);
  });

  test("per-action recovery: only the failing action is skipped, subsequent actions in the same event still run, and error_occurred/error_last are writable", () => {
    const pack = fixturePack({
      objects: { o: { events: { create: `` } } },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    pack.objects[0]!.events = [
      {
        type: EV.CREATE,
        subtype: 0,
        actions: [
          codeAction(`global.a1_before = 1; global.bad = 1 / 0; global.a1_after = 1`),
          codeAction(`
            global.a2_ran = 1
            global.seen_occ = error_occurred
            global.seen_last = error_last
            error_occurred = false
            error_last = ""
            global.cleared_occ = error_occurred
            global.cleared_last = error_last
          `),
        ],
      },
    ];
    pack.settings.displayErrors = false;
    pack.settings.abortOnError = false;
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    expect(global(g, "a1_before")).toBe(1);
    expect(g.globals["a1_after"]).toBeUndefined();
    expect(global(g, "a2_ran")).toBe(1);
    expect(global(g, "seen_occ")).toBe(1);
    expect(String(global(g, "seen_last"))).toContain("action number 1");
    expect(global(g, "cleared_occ")).toBe(0);
    expect(global(g, "cleared_last")).toBe("");
  });

  test("error settings apply to room creation code, instance creation code, and timeline moments", () => {
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `timeline_index = tl0; timeline_position = 0; timeline_speed = 1`,
          },
        },
      },
      rooms: {
        r: {
          creationCode: `global.room_before = 1; global.rerr = 1 / 0; global.room_after = 1`,
          instances: [["o", 0, 0]],
        },
      },
    });
    pack.rooms[0]!.instances[0]!.creationCode = `global.inst_before = 1; global.ierr = 1 / 0; global.inst_after = 1`;
    pack.timelines = [
      {
        name: "tl0",
        moments: [
          {
            step: 0,
            actions: [
              codeAction(`global.tl_before = 1; global.terr = 1 / 0; global.tl_after = 1`),
              codeAction(`global.tl_action2 = 1`),
            ],
          },
        ],
      },
    ];
    pack.settings.displayErrors = false;
    pack.settings.abortOnError = false;
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    expect(global(g, "inst_before")).toBe(1);
    expect(g.globals["inst_after"]).toBeUndefined();
    expect(global(g, "room_before")).toBe(1);
    expect(g.globals["room_after"]).toBeUndefined();
    expect(g.errorLast).toContain("creation code of room r");

    g.step();
    expect(global(g, "tl_before")).toBe(1);
    expect(g.globals["tl_after"]).toBeUndefined();
    expect(global(g, "tl_action2")).toBe(1);
    expect(g.errorLast).toContain("time line tl0");

    // NotImplemented still throws even with errorDialog=true and displayErrors=false.
    const packGap = fixturePack({
      objects: { o: { events: { create: `highscore_show(1)` } } },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    packGap.settings.displayErrors = false;
    packGap.settings.abortOnError = false;
    expect(() => new Game(packGap, { gfx: new NullGfx(), seed: 1, errorDialog: true }).start()).toThrow(NotImplemented);
  });
});
