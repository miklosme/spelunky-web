import { describe, expect, test } from "bun:test";
import { fixturePack, global, run } from "./fixture.ts";
import { Game } from "./game.ts";
import { EV, EV_OTHER, type GamePack, type PackAction, type PackPath, type PackTimeline } from "./pack.ts";
import { RuntimePath } from "./paths.ts";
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

function makeGame(
  pack: GamePack,
  opts?: {
    paths?: (PackPath | null)[];
    timelines?: (PackTimeline | null)[];
    endOfPath?: Record<string, string>;
  },
): Game {
  if (opts?.paths) pack.paths = opts.paths;
  if (opts?.timelines) pack.timelines = opts.timelines;
  if (opts?.endOfPath) {
    for (const [objName, code] of Object.entries(opts.endOfPath)) {
      const obj = pack.objects.find((o) => o?.name === objName);
      if (!obj) throw new Error(`No object ${objName}`);
      obj.events.push({ type: EV.OTHER, subtype: EV_OTHER.END_OF_PATH, actions: [codeAction(code)] });
    }
  }
  const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
  g.start();
  return g;
}

/** Reference OpenGMK smooth subdivision for independent verification. */
function expectedSmoothNodes(
  pts: { x: number; y: number; speed: number }[],
  closed: boolean,
  precision: number,
) {
  const nodes: { x: number; y: number; speed: number; dist: number }[] = [];
  const dist = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    Math.sqrt((b.x - a.x) ** 2 + (b.y - a.y) ** 2);
  const half = (a: { x: number; y: number; speed: number }, b: { x: number; y: number; speed: number }) => ({
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    speed: (a.speed + b.speed) / 2,
  });
  const push = (p: { x: number; y: number; speed: number }) => {
    const prev = nodes[nodes.length - 1];
    nodes.push({ ...p, dist: prev ? prev.dist + dist(prev, p) : 0 });
  };
  const subdiv = (
    prec: number,
    p1: { x: number; y: number; speed: number },
    p2: { x: number; y: number; speed: number },
    p3: { x: number; y: number; speed: number },
  ) => {
    if (prec <= 0) return;
    const avg = {
      x: (p1.x + 2 * p2.x + p3.x) / 4,
      y: (p1.y + 2 * p2.y + p3.y) / 4,
      speed: (p1.speed + 2 * p2.speed + p3.speed) / 4,
    };
    if (dist(p1, p2) > 4) subdiv(prec - 1, p1, half(p1, p2), avg);
    push(avg);
    if (dist(p2, p3) > 4) subdiv(prec - 1, avg, half(p2, p3), p3);
  };
  if (!closed) push(pts[0]!);
  const loopCount = closed ? pts.length : Math.max(0, pts.length - 2);
  for (let i = 0; i < loopCount; i++) {
    const p0 = pts[i % pts.length]!;
    const p1 = pts[(i + 1) % pts.length]!;
    const p2 = pts[(i + 2) % pts.length]!;
    subdiv(precision, half(p0, p1), p1, half(p1, p2));
  }
  if (closed) push(nodes[0] ?? pts[0]!);
  else push(pts[pts.length - 1]!);
  return nodes;
}

describe("paths: geometry and sampling", () => {
  test("straight open and closed paths match exact segment interpolation", () => {
    const open = new RuntimePath("straight_open", false, false, 4, [
      { x: 0, y: 0, speed: 100 },
      { x: 100, y: 0, speed: 50 },
      { x: 100, y: 100, speed: 200 },
    ]);
    expect(open.length).toBeCloseTo(200, 10);
    expect(open.getPoint(0)).toEqual({ x: 0, y: 0, speed: 100 });
    expect(open.getPoint(0.25)).toEqual({ x: 50, y: 0, speed: 75 });
    expect(open.getPoint(0.5)).toEqual({ x: 100, y: 0, speed: 50 });
    expect(open.getPoint(0.75)).toEqual({ x: 100, y: 50, speed: 125 });
    expect(open.getPoint(1)).toEqual({ x: 100, y: 100, speed: 200 });
    // Out-of-bounds clamp to start / end
    expect(open.getPoint(-0.5)).toEqual({ x: 0, y: 0, speed: 100 });
    expect(open.getPoint(1.5)).toEqual({ x: 100, y: 100, speed: 200 });

    const closed = new RuntimePath("straight_closed", false, true, 4, [
      { x: 0, y: 0, speed: 100 },
      { x: 30, y: 0, speed: 100 },
      { x: 30, y: 40, speed: 100 },
    ]);
    // Perimeter of 30-40-50 right triangle = 120
    expect(closed.length).toBeCloseTo(120, 10);
    // At offset 0.25 -> distance 30 -> vertex (30, 0)
    expect(closed.getPoint(0.25).x).toBeCloseTo(30, 10);
    expect(closed.getPoint(0.25).y).toBeCloseTo(0, 10);
    // At offset 1 -> back to (0, 0)
    expect(closed.getPoint(1).x).toBeCloseTo(0, 10);
    expect(closed.getPoint(1).y).toBeCloseTo(0, 10);
  });

  test("smooth open and closed paths match OpenGMK subdivision formulas", () => {
    const pts = [
      { x: 0, y: 0, speed: 100 },
      { x: 100, y: 0, speed: 150 },
      { x: 100, y: 100, speed: 50 },
      { x: 0, y: 100, speed: 200 },
    ];

    for (const closed of [false, true]) {
      for (const precision of [1, 4]) {
        const path = new RuntimePath("s", true, closed, precision, pts);
        const ref = expectedSmoothNodes(pts, closed, precision);
        expect(path.controlNodes.length).toBe(ref.length);
        const refLen = ref[ref.length - 1]!.dist;
        expect(path.length).toBeCloseTo(refLen, 10);

        for (let i = 0; i < ref.length; i++) {
          expect(path.controlNodes[i]!.point.x).toBeCloseTo(ref[i]!.x, 10);
          expect(path.controlNodes[i]!.point.y).toBeCloseTo(ref[i]!.y, 10);
          expect(path.controlNodes[i]!.point.speed).toBeCloseTo(ref[i]!.speed, 10);
          expect(path.controlNodes[i]!.distance).toBeCloseTo(ref[i]!.dist, 10);
        }

        // Open smooth starts at pts[0] and ends at pts[last]; closed smooth starts and ends at same point
        if (!closed) {
          expect(path.getPoint(0)).toEqual(pts[0]!);
          expect(path.getPoint(1)).toEqual(pts[pts.length - 1]!);
        } else {
          expect(path.getPoint(0).x).toBeCloseTo(path.getPoint(1).x, 10);
          expect(path.getPoint(0).y).toBeCloseTo(path.getPoint(1).y, 10);
        }
      }
    }

    // Degenerate 0-point and 1-point paths
    const empty = new RuntimePath("empty", false, true, 4, []);
    expect(empty.length).toBe(0);
    expect(empty.getPoint(0.5)).toEqual({ x: 0, y: 0, speed: 0 });

    const single = new RuntimePath("single", true, true, 4, [{ x: 12, y: 34, speed: 80 }]);
    expect(single.length).toBe(0);
    expect(single.getPoint(0.5)).toEqual({ x: 12, y: 34, speed: 80 });
  });
});

describe("paths: movement, end actions and collision rollback", () => {
  const linePath: PackPath = {
    name: "p_line",
    kind: 0,
    closed: false,
    precision: 4,
    points: [
      { x: 10, y: 20, speed: 100 },
      { x: 110, y: 20, speed: 100 },
    ],
  };

  test("path_action_stop stops at end, clears path_index and fires End of Path", () => {
    const pack = fixturePack({
      objects: {
        mover: {
          events: {
            create: "global.ends = 0; path_start(p_line, 40, path_action_stop, true);",
          },
        },
      },
      rooms: { r: { instances: [["mover", 0, 0]] } },
    });
    const g = makeGame(pack, {
      paths: [linePath],
      endOfPath: { mover: "global.ends += 1;" },
    });
    const inst = g.room.all[0]!;
    expect(inst.x).toBe(10);
    expect(inst.y).toBe(20);
    expect(inst.path_index).toBe(0);

    g.step(); // pos 0.4 -> x = 50
    expect(inst.x).toBeCloseTo(50, 8);
    expect(inst.path_position).toBeCloseTo(0.4, 8);
    expect(global(g, "ends")).toBe(0);

    g.step(); // pos 0.8 -> x = 90
    expect(inst.x).toBeCloseTo(90, 8);
    expect(global(g, "ends")).toBe(0);

    g.step(); // pos >= 1 -> clamps to 1, path_index = -1, x = 110, fires End of Path
    expect(inst.x).toBeCloseTo(110, 8);
    expect(inst.path_position).toBe(1);
    expect(inst.path_index).toBe(-1);
    expect(global(g, "ends")).toBe(1);

    // Further steps do not move or re-fire
    g.step();
    expect(inst.x).toBeCloseTo(110, 8);
    expect(global(g, "ends")).toBe(1);
  });

  test("path_action_restart wraps back to start and fires End of Path", () => {
    const pack = fixturePack({
      objects: {
        mover: {
          events: {
            create: "global.ends = 0; path_start(p_line, 40, path_action_restart, true);",
          },
        },
      },
      rooms: { r: { instances: [["mover", 0, 0]] } },
    });
    const g = makeGame(pack, {
      paths: [linePath],
      endOfPath: { mover: "global.ends += 1;" },
    });
    const inst = g.room.all[0]!;
    g.step(); // 0.4
    g.step(); // 0.8
    g.step(); // 1.2 -> wraps to 0.2 -> x = 30
    expect(inst.path_index).toBe(0);
    expect(inst.path_position).toBeCloseTo(0.2, 8);
    expect(inst.x).toBeCloseTo(30, 8);
    expect(global(g, "ends")).toBe(1);
  });

  test("path_action_continue shifts path_xstart and continues forward", () => {
    const pack = fixturePack({
      objects: {
        mover: {
          events: {
            create: "global.ends = 0; path_start(p_line, 40, path_action_continue, true);",
          },
        },
      },
      rooms: { r: { instances: [["mover", 0, 0]] } },
    });
    const g = makeGame(pack, {
      paths: [linePath],
      endOfPath: { mover: "global.ends += 1;" },
    });
    const inst = g.room.all[0]!;
    g.step(); // x = 50
    g.step(); // x = 90
    g.step(); // x = 130 (pos 0.2 from shifted xstart = 110)
    expect(inst.path_position).toBeCloseTo(0.2, 8);
    expect(inst.x).toBeCloseTo(130, 8);
    expect(inst.y).toBeCloseTo(20, 8);
    expect(global(g, "ends")).toBe(1);
  });

  test("path_action_reverse bounces back and negates path_speed", () => {
    const pack = fixturePack({
      objects: {
        mover: {
          events: {
            create: "global.ends = 0; path_start(p_line, 40, path_action_reverse, true);",
          },
        },
      },
      rooms: { r: { instances: [["mover", 0, 0]] } },
    });
    const g = makeGame(pack, {
      paths: [linePath],
      endOfPath: { mover: "global.ends += 1;" },
    });
    const inst = g.room.all[0]!;
    g.step(); // 0.4 -> x = 50
    g.step(); // 0.8 -> x = 90
    g.step(); // 1.2 -> reversed to 0.8, speed = -40 -> x = 90
    expect(inst.path_position).toBeCloseTo(0.8, 8);
    expect(inst.path_speed).toBe(-40);
    expect(inst.x).toBeCloseTo(90, 8);
    expect(global(g, "ends")).toBe(1);

    g.step(); // 0.4 -> x = 50
    expect(inst.x).toBeCloseTo(50, 8);
    g.step(); // 0.0 -> reversed to 0.0, speed = +40 -> x = 10
    expect(inst.path_position).toBeCloseTo(0, 8);
    expect(inst.path_speed).toBe(40);
    expect(inst.x).toBeCloseTo(10, 8);
    expect(global(g, "ends")).toBe(2);
  });

  test("relative path_start, negative initial speed, path_scale and path_orientation", () => {
    const pack = fixturePack({
      objects: {
        rel: {
          events: {
            create: "path_start(p_line, 25, path_action_stop, false); path_scale = 2; path_orientation = 90;",
          },
        },
        back: {
          events: {
            create: "path_start(p_line, -25, path_action_stop, true);",
          },
        },
      },
      rooms: { r: { instances: [["rel", 200, 300], ["back", 0, 0]] } },
    });
    const g = makeGame(pack, { paths: [linePath] });
    const rel = g.room.all[0]!;
    const back = g.room.all[1]!;

    expect(rel.x).toBe(200);
    expect(rel.y).toBe(300);
    expect(back.x).toBe(110);
    expect(back.y).toBe(20);
    expect(back.path_position).toBe(1);

    g.step();
    // rel: offset = 25 / (100 * 2) = 0.125 -> scaled dx = 25, rotated 90 deg CCW -> (0, -25)
    expect(rel.x).toBeCloseTo(200, 8);
    expect(rel.y).toBeCloseTo(275, 8);
    expect(rel.direction).toBeCloseTo(90, 8);

    // back: OpenGMK gml/kernel.rs:4832-4833 stores path_xstart = path.end.x (110), then
    // game/movement.rs:122-136 adds (pt.x - path.start.x) = (85 - 10) = 75 -> x = 185, dir = 0.
    expect(back.path_position).toBeCloseTo(0.75, 8);
    expect(back.x).toBeCloseTo(185, 8);
    expect(back.y).toBeCloseTo(20, 8);
    expect(back.direction).toBeCloseTo(0, 8);
  });

  test("solid collision rolls back path_position to path_positionprevious", () => {
    const sprite = {
      name: "s_box",
      width: 16,
      height: 16,
      originX: 0,
      originY: 0,
      bbox: { left: 0, right: 15, top: 0, bottom: 15 },
      precise: false,
      frames: [{ page: 0, x: 0, y: 0, w: 16, h: 16 }],
      masks: [],
    };
    const pack = fixturePack({
      sprites: [sprite],
      objects: {
        wall: { solid: true, sprite: 0 },
        mover: {
          sprite: 0,
          events: {
            create: "global.hit = 0; path_start(p_line, 20, path_action_stop, true);",
            "collision:wall": "global.hit += 1;",
          },
        },
      },
      rooms: {
        r: {
          instances: [
            ["wall", 40, 20],
            ["mover", 10, 20],
          ],
        },
      },
    });
    const g = makeGame(pack, { paths: [linePath] });
    const mover = g.room.all[1]!;

    // Step 1: pos 0 -> 0.2, x = 30 (bbox 30..45 overlaps wall 40..55!)
    // Solid collision rolls back x, y, and path_position to previous (0), re-applies, still overlaps, rolls back again.
    g.step();
    expect(global(g, "hit")).toBe(1);
    expect(mover.x).toBeCloseTo(10, 8);
    expect(mover.path_position).toBeCloseTo(0, 8);
  });

  test("dynamic path creation and mutation built-ins", () => {
    const g = run(`
      var p, p2;
      p = path_add();
      path_add_point(p, 0, 0, 100);
      path_add_point(p, 100, 0, 100);
      global.exists = path_exists(p);
      global.num = path_get_number(p);
      global.len = path_get_length(p);
      global.midx = path_get_x(p, 0.5);

      p2 = path_duplicate(p);
      path_shift(p2, 10, 20);
      global.p2x = path_get_point_x(p2, 0);
      global.p2y = path_get_point_y(p2, 0);

      path_reverse(p2);
      global.revx = path_get_point_x(p2, 0);

      path_insert_point(p, 1, 50, 0, 50);
      global.ins_num = path_get_number(p);
      global.ins_spd = path_get_point_speed(p, 1);

      path_delete_point(p, 1);
      global.del_num = path_get_number(p);

      path_delete(p2);
      global.p2_exists = path_exists(p2);
    `);
    expect(global(g, "exists")).toBe(1);
    expect(global(g, "num")).toBe(2);
    expect(global(g, "len")).toBeCloseTo(100, 8);
    expect(global(g, "midx")).toBeCloseTo(50, 8);
    expect(global(g, "p2x")).toBe(10);
    expect(global(g, "p2y")).toBe(20);
    expect(global(g, "revx")).toBe(110);
    expect(global(g, "ins_num")).toBe(3);
    expect(global(g, "ins_spd")).toBe(50);
    expect(global(g, "del_num")).toBe(2);
    expect(global(g, "p2_exists")).toBe(0);
  });
});

describe("timelines", () => {
  test("moments fire once, in order, including multiple moments in one step and fractional speeds", () => {
    const tl: PackTimeline = {
      name: "tl_main",
      moments: [
        { step: 0, actions: [codeAction('global.log += "0,"')] },
        { step: 2, actions: [codeAction('global.log += "2,"')] },
        { step: 3, actions: [codeAction('global.log += "3,"')] },
        { step: 5, actions: [codeAction('global.log += "5,"')] },
      ],
    };
    const pack = fixturePack({
      objects: {
        ctrl: {
          events: {
            create: 'global.log = ""; timeline_index = tl_main; timeline_position = 0; timeline_speed = 0.5;',
          },
        },
      },
      rooms: { r: { instances: [["ctrl", 0, 0]] } },
    });
    const g = makeGame(pack, { timelines: [tl] });
    const inst = g.room.all[0]!;

    // Step 1: [0, 0.5) -> fires 0
    g.step();
    expect(global(g, "log")).toBe("0,");
    expect(inst.timeline_position).toBeCloseTo(0.5, 8);

    // Step 2: [0.5, 1.0) -> none
    g.step();
    expect(global(g, "log")).toBe("0,");

    // Jump speed to 5: [1.0, 6.0) -> fires 2, 3, 5 in ascending order in one step
    inst.timeline_speed = 5;
    g.step();
    expect(global(g, "log")).toBe("0,2,3,5,");
    expect(inst.timeline_position).toBeCloseTo(6, 8);

    // Pause (speed = 0): nothing fires
    inst.timeline_speed = 0;
    g.step();
    expect(global(g, "log")).toBe("0,2,3,5,");

    // Reverse (speed = -5): (1, 6] -> fires 5, 3, 2 in descending order
    inst.timeline_speed = -5;
    g.step();
    expect(global(g, "log")).toBe("0,2,3,5,5,3,2,");
    expect(inst.timeline_position).toBeCloseTo(1, 8);
  });

  test("moment modifying timeline_position persists and skips intermediate moments on later steps", () => {
    const tl: PackTimeline = {
      name: "tl_jump",
      moments: [
        { step: 0, actions: [codeAction('global.log += "A"; timeline_position = 10;')] },
        { step: 1, actions: [codeAction('global.log += "B";')] },
        { step: 10, actions: [codeAction('global.log += "C";')] },
      ],
    };
    const pack = fixturePack({
      objects: {
        ctrl: {
          events: {
            create: 'global.log = ""; timeline_index = tl_jump; timeline_position = 0; timeline_speed = 1;',
          },
        },
      },
      rooms: { r: { instances: [["ctrl", 0, 0]] } },
    });
    const g = makeGame(pack, { timelines: [tl] });
    g.step(); // fires 0, jumps position to 10
    expect(global(g, "log")).toBe("A");
    expect(g.room.all[0]!.timeline_position).toBe(10);
    g.step(); // fires 10, never fires 1
    expect(global(g, "log")).toBe("AC");
  });

  test("step order: Begin Step -> Timelines -> Alarms -> Step", () => {
    const tl: PackTimeline = {
      name: "tl_order",
      moments: [{ step: 0, actions: [codeAction('global.order += "T";')] }],
    };
    const pack = fixturePack({
      objects: {
        ctrl: {
          events: {
            create: 'global.order = ""; timeline_index = tl_order; alarm[0] = 1;',
            beginStep: 'global.order += "B";',
            alarm0: 'global.order += "A";',
            step: 'global.order += "S";',
          },
        },
      },
      rooms: { r: { instances: [["ctrl", 0, 0]] } },
    });
    const g = makeGame(pack, { timelines: [tl] });
    g.step();
    expect(global(g, "order")).toBe("BTAS");
  });

  test("dynamic timeline built-ins", () => {
    const g = run(`
      var t;
      t = timeline_add();
      global.exists = timeline_exists(t);
      global.name = timeline_get_name(t);
      timeline_moment_add(t, 0, "global.fired = 1;");
      timeline_moment_add(t, 0, "global.fired += 10;");
      timeline_moment_add(t, 1, "global.second = 1;");
      timeline_moment_clear(t, 1);
      timeline_index = t;
      global.fired = 0;
      global.second = 0;
    `);
    expect(global(g, "exists")).toBe(1);
    expect(global(g, "name")).toBe("__newtimeline0");
    g.step();
    g.step();
    expect(global(g, "fired")).toBe(11);
    expect(global(g, "second")).toBe(0);
  });
});
