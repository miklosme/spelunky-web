import { describe, expect, test } from "bun:test";
import { fixtureGame, global } from "./fixture.ts";
import type { PackSprite } from "./pack.ts";

function boxSprite(name: string, w: number, h: number): PackSprite {
  const bytes = new Uint8Array(Math.ceil((w * h) / 8)).fill(0xff);
  return {
    name,
    width: w,
    height: h,
    originX: 0,
    originY: 0,
    precise: false,
    bbox: { left: 0, right: w - 1, top: 0, bottom: h - 1 },
    frames: [],
    masks: [btoa(String.fromCharCode(...bytes))],
  };
}

describe("GM 6/7 collision order (BuildCollisionPairs + HandleCollisions)", () => {
  test("parent target with two one-way descendants visits targets in object-index ascending order even when creation order differs", () => {
    // Object order: bullet(0), enemy(1), bottom(2), top(3).
    // Creation order: top(3) first, bottom(2) second (mirrors Akuchizoku eggboss).
    // GM 6/7 BuildCollisionPairs emits (0, 2) before (0, 3), so bottom runs first.
    const g = fixtureGame({
      sprites: [boxSprite("spr", 16, 16)],
      objects: {
        bullet: {
          sprite: 0,
          events: {
            create: `global.log = "";`,
            "collision:enemy": `
              global.log += other.tag + ";";
              instance_destroy();
            `,
          },
        },
        enemy: { sprite: 0 },
        bottom: {
          parent: "enemy",
          sprite: 0,
          events: { create: `tag = "bottom";` },
        },
        top: {
          parent: "enemy",
          sprite: 0,
          events: { create: `tag = "top";` },
        },
      },
      rooms: {
        r: {
          instances: [
            ["top", 0, 0],
            ["bottom", 0, 0],
            ["bullet", 0, 0],
          ],
        },
      },
    });
    g.step();
    expect(global(g, "log")).toBe("bottom;");
  });

  test("bidirectional pair with an intervening sibling descendant runs both (A, B) and (B, A) (Mondo Agency tower_level mechanism)", () => {
    // Object order: player(0), heightchanger(1), sw(2), tower(3).
    // Creation order: tower first, sw second (both children of heightchanger).
    // player has collision:heightchanger; sw ALSO has collision:player; tower has no collision event.
    // GM 6/7 BuildCollisionPairs emits: (0, 2), (0, 3), (2, 0).
    // Both events of a pair run together immediately:
    //   (0, 2): player sets zground=sw.z2 (1004), sw lowers sw.z2 & player.z by 0.1 (to 1003.9)
    //   (0, 3): player sets zground=tower.z2 (1000) because z != zground
    //   (2, 0): sw sees player.z != zground (no-op), then player restores zground=sw.z2 (1003.9)!
    // Without (2, 0), player.zground would remain 1000 and the switch could never be depressed.
    const g = fixtureGame({
      sprites: [boxSprite("spr", 16, 16)],
      objects: {
        player: {
          sprite: 0,
          events: {
            create: `
              z = 1004;
              zground = -100000;
              zspeed = 0;
              global.log = "";
            `,
            step: `zground = -100000;`,
            "collision:heightchanger": `
              global.log += "p:" + other.tag + ";";
              if (z + zspeed >= other.z2 - 1) {
                if (z = zground) exit;
                zground = other.z2;
              }
            `,
            draw: `
              if (z > zground) zspeed -= 0.1;
              if (z + zspeed <= zground) { zspeed = 0; z = zground; }
              z += zspeed;
            `,
          },
        },
        heightchanger: { sprite: 0 },
        sw: {
          parent: "heightchanger",
          sprite: 0,
          events: {
            create: `tag = "sw"; z1 = 1000; z2 = 1004; done = 0;`,
            "collision:player": `
              global.log += "s:p;";
              if (player.z = player.zground and player.zground = z2) {
                if (z2 > z1 + 2) {
                  z2 -= 0.1;
                  player.z -= 0.1;
                } else {
                  done = 1;
                }
              }
            `,
          },
        },
        tower: {
          parent: "heightchanger",
          sprite: 0,
          events: { create: `tag = "tower"; z1 = -1000; z2 = 1000;` },
        },
      },
      rooms: {
        r: {
          instances: [
            ["tower", 0, 0],
            ["sw", 0, 0],
            ["player", 0, 0],
          ],
        },
      },
    });
    g.step();
    // Exact dispatch sequence on step 1: (player, sw) -> (player, tower) -> (sw, player).
    expect(global(g, "log")).toBe("p:sw;s:p;p:tower;s:p;p:sw;");
    // Continue stepping: switch depresses smoothly 0.1 per step to z1 + 2 = 1002 and sets done = 1.
    for (let i = 0; i < 25; i++) g.step();
    const sw = g.room.all.find((inst) => g.pack.objects[inst.object]?.name === "sw")!;
    const pl = g.room.all.find((inst) => g.pack.objects[inst.object]?.name === "player")!;
    expect(Number(sw.vars.done)).toBe(1);
    expect(Number(sw.vars.z2)).toBeCloseTo(1002, 5);
    expect(Number(pl.vars.z)).toBeCloseTo(1002, 5);
  });

  test("one-way pair (A, B) with A > B keeps A as outer loop in creation order instead of mirroring to B", () => {
    // Object order: target(0), collider(1). Only collider defines collision:target.
    // Under GM 6/7, pair is (1, 0): outer iterates collider in creation order, inner iterates target.
    // Under GM 8 mirroring, target would be outer, flipping the pair visit order.
    const g = fixtureGame({
      sprites: [boxSprite("spr", 16, 16)],
      objects: {
        init: { events: { create: `global.tc = 0; global.cc = 0; global.log = "";` } },
        target: {
          sprite: 0,
          events: { create: `global.tc += 1; tag = "t" + string(global.tc);` },
        },
        collider: {
          sprite: 0,
          events: {
            create: `global.cc += 1; tag = "c" + string(global.cc);`,
            "collision:target": `global.log += tag + "-" + other.tag + ";";`,
          },
        },
      },
      rooms: {
        r: {
          instances: [
            ["init", 0, 0],
            ["target", 0, 0],
            ["target", 20, 0],
            // c1 overlaps t2 (at x=20); c2 overlaps t1 (at x=0)
            ["collider", 20, 0],
            ["collider", 0, 0],
          ],
        },
      },
    });
    g.step();
    // c1 is created before c2, so c1-t2 fires before c2-t1.
    expect(global(g, "log")).toBe("c1-t2;c2-t1;");
  });

  test("outer loop iterates (obj1, obj2) pairs before moving to the next target object", () => {
    // Two instances of A collide with B and C. GM 6/7 runs all A vs B before any A vs C.
    const g = fixtureGame({
      sprites: [boxSprite("spr", 16, 16)],
      objects: {
        init: { events: { create: `global.ac = 0; global.log = "";` } },
        a: {
          sprite: 0,
          events: {
            create: `global.ac += 1; tag = "a" + string(global.ac);`,
            "collision:b": `global.log += tag + ":b;";`,
            "collision:c": `global.log += tag + ":c;";`,
          },
        },
        b: { sprite: 0 },
        c: { sprite: 0 },
      },
      rooms: {
        r: {
          instances: [
            ["init", 0, 0],
            ["a", 0, 0],
            ["a", 0, 0],
            ["b", 0, 0],
            ["c", 0, 0],
          ],
        },
      },
    });
    g.step();
    expect(global(g, "log")).toBe("a1:b;a2:b;a1:c;a2:c;");
  });

  test("solid handling rolls back before events, applies speeds after, and re-checks overlap; destroyed source skips remaining targets", () => {
    const g = fixtureGame({
      sprites: [boxSprite("spr", 10, 10)],
      objects: {
        mover: {
          sprite: 0,
          events: {
            create: `hspeed = 5; global.hits = 0; global.seen_x = -1;`,
            "collision:wall": `
              global.hits += 1;
              global.seen_x = x;
            `,
          },
        },
        wall: { sprite: 0, solid: true },
        fragile: {
          sprite: 0,
          events: {
            create: `global.fragile_hits = 0;`,
            "collision:pin": `
              global.fragile_hits += 1;
              instance_destroy();
            `,
          },
        },
        pin: { sprite: 0 },
      },
      rooms: {
        r: {
          instances: [
            ["mover", 0, 0],
            ["wall", 16, 0], // step 1: mover [5..14] misses [16..25]; step 2: mover [10..19] hits [16..25]
            ["fragile", 100, 0],
            ["pin", 100, 0],
            ["pin", 100, 0],
          ],
        },
      },
    });
    // Step 1: mover 0 -> 5 (no overlap with wall at 12); fragile hits only first pin and destroys itself.
    g.step();
    expect(global(g, "fragile_hits")).toBe(1);
    expect(global(g, "hits")).toBe(0);
    // Step 2: mover 5 -> 10 (still no overlap: [10..19] vs [12..21] -> OVERLAPS!).
    // Solid rollback puts mover back at xprevious=5 before event, then applySpeeds tries 5+5=10,
    // still overlaps wall, so moves back to xprevious=5.
    g.step();
    const mover = g.room.all.find((inst) => g.pack.objects[inst.object]?.name === "mover")!;
    expect(global(g, "hits")).toBe(1);
    expect(global(g, "seen_x")).toBe(5);
    expect(mover.x).toBe(5);
  });

  test("same-object collision skips self and runs for both (a, b) and (b, a)", () => {
    const g = fixtureGame({
      sprites: [boxSprite("spr", 16, 16)],
      objects: {
        init: { events: { create: `global.oc = 0; global.log = "";` } },
        orb: {
          sprite: 0,
          events: {
            create: `global.oc += 1; tag = "o" + string(global.oc);`,
            "collision:orb": `global.log += tag + ">" + other.tag + ";";`,
          },
        },
      },
      rooms: {
        r: {
          instances: [
            ["init", 0, 0],
            ["orb", 0, 0],
            ["orb", 0, 0],
          ],
        },
      },
    });
    g.step();
    // Pair (o1, o2) runs o1>o2 then o2>o1; pair (o2, o1) runs o2>o1 then o1>o2.
    expect(global(g, "log")).toBe("o1>o2;o2>o1;o2>o1;o1>o2;");
  });

  test("creation during a live collision traversal: outer count is captured once per pair, inner count is re-read per inst1", () => {
    // Object order: init(0), src(1), dst(2), tail(3).
    // Two src instances (s1, s2) and one dst instance (d1) all overlap at (0, 0).
    // When s1 hits d1, it creates a new src (s3) and a new dst (d2) at (0, 0).
    // GM 6/7 HandleCollisions (0x53c280, 0x53c2c7):
    // - Pair (src, dst):
    //   - outer count(src) was captured as 2 -> s3 is NOT visited as inst1 in (src, dst).
    //   - inner count(dst) for s1 was captured as 1 -> s1 does NOT hit d2 in this step.
    //   - inner count(dst) for s2 is re-read as 2 -> s2 hits BOTH d1 and d2!
    // - Later pair (src, tail):
    //   - outer count(src) is read fresh as 3 -> s1, s2, AND s3 all hit tail!
    const g = fixtureGame({
      sprites: [boxSprite("spr", 16, 16)],
      objects: {
        init: { events: { create: `global.sc = 0; global.dc = 0; global.log = "";` } },
        src: {
          sprite: 0,
          events: {
            create: `global.sc += 1; tag = "s" + string(global.sc);`,
            "collision:dst": `
              global.log += tag + ":" + other.tag + ";";
              if (tag == "s1" && other.tag == "d1") {
                instance_create(0, 0, src);
                instance_create(0, 0, dst);
              }
            `,
            "collision:tail": `global.log += tag + ":tail;";`,
          },
        },
        dst: {
          sprite: 0,
          events: { create: `global.dc += 1; tag = "d" + string(global.dc);` },
        },
        tail: { sprite: 0 },
      },
      rooms: {
        r: {
          instances: [
            ["init", 0, 0],
            ["src", 0, 0],
            ["src", 0, 0],
            ["dst", 0, 0],
            ["tail", 0, 0],
          ],
        },
      },
    });
    g.step();
    expect(global(g, "log")).toBe("s1:d1;s2:d1;s2:d2;s1:tail;s2:tail;s3:tail;");
  });

  test("destroying the reciprocal receiver still runs its collision event and allows its own instance_destroy to fire Destroy again; reverse pair skips it", () => {
    // Object order: init(0), a(1), b(2). Both define collision with each other.
    // In pair (a, b): a destroys other (b); b's collision event still runs immediately and calls
    // instance_destroy() again (GM 6/7 0x4d86c0 does not check destroyed before EV_DESTROY).
    // In reverse pair (b, a): b is marked destroyed so it is skipped completely.
    const g = fixtureGame({
      sprites: [boxSprite("spr", 16, 16)],
      objects: {
        init: { events: { create: `global.log = ""; global.b_destroy_count = 0;` } },
        a: {
          sprite: 0,
          events: {
            "collision:b": `
              global.log += "a>b;";
              with (other) instance_destroy();
            `,
          },
        },
        b: {
          sprite: 0,
          events: {
            destroy: `
              global.b_destroy_count += 1;
              global.log += "b:dest" + string(global.b_destroy_count) + ";";
            `,
            "collision:a": `
              global.log += "b>a;";
              instance_destroy();
            `,
          },
        },
      },
      rooms: {
        r: {
          instances: [
            ["init", 0, 0],
            ["a", 0, 0],
            ["b", 0, 0],
          ],
        },
      },
    });
    g.step();
    expect(global(g, "log")).toBe("a>b;b:dest1;b>a;b:dest2;");
    expect(global(g, "b_destroy_count")).toBe(2);
    // Step-end compaction removed b from the room.
    expect(g.room.all.filter((i) => g.pack.objects[i.object]?.name === "b")).toHaveLength(0);
  });

  test("instance_change during collision does not skip successors in outer or inner lists, preserves id across step-end compaction, and appends replacement to new object list", () => {
    // Object order: init(0), src(1), dst(2), morph(3).
    // Two src instances (s1, s2) and two dst instances (d1, d2) overlap at (0, 0).
    // - On s1 vs d1: d1 changes into morph (perf=1). d2 MUST NOT be skipped for s1!
    // - On s1 vs d2: s1 changes into morph (perf=1). s2 MUST NOT be skipped in outer loop!
    // - Because morph(3) > dst(2), later pair (src, morph) sees s2 hitting BOTH the morphed d1
    //   and the morphed s1, while morphed s1's original id still resolves via byId after step end.
    const g = fixtureGame({
      sprites: [boxSprite("spr", 16, 16)],
      objects: {
        init: { events: { create: `global.sc = 0; global.dc = 0; global.log = "";` } },
        src: {
          sprite: 0,
          events: {
            create: `global.sc += 1; tag = "s" + string(global.sc);`,
            destroy: `global.log += tag + ":dest;";`,
            "collision:dst": `
              global.log += tag + ":" + other.tag + ";";
              if (tag == "s1" && other.tag == "d1") {
                global.d1_id = other.id;
                with (other) instance_change(morph, 1);
              } else if (tag == "s1" && other.tag == "d2") {
                global.s1_id = id;
                instance_change(morph, 1);
              }
            `,
            "collision:morph": `
              global.log += tag + ":m(" + other.tag + ");";
            `,
          },
        },
        dst: {
          sprite: 0,
          events: {
            create: `global.dc += 1; tag = "d" + string(global.dc);`,
            destroy: `global.log += tag + ":dest;";`,
            "collision:src": `
              // Still runs on oldInst with old object_index when s1 changed d1 or itself.
              global.log += "dst(" + tag + "):" + other.tag + ";";
            `,
          },
        },
        morph: {
          sprite: 0,
          events: {
            create: `global.log += tag + ":mcreate;";`,
          },
        },
      },
      rooms: {
        r: {
          instances: [
            ["init", 0, 0],
            ["src", 0, 0],
            ["src", 0, 0],
            ["dst", 0, 0],
            ["dst", 0, 0],
          ],
        },
      },
    });
    g.step();
    expect(global(g, "log")).toBe(
      "s1:d1;d1:dest;d1:mcreate;dst(d1):s1;" +
      "s1:d2;s1:dest;s1:mcreate;dst(d2):s1;" +
      "s2:d2;dst(d2):s2;" +
      "s2:m(d1);s2:m(s1);" +
      "dst(d2):s2;s2:d2;",
    );
    // After step-end removeDeleted(), both morphed instances still exist under their original ids.
    const d1Id = Number(global(g, "d1_id"));
    const s1Id = Number(global(g, "s1_id"));
    const d1Inst = g.room.byId.get(d1Id);
    const s1Inst = g.room.byId.get(s1Id);
    expect(d1Inst?.exists).toBe(true);
    expect(g.pack.objects[d1Inst!.object]?.name).toBe("morph");
    expect(s1Inst?.exists).toBe(true);
    expect(g.pack.objects[s1Inst!.object]?.name).toBe("morph");
  });

  test("solid retry after instance_change: CheckCollision sees old instance destroyed so partner keeps moved position and replacement is not rolled back", () => {
    // mover (non-solid, hspeed=5) moves from x=0 to x=5, overlapping solid wall at x=12 (10x10 masks).
    // Step 1: x=0 -> 5 (no overlap: [5..14] vs [16..25] -> wait, place wall at x=12: [5..14] overlaps [12..21]).
    // Pre-rollback moves mover back to xprevious=0.
    // Wall's collision with mover changes wall into broken_wall (non-solid) via instance_change(broken_wall, 0).
    // GM 6/7 HandleCollisions:
    // - Still holds old wall pointer (solid=true, destroyed=true).
    // - Solid retry moves mover to 0 + 5 = 5, then calls CheckCollision(mover, oldWall, true).
    // - CheckCollision rejects oldWall.destroyed == 1 -> returns false -> NO rollback!
    // - mover stays at x=5, and broken_wall remains at x=12.
    const g = fixtureGame({
      sprites: [boxSprite("spr", 10, 10)],
      objects: {
        mover: {
          sprite: 0,
          events: {
            create: `hspeed = 5; global.seen_x = -1;`,
            "collision:wall": `global.seen_x = x;`,
          },
        },
        wall: {
          sprite: 0,
          solid: true,
          events: {
            "collision:mover": `
              global.wall_id = id;
              instance_change(broken_wall, 0);
            `,
          },
        },
        broken_wall: { sprite: 0, solid: false },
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
    const mover = g.room.all.find((i) => g.pack.objects[i.object]?.name === "mover")!;
    const broken = g.room.byId.get(Number(global(g, "wall_id")))!;
    expect(global(g, "seen_x")).toBe(0);
    expect(mover.x).toBe(5);
    expect(g.pack.objects[broken.object]?.name).toBe("broken_wall");
    expect(broken.x).toBe(12);
  });

  test("solid retry advances path (AdaptPath) before adding hspeed/vspeed", () => {
    // An instance moving along a horizontal path (0,0)->(100,0) at path_speed=10 collides with a
    // solid wall at x=25 on step 2 (step 1: x=0->10 [10..19] misses [25..34]; step 2: x=10->20
    // [20..29] overlaps [25..34]).
    // During the collision event, the instance sets hspeed=50 while still on the path.
    // GM 6/7 HandleCollisions (0x53c3ad, 0x53c3b9): AdaptPath runs FIRST (computing direction from
    // x=10 -> 20 = 0 deg, advancing path_position 0.1 -> 0.2, and zeroing speed/hspeed), then
    // x += hspeed adds 0, leaving x=20 overlapping the wall so solid rollback restores x=10 and
    // path_position=0.1. (Running x += hspeed first would compute direction = 180 from 60 -> 20.)
    const g = fixtureGame({
      sprites: [boxSprite("spr", 10, 10)],
      objects: {
        walker: {
          sprite: 0,
          events: {
            create: `
              var p;
              p = path_add();
              path_set_closed(p, false);
              path_add_point(p, 0, 0, 100);
              path_add_point(p, 100, 0, 100);
              path_start(p, 10, 0, true);
            `,
            "collision:wall": `hspeed = 50;`,
          },
        },
        wall: { sprite: 0, solid: true },
      },
      rooms: {
        r: {
          instances: [
            ["walker", 0, 0],
            ["wall", 25, 0],
          ],
        },
      },
    });
    g.step(); // step 1: x=0 -> 10, path_position=0.1
    const walker = g.room.all.find((i) => g.pack.objects[i.object]?.name === "walker")!;
    expect(walker.x).toBeCloseTo(10, 5);
    expect(walker.path_position).toBeCloseTo(0.1, 5);
    g.step(); // step 2: tries x=20, hits wall, AdaptPath computes direction=0 and zeroes hspeed -> rollback
    expect(walker.x).toBeCloseTo(10, 5);
    expect(walker.path_position).toBeCloseTo(0.1, 5);
    expect(walker.direction).toBeCloseTo(0, 5);
  });

  test("step-end RemoveDeleted rebuilds exact-object lists in room.all (depth-sorted) order", () => {
    // Two instances of actor have different depths: a1 (depth=0) created before a2 (depth=10).
    // Step 1: before draw, byObject[actor] is [a1, a2]. Draw sorts room.all by descending depth -> [a2, a1].
    // Step 2: trash destroys itself -> RemoveDeleted rebuilds byObject from room.all -> [a2, a1].
    // Step 3: actor collisions now visit a2 before a1.
    const g = fixtureGame({
      sprites: [boxSprite("spr", 16, 16)],
      objects: {
        init: { events: { create: `global.ac = 0; global.step_n = 0; global.log = "";` } },
        actor: {
          sprite: 0,
          events: {
            create: `
              global.ac += 1;
              tag = "a" + string(global.ac);
              if (global.ac == 2) depth = 10;
            `,
            "collision:sensor": `global.log += string(global.step_n) + ":" + tag + ";";`,
          },
        },
        sensor: {
          sprite: 0,
          events: { beginStep: `global.step_n += 1;` },
        },
        trash: {
          events: {
            step: `if (global.step_n == 2) instance_destroy();`,
          },
        },
      },
      rooms: {
        r: {
          instances: [
            ["init", 0, 0],
            ["actor", 0, 0],
            ["actor", 0, 0],
            ["sensor", 0, 0],
            ["trash", 0, 0],
          ],
        },
      },
    });
    g.step(); // step 1: creation order a1, a2; then draw sorts room.all to [a2, a1]
    g.step(); // step 2: no compaction yet before collision -> still a1, a2; trash destroyed at end of step 2 -> rebuilds to [a2, a1]
    g.step(); // step 3: rebuilt list visits a2 before a1
    expect(global(g, "log")).toBe("1:a1;1:a2;2:a1;2:a2;3:a2;3:a1;");
  });
});
