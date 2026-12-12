import { describe, expect, test } from "bun:test";
import { fixtureGame, global } from "./fixture.ts";
import { GmlError } from "./values.ts";

describe("built-in variable setter coercion (OpenGMK set_instance_var)", () => {
  test("strings coerce to 0 in real instance and global setters", () => {
    const g = fixtureGame({
      objects: {
        o: {
          events: {
            create: `
              x = 12.5; x = "nope"; global.x = x;
              y = 34.5; y = ""; global.y = y;
              xprevious = 5; xprevious = "a"; global.xp = xprevious;
              yprevious = 6; yprevious = "b"; global.yp = yprevious;
              xstart = 7; xstart = "c"; global.xs = xstart;
              ystart = 8; ystart = "d"; global.ys = ystart;
              speed = 4; speed = "fast"; global.spd = speed;
              direction = 90; direction = "up"; global.dir = direction;
              hspeed = 3; hspeed = "r"; global.hs = hspeed;
              vspeed = 3; vspeed = "d"; global.vs = vspeed;
              friction = 0.5; friction = "s"; global.fr = friction;
              gravity = 0.2; gravity = "g"; global.gr = gravity;
              gravity_direction = 270; gravity_direction = "gd"; global.gd = gravity_direction;
              depth = 10; depth = "deep"; global.dp = depth;
              image_index = 2.5; image_index = "img"; global.ii = image_index;
              image_speed = 0.5; image_speed = "sp"; global.is = image_speed;
              image_xscale = 2; image_xscale = "xs"; global.ixs = image_xscale;
              image_yscale = 2; image_yscale = "ys"; global.iys = image_yscale;
              image_angle = 45; image_angle = "ang"; global.ia = image_angle;
              image_alpha = 0.5; image_alpha = "al"; global.ial = image_alpha;
              path_position = 0.7; path_position = "p"; global.pp = path_position;
              path_positionprevious = 0.7; path_positionprevious = "p"; global.ppp = path_positionprevious;
              path_speed = 3; path_speed = "p"; global.ps = path_speed;
              path_scale = 2; path_scale = "p"; global.psc = path_scale;
              path_orientation = 90; path_orientation = "p"; global.po = path_orientation;
              timeline_position = 5; timeline_position = "t"; global.tp = timeline_position;
              timeline_speed = 2; timeline_speed = "t"; global.ts = timeline_speed;
              health = 100; health = "full"; global.hp = health;
              background_x[0] = 10; background_x[0] = "bx"; global.bx = background_x[0];
              background_alpha[0] = 0.8; background_alpha[0] = "ba"; global.ba = background_alpha[0];
              view_angle[0] = 30; view_angle[0] = "va"; global.va = view_angle[0];
            `,
          },
        },
      },
      rooms: { r0: { instances: [["o", 10, 20]] } },
    });

    for (const k of [
      "x", "y", "xp", "yp", "xs", "ys", "spd", "dir", "hs", "vs", "fr", "gr", "gd", "dp",
      "ii", "is", "ixs", "iys", "ia", "ial", "pp", "ppp", "ps", "psc", "po", "tp", "ts",
      "hp", "bx", "ba", "va",
    ]) {
      expect(global(g, k)).toBe(0);
    }
  });

  test("strings coerce to 0 and floats use banker's rounding in integer setters", () => {
    const g = fixtureGame({
      objects: {
        o: {
          events: {
            create: `
              alarm[0] = "ten"; global.al_str = alarm[0];
              alarm[1] = 2.5; global.al_even = alarm[1];
              alarm[2] = 3.5; global.al_odd = alarm[2];
              sprite_index = "spr"; global.si = sprite_index;
              mask_index = "msk"; global.mi = mask_index;
              image_blend = "red"; global.ib = image_blend;
              path_endaction = "stop"; global.pe = path_endaction;
              timeline_index = "tl"; global.ti = timeline_index;
              score = "100"; global.sc_str = score;
              score = 2.5; global.sc_even = score;
              score = 3.5; global.sc_odd = score;
              lives = "three"; global.lv_str = lives;
              lives = 4.6; global.lv_rnd = lives;
              background_color = "blue"; global.bc = background_color;
              background_index[0] = "bg"; global.bi = background_index[0];
              background_blend[0] = "bb"; global.bb = background_blend[0];
              view_xview[0] = "vx"; global.vx_str = view_xview[0];
              view_xview[0] = 10.6; global.vx_rnd = view_xview[0];
              view_yview[0] = 20.4; global.vy_rnd = view_yview[0];
              view_wview[0] = 320.6; global.vw_rnd = view_wview[0];
              view_hborder[0] = "hb"; global.hb = view_hborder[0];
              view_object[0] = "obj"; global.vo = view_object[0];
              cursor_sprite = "cur"; global.cs = cursor_sprite;
              room_speed = 60.4; global.rs = room_speed;
            `,
          },
        },
      },
      rooms: { r0: { instances: [["o", 0, 0]] } },
    });

    expect(global(g, "al_str")).toBe(0);
    expect(global(g, "al_even")).toBe(2);
    expect(global(g, "al_odd")).toBe(4);
    expect(global(g, "si")).toBe(0);
    expect(global(g, "mi")).toBe(0);
    expect(global(g, "ib")).toBe(0);
    expect(global(g, "pe")).toBe(0);
    expect(global(g, "ti")).toBe(0);
    expect(global(g, "sc_str")).toBe(0);
    expect(global(g, "sc_even")).toBe(2);
    expect(global(g, "sc_odd")).toBe(4);
    expect(global(g, "lv_str")).toBe(0);
    expect(global(g, "lv_rnd")).toBe(5);
    expect(global(g, "bc")).toBe(0);
    expect(global(g, "bi")).toBe(0);
    expect(global(g, "bb")).toBe(0);
    expect(global(g, "vx_str")).toBe(0);
    expect(global(g, "vx_rnd")).toBe(11);
    expect(global(g, "vy_rnd")).toBe(20);
    expect(global(g, "vw_rnd")).toBe(321);
    expect(global(g, "hb")).toBe(0);
    expect(global(g, "vo")).toBe(0);
    expect(global(g, "cs")).toBe(0);
    expect(global(g, "rs")).toBe(60);
  });

  test("room_speed rejects <= 0 (including strings coerced to 0)", () => {
    expect(() =>
      fixtureGame({
        objects: { o: { events: { create: 'room_speed = "fast";' } } },
        rooms: { r0: { instances: [["o", 0, 0]] } },
      }),
    ).toThrow(GmlError);

    expect(() =>
      fixtureGame({
        objects: { o: { events: { create: "room_speed = 0;" } } },
        rooms: { r0: { instances: [["o", 0, 0]] } },
      }),
    ).toThrow(GmlError);
  });

  test("strings coerce to false (0) in boolean setters", () => {
    const g = fixtureGame({
      objects: {
        o: {
          events: {
            create: `
              solid = 1; solid = "1"; global.solid = solid;
              visible = 1; visible = "true"; global.visible = visible;
              persistent = 1; persistent = "yes"; global.persistent = persistent;
              room_persistent = 1; room_persistent = "yes"; global.rp = room_persistent;
              background_showcolor = 1; background_showcolor = "yes"; global.bsc = background_showcolor;
              background_visible[0] = 1; background_visible[0] = "yes"; global.bv = background_visible[0];
              view_enabled = 1; view_enabled = "yes"; global.ve = view_enabled;
              view_visible[0] = 1; view_visible[0] = "yes"; global.vv = view_visible[0];
              error_occurred = 1; error_occurred = "yes"; global.eo = error_occurred;
            `,
          },
        },
      },
      rooms: { r0: { instances: [["o", 0, 0]] } },
    });

    for (const k of ["solid", "visible", "persistent", "rp", "bsc", "bv", "ve", "vv", "eo"]) {
      expect(global(g, k)).toBe(0);
    }
  });

  test("reals coerce to empty string in string setters (not '0')", () => {
    const g = fixtureGame({
      objects: {
        o: {
          events: {
            create: `
              room_caption = "Title"; room_caption = 0; global.rc0 = room_caption;
              room_caption = 42; global.rc42 = room_caption;
              keyboard_lastchar = "a"; keyboard_lastchar = 0; global.klc = keyboard_lastchar;
              keyboard_string = "hello"; keyboard_string = 123; global.ks = keyboard_string;
              error_last = "oops"; error_last = 0; global.el = error_last;
            `,
          },
        },
      },
      rooms: { r0: { instances: [["o", 0, 0]] } },
    });

    expect(global(g, "rc0")).toBe("");
    expect(global(g, "rc42")).toBe("");
    expect(global(g, "klc")).toBe("");
    expect(global(g, "ks")).toBe("");
    expect(global(g, "el")).toBe("");
  });

  test("keyboard_key, keyboard_lastkey, mouse_button, mouse_lastbutton range checks", () => {
    const g = fixtureGame({
      objects: {
        o: {
          events: {
            create: `
              keyboard_key = 65.4; global.kk1 = keyboard_key;
              keyboard_key = 300; global.kk_hi = keyboard_key;
              keyboard_key = -1; global.kk_lo = keyboard_key;
              keyboard_key = ""; global.kk_str = keyboard_key;

              mouse_button = 2; global.mb1 = mouse_button;
              mouse_button = 0; global.mb0 = mouse_button;
              mouse_button = 4; global.mb4 = mouse_button;
              mouse_button = "left"; global.mb_str = mouse_button;

              mouse_lastbutton = 3; global.mlb1 = mouse_lastbutton;
              mouse_lastbutton = ""; global.mlb_str = mouse_lastbutton;
            `,
          },
        },
      },
      rooms: { r0: { instances: [["o", 0, 0]] } },
    });

    expect(global(g, "kk1")).toBe(65);
    expect(global(g, "kk_hi")).toBe(65);
    expect(global(g, "kk_lo")).toBe(65);
    expect(global(g, "kk_str")).toBe(0);

    expect(global(g, "mb1")).toBe(2);
    expect(global(g, "mb0")).toBe(2);
    expect(global(g, "mb4")).toBe(2);
    expect(global(g, "mb_str")).toBe(2);

    expect(global(g, "mlb1")).toBe(3);
    expect(global(g, "mlb_str")).toBe(3);
  });

  test("keyboard-drumset-fucking-werewolf objSkeleton pattern: keyboard_lastkey = ''", () => {
    const g = fixtureGame({
      objects: {
        objSkeleton: {
          events: {
            create: `
              current = 0;
              button[0] = vk_left;
              button[1] = vk_right;
            `,
            step: `
              if (keyboard_lastkey == button[current]) {
                keyboard_lastkey = "";
                current += 1;
              }
              global.cur = current;
              global.lk = keyboard_lastkey;
            `,
          },
        },
      },
      rooms: { r0: { instances: [["objSkeleton", 0, 0]] } },
    });

    g.keyDown(37); // vk_left
    g.step();
    g.keyUp(37);
    expect(global(g, "cur")).toBe(1);
    expect(global(g, "lk")).toBe(0);

    g.keyDown(39); // vk_right
    g.step();
    g.keyUp(39);
    expect(global(g, "cur")).toBe(2);
    expect(global(g, "lk")).toBe(0);
  });
});
