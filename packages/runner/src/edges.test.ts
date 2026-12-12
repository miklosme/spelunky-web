import { describe, expect, test } from "bun:test";
import { fixtureGame, fixturePack, global } from "./fixture.ts";
import { Game } from "./game.ts";
import { EV } from "./pack.ts";
import { NullGfx, SilentMusic } from "./ports.ts";
import { GmlError } from "./values.ts";

describe("T5 runner edges against OpenGMK", () => {
  // 1. lives / health crossing events
  test("lives and health setters fire No More Lives / No More Health synchronously on >0 to <=0 crossing", () => {
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              global.no_lives = 0;
              global.no_health = 0;
              // Initial lives is -1: setting to 0 must NOT fire
              lives = 0;
              // Now cross from >0 to <=0
              lives = 3;
              lives = 0;
              // Already <=0: setting to -2 must NOT fire again
              lives = -2;
              // Cross again via string coercion ("bad" -> 0)
              lives = 1;
              lives = "bad";

              // Initial health is 100: crossing to <=0 fires immediately
              health = -5;
              // Already <=0: must NOT fire again
              health = 0;
              // Cross again via string coercion
              health = 0.5;
              health = "empty";

              // score has no event
              score = 10;
              score = 0;
              action_set_score(0);
            `,
          },
        },
      },
      rooms: { r0: { instances: [["o", 0, 0]] } },
    });
    const codeAction = (code: string) => ({
      libId: 1, id: 603, kind: 7, execType: 2, question: false, not: false, relative: false, appliesTo: -1,
      function: "", code: "", args: [code], argKinds: [1],
    });
    pack.objects[0]!.events.push(
      { type: EV.OTHER, subtype: 6, actions: [codeAction("global.no_lives += 1;")] },
      { type: EV.OTHER, subtype: 9, actions: [codeAction("global.no_health += 1;")] },
    );

    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    expect(global(g, "no_lives")).toBe(2);
    expect(global(g, "no_health")).toBe(2);
  });

  // 2. Integer setters i32 range
  test("integer setters wrap to signed 32-bit range like OpenGMK round().to_i32()", () => {
    const g = fixtureGame({
      objects: {
        o: {
          events: {
            create: `
              score = 2147483648; global.s_min = score;
              score = -2147483649; global.s_max = score;
              score = 4294967297; global.s_wrap = score;
              score = 100000000000000000000; global.s_hi = score;
              score = -100000000000000000000; global.s_lo = score;
              sprite_index = 2147483648; global.sp = sprite_index;
            `,
          },
        },
      },
      rooms: { r0: { instances: [["o", 0, 0]] } },
    });

    expect(global(g, "s_min")).toBe(-2147483648);
    expect(global(g, "s_max")).toBe(2147483647);
    expect(global(g, "s_wrap")).toBe(1);
    expect(global(g, "s_hi")).toBe(-1);
    expect(global(g, "s_lo")).toBe(0);
    expect(global(g, "sp")).toBe(-2147483648);
  });

  // 3a. ln / log2 / log10 / logn domain errors
  test("ln, log2, log10, logn throw GmlError on non-finite results", () => {
    const g = fixtureGame({
      objects: {
        o: {
          events: {
            create: `
              global.a = ln(1);
              global.b = log2(8);
              global.c = log10(100);
              global.d = logn(2, 16);
            `,
          },
        },
      },
      rooms: { r0: { instances: [["o", 0, 0]] } },
    });
    expect(global(g, "a")).toBe(0);
    expect(global(g, "b")).toBe(3);
    expect(global(g, "c")).toBe(2);
    expect(global(g, "d")).toBe(4);

    for (const bad of [
      "ln(0);",
      "ln(-1);",
      'ln("bad");',
      "log2(0);",
      "log10(-5);",
      "logn(1, 10);",
      "logn(2, 0);",
      "logn(-2, 4);",
    ]) {
      expect(() =>
        fixtureGame({
          objects: { o: { events: { create: bad } } },
          rooms: { r0: { instances: [["o", 0, 0]] } },
        }),
      ).toThrow(GmlError);
    }
  });

  // 3b. real() strict parsing
  test("real() accepts valid numbers and empty/whitespace strings, and throws on unparseable strings", () => {
    const g = fixtureGame({
      objects: {
        o: {
          events: {
            create: `
              global.r_num = real(42.5);
              global.r_empty = real("");
              global.r_ws = real("   ");
              global.r_sci = real(" -12.5e1 ");
              global.r_dot = real(".25");
            `,
          },
        },
      },
      rooms: { r0: { instances: [["o", 0, 0]] } },
    });
    expect(global(g, "r_num")).toBe(42.5);
    expect(global(g, "r_empty")).toBe(0);
    expect(global(g, "r_ws")).toBe(0);
    expect(global(g, "r_sci")).toBe(-125);
    expect(global(g, "r_dot")).toBe(0.25);

    for (const bad of ['real("abc");', 'real("12abc");', 'real("0x10");', 'real("NaN");', 'real("Infinity");']) {
      expect(() =>
        fixtureGame({
          objects: { o: { events: { create: bad } } },
          rooms: { r0: { instances: [["o", 0, 0]] } },
        }),
      ).toThrow(GmlError);
    }
  });

  // 3c. median() OpenGMK rank rule and type preservation
  test("median() follows OpenGMK rank rule and returns the original Value", () => {
    const g = fixtureGame({
      objects: {
        o: {
          events: {
            create: `
              global.m0 = median();
              global.m_even = median(1, 2);
              global.m_odd = median(5, 1, 3);
              global.m_mix_num = median("x", 3, 4);
              global.m_mix_str = median("x", 1);
            `,
          },
        },
      },
      rooms: { r0: { instances: [["o", 0, 0]] } },
    });
    expect(global(g, "m0")).toBe(0);
    expect(global(g, "m_even")).toBe(1);
    expect(global(g, "m_odd")).toBe(3);
    expect(global(g, "m_mix_num")).toBe(3);
    expect(global(g, "m_mix_str")).toBe("x");
  });

  // 3d. Fixed-arity built-ins
  test("fixed-arity built-ins throw GmlError on wrong argument count", () => {
    for (const bad of [
      "abs();",
      "abs(1, 2);",
      "point_distance(0, 0, 1);",
      "instance_destroy(1);",
      "string_length();",
      "real();",
    ]) {
      expect(() =>
        fixtureGame({
          objects: { o: { events: { create: bad } } },
          rooms: { r0: { instances: [["o", 0, 0]] } },
        }),
      ).toThrow(GmlError);
    }
  });

  // 4. external_call unknown handle, wrong arity, and declared-type conversion
  test("external_call returns 0 for unknown handle or wrong arity, and converts args by declared types", () => {
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              global.unknown = external_call(9999);
              f_init = external_define("jbfmod.dll", "Init", dll_cdecl, ty_real, 2, ty_real, ty_real);
              f_setv = external_define("jbfmod.dll", "SetMasterVolume", dll_cdecl, ty_real, 1, ty_real);
              f_getv = external_define("jbfmod.dll", "GetMasterVolume", dll_cdecl, ty_real, 0);
              f_load = external_define("jbfmod.dll", "LoadSong", dll_cdecl, ty_real, 2, ty_real, ty_string);

              // Wrong arity returns 0 without throwing
              global.bad_arity = external_call(f_init, 44100);

              // Valid init (freq index 1..3, channels 1..512) and loaded slot 1 so SetMasterVolume applies
              external_call(f_init, 3, 16);
              external_call(f_load, 1, "song.xm");
              // String passed for ty_real coerces to 0 without throwing
              external_call(f_setv, 150);
              external_call(f_setv, "not-a-number");
              global.vol_after_str = external_call(f_getv);

              // Real passed for ty_string coerces to "" (not "123")
              global.load_real = external_call(f_load, 2, 123);
            `,
          },
        },
      },
      rooms: { r0: { instances: [["o", 0, 0]] } },
    });
    const loadedPaths: string[] = [];
    const music = new SilentMusic([{ name: "song.xm", file: "song.xm" }]);
    const origLoad = music.load.bind(music);
    music.load = (path: string) => {
      loadedPaths.push(path);
      return origLoad(path);
    };
    const g = new Game(pack, { gfx: new NullGfx(), music, seed: 1 });
    g.start();

    expect(global(g, "unknown")).toBe(0);
    expect(global(g, "bad_arity")).toBe(0);
    expect(global(g, "vol_after_str")).toBe(0);
    expect(loadedPaths).toEqual(["song.xm", ""]);
  });

  // 5. action_if_variable mixed types and action_if_score real threshold
  test("action_if_variable rejects mixed types and action_if_score compares against a real threshold", () => {
    const g = fixtureGame({
      objects: {
        o: {
          events: {
            create: `
              global.v_eq = action_if_variable("ab", "ab", 0);
              global.v_lt = action_if_variable("aa", "ab", 1);
              score = 10;
              global.s_lt = action_if_score(10.5, 1);
              global.s_eq = action_if_score(10.5, 0);
            `,
          },
        },
      },
      rooms: { r0: { instances: [["o", 0, 0]] } },
    });
    expect(global(g, "v_eq")).toBe(1);
    expect(global(g, "v_lt")).toBe(1);
    expect(global(g, "s_lt")).toBe(1);
    expect(global(g, "s_eq")).toBe(0);

    for (const bad of ['action_if_variable(1, "1", 0);', 'action_if_variable("a", 0, 1);']) {
      expect(() =>
        fixtureGame({
          objects: { o: { events: { create: bad } } },
          rooms: { r0: { instances: [["o", 0, 0]] } },
        }),
      ).toThrow(GmlError);
    }
  });

  // 6. Per-game object table isolation & persistence across game_restart
  test("object_set_* and object_event_* do not mutate the shared pack and survive game_restart", () => {
    const pack = fixturePack({
      objects: {
        a: {
          persistent: false,
          events: {
            create: `
              global.depth_before = object_get_depth(b);
              global.visible_before = object_get_visible(b);
              if (object_get_depth(b) == 0) {
                object_set_visible(b, 0);
                object_set_persistent(b, 1);
                object_set_depth(b, 42);
                object_event_add(b, ev_create, 0, "global.dyn = 99;");
                global.extra = object_add();
                instance_create(0, 0, b);
              }
            `,
          },
        },
        b: { persistent: false },
      },
      rooms: { r0: { instances: [["a", 0, 0]] } },
    });

    const g1 = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g1.start();
    expect(global(g1, "dyn")).toBe(99);
    expect(g1.objects[1]!.visible).toBe(false);
    expect(g1.objects[1]!.depth).toBe(42);
    expect(g1.objects.length).toBe(3);

    // Original pack is untouched
    expect(pack.objects[1]!.visible).toBe(true);
    expect(pack.objects[1]!.persistent).toBe(false);
    expect(pack.objects[1]!.depth).toBe(0);
    expect(pack.objects[1]!.events.length).toBe(0);
    expect(pack.objects.length).toBe(2);

    // Second game from the same pack sees original definitions
    const g2 = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    expect(g2.objects[1]!.visible).toBe(true);
    expect(g2.objects[1]!.persistent).toBe(false);
    expect(g2.objects[1]!.depth).toBe(0);
    expect(g2.objects[1]!.events.length).toBe(0);
    expect(g2.objects.length).toBe(2);

    // game_restart keeps object edits inside g1 (matching OpenGMK)
    g1.requestRestart();
    g1.step();
    expect(global(g1, "depth_before")).toBe(42);
    expect(global(g1, "visible_before")).toBe(0);
    expect(g1.objects[1]!.visible).toBe(false);
    expect(g1.objects[1]!.depth).toBe(42);
    expect(g1.objects.length).toBe(3);
  });

  // 7. alarm[i] with i > 11 and action_set_alarm
  test("alarm[i] and action_set_alarm accept indices > 11 without throwing", () => {
    const g = fixtureGame({
      objects: {
        o: {
          events: {
            create: `
              global.a20_init = alarm[20];
              alarm[12] = 2;
              action_set_alarm(7, 15);
              global.a12 = alarm[12];
              global.a15 = alarm[15];
              object_event_add(o, ev_alarm, 12, "global.fired12 = 1;");
            `,
          },
        },
      },
      rooms: { r0: { instances: [["o", 0, 0]] } },
    });
    expect(global(g, "a20_init")).toBe(-1);
    expect(global(g, "a12")).toBe(2);
    expect(global(g, "a15")).toBe(7);

    g.step();
    expect(global(g, "fired12")).toBeUndefined();
    g.step();
    expect(global(g, "fired12")).toBe(1);
  });
});
