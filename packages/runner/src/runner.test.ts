import { describe, expect, test } from "bun:test";
import { fixtureGame, fixturePack, global, run } from "./fixture.ts";
import { Game, GmlError, NullGfx, gmRound } from "./index.ts";

describe("GML semantics", () => {
  test("values are reals and strings", () => {
    const g = run(`
      global.sum = 1 + 2 * 3
      global.text = "a" + 'b' + string(1.5) + string(3)
      global.quot = 7 div 2
      global.rem = -7 mod 3
      global.hex = $10
    `);
    expect(global(g, "sum")).toBe(7);
    expect(global(g, "text")).toBe("ab1.503");
    expect(global(g, "quot")).toBe(3);
    expect(global(g, "rem")).toBe(-1);
    expect(global(g, "hex")).toBe(16);
  });

  test("a value is true from 0.5 up, and comparisons give 1 or 0", () => {
    const g = run(`
      global.half = 0
      if 0.5 global.half = 1
      global.below = 0
      if 0.49 global.below = 1
      global.eq = (3 = 3) + (3 == 4)
      global.neg = !0.4
    `);
    expect(global(g, "half")).toBe(1);
    expect(global(g, "below")).toBe(0);
    expect(global(g, "eq")).toBe(1);
    expect(global(g, "neg")).toBe(1);
  });

  test("and and or evaluate both sides", () => {
    const g = run(`global.calls = 0  global.r = bump() and bump()  global.s = 1 or bump()`, {
      bump: "global.calls += 1; return 0",
    });
    expect(global(g, "calls")).toBe(3);
    expect(global(g, "r")).toBe(0);
    expect(global(g, "s")).toBe(1);
  });

  test("round rounds halves to the even number", () => {
    expect([0.5, 1.5, 2.5, -1.5, -2.5, 2.4, 2.6].map(gmRound)).toEqual([0, 2, 2, -2, -2, 2, 3]);
    expect(global(run("global.r = round(2.5) + round(3.5)"), "r")).toBe(6);
  });

  test("a variable is its own first array element; arrays take one or two indices", () => {
    const g = run(`
      a = 5
      a[2] = 7
      global.first = a + a[0]
      global.third = a[2]
      grid[1, 2] = 9
      global.cell = grid[1, 2]
    `);
    expect(global(g, "first")).toBe(10);
    expect(global(g, "third")).toBe(7);
    expect(global(g, "cell")).toBe(9);
  });

  test("var makes a name local to the code block, and scripts get arguments", () => {
    const g = run(`var t; t = add(2, 3); global.r = t; global.has = variable_local_exists_probe()`, {
      add: "var t; t = argument0 + argument1; return t",
      variable_local_exists_probe: "return argument_count",
    });
    expect(global(g, "r")).toBe(5);
    expect(global(g, "has")).toBe(0);
  });

  test("reading a variable that was never set is an error", () => {
    expect(() => run("global.r = nothing_here + 1")).toThrow(GmlError);
  });

  test("calling a function the runner lacks fails loudly", () => {
    expect(() => run("mplay_init_ipx()")).toThrow(/mplay_init_ipx/);
  });

  test("loops, break, continue and switch", () => {
    const g = run(`
      global.n = 0
      for (i = 0; i < 10; i += 1) { if i = 2 continue; if i = 5 break; global.n += i }
      repeat 3 global.n += 1
      switch (global.n) { case 11: global.s = "hit"; break; default: global.s = "miss" }
    `);
    expect(global(g, "n")).toBe(11);
    expect(global(g, "s")).toBe("hit");
  });
});

describe("instances", () => {
  test("with runs code as each instance, and other is the caller", () => {
    const g = fixtureGame({
      objects: {
        ctrl: { events: { create: "tag = 10  with (item) { v = other.tag + x }  global.sum = 0  with (item) global.sum += v" } },
        item: {},
      },
      rooms: { r: { instances: [["item", 1, 0], ["item", 2, 0], ["ctrl", 0, 0]] } },
    });
    expect(global(g, "sum")).toBe(23);
  });

  test("assigning through an object name sets every instance; reading takes the first", () => {
    const g = fixtureGame({
      objects: {
        ctrl: { events: { create: "item.v = 4  global.n = 0  with (item) global.n += v  global.x = item.x" } },
        item: {},
      },
      rooms: { r: { instances: [["item", 7, 0], ["item", 9, 0], ["ctrl", 0, 0]] } },
    });
    expect(global(g, "n")).toBe(8);
    expect(global(g, "x")).toBe(7);
  });

  test("children answer to their parent's name and inherit its events", () => {
    const g = fixtureGame({
      objects: {
        base: { events: { create: "kind = 1", step: "global.steps += 1" } },
        child: { parent: "base", events: { create: "event_inherited()  kind += 1" } },
        ctrl: { events: { create: "global.steps = 0", step: "global.count = instance_number(base)  global.kind = child.kind" } },
      },
      rooms: { r: { instances: [["ctrl", 0, 0], ["base", 0, 0], ["child", 0, 0]] } },
    });
    g.step();
    expect(global(g, "count")).toBe(2);
    expect(global(g, "kind")).toBe(2);
    expect(global(g, "steps")).toBe(2);
  });

  test("instance_create runs the Create event at once; instance_destroy runs Destroy", () => {
    const g = fixtureGame({
      objects: {
        ctrl: {
          events: {
            create: `
              global.log = ""
              n = instance_create(5, 6, item)
              global.log += "made " + string(n.x) + ","
              with (n) instance_destroy()
              global.log += "left " + string(instance_exists(n))
            `,
          },
        },
        item: { events: { create: "global.log += 'create,'", destroy: "global.log += 'destroy,'" } },
      },
      rooms: { r: { instances: [["ctrl", 0, 0]] } },
    });
    expect(global(g, "log")).toBe("create,made 5,destroy,left 0");
  });

  test("speed and direction follow hspeed and vspeed, and back", () => {
    const g = run(`
      hspeed = 3  vspeed = -4
      global.speed = speed
      global.dir = direction
      direction = 180  speed = 2
      global.h = hspeed
      global.v = vspeed
    `);
    expect(global(g, "speed")).toBe(5);
    expect(global(g, "dir") as number).toBeCloseTo(53.13, 2);
    expect(global(g, "h")).toBe(-2);
    expect(global(g, "v")).toBe(0);
  });
});

describe("the step", () => {
  test("events run in the original order", () => {
    const g = fixtureGame({
      objects: {
        o: {
          events: {
            create: "global.log = ''  alarm[0] = 1",
            beginStep: "global.log += 'B'",
            alarm0: "global.log += 'A'",
            key32: "global.log += 'K'",
            press32: "global.log += 'P'",
            step: "global.log += 'S'",
            endStep: "global.log += 'E'",
            draw: "global.log += 'D'",
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    // The room is drawn once when it starts.
    expect(global(g, "log")).toBe("D");
    g.keyDown(32);
    g.step();
    expect(global(g, "log")).toBe("DBAKPSED");
    g.step();
    expect(global(g, "log")).toBe("DBAKPSEDBKSED");
  });

  test("an alarm counts down once per step and fires at zero", () => {
    const g = fixtureGame({
      objects: { o: { events: { create: "alarm[3] = 3  global.fired = 0", alarm3: "global.fired = global.step", step: "global.step += 1" } } },
      rooms: { r: { creationCode: "global.step = 0", instances: [["o", 0, 0]] } },
    });
    for (let i = 0; i < 5; i++) g.step();
    // Alarms run before Step, so the third step's alarm sees two finished steps.
    expect(global(g, "fired")).toBe(2);
  });

  test("an instance moves by its speed after the Step event", () => {
    const g = fixtureGame({
      objects: { o: { events: { create: "hspeed = 2  gravity = 1  gravity_direction = 270", endStep: "global.x = x  global.y = y" } } },
      rooms: { r: { instances: [["o", 10, 10]] } },
    });
    g.step();
    g.step();
    expect(global(g, "x")).toBe(14);
    expect(global(g, "y")).toBe(13);
  });

  test("room_goto changes room after the event, and persistent instances come along", () => {
    const g = fixtureGame({
      objects: {
        init: { events: { create: "global.made = 0" } },
        hero: { persistent: true, events: { create: "global.made += 1", press13: "room_goto_next()  global.after = room" } },
        prop: {},
      },
      rooms: {
        first: { instances: [["init", 0, 0], ["hero", 0, 0], ["prop", 0, 0]] },
        second: { instances: [["prop", 0, 0], ["prop", 0, 0]] },
      },
    });
    g.keyDown(13);
    g.step();
    expect(global(g, "after")).toBe(0);
    expect(g.room.index).toBe(1);
    expect(g.room.all.length).toBe(3);
    expect(global(g, "made")).toBe(1);
  });

  test("advance runs steps at the room speed whatever the display rate", () => {
    for (const hz of [30, 60, 75, 144, 240]) {
      const g = fixtureGame({ objects: {}, rooms: { r: { speed: 30 } } });
      let ran = 0;
      for (let i = 0; i < hz * 2; i++) ran += g.advance(1 / hz);
      expect(Math.abs(ran - 60)).toBeLessThanOrEqual(1);
    }
  });

  test("advance does not try to catch up after a long pause", () => {
    const g = fixtureGame({ objects: {}, rooms: { r: { speed: 60 } } });
    expect(g.advance(30)).toBe(15);
  });

  test("the room is drawn once when it starts and once per step", () => {
    const gfx = new NullGfx();
    const g = new Game(fixturePack({ objects: {}, rooms: { r: {} } }), { gfx });
    g.start();
    expect(gfx.frames).toBe(1);
    g.step();
    g.step();
    expect(gfx.frames).toBe(3);
  });
});
