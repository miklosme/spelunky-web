import { describe, expect, test } from "bun:test";
import { fixturePack, global } from "./fixture.ts";
import { Game } from "./game.ts";
import { EV, EV_OTHER, type PackAction, type PackEvent } from "./pack.ts";
import { NullGfx } from "./ports.ts";

const codeAction = (code: string): PackAction => ({
  libId: 1,
  id: 603,
  kind: 7,
  execType: 2,
  question: false,
  not: false,
  relative: false,
  appliesTo: -1,
  function: "",
  code: "",
  args: [code],
  argKinds: [1],
});

const ev = (type: number, subtype: number, code: string): PackEvent => ({
  type,
  subtype,
  actions: [codeAction(code)],
});

describe("GM 6/7 step loop & room lifecycle order", () => {
  test("room start runs instance creation code before Create event (GM6 0x4ecc89->0x4ecca3, GM7 0x54028e->0x5402a8)", () => {
    const pack = fixturePack({
      objects: {
        floor: {
          events: {
            create: `
              depth = abs(z2);
              global.log += "create:" + string(z2) + ",";
            `,
          },
        },
        ctrl: {
          events: {
            roomStart: `global.log += "roomStart,";`,
          },
        },
      },
      rooms: {
        r0: {
          creationCode: `global.log += "roomCC,";`,
          instances: [
            ["floor", 10, 20],
            ["ctrl", 0, 0],
          ],
        },
      },
    });
    // Set instance creation code on `floor`, mirroring Mondo Agency `floorobj` (`z2=620; depth=abs(z2)`).
    pack.rooms[0]!.instances[0]!.creationCode = `global.log = "instCC,"; z2 = 620;`;
    // Also add Game Start event to ctrl to verify full room-start order: instCC -> Create -> Game Start -> roomCC -> Room Start.
    pack.objects[1]!.events.push(ev(EV.OTHER, EV_OTHER.GAME_START, `global.log += "gameStart,";`));

    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();

    expect(global(g, "log")).toBe("instCC,create:620,gameStart,roomCC,roomStart,");
    expect(g.room.all[0]!.depth).toBe(620);
  });

  test("movement runs friction/gravity -> path -> End of Path -> x+=hspeed in one loop (GM6 0x4ed215, GM7 0x54083b)", () => {
    const pack = fixturePack({
      objects: {
        runner: {
          events: {
            create: `
              path_start(p0, 10, 0, true);
            `,
          },
        },
        still: {
          events: {
            create: `
              speed = 0;
              friction = -2;
            `,
          },
        },
      },
      rooms: {
        r0: {
          instances: [
            ["runner", 0, 0],
            ["still", 50, 50],
          ],
        },
      },
    });
    pack.paths = [
      {
        name: "p0",
        kind: 0,
        closed: false,
        precision: 4,
        points: [
          { x: 0, y: 0, speed: 100 },
          { x: 10, y: 0, speed: 100 },
        ],
      },
    ];
    pack.objects[0]!.events.push(
      ev(EV.OTHER, EV_OTHER.END_OF_PATH, `global.eop_x = x; hspeed = 7;`),
    );

    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    g.step();

    // Path advances from (0,0) to (10,0), fires End of Path at x=10 setting hspeed=7,
    // and THEN applies x += hspeed on the same step -> x === 17.
    expect(global(g, "eop_x")).toBe(10);
    expect(g.room.all[0]!.x).toBe(17);
    // Negative friction on an instance with speed === 0 must leave speed === 0 (GM7 0x4ad8a1).
    expect(g.room.all[1]!.speed).toBe(0);
    expect(g.room.all[1]!.x).toBe(50);
  });

  test("EV_KEYBOARD fires when a key is pressed and released in the same step (GM6 0x4e9608, GM7 0x53c6d0)", () => {
    const pack = fixturePack({
      objects: {
        probe: {
          events: {
            create: `global.log = "";`,
            key65: `global.log += "kdA,";`,
            key1: `global.log += "any,";`,
            key0: `global.log += "none,";`,
            press65: `global.log += "kpA,";`,
            release65: `global.log += "krA,";`,
          },
        },
      },
      rooms: {
        r0: { instances: [["probe", 0, 0]] },
      },
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    // Press and release 'A' before the step ticks.
    g.keyDown(65);
    g.keyUp(65);
    g.step();
    expect(global(g, "log")).toBe("kdA,any,kpA,krA,");
  });

  test("mouse events interleave instance/global per button, fire 12/13 before 53-58, and check down||pressed (GM6 0x4e99dc, GM7 0x53caa4)", () => {
    const pack = fixturePack({
      sprites: [
        {
          name: "sBox",
          width: 40,
          height: 40,
          originX: 0,
          originY: 0,
          bbox: { left: 0, top: 0, right: 39, bottom: 39 },
          precise: false,
          frames: [{ page: 0, x: 0, y: 0, w: 40, h: 40 }],
          masks: [],
        },
      ],
      objects: {
        btn: {
          sprite: 0,
          events: { create: `global.log = "";` },
        },
      },
      rooms: { r0: { instances: [["btn", 100, 100]] } },
    });
    const labels: [number, string][] = [
      [0, "L"], [1, "R"], [3, "none"],
      [4, "Lp"], [5, "Rp"], [7, "Lr"], [8, "Rr"],
      [10, "enter"], [11, "leave"],
      [12, "GanyP"], [13, "GanyR"],
      [50, "GL"], [51, "GR"],
      [53, "GLp"], [54, "GRp"], [56, "GLr"], [57, "GRr"],
      [60, "Wup"],
    ];
    for (const [sub, name] of labels) {
      pack.objects[0]!.events.push(ev(EV.MOUSE, sub, `global.log += "${name},";`));
    }
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();

    // Same-step click (press + release) over instance + wheel up:
    // L+GL still fire (down || pressed), no-button does NOT fire, then Lp->GanyP->GLp, Lr->GanyR->GLr, enter, Wup.
    g.mouseMove(110, 110);
    g.mouseDown(1);
    g.mouseUp(1);
    g.mouseWheelUp();
    g.step();
    expect(global(g, "log")).toBe("L,GL,Lp,GanyP,GLp,Lr,GanyR,GLr,enter,Wup,");
  });

  test("Outside/Boundary View events require viewsEnabled, view.visible, and active instance (GM7 0x53d276, 0x53d28a, 0x53d305)", () => {
    const pack = fixturePack({
      objects: {
        dot: {
          events: { create: `global.hits = 0;` },
        },
      },
      rooms: {
        r0: {
          instances: [["dot", 500, 500]],
        },
      },
    });
    pack.objects[0]!.events.push(ev(EV.OTHER, 40, `global.hits += 1;`));
    pack.rooms[0]!.enableViews = false;
    pack.rooms[0]!.views = [
      { visible: false, x: 0, y: 0, w: 100, h: 100, portX: 0, portY: 0, portW: 100, portH: 100, hborder: 0, vborder: 0, hspeed: -1, vspeed: -1, follow: -1 },
    ];

    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    // Views disabled & view 0 invisible -> must NOT fire.
    g.step();
    expect(global(g, "hits")).toBe(0);

    // Views enabled, view 0 still invisible -> must NOT fire.
    g.room.viewsEnabled = true;
    g.step();
    expect(global(g, "hits")).toBe(0);

    // View 0 visible, instance deactivated -> must NOT fire.
    g.room.views[0]!.visible = true;
    g.room.all[0]!.active = false;
    g.step();
    expect(global(g, "hits")).toBe(0);

    // View 0 visible and instance active -> fires once.
    g.room.all[0]!.active = true;
    g.step();
    expect(global(g, "hits")).toBe(1);
  });

  test("instance created during Draw event is drawn in the same frame (GM6 0x4b4fce, GM7 0x4c057c)", () => {
    const pack = fixturePack({
      objects: {
        spawner: {
          events: {
            create: `global.log = ""; spawned = false;`,
            draw: `
              global.log += "spawner,";
              if (!spawned) {
                spawned = true;
                instance_create(0, 0, child);
              }
            `,
          },
        },
        child: {
          events: {
            draw: `global.log += "child,";`,
          },
        },
      },
      rooms: {
        r0: { instances: [["spawner", 0, 0]] },
      },
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    // LoadRoom itself draws the initial frame; child spawned during spawner's Draw must also draw.
    g.start();
    expect(global(g, "log")).toBe("spawner,child,");
  });

  test("full single-step phase order matches GM 6/7 DoStep (GM6 0x4ed108, GM7 0x540714)", () => {
    const pack = fixturePack({
      sprites: [
        {
          name: "sAnim",
          width: 8,
          height: 8,
          originX: 0,
          originY: 0,
          bbox: { left: 0, top: 0, right: 7, bottom: 7 },
          precise: false,
          frames: [
            { page: 0, x: 0, y: 0, w: 8, h: 8 },
            { page: 0, x: 8, y: 0, w: 8, h: 8 },
          ],
          masks: [],
        },
      ],
      objects: {
        actor: {
          sprite: 0,
          events: {
            create: `
              global.log = "";
              alarm[0] = 1;
              hspeed = 5;
              image_index = 1;
              image_speed = 1;
            `,
            beginStep: `global.log += "bstep(xp=" + string(xprevious) + "),";`,
            alarm0: `global.log += "alarm0,";`,
            key65: `global.log += "kd,";`,
            press65: `global.log += "kp,";`,
            release65: `global.log += "kr,";`,
            step: `global.log += "step(x=" + string(x) + "),";`,
            endStep: `global.log += "estep(x=" + string(x) + "),";`,
            draw: `global.log += "draw(img=" + string(image_index) + "),";`,
          },
        },
      },
      rooms: {
        r0: { width: 100, height: 100, instances: [["actor", 98, 10]] },
      },
    });
    pack.objects[0]!.events.push(
      ev(EV.MOUSE, 53, `global.log += "mouse,";`),
      ev(EV.OTHER, EV_OTHER.OUTSIDE_ROOM, `global.log += "outside(x=" + string(x) + "),";`),
      ev(EV.OTHER, EV_OTHER.ANIMATION_END, `global.log += "animEnd(img=" + string(image_index) + "),";`),
    );

    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    // Reset log after LoadRoom's initial draw.
    g.globals.log = "";
    g.keyDown(65);
    g.keyUp(65);
    g.mouseDown(1);
    g.step();

    expect(global(g, "log")).toBe(
      "bstep(xp=98),alarm0,kd,kp,kr,mouse,step(x=98),outside(x=103),estep(x=103),draw(img=1),animEnd(img=0),",
    );
  });

  test("same-step creation visibility: snapshot per object, later object visible, destroyed skipped (GM7 0x53cf74)", () => {
    const pack = fixturePack({
      objects: {
        a: {
          events: {
            create: `tag = "init";`,
            step: `
              global.log += "a:" + tag + ",";
              if (tag == "init") {
                var same, later;
                same = instance_create(0, 0, a);
                same.tag = "same";
                later = instance_create(0, 0, b);
                later.tag = "later";
                with (c) instance_destroy();
              }
            `,
          },
        },
        b: {
          events: {
            step: `global.log += "b:" + tag + ",";`,
          },
        },
        c: {
          events: {
            step: `global.log += "c,";`,
          },
        },
      },
      rooms: {
        r0: {
          instances: [
            ["a", 0, 0],
            ["c", 0, 0],
          ],
        },
      },
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    g.globals.log = "";
    g.step();
    // `a` created during `a`'s Step is NOT run in this step (count snapshotted per object),
    // `b` (higher object index) IS run in this step, and `c` destroyed by `a` is skipped.
    expect(global(g, "log")).toBe("a:init,b:later,");
  });

  test("with, instance_find, and instance_nearest/furthest ties keep first visited (GM7 0x52c3b4, 0x4d7754)", () => {
    const pack = fixturePack({
      objects: {
        item: {},
        ctrl: {
          events: {
            step: `
              global.withOrder = "";
              with (item) global.withOrder += string(id) + ",";
              global.find0 = instance_find(item, 0);
              global.find1 = instance_find(item, 1);
              global.nearest = instance_nearest(50, 50, item);
              global.furthest = instance_furthest(50, 50, item);
            `,
          },
        },
      },
      rooms: {
        r0: {
          instances: [
            ["item", 40, 50], // dist 10 from (50,50)
            ["item", 60, 50], // dist 10 from (50,50) - tie!
            ["ctrl", 0, 0],
          ],
        },
      },
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    const id0 = g.room.all[0]!.id;
    const id1 = g.room.all[1]!.id;
    g.step();
    expect(global(g, "withOrder")).toBe(`${id0},${id1},`);
    expect(global(g, "find0")).toBe(id0);
    expect(global(g, "find1")).toBe(id1);
    expect(global(g, "nearest")).toBe(id0);
    expect(global(g, "furthest")).toBe(id0);
  });

  test("room_goto halts further events in the step, runs EndRoom at step end, and ignores room_goto inside Room End (GM7 0x4b36fc, 0x540448)", () => {
    const pack = fixturePack({
      objects: {
        mover: {
          events: {
            step: `
              global.log += "step,";
              room_goto(r1);
            `,
            endStep: `global.log += "estep,";`,
            roomEnd: `
              global.log += "roomEnd,";
              room_goto(r2);
            `,
          },
        },
        arrived: {
          events: {
            create: `global.log += "r1Create,";`,
            roomStart: `global.log += "r1Start,";`,
          },
        },
        wrong: {
          events: {
            create: `global.log += "r2Create,";`,
          },
        },
      },
      rooms: {
        r0: { instances: [["mover", 0, 0]] },
        r1: { instances: [["arrived", 0, 0]] },
        r2: { instances: [["wrong", 0, 0]] },
      },
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    g.globals.log = "";
    g.step();
    // End Step must NOT run after room_goto(r1); Room End's room_goto(r2) must be ignored.
    expect(global(g, "log")).toBe("step,roomEnd,r1Create,r1Start,");
    expect(g.room.index).toBe(1);
  });
});
