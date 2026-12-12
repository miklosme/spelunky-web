import { describe, expect, test } from "bun:test";
import { fixturePack } from "./fixture.ts";
import { Game } from "./game.ts";
import { EV, EV_OTHER } from "./pack.ts";
import { MemoryStorage, NullGfx, NullHost } from "./ports.ts";
import { NotImplemented } from "./values.ts";

const VK_RIGHT = 39;
const VK_F5 = 116;
const VK_F6 = 117;
const VK_F9 = 120;

/** Minimal recording Gfx that serves a synthetic RGBA framebuffer for `screenRead`. */
class RecordingFramebufferGfx extends NullGfx {
  readonly readCalls: { x: number; y: number; w: number; h: number }[] = [];
  readonly rgba: Uint8Array;
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    super();
    this.rgba = new Uint8Array(width * height * 4);
  }
  fill(r: number, g: number, b: number, a = 255): void {
    for (let i = 0; i < this.rgba.length; i += 4) {
      this.rgba[i] = r;
      this.rgba[i + 1] = g;
      this.rgba[i + 2] = b;
      this.rgba[i + 3] = a;
    }
  }
  setPixel(x: number, y: number, r: number, g: number, b: number, a = 255): void {
    const off = (y * this.width + x) * 4;
    this.rgba[off] = r;
    this.rgba[off + 1] = g;
    this.rgba[off + 2] = b;
    this.rgba[off + 3] = a;
  }
  override screenRead(x: number, y: number, w: number, h: number): Uint8Array {
    this.readCalls.push({ x, y, w, h });
    const out = new Uint8Array(w * h * 4);
    for (let row = 0; row < h; row++) {
      const sy = y + row;
      if (sy < 0 || sy >= this.height) continue;
      for (let col = 0; col < w; col++) {
        const sx = x + col;
        if (sx < 0 || sx >= this.width) continue;
        const src = (sy * this.width + sx) * 4;
        const dst = (row * w + col) * 4;
        out[dst] = this.rgba[src]!;
        out[dst + 1] = this.rgba[src + 1]!;
        out[dst + 2] = this.rgba[src + 2]!;
        out[dst + 3] = this.rgba[src + 3]!;
      }
    }
    return out;
  }
}

/** Parses a 24-bit uncompressed Windows BMP (bottom-up) and returns dimensions + pixel reader. */
function parseBmp24(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(bytes[0]).toBe(0x42); // 'B'
  expect(bytes[1]).toBe(0x4d); // 'M'
  const fileSize = view.getUint32(2, true);
  expect(fileSize).toBe(bytes.byteLength);
  const pixelOffset = view.getUint32(10, true);
  const width = view.getInt32(18, true);
  const height = view.getInt32(22, true);
  const bpp = view.getUint16(28, true);
  expect(bpp).toBe(24);
  const stride = (width * 3 + 3) & ~3;
  const pixelRgb = (x: number, y: number): [number, number, number] => {
    const row = height - 1 - y;
    const off = pixelOffset + row * stride + x * 3;
    return [bytes[off + 2]!, bytes[off + 1]!, bytes[off]!];
  };
  return { width, height, pixelRgb };
}

describe("Game Maker global hotkeys (F5/F6 save-load, F9 screenshot)", () => {
  test("F5 saves to _save<gameId>.sav and F6 restores at the top of the frame; F6 before F5 is a no-op", () => {
    const pack = fixturePack({
      objects: {
        player: {
          events: {
            create: `
              counter = 0;
              draws = 0;
              global.loads_checked = 0;
            `,
            step: `
              if (keyboard_check(vk_right)) x += 5;
              counter += 1;
            `,
            draw: `draws += 1;`,
          },
        },
      },
      rooms: { r: { instances: [["player", 10, 20]] } },
    });
    pack.settings.f5SaveF6Load = true;
    pack.settings.gameId = 417121;

    const storage = new MemoryStorage();
    const g = new Game(pack, { gfx: new NullGfx(), storage, seed: 1 });
    g.start();

    // F6 before any save exists must silently do nothing (matching GM 7.0 FileExists guard).
    g.keyDown(VK_F6);
    g.step();
    g.keyUp(VK_F6);
    expect(g.files.fileExists("_save417121.sav")).toBe(false);
    expect(g.room.all[0]!.x).toBe(10);

    // Move right for 4 steps (x = 30, counter = 5).
    g.keyDown(VK_RIGHT);
    for (let i = 0; i < 4; i++) g.step();
    g.keyUp(VK_RIGHT);
    expect(g.room.all[0]!.x).toBe(30);
    expect(g.room.all[0]!.vars.counter).toBe(5);

    // Press F5: saves at the top of the frame (x=30, counter=5), then the step runs (counter -> 6).
    const drawsAtSave = Number(g.room.all[0]!.vars.draws);
    g.keyDown(VK_F5);
    g.step();
    g.keyUp(VK_F5);
    expect(g.files.fileExists("_save417121.sav")).toBe(true);
    expect(g.room.all[0]!.vars.counter).toBe(6);

    // Move right 6 more steps (x = 60, counter = 12).
    g.keyDown(VK_RIGHT);
    for (let i = 0; i < 6; i++) g.step();
    g.keyUp(VK_RIGHT);
    expect(g.room.all[0]!.x).toBe(60);
    expect(g.room.all[0]!.vars.counter).toBe(12);

    // Press F6: GM 6/7 calls DoLoadGame directly at the top of the frame (restoring x=30, counter=5),
    // and then the current step runs on the loaded room (counter -> 6).
    g.keyDown(VK_F6);
    g.step();
    g.keyUp(VK_F6);
    expect(g.room.all[0]!.x).toBe(30);
    expect(g.room.all[0]!.vars.counter).toBe(6);
    // The loaded step draws once: the loader itself does not draw.
    expect(g.room.all[0]!.vars.draws).toBe(drawsAtSave + 1);

    // Stepping once more advances normally (keyboard_lastkey was cleared to 0, so it does not reload again).
    g.step();
    expect(g.room.all[0]!.vars.counter).toBe(7);
  });

  test("hotkeys inspect keyboard_lastkey (not keysPressed), clear it to 0, and F6 preserves held keys", () => {
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `count = 0;`,
            step: `
              if (keyboard_check(vk_right)) x += 5;
              count += 1;
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 10, 0]] } },
    });
    pack.settings.f5SaveF6Load = true;
    pack.settings.gameId = 77;

    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();

    // Setting keyboard_lastkey = vk_f5 from GML triggers F5 on the next step (even without keyDown)
    // and clears keyboard_lastkey to 0.
    g.keyboardLastKey = VK_F5;
    g.step();
    expect(g.files.fileExists("_save77.sav")).toBe(true);
    expect(g.keyboardLastKey).toBe(0);

    // Move away, then hold Right while pressing F6: unlike deferred game_load (which calls io_clear),
    // F6 calls DoLoadGame directly and continues the step, so held vk_right moves x from 10 -> 15.
    g.room.all[0]!.x = 200;
    g.keyDown(VK_RIGHT);
    g.keyDown(VK_F6);
    g.step();
    g.keyUp(VK_F6);
    g.keyUp(VK_RIGHT);
    expect(g.keyboardLastKey).toBe(0);
    expect(g.room.all[0]!.x).toBe(15);
    expect(g.room.all[0]!.vars.count).toBe(1);
  });

  test("Esc hotkey checks keyboard_lastkey and runs Room End / Game End when enabled", () => {
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            roomEnd: `global.re = 1;`,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    pack.objects[0]!.events.push({
      type: EV.OTHER,
      subtype: EV_OTHER.GAME_END,
      actions: [
        {
          libId: 1, id: 603, kind: 7, execType: 2, question: false, not: false, relative: false,
          appliesTo: -1, function: "", code: "", args: [`global.ge = 1;`], argKinds: [1],
        },
      ],
    });
    pack.settings.escCloseGame = true;

    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    // Trigger via keyboard_lastkey directly (matching GM 6/7 0x53fe47 / 0x4ec8fe).
    g.keyboardLastKey = 27;
    g.step();
    expect(g.keyboardLastKey).toBe(0);
    expect(g.ended).toBe(true);
    expect(g.globals.re).toBe(1);
    expect(g.globals.ge).toBe(1);
  });

  test("F1 throws NotImplemented when enabled", () => {
    const f1Pack = fixturePack({ objects: { o: {} }, rooms: { r: { instances: [["o", 0, 0]] } } });
    f1Pack.settings.f1HelpMenu = true;
    const gF1 = new Game(f1Pack, { gfx: new NullGfx(), seed: 1 });
    gF1.start();
    gF1.keyDown(112);
    expect(() => gF1.step()).toThrow(NotImplemented);
  });

  test("F5/F6 do nothing when f5SaveF6Load is disabled", () => {
    const pack = fixturePack({
      objects: { o: { events: { step: `x += 1;` } } },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    pack.settings.f5SaveF6Load = false;
    pack.settings.gameId = 99;

    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    g.keyDown(VK_F5);
    g.step();
    g.keyUp(VK_F5);
    expect(g.files.fileExists("_save99.sav")).toBe(false);
    g.step();
    g.keyDown(VK_F6);
    g.step();
    g.keyUp(VK_F6);
    expect(g.room.all[0]!.x).toBe(3);
  });

  test("F9 writes sequential 24-bit BMPs (screenshot100.bmp, screenshot101.bmp) silently via screenSave", () => {
    const gfx = new RecordingFramebufferGfx(16, 12);
    gfx.fill(10, 20, 30);
    gfx.setPixel(3, 2, 0xde, 0xad, 0xbe);

    const pack = fixturePack({
      objects: { o: { events: { step: `global.n = 1;` } } },
      rooms: { r: { width: 16, height: 12, instances: [["o", 0, 0]] } },
    });
    pack.settings.f9Screenshot = true;

    const g = new Game(pack, { gfx, seed: 1 });
    g.start();

    // First F9 -> screenshot100.bmp
    g.keyDown(VK_F9);
    g.step();
    g.keyUp(VK_F9);
    expect(g.dialogs.isOpen).toBe(false);
    expect(gfx.readCalls).toEqual([{ x: 0, y: 0, w: 16, h: 12 }]);
    const raw100 = g.files.readBytes("screenshot100.bmp");
    expect(raw100).not.toBeNull();
    const bmp100 = parseBmp24(raw100!);
    expect(bmp100.width).toBe(16);
    expect(bmp100.height).toBe(12);
    expect(bmp100.pixelRgb(0, 0)).toEqual([10, 20, 30]);
    expect(bmp100.pixelRgb(3, 2)).toEqual([0xde, 0xad, 0xbe]);

    // Update framebuffer and press F9 again -> screenshot101.bmp without clobbering screenshot100.bmp.
    gfx.fill(40, 50, 60);
    gfx.setPixel(7, 5, 0x12, 0x34, 0x56);
    g.keyDown(VK_F9);
    g.step();
    g.keyUp(VK_F9);
    expect(g.dialogs.isOpen).toBe(false);
    expect(gfx.readCalls.length).toBe(2);

    const raw101 = g.files.readBytes("screenshot101.bmp");
    expect(raw101).not.toBeNull();
    const bmp101 = parseBmp24(raw101!);
    expect(bmp101.pixelRgb(0, 0)).toEqual([40, 50, 60]);
    expect(bmp101.pixelRgb(7, 5)).toEqual([0x12, 0x34, 0x56]);

    // screenshot100.bmp is untouched.
    expect(parseBmp24(g.files.readBytes("screenshot100.bmp")!).pixelRgb(3, 2)).toEqual([0xde, 0xad, 0xbe]);
  });

  test("F9 does nothing when disabled or in GM 6.x settings where raw[19] is priority", () => {
    const gfx = new RecordingFramebufferGfx(16, 12);
    const pack = fixturePack({
      objects: { o: {} },
      rooms: { r: { width: 16, height: 12, instances: [["o", 0, 0]] } },
    });
    pack.settings.raw = new Array(21).fill(0);
    pack.settings.raw[0] = 600; // GM 6.x
    pack.settings.raw[19] = 1; // process priority, NOT F9 screenshot

    const g = new Game(pack, { gfx, seed: 1 });
    g.start();
    g.keyDown(VK_F9);
    g.step();
    g.keyUp(VK_F9);
    expect(gfx.readCalls).toEqual([]);
    expect(g.files.fileExists("screenshot100.bmp")).toBe(false);
  });
});
