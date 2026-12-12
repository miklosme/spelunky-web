import { describe, expect, test } from "bun:test";
import { fixturePack, global } from "./fixture.ts";
import { Game } from "./game.ts";
import { MemoryStorage, NullGfx } from "./ports.ts";
import { GmlError } from "./values.ts";

describe("game_save and game_load", () => {
  test("saves and restores GM 6/7 saved state (rooms, persistent rooms, active & deactivated instances, arrays, alarms, paths, timelines, globals, score/lives/health, views, backgrounds, tiles, cursor_sprite) without overwriting draw/rng/window cursor", () => {
    const pack = fixturePack({
      objects: {
        ctrl: {
          persistent: true,
          events: {
            create: `
              globalvar g_shared;
              g_shared = "hello";
              global.num = 42;
              global.arr[0] = 10;
              global.arr[3, 5] = "cell_3_5";
              score = 120;
              lives = 3;
              health = 77.5;
              draw_set_color(255);
              draw_set_alpha(0.5);
              draw_set_halign(1);
              draw_set_valign(2);
              room_caption = "Saved Caption";
              view_enabled = true;
              view_visible[0] = true;
              view_xview[0] = 16;
              view_yview[0] = 24;
              view_wview[0] = 320;
              view_hview[0] = 240;
              background_color = 12345;
              background_visible[0] = true;
              background_x[0] = 11;
              background_y[0] = 22;
              background_hspeed[0] = 2;
              tile_add(0, 0, 0, 16, 16, 40, 50, 100);
              my_val = 99;
              my_grid[2, 4] = 888;
              alarm[0] = 5;
              alarm[3] = 12;
              speed = 4;
              direction = 45;
              friction = 0.25;
              gravity = 0.5;
              gravity_direction = 180;
              image_xscale = 2;
              image_yscale = 3;
              image_angle = 30;
              image_alpha = 0.75;
              image_blend = 65280;
              depth = -50;
              step_n = 0;
              alarm_fired = 0;
            `,
            alarm0: `
              alarm_fired += 1;
            `,
          },
        },
        prop: {
          events: {
            create: `
              tag = "original";
              count = 7;
            `,
          },
        },
        mover: {
          events: {
            create: `
              timeline_index = 0;
              timeline_position = 3;
              timeline_speed = 1;
              path_start(0, 2, 0, true);
              path_position = 0.4;
              tl_hit = 0;
            `,
          },
        },
      },
      rooms: {
        r_persist: {
          persistent: true,
          instances: [
            ["ctrl", 10, 20],
            ["prop", 100, 120],
          ],
        },
        r_main: {
          instances: [["mover", 50, 60]],
        },
        r_other: {
          instances: [],
        },
      },
    });
    pack.backgrounds = [{ name: "bg0", width: 16, height: 16, image: null }];
    pack.paths = [
      {
        name: "p0",
        kind: 0,
        closed: false,
        precision: 4,
        points: [
          { x: 0, y: 0, speed: 100 },
          { x: 100, y: 0, speed: 100 },
        ],
      },
    ];
    pack.timelines = [
      {
        name: "tl0",
        moments: [
          {
            step: 5,
            actions: [
              {
                libId: 1, id: 603, kind: 7, execType: 2, question: false, not: false, relative: false,
                appliesTo: -1, function: "", code: "", args: ["tl_hit = 1;"], argKinds: [1],
              },
            ],
          },
        ],
      },
    ];

    const storage = new MemoryStorage();
    const g = new Game(pack, { gfx: new NullGfx(), storage, seed: 42 });
    g.start();

    // Mutate prop in persistent room, then move to r_main so r_persist is parked in stored rooms.
    const propInst = g.room.all.find((i) => i.object === 1)!;
    propInst.vars.tag = "parked_in_persist";
    propInst.vars.count = 77;
    g.requestRoom(1);
    g.step();
    expect(g.room.index).toBe(1);
    expect(g.getStoredRooms().length).toBe(1);

    // Save the game in r_main!
    const ctrl = g.room.all.find((i) => i.object === 0)!;
    g.interp.run(g.interp.compile(`game_save("slot1");`, "save"), ctrl, ctrl);
    expect(g.files.fileExists("slot1")).toBe(true);

    // Capture RNG seed before mutating so we can verify GM 6/7 does NOT rewind RandSeed on game_load.
    g.rng.seed(999999);
    const seedBeforeLoad = g.rng.getSeed();
    g.score = 0;
    g.lives = 99;
    g.health = 1;
    g.globals.num = 9999;
    g.globals.g_shared = "mutated";
    g.globals.extra_after_save = "should_vanish";
    g.draw.color = 0;
    g.draw.alpha = 1;
    g.draw.halign = 0;
    g.draw.valign = 0;
    g.window.cursor = -1;
    g.room.viewsEnabled = false;
    g.room.bgColor = 0;
    g.room.caption = "Mutated";
    ctrl.x = 555;
    ctrl.y = 666;
    ctrl.alarm[0] = -1;
    ctrl.vars.my_val = -1;
    g.requestRoom(2);
    g.step();
    expect(g.room.index).toBe(2);

    // Trigger game_load("slot1") and step once to settle.
    g.interp.run(g.interp.compile(`game_load("slot1");`, "load"), ctrl, ctrl);
    g.step();

    // Verify we are back in r_main with all GM 6/7 saved state restored!
    expect(g.room.index).toBe(1);
    expect(g.getStoredRooms().length).toBe(1);
    expect(g.score).toBe(120);
    expect(g.lives).toBe(3);
    expect(g.health).toBe(77.5);
    expect(global(g, "num")).toBe(42);
    expect(global(g, "g_shared")).toBe("hello");
    expect(g.globals.extra_after_save).toBeUndefined();
    expect(g.globalNames.has("g_shared")).toBe(true);

    // Check sparse 2D array in globals and instance vars
    const loadedCtrl = g.room.all.find((i) => i.object === 0)!;
    g.interp.run(
      g.interp.compile(`global.check_arr = global.arr[3, 5]; global.check_grid = my_grid[2, 4];`, "check"),
      loadedCtrl,
      loadedCtrl,
    );
    expect(global(g, "check_arr")).toBe("cell_3_5");
    expect(global(g, "check_grid")).toBe(888);

    // Per GM 6/7 DoSaveGame (0x4d8ec0 / 0x4cd7f0), draw state, window cursor, and RandSeed are NOT saved.
    expect(g.draw.color).toBe(0);
    expect(g.draw.alpha).toBe(1);
    expect(g.draw.halign).toBe(0);
    expect(g.draw.valign).toBe(0);
    expect(g.window.cursor).toBe(-1);
    expect(g.rng.getSeed()).toBe(seedBeforeLoad);

    // Check instance fields (alarms, speed, path, timeline)
    expect(loadedCtrl.alarm[0]).toBe(5);
    expect(loadedCtrl.alarm[3]).toBe(12);
    expect(loadedCtrl.vars.my_val).toBe(99);
    expect(loadedCtrl.friction).toBe(0.25);
    expect(loadedCtrl.gravity).toBe(0.5);
    expect(loadedCtrl.image_xscale).toBe(2);
    expect(loadedCtrl.image_yscale).toBe(3);
    expect(loadedCtrl.image_angle).toBe(30);
    expect(loadedCtrl.image_alpha).toBe(0.75);
    expect(loadedCtrl.image_blend).toBe(65280);
    expect(loadedCtrl.depth).toBe(-50);

    const loadedMover = g.room.all.find((i) => i.object === 2)!;
    expect(loadedMover.path_index).toBe(0);
    expect(loadedMover.path_position).toBeCloseTo(0.4, 5);
    expect(loadedMover.timeline_index).toBe(0);
    expect(loadedMover.timeline_position).toBe(3);

    // Step 3 more times and verify timeline moment at step 5 fires!
    g.step();
    g.step();
    g.step();
    expect(loadedMover.vars.tl_hit).toBe(1);

    // Return to persistent room r_persist and verify its parked state (views, backgrounds, tiles, prop) survived!
    g.requestRoom(0);
    g.step();
    expect(g.room.index).toBe(0);
    expect(g.room.viewsEnabled).toBe(true);
    expect(g.room.views[0]!.x).toBe(16);
    expect(g.room.views[0]!.y).toBe(24);
    expect(g.room.bgColor).toBe(12345);
    expect(g.room.backgrounds[0]!.visible).toBe(true);
    expect(g.room.tiles.length).toBe(1);
    expect(g.room.tiles[0]!.x).toBe(40);
    const restoredProp = g.room.all.find((i) => i.object === 1)!;
    expect(restoredProp.vars.tag).toBe("parked_in_persist");
    expect(restoredProp.vars.count).toBe(77);
  });

  test("game_load takes effect at the end of the step, not inside the calling event, and skips Room End/Start/Create", () => {
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              global.creates = 1;
              global.room_ends = 0;
              global.room_starts = 0;
              global.after_load_in_event = 0;
              global.end_step_ran = 0;
              state = "initial";
            `,
            roomStart: `global.room_starts += 1;`,
            roomEnd: `global.room_ends += 1;`,
            step: `
              if (state == "save") {
                state = "saved";
                game_save("cp");
                state = "after_save";
              } else if (state == "load") {
                game_load("cp");
                // The calling event finishes before the load takes effect!
                global.after_load_in_event = 1;
                state = "still_in_event";
              }
            `,
            endStep: `
              global.end_step_ran += 1;
            `,
          },
        },
      },
      rooms: {
        r: { instances: [["o", 0, 0]] },
      },
    });

    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    const inst = g.room.all[0]!;
    expect(global(g, "creates")).toBe(1);
    expect(global(g, "room_starts")).toBe(1);

    // Step 1: save when state == "saved"
    inst.vars.state = "save";
    g.step();
    expect(inst.vars.state).toBe("after_save");
    expect(global(g, "end_step_ran")).toBe(1);

    // Step 2: trigger game_load in normal step
    inst.vars.state = "load";
    g.step();

    // The load took effect at the end of step 2, restoring state to "saved":
    const restored = g.room.all[0]!;
    expect(restored.vars.state).toBe("saved");
    // The rest of the calling event ran before load (overwritten by restored globals on load)
    expect(global(g, "after_load_in_event")).toBe(0);
    // End Step did NOT run after sceneChange was set in Step, and restored end_step_ran was 0 when saved
    expect(global(g, "end_step_ran")).toBe(0);
    // Room End / Room Start / Create did NOT re-run
    expect(global(g, "creates")).toBe(1);
    expect(global(g, "room_ends")).toBe(0);
    expect(global(g, "room_starts")).toBe(1);
  });

  test("a save survives across a brand new Game instance sharing the same StoragePort", () => {
    const pack = fixturePack({
      objects: {
        player: {
          events: {
            create: `hp = 100;`,
          },
        },
      },
      rooms: {
        r1: { instances: [["player", 10, 20]] },
        r2: { instances: [["player", 200, 300]] },
      },
    });

    const storage = new MemoryStorage();

    // First session: advance to r2, modify player, save.
    const g1 = new Game(pack, { gfx: new NullGfx(), storage, seed: 7 });
    g1.start();
    g1.requestRoom(1);
    g1.step();
    const p1 = g1.room.all[0]!;
    p1.x = 245;
    p1.y = 312;
    p1.vars.hp = 37;
    g1.score = 500;
    g1.interp.run(g1.interp.compile(`game_save("checkpoint");`, "s"), p1, p1);

    // Second session: brand new Game on the same storage starts in r1, loads checkpoint.
    const g2 = new Game(pack, { gfx: new NullGfx(), storage, seed: 99 });
    g2.start();
    expect(g2.room.index).toBe(0);
    expect(g2.score).toBe(0);
    const p2 = g2.room.all[0]!;
    g2.interp.run(g2.interp.compile(`game_load("checkpoint");`, "l"), p2, p2);
    g2.step();

    expect(g2.room.index).toBe(1);
    expect(g2.score).toBe(500);
    const restored = g2.room.all[0]!;
    expect(restored.x).toBe(245);
    expect(restored.y).toBe(312);
    expect(restored.vars.hp).toBe(37);
  });

  test("missing save file is a silent no-op (matching GM 6/7 DoLoadGame); corrupted, wrong-version, or foreign saves throw GmlError", () => {
    const packA = fixturePack({
      objects: { o: {} },
      rooms: { rA: { instances: [["o", 0, 0]] } },
    });
    const packB = fixturePack({
      objects: { o: {} },
      rooms: { rB: { instances: [["o", 0, 0]] } },
    });
    const storage = new MemoryStorage();

    const gA = new Game(packA, { gfx: new NullGfx(), storage, seed: 1 });
    gA.start();
    const oA = gA.room.all[0]!;

    // Missing file: GM 6/7 DoLoadGame (0x4d8c0a / 0x4cd532) checks FileExists and returns silently.
    gA.score = 123;
    gA.interp.run(gA.interp.compile(`game_load("does_not_exist");`, "missing"), oA, oA);
    gA.step();
    expect(gA.score).toBe(123);
    expect(gA.errorOccurred).toBe(false);

    // Corrupted file
    gA.files.writeBytes("corrupt", new TextEncoder().encode("not json at all"));
    gA.interp.run(gA.interp.compile(`game_load("corrupt");`, "corrupt"), oA, oA);
    expect(() => gA.step()).toThrow(/Failed to load game from file corrupt/);

    // Wrong version
    gA.files.writeBytes("oldver", new TextEncoder().encode(JSON.stringify({ magic: "GMSV", version: 1 })));
    gA.interp.run(gA.interp.compile(`game_load("oldver");`, "oldver"), oA, oA);
    expect(() => gA.step()).toThrow(/Cannot load game saved with other version\./);

    // Save from game A, try to load in game B
    gA.interp.run(gA.interp.compile(`game_save("from_a");`, "saveA"), oA, oA);
    const gB = new Game(packB, { gfx: new NullGfx(), storage, seed: 1 });
    gB.start();
    const oB = gB.room.all[0]!;
    gB.interp.run(gB.interp.compile(`game_load("from_a");`, "loadInB"), oB, oB);
    expect(() => gB.step()).toThrow(/This is a save file for a different game!/);
  });

  test("saves and restores deactivated instances and clears input on deferred game_load", () => {
    const pack = fixturePack({
      objects: {
        ctrl: {},
        sleeper: { events: { create: `tag = "asleep";` } },
      },
      rooms: {
        r: {
          instances: [
            ["ctrl", 0, 0],
            ["sleeper", 10, 20],
          ],
        },
      },
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    const ctrl = g.room.all.find((i) => i.object === 0)!;
    g.interp.run(
      g.interp.compile(`instance_deactivate_object(sleeper); game_save("deact"); instance_activate_all();`, "s"),
      ctrl,
      ctrl,
    );
    expect(g.room.all.find((i) => i.object === 1)!.active).toBe(true);

    g.keyDown(39);
    g.interp.run(g.interp.compile(`game_load("deact");`, "l"), ctrl, ctrl);
    g.step();
    expect(g.input.keyboardCheck(39)).toBe(false);
    const sleeper = g.room.all.find((i) => i.object === 1)!;
    expect(sleeper.active).toBe(false);
    expect(sleeper.vars.tag).toBe("asleep");
  });

  test("does not restore data structures (ds_list) or surfaces, matching GM 6/7 manual", () => {
    const pack = fixturePack({
      objects: {
        o: {
          events: {
            create: `
              global.list = ds_list_create();
              ds_list_add(global.list, 10);
              game_save("ds_test");
              ds_list_add(global.list, 20);
            `,
          },
        },
      },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    const o = g.room.all[0]!;
    g.interp.run(g.interp.compile(`game_load("ds_test");`, "l"), o, o);
    g.step();
    // ds_list is not saved/restored by GM 6/7, so the item added after save remains in the list.
    const restored = g.room.all[0]!;
    g.interp.run(g.interp.compile(`global.sz = ds_list_size(global.list);`, "sz"), restored, restored);
    expect(global(g, "sz")).toBe(2);
  });

  test("action_save_game and action_load_game aliases work", () => {
    const pack = fixturePack({
      objects: { o: { events: { create: `v = 1;` } } },
      rooms: { r: { instances: [["o", 0, 0]] } },
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    const o = g.room.all[0]!;
    g.interp.run(g.interp.compile(`v = 55; action_save_game("act"); v = 99; action_load_game("act");`, "a"), o, o);
    g.step();
    expect(g.room.all[0]!.vars.v).toBe(55);
  });
});
