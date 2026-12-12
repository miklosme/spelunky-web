import { describe, expect, test } from "bun:test";
import { fixturePack } from "./fixture.ts";
import { Game } from "./game.ts";
import { NullGfx, NullHost } from "./ports.ts";

const gval = (g: Game, name: string) => g.globals[name];

class TrackingHost extends NullHost {
  fullscreenCalls: boolean[] = [];
  override setFullscreen(fullscreen: boolean): void {
    this.fullscreenCalls.push(fullscreen);
    super.setFullscreen(fullscreen);
  }
}

describe("fullscreen state and F4 hotkey", () => {
  test("starts from pack.settings.startFullscreen without requesting browser fullscreen at boot", () => {
    const host = new TrackingHost();
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `global.fs0 = window_get_fullscreen();`,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    pack.settings.startFullscreen = true;

    const g = new Game(pack, { gfx: new NullGfx(), host, seed: 1 });
    g.start();

    expect(gval(g, "fs0")).toBe(1);
    expect(g.window.fullscreen).toBe(true);
    expect(host.fullscreenCalls).toEqual([]);
    expect(host.fullscreen).toBe(false);
  });

  test("window_set_fullscreen updates runner state immediately and ignores external host exit", () => {
    const host = new TrackingHost();
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              global.fs0 = window_get_fullscreen();
              window_set_fullscreen(0);
              global.fs1 = window_get_fullscreen();
              window_set_fullscreen(1);
              global.fs2 = window_get_fullscreen();
            `,
            step: `
              global.fs_step = window_get_fullscreen();
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    pack.settings.startFullscreen = true;

    const g = new Game(pack, { gfx: new NullGfx(), host, seed: 1 });
    g.start();

    expect(gval(g, "fs0")).toBe(1);
    expect(gval(g, "fs1")).toBe(0);
    expect(gval(g, "fs2")).toBe(1);
    expect(host.fullscreenCalls).toEqual([false, true]);

    // Simulate the player pressing the browser's own Escape/F11 key to leave browser fullscreen.
    host.fullscreen = false;
    g.step();
    expect(gval(g, "fs_step")).toBe(1);
    expect(g.window.fullscreen).toBe(true);
  });

  test("F4 toggles fullscreen when raw[15] is enabled, ignores Alt+F4, and does nothing when disabled", () => {
    const VK_F4 = 115;
    const VK_ALT = 18;
    const hostOn = new TrackingHost();
    const packOn = fixturePack({
      objects: {
        o: {
          events: {
            step: `global.fs = window_get_fullscreen();`,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    packOn.settings.startFullscreen = true;
    packOn.settings.raw = new Array(23).fill(0);
    packOn.settings.raw[15] = 1;

    const gOn = new Game(packOn, { gfx: new NullGfx(), host: hostOn, seed: 1 });
    gOn.start();
    expect(gOn.window.fullscreen).toBe(true);

    // First F4: fullscreen true -> false.
    gOn.keyDown(VK_F4);
    gOn.step();
    gOn.keyUp(VK_F4);
    expect(gval(gOn, "fs")).toBe(0);
    expect(hostOn.fullscreenCalls).toEqual([false]);

    // Alt+F4 must not toggle fullscreen.
    gOn.keyDown(VK_ALT);
    gOn.keyDown(VK_F4);
    gOn.step();
    gOn.keyUp(VK_F4);
    gOn.keyUp(VK_ALT);
    expect(gval(gOn, "fs")).toBe(0);
    expect(hostOn.fullscreenCalls).toEqual([false]);

    // Second F4: fullscreen false -> true.
    gOn.keyDown(VK_F4);
    gOn.step();
    gOn.keyUp(VK_F4);
    expect(gval(gOn, "fs")).toBe(1);
    expect(hostOn.fullscreenCalls).toEqual([false, true]);

    // Disabled (raw[15] = 0): F4 does nothing.
    const hostOff = new TrackingHost();
    const packOff = fixturePack({
      objects: { o: { events: { step: `global.fs = window_get_fullscreen();` } } },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    packOff.settings.startFullscreen = true;
    packOff.settings.raw = new Array(23).fill(0);

    const gOff = new Game(packOff, { gfx: new NullGfx(), host: hostOff, seed: 1 });
    gOff.start();
    gOff.keyDown(VK_F4);
    gOff.step();
    gOff.keyUp(VK_F4);
    expect(gval(gOff, "fs")).toBe(1);
    expect(hostOff.fullscreenCalls).toEqual([]);
  });
});
