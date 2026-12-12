import { describe, expect, test } from "bun:test";
import { fixtureGame, fixturePack, global, run } from "./fixture.ts";
import { EV, Game, NullGfx, type PackEvent, type PackSprite, type PackView } from "./index.ts";

const boxSprite = (w: number, h: number): PackSprite => ({
  name: "sprBox",
  width: w,
  height: h,
  originX: 0,
  originY: 0,
  bbox: { left: 0, right: w - 1, top: 0, bottom: h - 1 },
  precise: false,
  frames: [{ page: 0, x: 0, y: 0, w, h }],
  masks: [],
});

const codeEvent = (type: number, subtype: number, code: string): PackEvent => ({
  type,
  subtype,
  actions: [{
    libId: 1, id: 603, kind: 7, execType: 2, question: false, not: false, relative: false, appliesTo: -1,
    function: "", code: "", args: [code], argKinds: [1],
  }],
});

describe("mouse events and dispatch order", () => {
  test("mouse events fire in original order after key release and before normal step", () => {
    const pack = fixturePack({
      sprites: [boxSprite(40, 40)],
      objects: {
        btn: {
          sprite: 0,
          events: {
            create: 'global.log = ""',
            release65: 'global.log += "kr,"',
            step: 'global.log += "st,"',
          },
        },
      },
      rooms: { r: { instances: [["btn", 100, 100]] } },
    });
    const evs = pack.objects[0]!.events;
    const addMouse = (sub: number, tag: string) => evs.push(codeEvent(EV.MOUSE, sub, `global.log += "${tag},"`));
    addMouse(0, "L");
    addMouse(1, "R");
    addMouse(2, "M");
    addMouse(3, "none");
    addMouse(4, "Lp");
    addMouse(5, "Rp");
    addMouse(6, "Mp");
    addMouse(7, "Lr");
    addMouse(8, "Rr");
    addMouse(9, "Mr");
    addMouse(10, "enter");
    addMouse(11, "leave");
    addMouse(12, "GanyP");
    addMouse(13, "GanyR");
    addMouse(50, "GL");
    addMouse(51, "GR");
    addMouse(52, "GM");
    addMouse(53, "GLp");
    addMouse(54, "GRp");
    addMouse(55, "GMp");
    addMouse(56, "GLr");
    addMouse(57, "GRr");
    addMouse(58, "GMr");
    addMouse(60, "Wup");
    addMouse(61, "Wdn");

    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();

    // Step 1: move onto instance, press left + release key A + wheel up.
    g.keyDown(65);
    g.keyUp(65);
    g.mouseMove(110, 110);
    g.mouseDown(1);
    g.mouseWheelUp();
    g.step();
    expect(global(g, "log")).toBe("kr,L,GL,Lp,GanyP,GLp,enter,Wup,st,");

    // Step 2: release left while still over instance, press right, wheel down.
    g.globals.log = "";
    g.mouseUp(1);
    g.mouseDown(2);
    g.mouseWheelDown();
    g.step();
    expect(global(g, "log")).toBe("R,GR,Rp,GanyP,GRp,Lr,GanyR,GLr,Wdn,st,");

    // Step 3: release right and move off instance -> global release, then leave, no instance button.
    g.globals.log = "";
    g.mouseUp(2);
    g.mouseMove(10, 10);
    g.step();
    expect(global(g, "log")).toBe("GanyR,GRr,leave,st,");

    // Step 4: move back over instance with no buttons pressed -> no-button + enter.
    g.globals.log = "";
    g.mouseMove(120, 120);
    g.step();
    expect(global(g, "log")).toBe("none,enter,st,");
  });

  test("mouse_x and mouse_y map through a scaled view and overlapping views", () => {
    const pack = fixturePack({
      objects: {
        probe: {
          events: {
            step: `
              global.mx = mouse_x
              global.my = mouse_y
              global.v0x = window_view_mouse_get_x(0)
              global.v0y = window_view_mouse_get_y(0)
              global.vsx = window_views_mouse_get_x()
              global.vsy = window_views_mouse_get_y()
            `,
          },
        },
      },
      rooms: { r: { width: 800, height: 600, instances: [["probe", 0, 0]] } },
    });
    const view0: PackView = {
      visible: true, x: 40, y: 20, w: 100, h: 50,
      portX: 10, portY: 20, portW: 200, portH: 100,
      hborder: 0, vborder: 0, hspeed: 0, vspeed: 0, follow: -1,
    };
    const view1: PackView = {
      visible: true, x: 300, y: 400, w: 50, h: 50,
      portX: 150, portY: 50, portW: 100, portH: 100,
      hborder: 0, vborder: 0, hspeed: 0, vspeed: 0, follow: -1,
    };
    pack.rooms[0]!.enableViews = true;
    pack.rooms[0]!.views = [view0, view1];

    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();

    // Inside view0 only: port (10,20)-(210,120) scaled 2x -> window (110, 70) is halfway -> (40+50, 20+25).
    g.mouseMove(110, 70);
    g.step();
    expect(global(g, "mx")).toBe(90);
    expect(global(g, "my")).toBe(45);
    expect(global(g, "vsx")).toBe(90);
    expect(global(g, "vsy")).toBe(45);

    // Inside overlap of view0 and view1: view1 (higher index) wins.
    // Window (170, 70) in view1 (port 150,50 size 100x100 -> view 300,400 size 50x50): (310, 410).
    g.mouseMove(170, 70);
    g.step();
    expect(global(g, "mx")).toBe(310);
    expect(global(g, "my")).toBe(410);
    // Explicit view 0 query still transforms through view 0: 40 + 100*(160/200) = 120, 20 + 50*(50/100) = 45.
    expect(global(g, "v0x")).toBe(120);
    expect(global(g, "v0y")).toBe(45);

    // Outside all views: falls back to first visible view (view0).
    g.mouseMove(0, 0);
    g.step();
    expect(global(g, "mx")).toBe(35);
    expect(global(g, "my")).toBe(10);
  });

  test("mouse button queries, clear, wheel, and window/display mouse coordinates", () => {
    const g = fixtureGame({
      objects: {
        o: {
          events: {
            step: `
              global.down = mouse_check_button(mb_left)
              global.any = mouse_check_button(mb_any)
              global.none = mouse_check_button(mb_none)
              global.press = mouse_check_button_pressed(mb_left)
              global.rel = mouse_check_button_released(mb_left)
              global.btn = mouse_button
              global.last = mouse_lastbutton
              global.wup = mouse_wheel_up()
              global.wdn = mouse_wheel_down()
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });

    g.mouseDown(1);
    g.mouseWheelUp();
    g.step();
    expect(global(g, "down")).toBe(1);
    expect(global(g, "any")).toBe(1);
    expect(global(g, "none")).toBe(0);
    expect(global(g, "press")).toBe(1);
    expect(global(g, "rel")).toBe(0);
    expect(global(g, "btn")).toBe(1);
    expect(global(g, "last")).toBe(1);
    expect(global(g, "wup")).toBe(1);
    expect(global(g, "wdn")).toBe(0);

    // Next step: still held, no longer pressed, wheel reset.
    g.step();
    expect(global(g, "down")).toBe(1);
    expect(global(g, "press")).toBe(0);
    expect(global(g, "wup")).toBe(0);

    // Release.
    g.mouseUp(1);
    g.step();
    expect(global(g, "down")).toBe(0);
    expect(global(g, "none")).toBe(1);
    expect(global(g, "rel")).toBe(1);
    expect(global(g, "btn")).toBe(0);
    expect(global(g, "last")).toBe(1);

    // mouse_clear, display_mouse_set/get, window_mouse_set/get.
    const g2 = run(`
      window_set_position(100, 50)
      window_set_fullscreen(0)
      display_mouse_set(130, 90)
      global.dx = display_mouse_get_x()
      global.dy = display_mouse_get_y()
      global.wx = window_mouse_get_x()
      global.wy = window_mouse_get_y()
      window_mouse_set(15, 25)
      global.dx2 = display_mouse_get_x()
      global.dy2 = display_mouse_get_y()
      window_set_fullscreen(1)
      global.dx3 = display_mouse_get_x()
      global.dy3 = display_mouse_get_y()
    `);
    expect(global(g2, "dx")).toBe(130);
    expect(global(g2, "dy")).toBe(90);
    expect(global(g2, "wx")).toBe(30);
    expect(global(g2, "wy")).toBe(40);
    expect(global(g2, "dx2")).toBe(115);
    expect(global(g2, "dy2")).toBe(75);
    expect(global(g2, "dx3")).toBe(15);
    expect(global(g2, "dy3")).toBe(25);
  });
});

describe("keyboard long tail", () => {
  test("keyboard_string, keyboard_lastchar, backspace, and writable built-in semantics", () => {
    const g = fixtureGame({
      objects: {
        o: {
          events: {
            create: 'keyboard_string = "hi"',
            step: `
              global.ks = keyboard_string
              global.lc = keyboard_lastchar
              global.lk = keyboard_lastkey
              global.kk = keyboard_key
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });

    // Assigning keyboard_string in Create wrote the runner's built-in, not an instance variable.
    expect(g.input.keyboardString).toBe("hi");
    g.keyDown(65, "A");
    g.keyDown(66, "b");
    g.step();
    expect(global(g, "ks")).toBe("hiAb");
    expect(global(g, "lc")).toBe("b");
    expect(global(g, "lk")).toBe(66);
    expect(global(g, "kk")).toBe(66);

    // Backspace deletes last char.
    g.keyDown(8);
    g.step();
    expect(global(g, "ks")).toBe("hiA");

    // Repeated typing via keyType appends without re-triggering keysPressed.
    g.keyType(67, "!");
    g.step();
    expect(global(g, "ks")).toBe("hiA!");
    expect(g.input.keyboardCheckPressed(67)).toBe(false);
  });

  test("keyboard_check_direct, left/right modifiers, keyboard_clear, key_press/release, and io_clear", () => {
    const g = fixtureGame({
      objects: {
        o: {
          events: {
            step: `
              global.ctrl = keyboard_check(vk_control)
              global.dctrl = keyboard_check_direct(vk_control)
              global.dlctrl = keyboard_check_direct(vk_lcontrol)
              global.drctrl = keyboard_check_direct(vk_rcontrol)
              global.key = keyboard_key
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });

    // Pressing vk_lcontrol (162) satisfies vk_control (17) and direct vk_lcontrol, not vk_rcontrol.
    g.keyDown(162);
    g.step();
    expect(global(g, "ctrl")).toBe(1);
    expect(global(g, "dctrl")).toBe(1);
    expect(global(g, "dlctrl")).toBe(1);
    expect(global(g, "drctrl")).toBe(0);
    expect(global(g, "key")).toBe(17);

    const g2 = run(`
      keyboard_key_press(65)
      global.a1 = keyboard_check(65)
      global.ap = keyboard_check_pressed(65)
      keyboard_clear(65)
      global.a2 = keyboard_check(65)
      keyboard_key_press(66)
      keyboard_key_release(66)
      global.br = keyboard_check_released(66)
      io_clear()
      global.br2 = keyboard_check_released(66)
      global.ks = keyboard_string
    `);
    expect(global(g2, "a1")).toBe(1);
    expect(global(g2, "ap")).toBe(1);
    expect(global(g2, "a2")).toBe(0);
    expect(global(g2, "br")).toBe(1);
    expect(global(g2, "br2")).toBe(0);
    expect(global(g2, "ks")).toBe("");
  });

  test("any-key and no-key events fire for keyboard, keypress, and keyrelease", () => {
    const g = fixtureGame({
      objects: {
        o: {
          events: {
            create: 'global.log = ""',
            key0: 'global.log += "k0,"',
            key1: 'global.log += "k1,"',
            press0: 'global.log += "p0,"',
            press1: 'global.log += "p1,"',
            release0: 'global.log += "r0,"',
            release1: 'global.log += "r1,"',
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });

    g.step();
    expect(global(g, "log")).toBe("k0,p0,r0,");

    g.globals.log = "";
    g.keyDown(37);
    g.step();
    expect(global(g, "log")).toBe("k1,p1,r0,");

    g.globals.log = "";
    g.keyUp(37);
    g.step();
    expect(global(g, "log")).toBe("k0,p0,r1,");
  });
});

describe("window and display built-ins", () => {
  test("window and display setters keep consistent values to read back", () => {
    const g = run(`
      global.dw0 = display_get_width()
      global.dh0 = display_get_height()
      global.dc0 = display_get_colordepth()
      global.df0 = display_get_frequency()

      global.setOk = display_set_size(800, 600)
      global.dw1 = display_get_width()
      global.dh1 = display_get_height()
      display_reset()
      global.dw2 = display_get_width()
      global.dh2 = display_get_height()

      window_set_fullscreen(1)
      global.fs = window_get_fullscreen()
      window_set_caption("Test Title")
      global.cap = window_get_caption()
      window_set_cursor(cr_none)
      global.cur = window_get_cursor()
      window_set_rectangle(10, 20, 320, 240)
      global.wx = window_get_x()
      global.wy = window_get_y()
      global.ww = window_get_width()
      global.wh = window_get_height()
      window_set_region_size(320, 240, 0)
      window_set_region_scale(2, 1)
      global.rw = window_get_region_width()
      global.rh = window_get_region_height()
      global.rs = window_get_region_scale()
      global.ww2 = window_get_width()
      global.wh2 = window_get_height()
      window_set_showborder(0)
      window_set_showicons(0)
      window_set_stayontop(1)
      window_set_sizeable(1)
      window_set_visible(0)
      window_set_color(c_blue)
      global.flags = window_get_showborder() + window_get_showicons() * 2 + window_get_stayontop() * 4 + window_get_sizeable() * 8 + window_get_visible() * 16
      global.col = window_get_color()
    `);
    expect(global(g, "dw0")).toBe(1024);
    expect(global(g, "dh0")).toBe(768);
    expect(global(g, "dc0")).toBe(32);
    expect(global(g, "df0")).toBe(60);
    expect(global(g, "setOk")).toBe(1);
    expect(global(g, "dw1")).toBe(800);
    expect(global(g, "dh1")).toBe(600);
    expect(global(g, "dw2")).toBe(1024);
    expect(global(g, "dh2")).toBe(768);
    expect(global(g, "fs")).toBe(1);
    expect(global(g, "cap")).toBe("Test Title");
    expect(global(g, "cur")).toBe(-1);
    expect(global(g, "wx")).toBe(10);
    expect(global(g, "wy")).toBe(20);
    expect(global(g, "ww")).toBe(320);
    expect(global(g, "wh")).toBe(240);
    expect(global(g, "rw")).toBe(320);
    expect(global(g, "rh")).toBe(240);
    expect(global(g, "rs")).toBe(2);
    expect(global(g, "ww2")).toBe(640);
    expect(global(g, "wh2")).toBe(480);
    expect(global(g, "flags")).toBe(4 + 8);
    expect(global(g, "col")).toBe(0xff0000);
  });
});
