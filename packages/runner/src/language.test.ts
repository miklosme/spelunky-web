import { describe, expect, test } from "bun:test";
import { fixtureGame, fixturePack, run } from "./fixture.ts";
import { Game } from "./game.ts";
import { NullGfx } from "./ports.ts";
import { GmlError, type Value } from "./values.ts";

const global = (game: Game, name: string): Value => game.globals[name] as Value;

describe("variable reflection", () => {
  test("variable_global_* reads, writes, checks existence, and supports 1D/2D arrays", () => {
    const g = run(`
      global.e0 = variable_global_exists("foo");
      global.g0 = variable_global_get("foo");
      variable_global_set("foo", 42);
      global.e1 = variable_global_exists("foo");
      global.g1 = variable_global_get("foo");

      variable_global_array_set("arr", 3, "hi");
      global.a0 = variable_global_array_get("arr", 0);
      global.a3 = variable_global_array_get("arr", 3);
      global.a9 = variable_global_array_get("arr", 9);

      variable_global_array2_set("grid", 2, 5, 99);
      global.m = variable_global_array2_get("grid", 2, 5);
      global.m0 = variable_global_array2_get("grid", 1, 1);
    `);
    expect(global(g, "e0")).toBe(0);
    expect(global(g, "g0")).toBe(0);
    expect(global(g, "e1")).toBe(1);
    expect(global(g, "g1")).toBe(42);
    expect(global(g, "a0")).toBe(0);
    expect(global(g, "a3")).toBe("hi");
    expect(global(g, "a9")).toBe(0);
    expect(global(g, "m")).toBe(99);
    expect(global(g, "m0")).toBe(0);
  });

  test("variable_local_* handles instance fields and built-in instance variables", () => {
    const g = run(`
      global.ex = variable_local_exists("x");
      global.ef0 = variable_local_exists("alpha");
      variable_local_set("x", 123);
      global.gx = variable_local_get("x");

      variable_local_set("alpha", 0.5);
      global.ef1 = variable_local_exists("alpha");
      global.ga = variable_local_get("alpha");

      variable_local_array_set("buf", 4, 77);
      global.b4 = variable_local_array_get("buf", 4);
      variable_local_array2_set("mat", 1, 3, "ok");
      global.m13 = variable_local_array2_get("mat", 1, 3);
    `);
    expect(global(g, "ex")).toBe(1);
    expect(global(g, "ef0")).toBe(0);
    expect(global(g, "gx")).toBe(123);
    expect(global(g, "ef1")).toBe(1);
    expect(global(g, "ga")).toBe(0.5);
    expect(global(g, "b4")).toBe(77);
    expect(global(g, "m13")).toBe("ok");
  });
});

describe("execute_string", () => {
  test("compiles and runs in caller scope with arguments and return value", () => {
    const g = run(`
      val = 10;
      global.r1 = execute_string("val += argument0 * argument1; return val;", 3, 4);
      global.v = val;
      global.r2 = execute_string(123);
    `);
    expect(global(g, "r1")).toBe(22);
    expect(global(g, "v")).toBe(22);
    expect(global(g, "r2")).toBe(0);
  });
});

describe("random", () => {
  test("random_set_seed and random_get_seed are deterministic", () => {
    const g = run(`
      random_set_seed(12345);
      global.s0 = random_get_seed();
      global.a1 = random(100);
      global.a2 = random(100);
      random_set_seed(12345);
      global.b1 = random(100);
      global.b2 = random(100);
      randomize();
      global.s1 = random_get_seed();
      global.rr = random_range(10, 20);
      global.ir = irandom(5);
      global.irr = irandom_range(10, 12);
    `);
    expect(global(g, "s0")).toBe(12345);
    expect(global(g, "a1")).toBe(global(g, "b1"));
    expect(global(g, "a2")).toBe(global(g, "b2"));
    expect(global(g, "s1")).not.toBe(12345);
    expect(global(g, "rr") as number).toBeGreaterThanOrEqual(10);
    expect(global(g, "rr") as number).toBeLessThanOrEqual(20);
    expect(Number.isInteger(global(g, "ir"))).toBe(true);
    expect(global(g, "ir") as number).toBeGreaterThanOrEqual(0);
    expect(global(g, "ir") as number).toBeLessThanOrEqual(5);
    expect(global(g, "irr") as number).toBeGreaterThanOrEqual(10);
    expect(global(g, "irr") as number).toBeLessThanOrEqual(12);
  });
});

describe("ds_list", () => {
  test("full ds_list lifecycle, sorting, and ds_exists", () => {
    const g = run(`
      var l, l2;
      l = ds_list_create();
      global.ex1 = ds_exists(l, ds_type_list);
      global.emp0 = ds_list_empty(l);
      ds_list_add(l, 30);
      ds_list_add(l, 10);
      ds_list_add(l, 20);
      global.sz0 = ds_list_size(l);
      global.emp1 = ds_list_empty(l);
      ds_list_sort(l, 1);
      global.s0 = ds_list_find_value(l, 0);
      global.s1 = ds_list_find_value(l, 1);
      global.s2 = ds_list_find_value(l, 2);
      global.oob = ds_list_find_value(l, 99);
      global.idx = ds_list_find_index(l, 20);
      ds_list_insert(l, 1, 15);
      ds_list_replace(l, 2, 25);
      ds_list_delete(l, 0);
      global.after0 = ds_list_find_value(l, 0);
      global.after1 = ds_list_find_value(l, 1);

      l2 = ds_list_create();
      ds_list_copy(l2, l);
      global.c0 = ds_list_find_value(l2, 0);
      ds_list_clear(l2);
      global.csize = ds_list_size(l2);

      ds_list_destroy(l);
      ds_list_destroy(l2);
      global.ex0 = ds_exists(l, ds_type_list);
    `);
    expect(global(g, "ex1")).toBe(1);
    expect(global(g, "emp0")).toBe(1);
    expect(global(g, "sz0")).toBe(3);
    expect(global(g, "emp1")).toBe(0);
    expect(global(g, "s0")).toBe(10);
    expect(global(g, "s1")).toBe(20);
    expect(global(g, "s2")).toBe(30);
    expect(global(g, "oob")).toBe(0);
    expect(global(g, "idx")).toBe(1);
    expect(global(g, "after0")).toBe(15);
    expect(global(g, "after1")).toBe(25);
    expect(global(g, "c0")).toBe(15);
    expect(global(g, "csize")).toBe(0);
    expect(global(g, "ex0")).toBe(0);
  });

  test("accessing a destroyed ds_list throws GmlError", () => {
    expect(() =>
      run(`
        var l;
        l = ds_list_create();
        ds_list_destroy(l);
        ds_list_size(l);
      `),
    ).toThrow(GmlError);
  });
});

describe("dynamic objects, rooms, scripts, and instances", () => {
  test("object_add, object_event_add, object_event_clear, object_set_*, object_delete", () => {
    const g = run(`
      var obj, inst;
      obj = object_add();
      object_set_persistent(obj, 1);
      object_set_visible(obj, 0);
      object_set_solid(obj, 1);
      object_set_depth(obj, -5);
      object_event_add(obj, ev_create, 0, "global.ran = 1; tag = 'hello';");
      object_event_add(obj, ev_destroy, 0, "global.destroyed = 1;");
      global.ex1 = object_exists(obj);
      global.pers = object_get_persistent(obj);
      global.vis = object_get_visible(obj);
      global.sol = object_get_solid(obj);
      global.dep = object_get_depth(obj);

      inst = instance_create(10, 20, obj);
      global.tag = inst.tag;
      with (inst) instance_destroy();

      object_event_clear(obj, ev_create, 0);
      global.ran = 0;
      inst = instance_create(0, 0, obj);
      global.ranAfterClear = global.ran;
      with (inst) instance_destroy();

      object_delete(obj);
      global.ex0 = object_exists(obj);
    `);
    expect(global(g, "ex1")).toBe(1);
    expect(global(g, "pers")).toBe(1);
    expect(global(g, "vis")).toBe(0);
    expect(global(g, "sol")).toBe(1);
    expect(global(g, "dep")).toBe(-5);
    expect(global(g, "tag")).toBe("hello");
    expect(global(g, "destroyed")).toBe(1);
    expect(global(g, "ranAfterClear")).toBe(0);
    expect(global(g, "ex0")).toBe(0);
  });

  test("room_set_persistent and room_set_view modify room definitions", () => {
    const g = fixtureGame({
      objects: {
        o: {
          events: {
            create: `
              room_set_persistent(r2, 1);
              room_set_view(r2, 0, 1, 10, 20, 320, 240, 0, 0, 320, 240, 0, 0, 0, 0, -1);
              room_set_view_enabled(r2, 1);
              global.rname = room_get_name(r2);
              global.rex = room_exists(r2);
            `,
          },
        },
      },
      rooms: {
        r1: { instances: [["o", 0, 0]] },
        r2: { persistent: false },
      },
    });
    expect(global(g, "rname")).toBe("r2");
    expect(global(g, "rex")).toBe(1);
    expect(g.rooms.get(1)!.persistent).toBe(true);
    expect(g.rooms.get(1)!.enableViews).toBe(true);
    expect(g.rooms.get(1)!.views[0]!.w).toBe(320);
  });

  test("script_execute, instance_copy, and instance_change", () => {
    const g = fixtureGame({
      scripts: { add: "return argument0 + argument1;" },
      objects: {
        a: {
          events: {
            create: `
              v = 7;
              global.sum = script_execute(add, 3, 4);
              global.sname = script_get_name(add);
              var c;
              c = instance_copy(0);
              global.cv = c.v;
              instance_change(b, 1);
            `,
            destroy: "global.a_destroyed = 1;",
          },
        },
        b: {
          events: {
            create: "global.b_created = 1; global.b_obj = object_index;",
          },
        },
      },
      rooms: { r: { instances: [["a", 0, 0]] } },
    });
    expect(global(g, "sum")).toBe(7);
    expect(global(g, "sname")).toBe("add");
    expect(global(g, "cv")).toBe(7);
    expect(global(g, "a_destroyed")).toBe(1);
    expect(global(g, "b_created")).toBe(1);
    expect(global(g, "b_obj")).toBe(1);
  });
});

describe("clock, filename, and string/math helpers", () => {
  test("current_* clock variables return valid ranges", () => {
    const g = run(`
      global.t = current_time;
      global.yr = current_year;
      global.mo = current_month;
      global.dy = current_day;
      global.wd = current_weekday;
      global.hr = current_hour;
      global.mn = current_minute;
      global.sc = current_second;
    `);
    expect(global(g, "t") as number).toBeGreaterThanOrEqual(0);
    expect(global(g, "yr") as number).toBeGreaterThanOrEqual(2020);
    expect(global(g, "mo") as number).toBeGreaterThanOrEqual(1);
    expect(global(g, "mo") as number).toBeLessThanOrEqual(12);
    expect(global(g, "dy") as number).toBeGreaterThanOrEqual(1);
    expect(global(g, "dy") as number).toBeLessThanOrEqual(31);
    expect(global(g, "wd") as number).toBeGreaterThanOrEqual(1);
    expect(global(g, "wd") as number).toBeLessThanOrEqual(7);
    expect(global(g, "hr") as number).toBeGreaterThanOrEqual(0);
    expect(global(g, "hr") as number).toBeLessThanOrEqual(23);
    expect(global(g, "mn") as number).toBeGreaterThanOrEqual(0);
    expect(global(g, "mn") as number).toBeLessThanOrEqual(59);
    expect(global(g, "sc") as number).toBeGreaterThanOrEqual(0);
    expect(global(g, "sc") as number).toBeLessThanOrEqual(59);
  });

  test("filename_* and string_format/math helpers", () => {
    const g = run(`
      var p;
      p = "C:\\music\\track.xm";
      global.fn = filename_name(p);
      global.fp = filename_path(p);
      global.fd = filename_dir(p);
      global.fdr = filename_drive(p);
      global.fe = filename_ext(p);
      global.fce = filename_change_ext(p, ".ogg");
      global.sf = string_format(3.14159, 4, 2);
      global.cl = clamp(15, 0, 10);
      global.lp = lerp(10, 20, 0.25);
      global.md = median(9, 1, 5);
    `);
    expect(global(g, "fn")).toBe("track.xm");
    expect(global(g, "fp")).toBe("C:\\music\\");
    expect(global(g, "fd")).toBe("C:\\music");
    expect(global(g, "fdr")).toBe("C:");
    expect(global(g, "fe")).toBe(".xm");
    expect(global(g, "fce")).toBe("C:\\music\\track.ogg");
    expect(global(g, "sf")).toBe("   3.14");
    expect(global(g, "cl")).toBe(10);
    expect(global(g, "lp")).toBe(12.5);
    expect(global(g, "md")).toBe(5);
  });
});

describe("treat uninitialized variables as 0", () => {
  test("throws by default, returns 0 when zeroUninitializedVars is enabled", () => {
    const makePack = (zero: boolean) => {
      const pack = fixturePack({
        objects: {
          o: {
            events: {
              create: `
                var loc;
                global.a = missing_field;
                global.b = global.missing_global;
                global.c = loc;
                global.d = missing_arr[5];
                count += 3;
                global.e = count;
                global.f = other_obj.nope;
              `,
            },
          },
          other_obj: {},
        },
        rooms: { r: { instances: [["o", 0, 0]] } },
      });
      pack.settings.zeroUninitializedVars = zero;
      return pack;
    };

    expect(() => {
      const g = new Game(makePack(false), { gfx: new NullGfx(), seed: 1 });
      g.start();
    }).toThrow(GmlError);

    const g = new Game(makePack(true), { gfx: new NullGfx(), seed: 1 });
    g.start();
    expect(global(g, "a")).toBe(0);
    expect(global(g, "b")).toBe(0);
    expect(global(g, "c")).toBe(0);
    expect(global(g, "d")).toBe(0);
    expect(global(g, "e")).toBe(3);
    expect(global(g, "f")).toBe(0);
  });
});
