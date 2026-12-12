import { describe, expect, test } from "bun:test";
import { fixturePack, global } from "./fixture.ts";
import { Game } from "./game.ts";
import { MemoryStorage, NullGfx } from "./ports.ts";
import { loadGame, saveGame } from "./savegame.ts";
import { GmlError } from "./values.ts";

describe("savegame edge cases (dynamic objects, non-finite numbers, __proto__, atomic load)", () => {
  test("saves and loads an instance of an object created by object_add within the same game", () => {
    const pack = fixturePack({
      objects: {
        ctrl: {
          events: {
            create: `
              global.dyn_obj = object_add();
              global.dyn_inst = instance_create(42, 84, global.dyn_obj);
              with (global.dyn_inst) {
                tag = "dynamic_alive";
                alarm[15] = 7;
              }
              game_save("dyn.sav");
              // Mutate and destroy after saving.
              with (global.dyn_inst) {
                x = 999;
                tag = "mutated";
              }
              with (global.dyn_inst) instance_destroy();
            `,
          },
        },
      },
      rooms: { r: { instances: [["ctrl", 0, 0]] } },
    });

    const storage = new MemoryStorage();
    const g = new Game(pack, { gfx: new NullGfx(), storage, seed: 1 });
    g.start();
    g.step();

    // Before load: dynamic instance was destroyed.
    const dynObjId = Number(global(g, "dyn_obj"));
    expect(dynObjId).toBe(1);
    expect(g.room.all.filter((i) => i.object === dynObjId).length).toBe(0);

    // Load in the same game: dynamic object exists in g.objects, so its instance is restored!
    const ctrl = g.room.all[0]!;
    g.interp.run(g.interp.compile(`game_load("dyn.sav");`, "load"), ctrl, ctrl);
    g.step();

    const restored = g.room.all.find((i) => i.object === dynObjId);
    expect(restored).toBeDefined();
    expect(restored!.x).toBe(42);
    expect(restored!.y).toBe(84);
    expect(restored!.vars.tag).toBe("dynamic_alive");
    expect(restored!.alarm[15]).toBe(7);

    // Resource changes are NOT saved (per GM 6/7 manual): loading in a fresh Game without that
    // object_add call must reject the missing object cleanly.
    const fresh = new Game(pack, { gfx: new NullGfx(), storage, seed: 1 });
    // Build a fresh game whose create event doesn't re-create the object.
    const plainPack = fixturePack({
      objects: { ctrl: {} },
      rooms: { r: { instances: [["ctrl", 0, 0]] } },
    });
    const freshPlain = new Game(plainPack, { gfx: new NullGfx(), storage, seed: 1 });
    freshPlain.start();
    expect(() => loadGame(freshPlain, "dyn.sav")).toThrow(GmlError);
    expect(fresh.objects.length).toBe(1); // fresh not started yet
  });

  test("round-trips Infinity, -Infinity, and NaN in globals, instance vars, sparse arrays, and numeric fields", () => {
    const pack = fixturePack({
      objects: { o: { events: { create: `v = 0;` } } },
      rooms: { r: { instances: [["o", 10, 20]] } },
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    const inst = g.room.all[0]!;

    g.globals.posInf = Infinity;
    g.globals.negInf = -Infinity;
    g.globals.notNum = Number.NaN;
    g.globals.arr = [Infinity, -Infinity, Number.NaN, "ok", 42];
    inst.vars.infField = Infinity;
    inst.vars.nanField = Number.NaN;
    inst.x = Infinity;
    g.health = -Infinity;

    saveGame(g, "nonfinite.sav");

    // Mutate everything before loading.
    g.globals.posInf = 0;
    g.globals.negInf = 0;
    g.globals.notNum = 0;
    g.globals.arr = [];
    inst.vars.infField = 0;
    inst.vars.nanField = 0;
    inst.x = 5;
    g.health = 100;

    loadGame(g, "nonfinite.sav");
    const loaded = g.room.all[0]!;
    expect(g.globals.posInf).toBe(Infinity);
    expect(g.globals.negInf).toBe(-Infinity);
    expect(Number.isNaN(g.globals.notNum)).toBe(true);
    const arr = g.globals.arr as (number | string)[];
    expect(arr[0]).toBe(Infinity);
    expect(arr[1]).toBe(-Infinity);
    expect(Number.isNaN(arr[2])).toBe(true);
    expect(arr[3]).toBe("ok");
    expect(arr[4]).toBe(42);
    expect(loaded.vars.infField).toBe(Infinity);
    expect(Number.isNaN(loaded.vars.nanField)).toBe(true);
    expect(loaded.x).toBe(Infinity);
    expect(g.health).toBe(-Infinity);
  });

  test("round-trips __proto__, constructor, and toString variable names in globals and instance vars", () => {
    const pack = fixturePack({
      objects: { o: {} },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    const inst = g.room.all[0]!;
    const globalsMap = g.globals as Record<string, unknown>;
    const varsMap = inst.vars as Record<string, unknown>;

    globalsMap["__proto__"] = "GML global proto";
    globalsMap["constructor"] = 123;
    globalsMap["toString"] = "str";
    varsMap["__proto__"] = "GML inst proto";
    varsMap["hasOwnProperty"] = 456;

    saveGame(g, "proto.sav");

    delete globalsMap["__proto__"];
    delete globalsMap["constructor"];
    delete globalsMap["toString"];
    delete varsMap["__proto__"];
    delete varsMap["hasOwnProperty"];

    loadGame(g, "proto.sav");
    const loadedVars = g.room.all[0]!.vars as Record<string, unknown>;
    expect(Object.hasOwn(g.globals, "__proto__")).toBe(true);
    expect(globalsMap["__proto__"]).toBe("GML global proto");
    expect(globalsMap["constructor"]).toBe(123);
    expect(globalsMap["toString"]).toBe("str");
    expect(Object.hasOwn(loadedVars, "__proto__")).toBe(true);
    expect(loadedVars["__proto__"]).toBe("GML inst proto");
    expect(loadedVars["hasOwnProperty"]).toBe(456);
  });

  test("saves and loads a dynamic room created by room_add within the same game", () => {
    const pack = fixturePack({
      objects: {
        ctrl: {
          persistent: true,
          events: {
            create: `
              global.dyn_room = room_add();
              room_goto(global.dyn_room);
            `,
          },
        },
      },
      rooms: { r0: { instances: [["ctrl", 15, 25]] } },
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    g.step();
    const dynRoomId = Number(global(g, "dyn_room"));
    expect(g.room.index).toBe(dynRoomId);

    saveGame(g, "dyn_room.sav");
    g.requestRoom(0);
    g.step();
    expect(g.room.index).toBe(0);

    loadGame(g, "dyn_room.sav");
    expect(g.room.index).toBe(dynRoomId);
  });

  test("loadGame validates the entire payload before mutating live game state (atomic on error)", () => {
    const pack = fixturePack({
      objects: { o: { events: { create: `hp = 50;` } } },
      rooms: {
        r1: { instances: [["o", 10, 20]] },
        r2: { instances: [["o", 300, 400]] },
      },
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();

    // Save in r1, then advance to r2 and set distinctive live state.
    saveGame(g, "base.sav");
    g.requestRoom(1);
    g.step();
    g.score = 777;
    g.lives = 4;
    g.health = 88;
    g.globals.keep = "untouched";
    g.room.all[0]!.vars.hp = 99;
    g.keyDown(39);

    const savedJson = JSON.parse(new TextDecoder().decode(g.files.readBytes("base.sav")!));

    // Case 1: valid header/room, but damaged global entry (null value).
    const badGlobal = structuredClone(savedJson);
    badGlobal.globals = [["broken", null]];
    g.files.writeBytes("bad_global.sav", new TextEncoder().encode(JSON.stringify(badGlobal)));
    expect(() => loadGame(g, "bad_global.sav")).toThrow(GmlError);

    // Case 2: valid header/room/globals, but malformed cursorSprite.
    const badCursor = structuredClone(savedJson);
    badCursor.cursorSprite = "not_an_int";
    g.files.writeBytes("bad_cursor.sav", new TextEncoder().encode(JSON.stringify(badCursor)));
    expect(() => loadGame(g, "bad_cursor.sav")).toThrow(GmlError);

    // Case 3: valid header, but room references nonexistent object id.
    const badObj = structuredClone(savedJson);
    badObj.room.instances[0].object = 999;
    g.files.writeBytes("bad_obj.sav", new TextEncoder().encode(JSON.stringify(badObj)));
    expect(() => loadGame(g, "bad_obj.sav")).toThrow(GmlError);

    // Live game state must be 100% unchanged after all three failed loads!
    expect(g.room.index).toBe(1);
    expect(g.score).toBe(777);
    expect(g.lives).toBe(4);
    expect(g.health).toBe(88);
    expect(g.globals.keep).toBe("untouched");
    expect(g.room.all[0]!.vars.hp).toBe(99);
    expect(g.input.keyboardCheck(39)).toBe(true);
  });
});
