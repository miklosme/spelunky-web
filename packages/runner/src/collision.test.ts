import { describe, expect, test } from "bun:test";
import { fixtureGame, fixturePack, global, type FixtureSpec } from "./fixture.ts";
import { Game } from "./game.ts";
import { EV, type PackAction, type PackSprite } from "./pack.ts";
import { NullGfx, type AudioPort } from "./ports.ts";

/** Builds a solid rectangular sprite (non-precise unless `precise` is set). */
function boxSprite(name: string, w: number, h: number, originX = 0, originY = 0, precise = false): PackSprite {
  const bytes = new Uint8Array(Math.ceil((w * h) / 8)).fill(0xff);
  return {
    name,
    width: w,
    height: h,
    originX,
    originY,
    precise,
    bbox: { left: 0, right: w - 1, top: 0, bottom: h - 1 },
    frames: [],
    masks: [btoa(String.fromCharCode(...bytes))],
  };
}

/** Builds a precise sprite from a row-major string grid (`#` = solid, `.` = empty). */
function maskSprite(name: string, rows: string[], originX = 0, originY = 0): PackSprite {
  const h = rows.length;
  const w = rows[0]!.length;
  const bytes = new Uint8Array(Math.ceil((w * h) / 8));
  let left = w, right = -1, top = h, bottom = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (rows[y]![x] === "#") {
        const i = y * w + x;
        bytes[i >> 3]! |= 1 << (i & 7);
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }
  return {
    name,
    width: w,
    height: h,
    originX,
    originY,
    precise: true,
    bbox: { left, right, top, bottom },
    frames: [],
    masks: [btoa(String.fromCharCode(...bytes))],
  };
}

const spr10 = () => boxSprite("spr10", 10, 10);
// 10x10 L-shaped precise mask: left 2 columns and bottom 2 rows are solid, top-right 8x8 is empty.
const sprL = () =>
  maskSprite("sprL", [
    "##........",
    "##........",
    "##........",
    "##........",
    "##........",
    "##........",
    "##........",
    "##........",
    "##########",
    "##########",
  ]);

describe("place and position queries", () => {
  test("place_meeting, place_free, place_empty respect solid, self-exclusion, inheritance and restore x/y", () => {
    const g = fixtureGame({
      sprites: [spr10()],
      objects: {
        parentWall: { sprite: 0, solid: true },
        childWall: { parent: "parentWall", sprite: 0, solid: true },
        decor: { sprite: 0, solid: false },
        player: {
          sprite: 0,
          events: {
            create: `
              global.m_wall = place_meeting(20, 0, parentWall);
              global.m_decor = place_meeting(40, 0, decor);
              global.m_self = place_meeting(0, 0, self);
              global.free_wall = place_free(20, 0);
              global.free_decor = place_free(40, 0);
              global.empty_decor = place_empty(40, 0);
              global.empty_clear = place_empty(80, 0);
              global.x_after = x;
              global.y_after = y;
            `,
          },
        },
      },
      rooms: {
        r: {
          instances: [
            ["player", 0, 0],
            ["childWall", 25, 0],
            ["decor", 45, 0],
          ],
        },
      },
    });
    expect(global(g, "m_wall")).toBe(1);
    expect(global(g, "m_decor")).toBe(1);
    expect(global(g, "m_self")).toBe(0);
    expect(global(g, "free_wall")).toBe(0);
    expect(global(g, "free_decor")).toBe(1);
    expect(global(g, "empty_decor")).toBe(0);
    expect(global(g, "empty_clear")).toBe(1);
    expect(global(g, "x_after")).toBe(0);
    expect(global(g, "y_after")).toBe(0);
  });

  test("position_meeting and position_empty use precise masks", () => {
    const g = fixtureGame({
      sprites: [sprL()],
      objects: {
        shape: { sprite: 0 },
        probe: {
          events: {
            create: `
              global.hit_solid = position_meeting(1, 1, shape);
              global.hit_hole = position_meeting(6, 2, shape);
              global.hit_bottom = position_meeting(6, 9, shape);
              global.empty_solid = position_empty(1, 1);
              global.empty_hole = position_empty(6, 2);
            `,
          },
        },
      },
      rooms: { r: { instances: [["shape", 0, 0], ["probe", 0, 0]] } },
    });
    expect(global(g, "hit_solid")).toBe(1);
    expect(global(g, "hit_hole")).toBe(0);
    expect(global(g, "hit_bottom")).toBe(1);
    expect(global(g, "empty_solid")).toBe(0);
    expect(global(g, "empty_hole")).toBe(1);
  });
});

describe("movement helpers", () => {
  test("move_contact_solid and move_contact_all stop adjacent to target", () => {
    const g = fixtureGame({
      sprites: [spr10()],
      objects: {
        wall: { sprite: 0, solid: true },
        decor: { sprite: 0, solid: false },
        mover: {
          sprite: 0,
          events: {
            create: `
              // Passes through decor at x=20 and stops touching wall at x=50 (so x=40)
              move_contact_solid(0, -1);
              global.x_solid = x;
              x = 0;
              // Stops touching decor at x=20 (so x=10)
              move_contact_all(0, 100);
              global.x_all = x;
              // Respects maxdist cap
              x = 0;
              move_contact_solid(0, 5);
              global.x_cap = x;
            `,
          },
        },
      },
      rooms: {
        r: {
          instances: [
            ["decor", 20, 0],
            ["wall", 50, 0],
            ["mover", 0, 0],
          ],
        },
      },
    });
    expect(global(g, "x_solid")).toBe(40);
    expect(global(g, "x_all")).toBe(10);
    expect(global(g, "x_cap")).toBe(5);
  });

  test("move_outside_solid and move_outside_all push out of overlap", () => {
    const g = fixtureGame({
      sprites: [spr10()],
      objects: {
        wall: { sprite: 0, solid: true },
        mover: {
          sprite: 0,
          events: {
            create: `
              // Overlapping wall [10..19] at x=12, moving right should stop at x=20
              move_outside_solid(0, 50);
              global.x_out = x;
              // Already outside -> does nothing
              move_outside_solid(0, 50);
              global.x_same = x;
            `,
          },
        },
      },
      rooms: { r: { instances: [["wall", 10, 0], ["mover", 12, 0]] } },
    });
    expect(global(g, "x_out")).toBe(20);
    expect(global(g, "x_same")).toBe(20);
  });

  test("move_bounce_solid and move_bounce_all reflect along colliding axes", () => {
    const g = fixtureGame({
      sprites: [spr10()],
      objects: {
        wall: { sprite: 0, solid: true },
        soft: { sprite: 0, solid: false },
        ball: {
          sprite: 0,
          events: {
            create: `
              // Heading right into solid wall at x=12
              hspeed = 4; vspeed = 2;
              move_bounce_solid(false);
              global.h1 = hspeed;
              global.v1 = vspeed;

              // Heading right into non-solid at x=12 with move_bounce_solid -> no bounce
              x = 100; y = 0; xprevious = 100; yprevious = 0;
              hspeed = 4; vspeed = 0;
              move_bounce_solid(false);
              global.h2 = hspeed;

              // Same position with move_bounce_all -> bounces
              move_bounce_all(false);
              global.h3 = hspeed;

              // Advanced bounce against solid wall
              x = 0; y = 0; xprevious = 0; yprevious = 0;
              direction = 0; speed = 4;
              move_bounce_solid(true);
              global.dir_adv = direction;
            `,
          },
        },
      },
      rooms: {
        r: {
          instances: [
            ["wall", 12, 0],
            ["soft", 112, 0],
            ["ball", 0, 0],
          ],
        },
      },
    });
    expect(global(g, "h1")).toBe(-4);
    expect(global(g, "v1")).toBe(2);
    expect(global(g, "h2")).toBe(4);
    expect(global(g, "h3")).toBe(-4);
    expect(global(g, "dir_adv")).toBe(180);
  });

  test("move_snap, place_snapped, move_wrap, move_towards_point, move_random", () => {
    const g = fixtureGame({
      sprites: [spr10()],
      objects: {
        o: {
          sprite: 0,
          events: {
            create: `
              x = 19; y = 31;
              global.snap_before = place_snapped(16, 16);
              move_snap(16, 16);
              global.sx = x; global.sy = y;
              global.snap_after = place_snapped(16, 16);

              move_towards_point(16, 42, 5);
              global.dir = direction;
              global.spd = speed;

              x = -15; y = 200;
              move_wrap(true, false, 10);
              global.wx = x; global.wy = y;

              move_random(16, 16);
              global.rx_snapped = place_snapped(16, 16);
            `,
          },
        },
      },
      rooms: { r: { width: 100, height: 100, instances: [["o", 0, 0]] } },
    });
    expect(global(g, "snap_before")).toBe(0);
    expect(global(g, "sx")).toBe(16);
    expect(global(g, "sy")).toBe(32);
    expect(global(g, "snap_after")).toBe(1);
    expect(global(g, "dir")).toBe(270);
    expect(global(g, "spd")).toBe(5);
    expect(global(g, "wx")).toBe(105);
    expect(global(g, "wy")).toBe(200);
    expect(global(g, "rx_snapped")).toBe(1);
  });
});

describe("instance and distance queries", () => {
  test("instance_nearest, instance_furthest, instance_place, instance_position", () => {
    const g = fixtureGame({
      sprites: [spr10()],
      objects: {
        target: { sprite: 0 },
        probe: {
          sprite: 0,
          events: {
            create: `
              var a, b;
              a = instance_create(10, 0, target);
              b = instance_create(50, 0, target);
              global.near = instance_nearest(0, 0, target) == a;
              global.far = instance_furthest(0, 0, target) == b;
              global.place_a = instance_place(5, 0, target) == a;
              global.place_none = instance_place(80, 0, target) == noone;
              global.pos_b = instance_position(55, 5, target) == b;
              global.pos_none = instance_position(99, 99, target) == noone;
            `,
          },
        },
      },
      rooms: { r: { instances: [["probe", 0, 0]] } },
    });
    expect(global(g, "near")).toBe(1);
    expect(global(g, "far")).toBe(1);
    expect(global(g, "place_a")).toBe(1);
    expect(global(g, "place_none")).toBe(1);
    expect(global(g, "pos_b")).toBe(1);
    expect(global(g, "pos_none")).toBe(1);
  });

  test("distance_to_point and distance_to_object compute bbox distances", () => {
    const g = fixtureGame({
      sprites: [spr10()],
      objects: {
        other_obj: { sprite: 0 },
        empty_obj: { sprite: 0 },
        probe: {
          sprite: 0,
          events: {
            create: `
              // probe bbox is [0..9, 0..9]
              global.d_inside = distance_to_point(5, 5);
              global.d_right = distance_to_point(19, 5);
              global.d_diag = distance_to_point(12, 13); // (3, 4) -> 5
              // other_obj at (12, 13) has bbox [12..21, 13..22] -> dx=3, dy=4 -> 5
              global.d_obj = distance_to_object(other_obj);
              global.d_missing = distance_to_object(empty_obj);
            `,
          },
        },
      },
      rooms: { r: { instances: [["probe", 0, 0], ["other_obj", 12, 13]] } },
    });
    expect(global(g, "d_inside")).toBe(0);
    expect(global(g, "d_right")).toBe(10);
    expect(global(g, "d_diag")).toBe(5);
    expect(global(g, "d_obj")).toBe(5);
    expect(global(g, "d_missing")).toBe(1000000);
  });
});

describe("shape collision queries", () => {
  test("collision_point, collision_rectangle, collision_circle, collision_ellipse, collision_line", () => {
    const g = fixtureGame({
      sprites: [sprL()],
      objects: {
        shape: {
          sprite: 0,
          events: {
            create: `
              // L-shape at (0,0): top-right [2..9, 0..7] is empty inside bbox [0..9, 0..9]
              global.pt_bbox = collision_point(6, 2, shape, false, false) == id;
              global.pt_prec = collision_point(6, 2, shape, true, false) == noone;
              global.pt_notme = collision_point(1, 1, shape, true, true) == noone;

              global.rect_bbox = collision_rectangle(4, 1, 8, 5, shape, false, false) == id;
              global.rect_prec = collision_rectangle(4, 1, 8, 5, shape, true, false) == noone;
              global.rect_hit = collision_rectangle(4, 1, 8, 9, shape, true, false) == id;

              global.circ_miss = collision_circle(15, 15, 3, shape, false, false) == noone;
              global.circ_hit = collision_circle(12, 12, 5, shape, true, false) == id;

              global.ell_hit = collision_ellipse(6, 6, 14, 14, shape, true, false) == id;
              global.ell_miss = collision_ellipse(8, 8, 16, 16, shape, false, false) == noone;

              // Line across the empty top-right corner
              global.line_bbox = collision_line(3, 0, 9, 6, shape, false, false) == id;
              global.line_prec = collision_line(3, 0, 9, 6, shape, true, false) == noone;
              // Line hitting the left stem
              global.line_hit = collision_line(-5, 3, 5, 3, shape, true, false) == id;
              // Line completely outside
              global.line_miss = collision_line(20, 0, 20, 10, shape, false, false) == noone;
            `,
          },
        },
      },
      rooms: { r: { instances: [["shape", 0, 0]] } },
    });
    expect(global(g, "pt_bbox")).toBe(1);
    expect(global(g, "pt_prec")).toBe(1);
    expect(global(g, "pt_notme")).toBe(1);
    expect(global(g, "rect_bbox")).toBe(1);
    expect(global(g, "rect_prec")).toBe(1);
    expect(global(g, "rect_hit")).toBe(1);
    expect(global(g, "circ_miss")).toBe(1);
    expect(global(g, "circ_hit")).toBe(1);
    expect(global(g, "ell_hit")).toBe(1);
    expect(global(g, "ell_miss")).toBe(1);
    expect(global(g, "line_bbox")).toBe(1);
    expect(global(g, "line_prec")).toBe(1);
    expect(global(g, "line_hit")).toBe(1);
    expect(global(g, "line_miss")).toBe(1);
  });
});

describe("instance activation and deactivation", () => {
  test("deactivated instances stop running events and disappear from queries until reactivated", () => {
    const g = fixtureGame({
      sprites: [spr10()],
      objects: {
        ctrl: {
          events: {
            create: "global.ticks = 0;",
            step: `
              if (global.phase == 1) {
                instance_deactivate_region(0, 0, 50, 50, false, true); // deactivate outside [0..50]
                global.count_after_region = instance_number(unit);
                global.total_after_region = instance_count;
              }
              if (global.phase == 2) {
                instance_activate_region(80, 0, 30, 30, true);
                global.count_after_act_region = instance_number(unit);
              }
              if (global.phase == 3) {
                instance_deactivate_all(true);
                global.count_after_all = instance_number(unit);
              }
              if (global.phase == 4) {
                instance_activate_object(unit);
                global.count_after_act_obj = instance_number(unit);
              }
            `,
          },
        },
        unit: {
          sprite: 0,
          events: { step: "global.ticks += 1;" },
        },
      },
      rooms: {
        r: {
          instances: [
            ["ctrl", 0, 0],
            ["unit", 10, 10],
            ["unit", 90, 10],
          ],
        },
      },
    });
    g.globals.phase = 1;
    g.step();
    expect(global(g, "count_after_region")).toBe(1);
    expect(global(g, "total_after_region")).toBe(2); // ctrl + 1 unit
    expect(global(g, "ticks")).toBe(1); // only active unit ticked

    g.globals.phase = 2;
    g.step();
    expect(global(g, "count_after_act_region")).toBe(2);
    expect(global(g, "ticks")).toBe(3); // both units ticked

    g.globals.phase = 3;
    g.step();
    expect(global(g, "count_after_all")).toBe(0);
    expect(global(g, "ticks")).toBe(3); // neither unit ticked

    g.globals.phase = 4;
    g.step();
    expect(global(g, "count_after_act_obj")).toBe(2);
    expect(global(g, "ticks")).toBe(5);
  });
});

describe("solid collision event phase", () => {
  test("solid collision reverts to xprevious during event and keeps reverted if still colliding", () => {
    const g = fixtureGame({
      sprites: [spr10()],
      objects: {
        wall: { sprite: 0, solid: true },
        mover: {
          sprite: 0,
          events: {
            create: "hspeed = 5; global.hit = 0;",
            "collision:wall": `
              global.hit += 1;
              global.x_in_event = x;
            `,
          },
        },
      },
      rooms: {
        r: {
          instances: [
            ["mover", 0, 0],
            ["wall", 12, 0],
          ],
        },
      },
    });
    g.step();
    // Moving from 0 by +5 overlaps wall at 12 ([5..14] vs [12..21]); reverts to 0 in event and stays at 0.
    expect(global(g, "hit")).toBe(1);
    expect(global(g, "x_in_event")).toBe(0);
    expect(g.room.all[0]!.x).toBe(0);
  });
});

describe("drag-and-drop action_* functions", () => {
  test("motion, condition, sound, room and end actions work", () => {
    const played: [number, boolean][] = [];
    const audio: AudioPort = {
      play: (s, loop) => void played.push([s, loop]),
      stop: () => {},
      stopAll: () => {},
      isPlaying: (s) => played.some(([id]) => id === s),
      setVolume: () => {},
    };
    const spec: FixtureSpec = {
      sprites: [spr10()],
      objects: {
        wall: { sprite: 0, solid: true },
        actor: {
          sprite: 0,
          events: {
            create: `
              action_set_hspeed(4);
              global.h1 = hspeed;
              action_reverse_xdir();
              global.h2 = hspeed;
              action_set_vspeed(3);
              action_reverse_ydir();
              global.v1 = vspeed;
              action_set_friction(0.5);
              global.fric = friction;
              action_set_motion(90, 6);
              global.m_dir = direction;
              global.m_spd = speed;
              action_move("000001000", 5); // right (index 5 -> dir 0)
              global.am_dir = direction;
              global.am_spd = speed;
              action_move("000010000", 5); // stop (index 4 -> speed 0)
              global.am_stop = speed;
              x = 13; y = 19;
              action_snap(16, 16);
              global.snap_x = x; global.snap_y = y;
              global.cmp_eq = action_if_variable(5, 5, 0);
              global.cmp_lt = action_if_variable(3, 5, 1);
              global.cmp_gt = action_if_variable("b", "a", 2);
              action_sound(0, true);
              global.snd_playing = action_if_sound(0);
              action_webpage("http://example.invalid");
              action_next_room(0);
            `,
          },
        },
        ender: {
          events: {
            create: `
              global.in_room2 = 1;
              action_end_game();
            `,
          },
        },
      },
      rooms: {
        r1: { instances: [["actor", 0, 0], ["wall", 50, 0]] },
        r2: { instances: [["ender", 0, 0]] },
      },
    };
    const pack = fixturePack(spec);
    pack.sounds.push({ name: "snd0", file: "snd0.wav", kind: 0, volume: 1, pan: 0, effects: 0 });
    const g = new Game(pack, { gfx: new NullGfx(), audio, seed: 1 });
    g.start();
    expect(global(g, "h1")).toBe(4);
    expect(global(g, "h2")).toBe(-4);
    expect(global(g, "v1")).toBe(-3);
    expect(global(g, "fric")).toBe(0.5);
    expect(global(g, "m_dir")).toBe(90);
    expect(global(g, "m_spd")).toBe(6);
    expect(global(g, "am_dir")).toBe(0);
    expect(global(g, "am_spd")).toBe(5);
    expect(global(g, "am_stop")).toBe(0);
    expect(global(g, "snap_x")).toBe(16);
    expect(global(g, "snap_y")).toBe(16);
    expect(global(g, "cmp_eq")).toBe(1);
    expect(global(g, "cmp_lt")).toBe(1);
    expect(global(g, "cmp_gt")).toBe(1);
    expect(global(g, "snd_playing")).toBe(1);
    expect(played).toEqual([[0, true]]);
    expect(global(g, "in_room2")).toBe(1);
    expect(g.ended).toBe(true);
  });

  test("drag-and-drop relative flag applies to action_set_hspeed and action_move_contact", () => {
    const pack = fixturePack({
      sprites: [spr10()],
      objects: {
        wall: { sprite: 0, solid: true },
        mover: { sprite: 0 },
      },
      rooms: { r: { instances: [["mover", 0, 0], ["wall", 30, 0]] } },
    });
    const dnd = (fn: string, args: string[], argKinds: number[], relative = false): PackAction => ({
      libId: 1, id: 100, kind: 0, execType: 1, question: false, not: false, relative, appliesTo: -1,
      function: fn, code: "", args, argKinds,
    });
    pack.objects[1]!.events.push({
      type: EV.CREATE,
      subtype: 0,
      actions: [
        dnd("action_set_hspeed", ["3"], [0], false),
        dnd("action_set_hspeed", ["2"], [0], true),
        dnd("action_move_contact", ["0", "-1", "0"], [0, 0, 4], false),
        dnd("action_bounce", ["0", "0"], [4, 4], false),
      ],
    });
    const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
    g.start();
    const mover = g.room.all[0]!;
    expect(mover.x).toBe(20);
    expect(mover.hspeed).toBe(-5);
  });
});
