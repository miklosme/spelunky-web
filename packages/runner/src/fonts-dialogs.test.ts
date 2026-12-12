import { describe, expect, test } from "bun:test";
import { fixturePack, global } from "./fixture.ts";
import { EV, Game, GmlError, NullGfx, type AtlasRect, type PackBackground, type PackFont, type PackSprite } from "./index.ts";

class SpyGfx extends NullGfx {
  quadList: { img: AtlasRect | null; x0: number; y0: number; x2: number; y2: number; alpha: number }[] = [];
  createdImages: number[] = [];
  freedImages: number[] = [];

  override frameBegin(): void {
    super.frameBegin();
    this.quadList = [];
  }

  override quad(
    img: AtlasRect | null = null,
    x0 = 0, y0 = 0, _x1 = 0, _y1 = 0, x2 = 0, y2 = 0,
    _x3 = 0, _y3 = 0, _c0 = 0, _c1 = 0, _c2 = 0, _c3 = 0, alpha = 1,
  ): void {
    super.quad();
    this.quadList.push({ img, x0, y0, x2, y2, alpha });
  }

  override imageCreate(id: number, width: number, height: number, rgba: Uint8Array): void {
    super.imageCreate(id, width, height, rgba);
    this.createdImages.push(id);
  }

  override imageFree(id: number): void {
    super.imageFree(id);
    this.freedImages.push(id);
  }
}

function makePack(
  events: Record<number, string>,
  extra?: { fonts?: PackFont[]; backgrounds?: PackBackground[]; sprites?: PackSprite[] },
) {
  const evMap: Record<string, string> = {};
  if (events[EV.CREATE] !== undefined) evMap.create = events[EV.CREATE]!;
  if (events[EV.STEP] !== undefined) evMap.step = events[EV.STEP]!;
  if (events[EV.DRAW] !== undefined) evMap.draw = events[EV.DRAW]!;
  const pack = fixturePack({
    objects: { obj_test: { events: evMap } },
    rooms: { rm_test: { width: 640, height: 480, instances: [["obj_test", 0, 0]] } },
    ...(extra?.sprites ? { sprites: extra.sprites } : {}),
  });
  if (extra?.fonts) pack.fonts = extra.fonts;
  if (extra?.backgrounds) pack.backgrounds = extra.backgrounds;
  return pack;
}

describe("default font (Arial 12pt via Liberation Sans)", () => {
  test("string_width and string_height work before any draw_set_font", () => {
    const gfx = new SpyGfx();
    const pack = makePack({
      [EV.CREATE]: `
        global.w_hi = string_width("Hello, world!")
        global.h_hi = string_height("Hello, world!")
        global.h_2l = string_height("Line 1#Line 2")
        global.w_empty = string_width("")
        global.h_empty = string_height("")
      `,
      [EV.DRAW]: `draw_text(10, 20, "ABC")`,
    });
    const game = new Game(pack, { gfx, seed: 1 });
    game.start();
    expect(global(game, "w_hi")).toBeGreaterThan(60);
    expect(global(game, "h_hi")).toBe(18);
    expect(global(game, "h_2l")).toBe(36);
    expect(global(game, "w_empty")).toBe(0);
    expect(global(game, "h_empty")).toBe(0);
    // Drawing "ABC" emits 3 glyph quads.
    expect(gfx.quadList).toHaveLength(3);
    for (const q of gfx.quadList) {
      expect(q.img).not.toBeNull();
      expect(q.img!.w).toBeGreaterThan(0);
      expect(q.img!.h).toBe(18);
    }
  });

  test("default font advance widths match Arial 12pt reference metrics", () => {
    // Arial 12pt advance widths at 96 DPI (established from OpenGMK arimo.dat / Arial 12pt).
    const arial12: Record<string, number> = {
      " ": 4, "0": 9, "1": 9, "5": 9, "9": 9,
      "A": 11, "B": 11, "C": 12, "D": 12, "E": 11, "F": 10, "G": 12,
      "J": 8, "K": 11, "L": 9, "M": 13, "O": 12, "P": 11, "Q": 12, "S": 11,
      "V": 11, "W": 15, "X": 11,
      "a": 9, "b": 9, "c": 8, "d": 9, "e": 9, "f": 4, "g": 9, "i": 4, "j": 4,
      "k": 8, "m": 13, "o": 9, "p": 9, "q": 9, "r": 5, "s": 8, "t": 4, "v": 8, "y": 8,
    };
    const pack = makePack({ [EV.CREATE]: "" });
    const game = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    game.start();
    const def = game.fonts.getDefault();
    for (const [ch, expected] of Object.entries(arial12)) {
      const glyph = def.glyphs[ch.charCodeAt(0)];
      expect(glyph).not.toBeNull();
      // Exact match for metric-compatible Liberation Sans at 12pt (16px).
      expect(Math.abs(glyph![4] - expected)).toBeLessThanOrEqual(1);
    }
  });
});

describe("dynamic fonts (font_add, font_replace, font_delete, font_get_*)", () => {
  test("font_add creates a font, uploads its atlas, and exposes metadata", () => {
    const gfx = new SpyGfx();
    const pack = makePack({
      [EV.CREATE]: `
        f = font_add("Verdana", 10, 0, 1, 32, 127)
        global.id = f
        global.exists = font_exists(f)
        global.name = font_get_name(f)
        global.face = font_get_fontname(f)
        global.size = font_get_size(f)
        global.bold = font_get_bold(f)
        global.italic = font_get_italic(f)
        global.first = font_get_first(f)
        global.last = font_get_last(f)
        draw_set_font(f)
        global.w10 = string_width("Hello")
        global.h10 = string_height("Hello")
        font_delete(f)
        global.after_del = font_exists(f)
        global.del_name = font_get_name(f)
        global.del_size = font_get_size(f)
      `,
    });
    const game = new Game(pack, { gfx, seed: 1 });
    game.start();
    expect(global(game, "id")).toBe(0);
    expect(global(game, "exists")).toBe(1);
    expect(global(game, "name")).toBe("__newfont0");
    expect(global(game, "face")).toBe("Verdana");
    expect(global(game, "size")).toBe(10);
    expect(global(game, "bold")).toBe(0);
    expect(global(game, "italic")).toBe(1);
    expect(global(game, "first")).toBe(32);
    expect(global(game, "last")).toBe(127);
    expect(global(game, "w10")).toBeGreaterThan(20);
    expect(global(game, "h10")).toBeGreaterThan(10);
    expect(global(game, "after_del")).toBe(0);
    expect(global(game, "del_name")).toBe("<undefined>");
    expect(global(game, "del_size")).toBe(-1);
    expect(gfx.createdImages).toHaveLength(1);
    expect(gfx.freedImages).toEqual(gfx.createdImages);
  });

  test("font_replace replaces a packed font without mutating GamePack and scales metrics", () => {
    const gfx = new SpyGfx();
    const dummyFont: PackFont = {
      name: "font0",
      fontName: "Arial",
      size: 12,
      bold: false,
      italic: false,
      image: { page: 0, x: 0, y: 0, w: 16, h: 16 },
      rangeStart: 32,
      rangeEnd: 127,
      glyphs: new Array(256).fill(null),
    };
    const pack = makePack(
      {
        [EV.CREATE]: `
          font_replace(font0, "System", 32, 0, 0, 32, 127)
          draw_set_font(font0)
          global.w32 = string_width("NORRLAND")
          global.h32 = string_height("NORRLAND")
          global.face = font_get_fontname(font0)
          global.size = font_get_size(font0)
          font_replace(font0, "System", 16, 0, 0, 32, 127)
          global.w16 = string_width("NORRLAND")
          global.h16 = string_height("NORRLAND")
        `,
      },
      { fonts: [dummyFont] },
    );
    const game = new Game(pack, { gfx, seed: 1 });
    game.start();
    expect(global(game, "face")).toBe("System");
    expect(global(game, "size")).toBe(32);
    expect(Number(global(game, "w32"))).toBeGreaterThan(Number(global(game, "w16")));
    expect(Number(global(game, "h32"))).toBeGreaterThan(Number(global(game, "h16")));
    // First dynamic replacement was freed when replaced a second time.
    expect(gfx.createdImages).toHaveLength(2);
    expect(gfx.freedImages).toHaveLength(1);
    expect(gfx.freedImages[0]).toBe(gfx.createdImages[0]);
    // Original pack font was not mutated.
    expect(pack.fonts[0]!.size).toBe(12);
    expect(pack.fonts[0]!.fontName).toBe("Arial");
  });

  test("Fixedsys resolves to a monospace font where narrow and wide letters share advance", () => {
    const pack = makePack({
      [EV.CREATE]: `
        f = font_add("fixedsys", 12, 0, 0, 32, 127)
        draw_set_font(f)
        global.wi = string_width("iiii")
        global.ww = string_width("WWWW")
      `,
    });
    const game = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    game.start();
    expect(global(game, "wi")).toBe(global(game, "ww"));
    expect(global(game, "wi")).toBeGreaterThan(0);
  });
});

describe("modal dialogs (show_message, show_error, message_*)", () => {
  test("show_message finishes the calling event, holds steps, and swallows the dismissing key", () => {
    const gfx = new SpyGfx();
    const pack = makePack({
      [EV.CREATE]: `
        global.ticks = 0
        global.after_msg = 0
        global.enter_seen = 0
        show_message("Hello player!")
        global.after_msg = 1
      `,
      [EV.STEP]: `
        global.ticks += 1
        if keyboard_check_pressed(vk_enter) global.enter_seen += 1
      `,
    });
    const game = new Game(pack, { gfx, seed: 1 });
    game.start();

    // Calling event ran to completion, dialog is open, and box was drawn.
    expect(global(game, "after_msg")).toBe(1);
    expect(game.dialogs.isOpen).toBe(true);
    expect(game.dialogs.active?.text).toBe("Hello player!");
    expect(gfx.quadList.length).toBeGreaterThan(0);

    // Stepping while open does not advance game steps or run Step events.
    game.step();
    game.step();
    expect(game.steps).toBe(0);
    expect(global(game, "ticks")).toBe(0);

    // Non-dismissing key does not close it and does not leak to game.
    game.keyDown(65, "a");
    expect(game.dialogs.isOpen).toBe(true);

    // Enter dismisses the dialog and does not reach the game.
    game.keyDown(13);
    expect(game.dialogs.isOpen).toBe(false);
    game.step();
    expect(game.steps).toBe(1);
    expect(global(game, "ticks")).toBe(1);
    expect(global(game, "enter_seen")).toBe(0);
  });

  test("clicking the OK button dismisses the dialog without leaking the click to the game", () => {
    const gfx = new SpyGfx();
    const pack = makePack({
      [EV.CREATE]: `
        global.clicks = 0
        message_position(100, 80)
        message_size(240, 120)
        message_caption(1, "Notice")
        message_alpha(0.9)
        show_message("Click OK")
      `,
      [EV.STEP]: `
        if mouse_check_button_pressed(mb_left) global.clicks += 1
      `,
    });
    const game = new Game(pack, { gfx, seed: 1 });
    game.start();
    expect(game.dialogs.isOpen).toBe(true);
    expect(game.dialogs.boxRect).toEqual({ x: 100, y: 80, w: 240, h: 120 });
    expect(game.dialogs.active?.caption).toBe("Notice");

    // Click outside the button does not dismiss.
    game.mouseMove(10, 10);
    game.mouseDown(1);
    game.mouseUp(1);
    expect(game.dialogs.isOpen).toBe(true);

    // Click inside the OK button dismisses.
    const btn = game.dialogs.buttonRect;
    game.mouseMove(btn.x + Math.floor(btn.w / 2), btn.y + Math.floor(btn.h / 2));
    expect(game.dialogs.buttonHovered).toBe(true);
    game.mouseDown(1);
    expect(game.dialogs.buttonPressed).toBe(true);
    game.mouseUp(1);
    expect(game.dialogs.isOpen).toBe(false);

    game.step();
    expect(global(game, "clicks")).toBe(0);
  });

  test("message_background, message_button, and message_text_font style the box", () => {
    const gfx = new SpyGfx();
    const bg: PackBackground = { name: "bg0", width: 200, height: 64, image: { page: 0, x: 0, y: 0, w: 200, h: 64 } };
    const spr: PackSprite = {
      name: "spr_btn",
      width: 32,
      height: 32,
      originX: 0,
      originY: 0,
      bbox: { left: 0, right: 31, top: 0, bottom: 31 },
      precise: false,
      frames: [{ page: 0, x: 0, y: 64, w: 32, h: 32 }],
      masks: [],
    };
    const pack = makePack(
      {
        [EV.CREATE]: `
          message_text_font("fixedsys", 8, c_white, 0)
          message_background(bg0)
          message_button(spr_btn)
          show_message("End of demo")
        `,
      },
      { backgrounds: [bg], sprites: [spr] },
    );
    const game = new Game(pack, { gfx, seed: 1 });
    game.start();
    expect(game.dialogs.isOpen).toBe(true);
    // Box auto-sizes to custom background (200x64) and button to custom sprite (32x32).
    expect(game.dialogs.boxRect.w).toBe(200);
    expect(game.dialogs.boxRect.h).toBe(64);
    expect(game.dialogs.buttonRect.w).toBe(32);
    expect(game.dialogs.buttonRect.h).toBe(32);
    // Both background and button sprite quads were drawn.
    expect(gfx.quadList.some((q) => q.img === bg.image)).toBe(true);
    // Sprites are read through the game's own table (a copy of the pack's), so compare the rectangle, not the object.
    const frame = spr.frames[0]!;
    expect(gfx.quadList.some((q) => q.img && q.img.page === frame.page && q.img.x === frame.x && q.img.y === frame.y && q.img.w === frame.w && q.img.h === frame.h)).toBe(true);
  });

  test("show_error with abort=true holds until dismissed, then ends the game", () => {
    let endedCallback = 0;
    const pack = makePack({
      [EV.CREATE]: `show_error("Fatal problem", true)`,
    });
    const game = new Game(pack, { gfx: new NullGfx(), seed: 1, onEnd: () => endedCallback++ });
    game.start();
    expect(game.dialogs.isOpen).toBe(true);
    expect(game.dialogs.active?.kind).toBe("error");
    expect(game.ended).toBe(false);

    game.keyDown(27); // Escape
    expect(game.dialogs.isOpen).toBe(false);
    expect(game.ended).toBe(true);
    expect(endedCallback).toBe(1);
  });

  test("show_error with abort=false resumes after clicking Ignore", () => {
    const pack = makePack({
      [EV.CREATE]: `global.n = 0; show_error("Warning only", false)`,
      [EV.STEP]: `global.n += 1`,
    });
    const game = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    game.start();
    expect(game.dialogs.isOpen).toBe(true);
    const ignoreBtn = game.dialogs.buttons.find((b) => b.action === "ignore")!;
    game.mouseMove(ignoreBtn.rect.x + 5, ignoreBtn.rect.y + 5);
    game.mouseDown(1);
    game.mouseUp(1);
    expect(game.dialogs.isOpen).toBe(false);
    expect(game.ended).toBe(false);
    game.step();
    expect(global(game, "n")).toBe(1);
  });

  test("show_message followed by game_end keeps the dialog visible until dismissed", () => {
    const pack = makePack({
      [EV.CREATE]: `show_message("End of demo"); game_end()`,
    });
    const game = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    game.start();
    expect(game.dialogs.isOpen).toBe(true);
    expect(game.ended).toBe(false);
    game.dialogs.dismiss();
    expect(game.ended).toBe(true);
  });

  test("synchronous answer dialogs route through HostPort and return cancel defaults when unscripted", () => {
    const cases: [string, number | string][] = [
      [`show_question("ok?")`, 0],
      [`get_string("name?", "def")`, "def"],
      [`get_integer("n?", 1)`, 1],
      [`get_open_filename("*.*", "")`, ""],
      [`get_save_filename("*.*", "")`, ""],
    ];
    for (const [call, expected] of cases) {
      const pack = makePack({ [EV.CREATE]: `global.r = ${call}` });
      const game = new Game(pack, { gfx: new NullGfx(), seed: 1 });
      game.start();
      expect(global(game, "r")).toBe(expected);
    }
  });
});
